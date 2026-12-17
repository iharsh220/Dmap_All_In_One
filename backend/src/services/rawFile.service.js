'use strict';
/*
 * Item 49 (user 2026-12-09): raw (source) file on request. A side request: the task's status and dates never change.
 *   offer   manager_approve with rawAvailable: true (single Approve window or "Approve & send")  -> OFFERED
 *   answer  POST /tasks/:id/raw-file/answer {want}  requester (PMT, own project or leave backup) -> REQUESTED / DECLINED
 *   share   POST /tasks/:id/raw-file/share {fileIds, link, note}  the artist who did the work or a manager -> SHARED
 *           files = attachments purpose 'raw_file' of the task (uploaded through the normal upload, only while asked)
 * Every step: audit RAW_FILE.* + notification (PMT never sees artist names: "Creative team").
 */
const { one, select, exec, insert, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const audit = require('./audit.service');
const notify = require('./notify.service');
const accessOf = require('./collabAccess.service');

const LINK_RE = /^https?:\/\/\S+$/i;

// the artist who did the work: last accepted / completed assignment
async function workerOf(taskId, t) {
  const r = await one(`SELECT assignee_user_id FROM task_assignments WHERE task_id = ? AND status IN ('ACCEPTED','COMPLETED')
                        ORDER BY id DESC LIMIT 1`, [taskId], t);
  return r ? Number(r.assignee_user_id) : null;
}

const ev = (user, task, wr, extra = {}) => ({ actorUserId: user.id, entityType: 'task', entityId: task.id, entityLabel: task.task_no,
  workRequestId: wr.id, taskId: task.id, ...extra });

// called inside manager_approve (same transaction). Re-offering a request already asked / shared changes nothing.
async function offer(t, { user, task, wr }) {
  const row = await one('SELECT id, status FROM raw_file_requests WHERE task_id = ? FOR UPDATE', [task.id], t);
  if (row && ['REQUESTED', 'SHARED'].includes(row.status)) return { status: row.status, changed: false };
  if (row) {
    await exec(`UPDATE raw_file_requests SET status = 'OFFERED', offered_by = ?, offered_at = UTC_TIMESTAMP(3), answered_by = NULL, answered_at = NULL,
                  row_version = row_version + 1 WHERE id = ?`, [user.id, row.id], t);
  } else {
    await insert('raw_file_requests', { tenant_id: task.tenant_id, work_request_id: wr.id, task_id: task.id, status: 'OFFERED', offered_by: user.id }, t);
  }
  await audit.logEvent('RAW_FILE.OFFERED', ev(user, task, wr, { action: 'offer', after: { status: 'OFFERED' } }), t);
  const pmt = await notify.recipients('pmt', { workRequest: wr, task }, t);
  await notify.toUsers(t, { tenantId: task.tenant_id, actorId: user.id, userIds: pmt, eventCode: 'RAW_FILE.OFFERED', entityType: 'task', entityId: task.id,
    version: `o${Date.now()}`, workRequest: wr, task, title: `Raw file available: ${task.task_no} ${task.title}`.slice(0, 250),
    body: 'The creative team can give you the raw (source) file of this work. Open the task and tell them if you want it.', linkPath: `/tasks/${task.id}` });
  return { status: 'OFFERED', changed: true };
}

async function lockFor(user, taskId, permission, t) {
  const a = await accessOf.resolve(user, permission, { taskId }, { t, resourceType: 'task' });
  if (!a.task) throw E.notFound('Task');
  const row = await one('SELECT * FROM raw_file_requests WHERE task_id = ? FOR UPDATE', [a.task.id], t);
  if (!row) throw E.unprocessable('The team has not marked a raw file for this task.', 'RAW_FILE_NOT_OFFERED');
  return { a, row };
}

// the requester: yes / no
async function answer(user, taskId, body = {}) {
  if (typeof body.want !== 'boolean') throw E.badRequest('Please check the form', ['want: true or false']);
  return tx(async (t) => {
    const { a, row } = await lockFor(user, taskId, 'attachment.view', t);
    if (a.creative && a.side !== 'admin') throw E.forbidden('Only the requester answers this.', { code: 'SECURITY.SCOPE_VIOLATION', permissionCode: 'raw_file.answer', resourceType: 'task', resourceId: a.task.id });
    await require('./workflow.service').ownProjectOnly(user, false, a.grant, a.wr);
    if (!['OFFERED', 'DECLINED'].includes(row.status)) throw E.unprocessable(row.status === 'SHARED' ? 'The raw file was already sent.' : 'You already asked for the raw file.', 'RAW_FILE_ANSWERED');
    const to = body.want ? 'REQUESTED' : 'DECLINED';
    await exec('UPDATE raw_file_requests SET status = ?, answered_by = ?, answered_at = UTC_TIMESTAMP(3), row_version = row_version + 1 WHERE id = ?',
      [to, user.id, row.id], t);
    await audit.logEvent(body.want ? 'RAW_FILE.REQUESTED' : 'RAW_FILE.DECLINED', ev(user, a.task, a.wr, { action: body.want ? 'request' : 'decline',
      before: { status: row.status }, after: { status: to } }), t);
    if (body.want) {
      const team = new Set(await notify.recipients('manager', { workRequest: a.wr, task: a.task }, t));
      const w = await workerOf(a.task.id, t); if (w) team.add(w);
      await notify.toUsers(t, { tenantId: a.task.tenant_id, actorId: user.id, userIds: [...team], eventCode: 'RAW_FILE.REQUESTED', entityType: 'task', entityId: a.task.id,
        version: `r${row.row_version + 1}`, workRequest: a.wr, task: a.task, title: `Raw file asked: ${a.task.task_no} ${a.task.title}`.slice(0, 250),
        body: 'The requester wants the raw (source) file. Upload it on the task (or give a link) and send it.', linkPath: `/tasks/${a.task.id}` });
    }
    return { status: to };
  });
}

// the artist who did the work, or a manager of the team: send the raw files / link
async function share(user, taskId, body = {}) {
  const fileIds = [].concat(body.fileIds || []).map(Number).filter(Boolean);
  const link = body.link ? String(body.link).trim() : '';
  const note = body.note ? String(body.note).trim().slice(0, 1000) : '';
  const errors = [];
  if (link && (!LINK_RE.test(link) || link.length > 1000)) errors.push('link: a full http(s) address');
  if (!fileIds.length && !link) errors.push('Add a raw file or a link');
  if (errors.length) throw E.badRequest('Please check the form', errors);
  return tx(async (t) => {
    const { a, row } = await lockFor(user, taskId, 'attachment.upload', t);
    if (!a.creative) throw E.forbidden('Only the creative team sends the raw file.', { code: 'SECURITY.SCOPE_VIOLATION', permissionCode: 'raw_file.share', resourceType: 'task', resourceId: a.task.id });
    if (a.side === 'artist') {
      const did = await one("SELECT id FROM task_assignments WHERE task_id = ? AND assignee_user_id = ? AND status IN ('ACCEPTED','COMPLETED') LIMIT 1", [a.task.id, user.id], t);
      if (!did) throw E.forbidden('Only the artist who did this work (or a manager) sends the raw file.', { code: 'SECURITY.SCOPE_VIOLATION', permissionCode: 'raw_file.share', resourceType: 'task', resourceId: a.task.id });
    }
    if (row.status !== 'REQUESTED') throw E.unprocessable(row.status === 'SHARED' ? 'The raw file was already sent.' : 'The requester has not asked for the raw file.', 'RAW_FILE_NOT_REQUESTED');
    const files = fileIds.length ? await select(`SELECT id, original_name FROM attachments WHERE id IN (${fileIds.map(() => '?').join(',')}) AND task_id = ?
                                                   AND purpose = 'raw_file' AND deleted_at IS NULL AND upload_status = 'UPLOADED'`, [...fileIds, a.task.id], t) : [];
    if (files.length !== fileIds.length) throw E.badRequest('Please check the form', ['fileIds: only raw files of this task']);
    if (files.length) {
      await exec(`UPDATE attachments SET shared_with_pmt = 1, shared_with_pmt_at = UTC_TIMESTAMP(3), shared_by = ? WHERE id IN (${files.map(() => '?').join(',')})`,
        [user.id, ...files.map((f) => f.id)], t);
    }
    await exec(`UPDATE raw_file_requests SET status = 'SHARED', shared_by = ?, shared_at = UTC_TIMESTAMP(3), seen_at = NULL, link = ?, note = ?, row_version = row_version + 1
                 WHERE id = ?`, [user.id, link || null, note || null, row.id], t);
    const shared = { files: files.map((f) => f.original_name), link: Boolean(link), note: Boolean(note) };
    await audit.logEvent('RAW_FILE.SHARED', ev(user, a.task, a.wr, { action: 'share', before: { status: row.status }, after: { status: 'SHARED', ...shared } }), t);
    const pmt = await notify.recipients('pmt', { workRequest: a.wr, task: a.task }, t);
    await notify.toUsers(t, { tenantId: a.task.tenant_id, actorId: user.id, userIds: pmt, eventCode: 'RAW_FILE.SHARED', entityType: 'task', entityId: a.task.id,
      version: `s${row.row_version + 1}`, workRequest: a.wr, task: a.task, title: `Raw file ready: ${a.task.task_no} ${a.task.title}`.slice(0, 250),
      body: `The creative team sent the raw file${files.length ? ` (${files.length} file${files.length === 1 ? '' : 's'}${link ? ' + link' : ''})` : ' (link)'}.`, linkPath: `/tasks/${a.task.id}` });
    return { status: 'SHARED', shared };
  });
}

// item 105 (U19): raw files sent to me that I have not opened yet (My work of the requester)
async function waiting(user) {
  const mine = [user.id, ...(await require('./rbac.service').coveredRequesters(user))];
  const items = await select(`SELECT t.id, t.public_id, t.task_no, t.title, t.current_revision_no, wr.request_no, wr.title AS request_title, r.shared_at,
             (SELECT c.public_id FROM change_requests c WHERE c.revision_id = t.current_revision_id AND c.deleted_at IS NULL LIMIT 1) AS change_public_id
        FROM raw_file_requests r JOIN tasks t ON t.id = r.task_id AND t.deleted_at IS NULL JOIN work_requests wr ON wr.id = r.work_request_id AND wr.deleted_at IS NULL
       WHERE r.tenant_id = ? AND r.status = 'SHARED' AND r.seen_at IS NULL AND wr.requester_user_id IN (${mine.map(() => '?').join(',')}) ORDER BY r.shared_at LIMIT 50`, [user.tenantId, ...mine]);
  return { items, total: items.length };
}
async function opened(user, taskId) {
  return tx(async (t) => {
    const { a, row } = await lockFor(user, taskId, 'attachment.view', t);
    if (a.creative && a.side !== 'admin') throw E.forbidden('Only the requester opens this.', { code: 'SECURITY.SCOPE_VIOLATION', permissionCode: 'raw_file.answer', resourceType: 'task', resourceId: a.task.id });
    await require('./workflow.service').ownProjectOnly(user, false, a.grant, a.wr);
    if (row.status !== 'SHARED' || row.seen_at) return { opened: Boolean(row.seen_at) };
    await exec('UPDATE raw_file_requests SET seen_at = UTC_TIMESTAMP(3) WHERE id = ?', [row.id], t);
    await audit.logEvent('RAW_FILE.OPENED', ev(user, a.task, a.wr, { action: 'open' }), t);
    await require('./notify.service').tell(t, { user, workRequest: a.wr, task: a.task, to: ['manager', 'artist'], eventCode: 'RAW_FILE.OPENED', version: `o${row.id}`,
      title: `The requester has the raw file: ${a.task.task_no} ${a.task.title}` });
    return { opened: true };
  });
}

// for GET /tasks/:id: what this user sees (names hidden from the PMT)
async function forTask(task, { creative, hideNames }, t) {
  const r = await one(`SELECT r.status, r.offered_at, r.answered_at, r.shared_at, r.seen_at, r.link, r.note, ob.name AS offered_by_name, sb.name AS shared_by_name, ab.name AS answered_by_name
                         FROM raw_file_requests r LEFT JOIN users ob ON ob.id = r.offered_by LEFT JOIN users sb ON sb.id = r.shared_by
                         LEFT JOIN users ab ON ab.id = r.answered_by WHERE r.task_id = ?`, [task.id], t);
  if (!r) return null;
  const out = { status: r.status, offered_at: r.offered_at, answered_at: r.answered_at, shared_at: r.shared_at, seen_at: r.seen_at,
    answered_by_name: r.answered_by_name, offered_by_name: hideNames ? 'Creative team' : r.offered_by_name,
    shared_by_name: r.shared_by_name ? (hideNames ? 'Creative team' : r.shared_by_name) : null,
    link: r.status === 'SHARED' ? r.link : null, note: r.status === 'SHARED' ? r.note : null };
  if (creative) out.can_upload = r.status === 'REQUESTED';
  return out;
}

// upload guard: raw files only while the requester has asked (or to add more after sending)
async function assertUploadOpen(taskId, t) {
  const r = await one('SELECT status FROM raw_file_requests WHERE task_id = ?', [taskId], t);
  if (!r || !['REQUESTED', 'SHARED'].includes(r.status)) {
    throw E.unprocessable('Raw files can be uploaded once the requester asks for them.', 'RAW_FILE_NOT_REQUESTED');
  }
}

module.exports = { offer, answer, share, forTask, assertUploadOpen, workerOf, waiting, opened };
