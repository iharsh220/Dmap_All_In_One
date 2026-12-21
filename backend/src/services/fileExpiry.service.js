'use strict';
/*
 * Item 60 (user 2026-12-10): project files expire after the project ends.
 *   - end = the moment the project reached COMPLETED / CANCELLED / REJECTED (its last status change to that state).
 *     A reopened project is not ended, so nothing expires; the count starts again at its next end.
 *   - a file expires `files.expire_days` (60) days after the later of: the project end, the file's upload
 *     (a file the manager uploads again later gets its own full 60 days).
 *   - expiry = bytes deleted from storage, the attachments row stays (name, size, uploader) with expired_at set,
 *     one ATTACHMENT.EXPIRED log row per file. Download / preview then answers 410 FILE_EXPIRED.
 *   - `files.expire_warn_days` (7) days before: one warning (in-app + email) to the PMT and the managers, once per end.
 *   - "Request file" on an expired file: the managers of the project / task get a notification + email, logged.
 *   - `files.expire_mode`: 'dry_run' (default: only lists what would happen, in the job run summary) or 'on'.
 */
const fsp = require('fs/promises');
const path = require('path');
const env = require('../config/env');
const { one, select, exec, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const audit = require('./audit.service');
const notify = require('./notify.service');
const settings = require('./settings.service');

const ENDED = ['COMPLETED', 'CANCELLED', 'REJECTED'];
const ENDED_SQL = "('COMPLETED','CANCELLED','REJECTED')";
const DAY = 86400000;
// when the project reached its current (end) state; old migrated rows without history fall back to the date columns
const END_SQL = (w = 'wr') => `COALESCE((SELECT MAX(sh.occurred_at) FROM status_history sh WHERE sh.entity_type = 'work_request'
  AND sh.entity_id = ${w}.id AND sh.to_status = ${w}.status), ${w}.completed_at, ${w}.cancelled_at, ${w}.updated_at)`;

const toDate = (v) => (v instanceof Date ? v : v ? new Date(String(v).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(v)) ? '' : 'Z')) : null);

async function rules(tenantId) {
  const days = Math.max(1, Number(await settings.get(tenantId, 'files.expire_days', 60)) || 60);
  const warn = Math.max(0, Math.min(days - 1, Number(await settings.get(tenantId, 'files.expire_warn_days', 7)) || 0));
  const mode = String(await settings.get(tenantId, 'files.expire_mode', 'dry_run')) === 'on' ? 'on' : 'dry_run';
  return { days, warn, mode };
}

async function endedAt(wr, t) {
  if (!wr || !ENDED.includes(wr.status)) return null;
  const r = await one(`SELECT ${END_SQL('wr')} AS ended_at FROM work_requests wr WHERE wr.id = ?`, [wr.id], t);
  return r ? toDate(r.ended_at) : null;
}

// for GET /work-requests/:id: null while the project is open
async function forProject(wr, t) {
  const end = await endedAt(wr, t);
  if (!end) return null;
  const r = await rules(wr.tenant_id);
  const c = await one(`SELECT SUM(expired_at IS NULL) AS live, SUM(expired_at IS NOT NULL) AS expired, MAX(expired_at) AS last_expired
                         FROM attachments WHERE work_request_id = ? AND deleted_at IS NULL AND upload_status = 'UPLOADED'`, [wr.id], t);
  const expiresAt = new Date(end.getTime() + r.days * DAY);
  return { ended_at: end, expires_at: expiresAt, days: r.days, warn_days: r.warn, days_left: Math.max(0, Math.ceil((expiresAt.getTime() - Date.now()) / DAY)),
    files_live: Number(c.live || 0), files_expired: Number(c.expired || 0), last_expired_at: c.last_expired || null, active: r.mode === 'on' };
}

// for the file lists: adds expires_at (null while the project is open) + expired
async function decorate(wr, rows, t) {
  const end = await endedAt(wr, t);
  const r = end ? await rules(wr.tenant_id) : null;
  return rows.map((f) => {
    const up = toDate(f.uploaded_at);
    const from = end && up && up > end ? up : end;
    return { ...f, expired: Boolean(f.expired_at), expires_at: !f.expired_at && from ? new Date(from.getTime() + r.days * DAY) : null };
  });
}

// ------------------------------------------------------------------ job
async function filesDue(tenantId, days, limit, now, wrId) {
  return select(`SELECT a.id, a.public_id, a.tenant_id, a.work_request_id, a.task_id, a.original_name, a.size_bytes, a.storage_key, a.uploaded_at,
                        a.deleted_at, e.ended_at, e.request_no
                   FROM attachments a
                   JOIN (SELECT wr.id, wr.request_no, ${END_SQL('wr')} AS ended_at FROM work_requests wr
                          WHERE wr.tenant_id = ? AND wr.status IN ${ENDED_SQL}${wrId ? ' AND wr.id = ?' : ''}) e ON e.id = a.work_request_id
                  WHERE a.expired_at IS NULL AND a.upload_status = 'UPLOADED' AND a.storage_driver = 'local'
                    AND GREATEST(e.ended_at, a.uploaded_at) + INTERVAL ? DAY <= ?
                  ORDER BY a.id LIMIT ?`, [tenantId, ...(wrId ? [wrId] : []), days, now, limit]);
}

async function projectsToWarn(tenantId, days, warn, now, wrId) {
  return select(`SELECT e.* FROM (SELECT wr.id, wr.tenant_id, wr.request_no, wr.title, wr.status, wr.requester_user_id, wr.handling_division_id,
                                         wr.requester_division_id, wr.files_warned_at, ${END_SQL('wr')} AS ended_at
                                    FROM work_requests wr WHERE wr.tenant_id = ? AND wr.status IN ${ENDED_SQL} AND wr.deleted_at IS NULL${wrId ? ' AND wr.id = ?' : ''}) e
                  WHERE (e.files_warned_at IS NULL OR e.files_warned_at < e.ended_at)
                    AND e.ended_at + INTERVAL ? DAY <= ? AND e.ended_at + INTERVAL ? DAY > ?
                    AND EXISTS (SELECT 1 FROM attachments a WHERE a.work_request_id = e.id AND a.expired_at IS NULL AND a.deleted_at IS NULL
                                   AND a.upload_status = 'UPLOADED' AND a.uploaded_at < e.ended_at + INTERVAL ? DAY)
                  ORDER BY e.id LIMIT 500`, [tenantId, ...(wrId ? [wrId] : []), days - warn, now, days, now, warn]);
}

const ymd = (d) => toDate(d).toISOString().slice(0, 10);
const nice = (d) => toDate(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });

async function warnProject(p, r) {
  await tx(async (t) => {
    const wr = await one('SELECT * FROM work_requests WHERE id = ? FOR UPDATE', [p.id], t);
    if (!wr || (wr.files_warned_at && toDate(wr.files_warned_at) >= toDate(p.ended_at))) return;
    const expires = new Date(toDate(p.ended_at).getTime() + r.days * DAY);
    const users = new Set([...(await notify.recipients('pmt', { workRequest: wr }, t)), ...(await notify.recipients('manager', { workRequest: wr }, t))]);
    await notify.toUsers(t, { tenantId: wr.tenant_id, actorId: null, userIds: [...users], eventCode: 'WORK_REQUEST.FILES_EXPIRING', entityType: 'work_request',
      entityId: wr.id, version: `fx${ymd(p.ended_at)}`, workRequest: wr, title: `Files expire on ${nice(expires)}: ${wr.request_no} ${wr.title}`.slice(0, 250),
      body: `The files of this project will be deleted on ${nice(expires)} (${r.days} days after the project ended). Download what you need before then. Links are not deleted.`,
      linkPath: `/work-requests/${wr.id}#files` });
    await exec('UPDATE work_requests SET files_warned_at = UTC_TIMESTAMP(3), updated_at = updated_at WHERE id = ?', [wr.id], t);
    await audit.logEvent('WORK_REQUEST.FILES_EXPIRING', { tenantId: wr.tenant_id, actorType: 'scheduler', entityType: 'work_request', entityId: wr.id,
      entityLabel: wr.request_no, workRequestId: wr.id, divisionId: wr.handling_division_id,
      metadata: { ended_at: p.ended_at, expires_at: expires, notified: users.size } }, t);
  });
  return 1;
}

async function expireFile(f, r) {
  const root = path.resolve(env.uploadDir);
  const file = path.resolve(root, f.storage_key);
  if (!file.startsWith(root + path.sep)) throw new Error(`attachment ${f.id}: storage key outside the upload folder`);
  let missing = false;
  await fsp.unlink(file).catch((e) => { if (e.code === 'ENOENT') missing = true; else throw e; });
  await tx(async (t) => {
    const res = await exec('UPDATE attachments SET expired_at = UTC_TIMESTAMP(3) WHERE id = ? AND expired_at IS NULL', [f.id], t);
    if (!res.affectedRows) return;
    await audit.logEvent('ATTACHMENT.EXPIRED', { tenantId: f.tenant_id, actorType: 'scheduler', entityType: 'attachment', entityId: f.id,
      entityPublicId: f.public_id, entityLabel: f.original_name, workRequestId: f.work_request_id, taskId: f.task_id,
      before: { name: f.original_name, size: f.size_bytes }, metadata: { project_ended_at: f.ended_at, days: r.days, already_missing: missing, soft_deleted: Boolean(f.deleted_at) } }, t);
  });
}

// scheduled job file_expiry (daily). `mode` overrides the setting (script: --dry-run / --apply);
// `workRequestId` limits it to one project (script --project, tests); `now` = the job's slot time.
async function run({ job = {}, now = new Date(), mode: force, workRequestId } = {}) {
  const tenants = job.tenant_id ? [{ id: job.tenant_id }] : await select("SELECT id FROM tenants WHERE status IN ('active','trial') AND deleted_at IS NULL ORDER BY id");
  let processed = 0; let failed = 0; const errors = []; const out = [];
  for (const tn of tenants) {
    const r = await rules(tn.id);
    const mode = force || r.mode;
    const due = await filesDue(tn.id, r.days, 2000, now, workRequestId);
    const warn = r.warn ? await projectsToWarn(tn.id, r.days, r.warn, now, workRequestId) : [];
    const sum = { tenant_id: tn.id, mode, days: r.days, warn_days: r.warn, files_due: due.length, bytes_due: due.reduce((s, f) => s + Number(f.size_bytes || 0), 0),
      projects_to_warn: warn.length, files: due.slice(0, 50).map((f) => ({ id: f.id, project: f.request_no, name: f.original_name, size: f.size_bytes })),
      warn: warn.slice(0, 50).map((p) => p.request_no), expired: 0, warned: 0 };
    if (mode === 'on') {
      for (const p of warn) {
        try { sum.warned += await warnProject(p, r); processed++; } catch (e) {
          failed++; errors.push({ project: p.request_no, error: e.message.slice(0, 200) }); await audit.logError(e, { level: 'warn', source: 'scheduler' });
        }
      }
      for (const f of due) {
        try { await expireFile(f, r); sum.expired++; processed++; } catch (e) {
          failed++; errors.push({ attachment_id: f.id, error: e.message.slice(0, 200) }); await audit.logError(e, { level: 'warn', source: 'scheduler' });
        }
      }
    }
    out.push(sum);
  }
  return { processed, failed, summary: { tenants: out, errors: errors.slice(0, 20) } };
}

// ---------------------------------------------------------- request file
// anyone who can see the expired file asks the managers of the project / task for it again
async function requestFile(user, publicId, b = {}) {
  const files = require('./attachment.service');
  return tx(async (t) => {
    const { att, a } = await files.load(user, publicId, 'attachment.view', t);
    if (!att.expired_at) throw E.unprocessable('This file has not expired. You can download it.', 'FILE_NOT_EXPIRED');
    const note = b.note ? String(b.note).trim().slice(0, 500) : '';
    const managers = await notify.recipients('manager', { workRequest: a.wr, task: a.task }, t);
    const who = a.task ? a.task.task_no : a.wr.request_no;
    const sent = await notify.toUsers(t, { tenantId: att.tenant_id, actorId: user.id, userIds: managers, eventCode: 'ATTACHMENT.FILE_REQUESTED',
      entityType: 'attachment', entityId: att.id, version: `${new Date().toISOString().slice(0, 10)}u${user.id}`, workRequest: a.wr, task: a.task,
      title: `Expired file asked for: ${att.original_name} (${who})`.slice(0, 250),
      body: `${user.name || 'A user'} needs this expired file again${note ? `: "${note}"` : ''}. Upload it again in Files on the ${a.task ? 'task' : 'project'}.`,
      linkPath: a.task ? `/tasks/${a.task.id}#files` : `/work-requests/${a.wr.id}#files` });
    await audit.logEvent('ATTACHMENT.FILE_REQUESTED', { roleCode: a.grant.role_code, entityType: 'attachment', entityId: att.id, entityPublicId: att.public_id,
      entityLabel: att.original_name, workRequestId: att.work_request_id, taskId: att.task_id, divisionId: a.wr.handling_division_id,
      metadata: { expired_at: att.expired_at, managers: managers.length, note: Boolean(note) } }, t);
    return { requested: true, managers: sent.length };
  });
}

module.exports = { run, rules, forProject, decorate, requestFile, endedAt, ENDED };
