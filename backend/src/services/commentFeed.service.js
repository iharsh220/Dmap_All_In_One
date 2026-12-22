'use strict';
/*
 * Comments across projects (item 56, user 2026-12-10: "kis project par comments aaye pata nahi chal raha").
 *   GET /me/comments?view=all|to_me|mine&limit&offset  -> newest comments I may read, with their project / task
 *   used by the universal search too (comments group, search in the text)
 * Same rules as the comment thread of a project / task (collabAccess + comment.service):
 *   - comment.view must cover the project (request comments) or the task (task comments; artists: only their tasks);
 *   - internal comments only for the creative side (comment.view_internal on the project);
 *   - hidden comments are left out; a PMT sees artists as "Creative team".
 * Unread (item 58): comments of the "to_me" view newer than the user's read markers (table comment_reads:
 *   0/0 = everything up to an id, set on first use and by "mark all read"; wr/0 = project thread; wr/task = task thread).
 * views: all = everything I can read; to_me = written by others on projects I raised, tasks given to me or
 *        threads I took part in; mine = written by me.
 */
const { select, one, exec } = require('../utils/db');
const rbac = require('./rbac.service');
const audit = require('./audit.service');

const like = (s) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// WHERE part (aliases c = comments, wr = work_requests, t = tasks LEFT JOIN) for "comments this user may read"
async function readable(user) {
  const reqF = await rbac.scopeFilter(user, 'comment.view', 'wr', { wrDelegated: 'wr' });
  const taskF = await rbac.scopeFilter(user, 'comment.view', 'wr', { artistTaskAlias: 't', taskAlias: 't' });
  const cr = await rbac.scopeFilter(user, 'comment.view_internal', 'wr', { wrDelegated: 'wr' });
  const parts = [`((c.task_id IS NULL AND ${reqF.sql}) OR (c.task_id IS NOT NULL AND ${taskF.sql}))`,
    `(c.visibility = 'all_parties' OR ${cr.sql})`, 'c.hidden_at IS NULL', 'wr.deleted_at IS NULL', '(t.id IS NULL OR t.deleted_at IS NULL)'];
  const params = [...reqF.params, ...taskF.params, ...cr.params];
  // artists (division grant): request-level comments only of projects where they have / had a task
  const g = await rbac.grants(user, 'comment.view');
  if (g.length && g.every((x) => x.role_code === 'ARTIST' && !['tenant', 'platform'].includes(x.scope_type))) {
    parts.push(`(c.task_id IS NOT NULL OR EXISTS (SELECT 1 FROM task_assignments ta JOIN tasks tk ON tk.id = ta.task_id
                                                   WHERE ta.assignee_user_id = ? AND tk.work_request_id = c.work_request_id))`);
    params.push(user.id);
  }
  if (await rbac.hidesArtists(user)) parts.push('(t.id IS NULL OR t.is_internal = 0)'); // item 151: no comments of internal work for the requester
  return { sql: parts.join(' AND '), params, none: reqF.sql === '1 = 0' && taskF.sql === '1 = 0' };
}

const TO_ME = `c.author_user_id <> ? AND (wr.requester_user_id = ?
  OR c.task_id IN (SELECT ta.task_id FROM task_assignments ta WHERE ta.assignee_user_id = ? AND ta.status IN ('PENDING','ACCEPTED','COMPLETED'))
  OR EXISTS (SELECT 1 FROM comments mc WHERE mc.author_user_id = ? AND mc.work_request_id = c.work_request_id AND (mc.task_id <=> c.task_id)))`;

const toMeParams = (user) => [user.id, user.id, user.id, user.id];
// newer than every read marker of this user (all / this project / this task)
const UNREAD = `c.id > ? AND c.id > COALESCE((SELECT MAX(cr.last_read_comment_id) FROM comment_reads cr WHERE cr.user_id = ?
                 AND cr.work_request_id = c.work_request_id AND cr.task_id IN (0, COALESCE(c.task_id, 0))), 0)`;

// "everything up to here is read": made on first use at the newest comment, so old (legacy) comments never count
async function floorOf(user) {
  if (user._cmFloor !== undefined) return user._cmFloor;
  const row = await one('SELECT last_read_comment_id AS n FROM comment_reads WHERE user_id = ? AND work_request_id = 0 AND task_id = 0', [user.id]);
  if (row) { user._cmFloor = Number(row.n); return user._cmFloor; }
  const [{ n }] = await select('SELECT COALESCE(MAX(id), 0) AS n FROM comments WHERE tenant_id = ?', [user.tenantId]);
  await exec(`INSERT IGNORE INTO comment_reads (tenant_id, user_id, work_request_id, task_id, last_read_comment_id) VALUES (?, ?, 0, 0, ?)`,
    [user.tenantId, user.id, n]);
  user._cmFloor = Number(n);
  return user._cmFloor;
}

// badge number (menu + Comments tab), polled with the summary
async function unreadCount(user) {
  const r = await readable(user);
  if (r.none) return 0;
  const floor = await floorOf(user);
  const [{ n }] = await select(`SELECT COUNT(*) AS n FROM (SELECT c.id FROM comments c JOIN work_requests wr ON wr.id = c.work_request_id
                                  LEFT JOIN tasks t ON t.id = c.task_id
                                 WHERE c.tenant_id = ? AND c.id > ? AND ${r.sql} AND ${TO_ME} AND ${UNREAD} LIMIT 1000) x`,
  [user.tenantId, floor, ...r.params, ...toMeParams(user), floor, user.id]);
  return Number(n);
}

// a project / task thread was read up to maxId (called when its comments are listed)
// item 100: the read marker of one thread (project = 0, or a task), so a closed Comments box can say "2 new"
async function threadSeen(user, workRequestId, taskId) {
  // read the "everything up to here" floor without creating it (it is made on the first badge count, item 58);
  // no floor yet = nothing is unread for this person
  const fr = await one('SELECT last_read_comment_id AS n FROM comment_reads WHERE user_id = ? AND work_request_id = 0 AND task_id = 0', [user.id]);
  if (!fr) return Infinity;
  const floor = Number(fr.n);
  const r = await one('SELECT MAX(last_read_comment_id) AS n FROM comment_reads WHERE user_id = ? AND work_request_id = ? AND task_id IN (0, ?)',
    [user.id, Number(workRequestId), Number(taskId || 0)]);
  return Math.max(floor, Number((r && r.n) || 0));
}

async function markThread(user, workRequestId, taskId, maxId) {
  if (!maxId) return;
  const key = [user.id, Number(workRequestId), Number(taskId || 0)];
  const old = await one('SELECT last_read_comment_id AS n FROM comment_reads WHERE user_id = ? AND work_request_id = ? AND task_id = ?', key);
  if (old && Number(old.n) >= Number(maxId)) return;
  await exec(`INSERT INTO comment_reads (tenant_id, user_id, work_request_id, task_id, last_read_comment_id) VALUES (?, ?, ?, ?, ?)
              ON DUPLICATE KEY UPDATE last_read_comment_id = GREATEST(last_read_comment_id, VALUES(last_read_comment_id))`, [user.tenantId, ...key, maxId]);
  await audit.logSafe('COMMENT.READ', { entityType: taskId ? 'task' : 'work_request', entityId: taskId || workRequestId, workRequestId,
    taskId: taskId || null, metadata: { upTo: Number(maxId), from: old ? Number(old.n) : 0 } });
}

// "mark all as read" (opening the Comments tab)
async function markAll(user) {
  const before = await floorOf(user);
  const [{ n }] = await select('SELECT COALESCE(MAX(id), 0) AS n FROM comments WHERE tenant_id = ?', [user.tenantId]);
  if (Number(n) > before) {
    await exec('UPDATE comment_reads SET last_read_comment_id = ? WHERE user_id = ? AND work_request_id = 0 AND task_id = 0', [n, user.id]);
    user._cmFloor = Number(n);
    await audit.logSafe('COMMENT.READ', { entityType: 'comment', metadata: { all: true, upTo: Number(n), from: before } });
  }
  return { unread: await unreadCount(user) };
}

async function rows(user, extraSql, extraParams, limit, offset = 0) {
  const r = await readable(user);
  if (r.none) return [];
  const floor = await floorOf(user);
  const flag = `(${TO_ME} AND ${UNREAD})`;
  const flagParams = [...toMeParams(user), floor, user.id];
  const list = await select(`SELECT c.id, c.public_id, c.body, c.visibility, c.created_at, c.edit_count, c.author_user_id, c.author_role_code,
                                    u.name AS author_name, c.work_request_id AS request_id, wr.request_no, wr.title AS request_title,
                                    c.task_id, t.task_no, t.title AS task_title, ${flag} AS is_unread
                               FROM comments c JOIN work_requests wr ON wr.id = c.work_request_id
                               JOIN users u ON u.id = c.author_user_id
                               LEFT JOIN tasks t ON t.id = c.task_id
                              WHERE c.tenant_id = ? AND ${r.sql}${extraSql ? ` AND ${extraSql}` : ''}
                              ORDER BY c.id DESC LIMIT ? OFFSET ?`, [...flagParams, user.tenantId, ...r.params, ...extraParams, limit + 1, offset]);
  const hide = await rbac.hidesArtists(user);
  return list.map((c) => {
    const artist = hide && c.author_role_code === 'ARTIST' && Number(c.author_user_id) !== Number(user.id);
    return { id: Number(c.id), body: String(c.body).slice(0, 400), long: String(c.body).length > 400, visibility: c.visibility,
      createdAt: c.created_at, edited: c.edit_count > 0, unread: Boolean(Number(c.is_unread)), mine: Number(c.author_user_id) === Number(user.id),
      author: { id: artist ? null : Number(c.author_user_id), name: artist ? rbac.CREATIVE_TEAM : c.author_name, role: c.author_role_code },
      requestId: Number(c.request_id), requestNo: c.request_no, requestTitle: c.request_title,
      taskId: c.task_id ? Number(c.task_id) : null, taskNo: c.task_no || null, taskTitle: c.task_title || null };
  });
}

// universal search: comment text
async function search(user, term, limit) {
  return (await rows(user, 'c.body LIKE ?', [like(term)], limit)).slice(0, limit);
}

async function feed(user, q = {}) {
  const view = ['all', 'to_me', 'mine'].includes(q.view) ? q.view : 'all';
  const limit = Math.min(Math.max(Number(q.limit) || 30, 1), 100);
  const offset = Math.max(Number(q.offset) || 0, 0);
  const [sql, p] = view === 'mine' ? ['c.author_user_id = ?', [user.id]]
    : view === 'to_me' ? [TO_ME, toMeParams(user)] : ['', []];
  const list = await rows(user, sql, p, limit, offset);
  await audit.logSafe('DATA.REPORT_VIEWED', { resourceType: 'comment', metadata: { report: 'comments_feed', view, offset } });
  return { items: list.slice(0, limit), more: list.length > limit, view, limit, offset, unread: await unreadCount(user) };
}

module.exports = { threadSeen, feed, search, readable, unreadCount, markThread, markAll };
