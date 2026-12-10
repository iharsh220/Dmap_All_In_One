'use strict';
/*
 * Comments across projects (item 56, user 2026-12-10: "kis project par comments aaye pata nahi chal raha").
 *   GET /me/comments?view=all|to_me|mine&limit&offset  -> newest comments I may read, with their project / task
 *   used by the universal search too (comments group, search in the text)
 * Same rules as the comment thread of a project / task (collabAccess + comment.service):
 *   - comment.view must cover the project (request comments) or the task (task comments; artists: only their tasks);
 *   - internal comments only for the creative side (comment.view_internal on the project);
 *   - hidden comments are left out; a PMT sees artists as "Creative team".
 * views: all = everything I can read; to_me = written by others on projects I raised, tasks given to me or
 *        threads I took part in; mine = written by me.
 */
const { select } = require('../utils/db');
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
  return { sql: parts.join(' AND '), params, none: reqF.sql === '1 = 0' && taskF.sql === '1 = 0' };
}

async function rows(user, extraSql, extraParams, limit, offset = 0) {
  const r = await readable(user);
  if (r.none) return [];
  const list = await select(`SELECT c.id, c.public_id, c.body, c.visibility, c.created_at, c.edit_count, c.author_user_id, c.author_role_code,
                                    u.name AS author_name, c.work_request_id AS request_id, wr.request_no, wr.title AS request_title,
                                    c.task_id, t.task_no, t.title AS task_title
                               FROM comments c JOIN work_requests wr ON wr.id = c.work_request_id
                               JOIN users u ON u.id = c.author_user_id
                               LEFT JOIN tasks t ON t.id = c.task_id
                              WHERE c.tenant_id = ? AND ${r.sql}${extraSql ? ` AND ${extraSql}` : ''}
                              ORDER BY c.id DESC LIMIT ? OFFSET ?`, [user.tenantId, ...r.params, ...extraParams, limit + 1, offset]);
  const hide = await rbac.hidesArtists(user);
  return list.map((c) => {
    const artist = hide && c.author_role_code === 'ARTIST' && Number(c.author_user_id) !== Number(user.id);
    return { id: Number(c.id), body: String(c.body).slice(0, 400), long: String(c.body).length > 400, visibility: c.visibility,
      createdAt: c.created_at, edited: c.edit_count > 0, mine: Number(c.author_user_id) === Number(user.id),
      author: { id: artist ? null : Number(c.author_user_id), name: artist ? rbac.CREATIVE_TEAM : c.author_name, role: c.author_role_code },
      requestId: Number(c.request_id), requestNo: c.request_no, requestTitle: c.request_title,
      taskId: c.task_id ? Number(c.task_id) : null, taskNo: c.task_no || null, taskTitle: c.task_title || null };
  });
}

// universal search: comment text
async function search(user, term, limit) {
  return (await rows(user, 'c.body LIKE ?', [like(term)], limit)).slice(0, limit);
}

const TO_ME = `c.author_user_id <> ? AND (wr.requester_user_id = ?
  OR c.task_id IN (SELECT ta.task_id FROM task_assignments ta WHERE ta.assignee_user_id = ? AND ta.status IN ('PENDING','ACCEPTED','COMPLETED'))
  OR EXISTS (SELECT 1 FROM comments mc WHERE mc.author_user_id = ? AND mc.work_request_id = c.work_request_id AND (mc.task_id <=> c.task_id)))`;

async function feed(user, q = {}) {
  const view = ['all', 'to_me', 'mine'].includes(q.view) ? q.view : 'all';
  const limit = Math.min(Math.max(Number(q.limit) || 30, 1), 100);
  const offset = Math.max(Number(q.offset) || 0, 0);
  const [sql, p] = view === 'mine' ? ['c.author_user_id = ?', [user.id]]
    : view === 'to_me' ? [TO_ME, [user.id, user.id, user.id, user.id]] : ['', []];
  const list = await rows(user, sql, p, limit, offset);
  await audit.logSafe('DATA.REPORT_VIEWED', { resourceType: 'comment', metadata: { report: 'comments_feed', view, offset } });
  return { items: list.slice(0, limit), more: list.length > limit, view, limit, offset };
}

module.exports = { feed, search, readable };
