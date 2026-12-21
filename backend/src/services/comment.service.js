'use strict';
/*
 * Comments on a work request or a task (docs/COLLABORATION.md).
 * - visibility: all_parties (PMT sees it) or internal (creative side only);
 * - edits keep the old text in comment_versions (DB trigger enforces it);
 * - nothing is deleted: a moderator hides a comment (reason required);
 * - new comments notify the other parties (in-app + outbox for mail).
 * Events: COMMENT.CREATED / EDITED / HIDDEN.
 */
const crypto = require('crypto');
const { one, select, exec, insert, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const { checker } = require('../utils/validate');
const rbac = require('./rbac.service');
const wrs = require('./workRequest.service');
const audit = require('./audit.service');
const notify = require('./notify.service');
const accessOf = require('./collabAccess.service');

const MAX_BODY = 5000;

async function canModerate(user, wr) {
  try { await rbac.authorize(user, 'comment.moderate', wrs.scopeOf(wr)); return true; } catch (_) { return false; }
}

// item 96: a change's thread. Returns the change (or null) and points the target at its task.
async function changeOf(user, target, t) {
  if (!target || !target.changeRequestId) return null;
  const cr = await require('./change.service').find(user, target.changeRequestId, t);
  target.taskId = cr.task_id;
  return cr;
}

function shape(c, { moderator }) {
  const hidden = Boolean(c.hidden_at);
  return {
    id: c.id, publicId: c.public_id, workRequestId: c.work_request_id, taskId: c.task_id, changeRequestId: c.change_request_id || null, parentCommentId: c.parent_comment_id,
    author: { id: c.author_user_id, name: c.author_name, role: c.author_role_code }, visibility: c.visibility,
    body: hidden && !moderator ? null : c.body, hidden, hiddenReason: hidden ? c.hidden_reason : null,
    editCount: c.edit_count, editedAt: c.edited_at, createdAt: c.created_at,
  };
}

async function list(user, target, q = {}) {
  target = { ...target };
  const cr = await changeOf(user, target);
  const a = await accessOf.resolve(user, 'comment.view', target);
  const where = ['c.work_request_id = ?']; const p = [a.wr.id];
  if (a.task) { where.push('c.task_id = ?'); p.push(a.task.id); }
  // item 96: one thread per change; the task's own thread = round 1 (comments written in a change round go to that change)
  if (cr) { where.push('(c.change_request_id = ? OR (c.change_request_id IS NULL AND c.revision_id = ?))'); p.push(cr.id, cr.revision_id); }
  else if (a.task) {
    where.push('c.change_request_id IS NULL AND (c.revision_id IS NULL OR c.revision_id NOT IN (SELECT x.revision_id FROM change_requests x WHERE x.task_id = ? AND x.deleted_at IS NULL))');
    p.push(a.task.id);
  }
  else if (q.taskId) { where.push('c.task_id = ?'); p.push(Number(q.taskId)); }
  else if (q.scope === 'request') where.push('c.task_id IS NULL');
  if (!a.creative) where.push("c.visibility = 'all_parties'");
  const rows = await select(`SELECT c.*, u.name AS author_name FROM comments c JOIN users u ON u.id = c.author_user_id
                              WHERE ${where.join(' AND ')} ORDER BY c.id LIMIT 500`, p);
  // item 100: new for me = written by someone else after my read marker of this thread; peek=1 = do not mark read (closed box)
  const thread = a.task ? a.task.id : q.taskId ? Number(q.taskId) : q.scope === 'request' ? null : 0;
  const seen = thread !== null ? await require('./commentFeed.service').threadSeen(user, a.wr.id, thread) : Infinity;
  const unread = rows.filter((c) => Number(c.author_user_id) !== Number(user.id) && Number(c.id) > seen).length;
  const moderator = await canModerate(user, a.wr);
  const hide = !a.creative && (await require('./rbac.service').hidesArtists(user)); // PMT: artists show as "Creative team"
  if (hide) for (const c of rows) if (c.author_role_code === 'ARTIST') { c.author_user_id = null; c.author_name = 'Creative team'; }
  // item 58: reading the thread clears its unread comments (whole project thread, or one task)
  if (thread !== null && rows.length && !q.peek) await require('./commentFeed.service').markThread(user, a.wr.id, thread, Math.max(...rows.map((c) => Number(c.id))));
  // B-38: files sent with a comment (same audience as the comment)
  const att = rows.length ? await select(`SELECT public_id, comment_id, original_name, mime_type, size_bytes, shared_with_pmt, uploader_side FROM attachments
      WHERE comment_id IN (${rows.map(() => '?').join(',')}) AND deleted_at IS NULL AND upload_status = 'UPLOADED' AND expired_at IS NULL ORDER BY id`, rows.map((c) => c.id)) : [];
  const filesOf = (c) => (c.hidden_at && !moderator ? [] : att.filter((f) => Number(f.comment_id) === Number(c.id) && (a.creative || Number(f.shared_with_pmt) || f.uploader_side === 'pmt'))
    .map((f) => ({ public_id: f.public_id, original_name: f.original_name, mime_type: f.mime_type, size_bytes: f.size_bytes, downloadPath: `/attachments/${f.public_id}/download` })));
  return { items: rows.map((c) => ({ ...shape(c, { moderator }), files: filesOf(c) })), unread, canPostInternal: a.creative, internalOnly: a.side === 'artist', canModerate: moderator };
}

async function create(user, target, b = {}) {
  const v = checker('comment');
  v.str(b.body, 'body', { required: true, max: MAX_BODY }).oneOf(b.visibility, 'visibility', ['all_parties', 'internal']);
  if (b.parentCommentId !== undefined) v.int(b.parentCommentId, 'parentCommentId');
  v.done();
  return tx(async (t) => {
    target = { ...target };
    const cr = await changeOf(user, target, t); // item 96: written on a change page
    const a = await accessOf.resolve(user, 'comment.create', target, { t });
    // flow rule (user 2026-12-08): PMT -> manager -> artist -> manager -> PMT. An artist never talks to the PMT
    // directly: an artist's comment is always internal (manager + creative team); the manager passes it on.
    const artistOnly = a.side === 'artist';
    const visibility = artistOnly ? 'internal' : (b.visibility || 'all_parties');
    if (visibility === 'internal' && !a.creative) {
      throw E.forbidden('Only the creative team can post internal comments', { code: 'SECURITY.PERMISSION_DENIED',
        permissionCode: 'comment.view_internal', resourceType: 'work_request', resourceId: a.wr.id });
    }
    let parent = null;
    if (b.parentCommentId) {
      parent = await one('SELECT id, work_request_id, task_id, visibility FROM comments WHERE id = ? AND tenant_id = ?', [b.parentCommentId, user.tenantId], t);
      if (!parent || parent.work_request_id !== a.wr.id) throw E.badRequest('Invalid comment', ['parentCommentId: not a comment of this request']);
      if (parent.visibility === 'internal' && !a.creative) throw E.notFound('Comment');
    }
    const row = {
      tenant_id: user.tenantId, public_id: crypto.randomUUID(), work_request_id: a.wr.id, task_id: a.task ? a.task.id : (parent ? parent.task_id : null),
      parent_comment_id: parent ? parent.id : null, author_user_id: user.id,
      author_role_code: a.grant.role_code, visibility: parent && parent.visibility === 'internal' ? 'internal' : visibility, body: String(b.body).trim(),
    };
    if (cr) { row.change_request_id = cr.id; row.revision_id = cr.revision_id; } // the change's own thread
    else if (a.task) { // the task's own thread = round 1 (item 96)
      const rev = await one('SELECT id FROM task_revisions WHERE task_id = ? ORDER BY revision_no LIMIT 1', [a.task.id], t);
      row.revision_id = rev ? rev.id : null;
    }
    const id = await insert('comments', row, t);
    await audit.logEvent('COMMENT.CREATED', { roleCode: a.grant.role_code, scopeType: a.grant.scope_type, scopeId: a.grant.scope_id,
      entityType: 'comment', entityId: id, entityPublicId: row.public_id, workRequestId: a.wr.id, taskId: row.task_id,
      divisionId: a.wr.handling_division_id, metadata: { visibility: row.visibility, length: row.body.length, reply_to: row.parent_comment_id } }, t);

    // tell the other parties; internal comments never reach PMT
    let ids = a.wr.status === 'DRAFT' ? [] : await notify.recipients('all_parties', { workRequest: a.wr, task: a.task }, t); // item 144: not sent yet = nobody is told
    if (row.visibility === 'internal') { // never to the PMT side: the requester and their leave backups
      const pmtSide = new Set(await notify.recipients('pmt', { workRequest: a.wr, task: a.task }, t));
      ids = ids.filter((u) => !pmtSide.has(u));
    }
    const where = a.task ? `${a.task.task_no}` : `${a.wr.request_no}`;
    await notify.toUsers(t, { tenantId: user.tenantId, actorId: user.id, userIds: ids, eventCode: 'COMMENT.CREATED', entityType: 'comment',
      entityId: id, version: 1, workRequest: a.wr, task: a.task, title: `${user.name || 'Someone'} commented on ${where}`,
      changeRequestId: cr ? cr.id : null,
      linkPath: cr ? `/changes/${cr.id}#comment-${id}` : a.task ? `/tasks/${a.task.id}#comment-${id}` : `/work-requests/${a.wr.id}#comment-${id}` });
    return { id, publicId: row.public_id, visibility: row.visibility, taskId: row.task_id };
  });
}

async function lockComment(t, user, publicId) {
  const c = await one(`SELECT * FROM comments WHERE ${isNaN(publicId) ? 'public_id' : 'id'} = ? AND tenant_id = ? FOR UPDATE`, [publicId, user.tenantId], t);
  if (!c) throw E.notFound('Comment');
  return c;
}

async function edit(user, publicId, b = {}) {
  checker('comment').str(b.body, 'body', { required: true, max: MAX_BODY }).done();
  return tx(async (t) => {
    const c = await lockComment(t, user, publicId);
    const a = await accessOf.resolve(user, 'comment.create', { workRequestId: c.work_request_id, taskId: c.task_id }, { t });
    if (c.visibility === 'internal' && !a.creative) throw E.notFound('Comment');
    if (Number(c.author_user_id) !== Number(user.id)) {
      throw E.forbidden('Only the author can edit a comment', { code: 'SECURITY.PERMISSION_DENIED', resourceType: 'comment', resourceId: c.id });
    }
    if (c.hidden_at) throw E.unprocessable('A hidden comment cannot be edited', 'COMMENT_HIDDEN');
    const body = String(b.body).trim();
    if (body === c.body) return { id: c.id, editCount: c.edit_count };
    const versionNo = c.edit_count + 1;
    await insert('comment_versions', { comment_id: c.id, version_no: versionNo, body: c.body, edited_by: user.id }, t);
    await exec('UPDATE comments SET body = ?, edit_count = ?, edited_at = UTC_TIMESTAMP(3) WHERE id = ?', [body, versionNo, c.id], t);
    await audit.logEvent('COMMENT.EDITED', { roleCode: a.grant.role_code, entityType: 'comment', entityId: c.id, entityPublicId: c.public_id,
      workRequestId: c.work_request_id, taskId: c.task_id, divisionId: a.wr.handling_division_id, changedFields: ['body'],
      before: { body: c.body }, after: { body }, metadata: { version_no: versionNo } }, t);
    return { id: c.id, editCount: versionNo };
  });
}

async function hide(user, publicId, b = {}) {
  checker('request').str(b.reason, 'reason', { required: true, max: 255 }).done();
  return tx(async (t) => {
    const c = await lockComment(t, user, publicId);
    const a = await accessOf.resolve(user, 'comment.moderate', { workRequestId: c.work_request_id, taskId: c.task_id }, { t, resourceType: 'comment' });
    if (c.hidden_at) throw E.conflict('Comment is already hidden', 'NO_CHANGE');
    await exec('UPDATE comments SET hidden_at = UTC_TIMESTAMP(3), hidden_by = ?, hidden_reason = ? WHERE id = ?', [user.id, String(b.reason).trim(), c.id], t);
    await audit.logEvent('COMMENT.HIDDEN', { roleCode: a.grant.role_code, scopeType: a.grant.scope_type, scopeId: a.grant.scope_id,
      entityType: 'comment', entityId: c.id, entityPublicId: c.public_id, workRequestId: c.work_request_id, taskId: c.task_id,
      divisionId: a.wr.handling_division_id, reason: String(b.reason).trim(), metadata: { author_user_id: c.author_user_id } }, t);
    return { id: c.id, hidden: true };
  });
}

async function history(user, publicId) {
  const c = await one(`SELECT * FROM comments WHERE ${isNaN(publicId) ? 'public_id' : 'id'} = ? AND tenant_id = ?`, [publicId, user.tenantId]);
  if (!c) throw E.notFound('Comment');
  const a = await accessOf.resolve(user, 'comment.view', { workRequestId: c.work_request_id, taskId: c.task_id });
  if (c.visibility === 'internal' && !a.creative) throw E.notFound('Comment');
  if (c.hidden_at && !(await canModerate(user, a.wr))) throw E.notFound('Comment');
  return { current: c.body, versions: await select('SELECT version_no, body, edited_by, edited_at FROM comment_versions WHERE comment_id = ? ORDER BY version_no', [c.id]) };
}

module.exports = { list, create, edit, hide, history };
