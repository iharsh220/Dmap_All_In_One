'use strict';
/*
 * Universal search (item 55, user 2026-12-10: "kuch bhi search kare mil jana chahiye").
 * GET /search?q=...&limit=6  (needs search.global)
 * One box finds, in one call:
 *   projects : request no, title, brand, description, request type, division, requester name
 *   tasks    : task no, title, the project's no / title
 *   files    : file name (uploaded files of projects and tasks)
 *   people   : name, email, phone, designation
 *   comments : comment text (item 56; same rules as the comment threads, see commentFeed.service)
 * Every group uses the SAME visibility rules as the lists (rbac.scopeFilter), so a search never shows
 * more than the user could already open:
 *   - files: PMT side sees only files shared with PMT or uploaded by PMT; artists only files of their tasks;
 *   - people: admins (user.view at tenant scope) see everyone; others see people who share a division with them
 *     or who raise / handle projects they can see (so a manager finds the PMT names too);
 *     a PMT never sees artist names (same rule as everywhere: managers stay visible).
 * Logged: DATA.SEARCH_PERFORMED (term length + counts per group, not the term itself).
 */
const { select } = require('../utils/db');
const { E } = require('../utils/errors');
const rbac = require('./rbac.service');
const audit = require('./audit.service');
const commentFeed = require('./commentFeed.service');

const ACTIVE = `g.revoked_at IS NULL AND g.valid_from <= UTC_TIMESTAMP(3) AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))`;
const like = (s) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const n = (v) => Number(v);

async function projects(user, term, limit) {
  const f = await rbac.scopeFilter(user, 'work_request.view', 'wr', { wrDelegated: 'wr' });
  if (f.sql === '1 = 0') return [];
  const draft = require('./workRequest.service').draftSql('wr'); // item 144: not sent yet = only for the requester
  const cols = ['wr.request_no', 'wr.title', 'wr.brand', 'wr.description', 'rt.name', 'hd.name', 'u.name'];
  return select(`SELECT wr.id, wr.request_no, wr.title, wr.brand, wr.status, ws.label AS status_label, hd.name AS division,
                        u.name AS requester_name, rt.name AS request_type, wr.updated_at
                   FROM work_requests wr
                   LEFT JOIN users u ON u.id = wr.requester_user_id
                   LEFT JOIN divisions hd ON hd.id = wr.handling_division_id
                   LEFT JOIN request_types rt ON rt.id = wr.request_type_id
                   LEFT JOIN workflow_states ws ON ws.entity_type = 'work_request' AND ws.code = wr.status
                  WHERE wr.tenant_id = ? AND wr.deleted_at IS NULL AND ${draft} AND ${f.sql}
                    AND (${cols.map((c) => `${c} LIKE ?`).join(' OR ')})
                  ORDER BY (wr.request_no = ?) DESC, (wr.title LIKE ?) DESC, wr.updated_at DESC LIMIT ?`,
  [user.tenantId, user.id, user.id, ...f.params, ...cols.map(() => like(term)), term, like(term), limit]);
}

async function tasks(user, term, limit) {
  const f = await rbac.scopeFilter(user, 'task.view', 'wr', { artistTaskAlias: 't', taskAlias: 't' });
  if (f.sql === '1 = 0') return [];
  const cols = ['t.task_no', 't.title', 'wr.request_no', 'wr.title'];
  return select(`SELECT t.id, t.task_no, t.title, t.status, ws.label AS status_label, t.current_revision_no, ${require('./deadline.service').ROUND_SQL('t')} AS deadline,
                        wr.id AS request_id, wr.request_no, wr.title AS request_title
                   FROM tasks t JOIN work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
                   LEFT JOIN workflow_states ws ON ws.entity_type = 'task' AND ws.code = t.status
                  WHERE t.tenant_id = ? AND t.deleted_at IS NULL AND ${f.sql}${await rbac.hidesArtists(user) ? ' AND t.is_internal = 0' : ''} -- item 151
                    AND (${cols.map((c) => `${c} LIKE ?`).join(' OR ')})
                  ORDER BY (t.task_no = ?) DESC, (t.title LIKE ?) DESC, t.updated_at DESC LIMIT ?`,
  [user.tenantId, ...f.params, ...cols.map(() => like(term)), term, like(term), limit]);
}

async function files(user, term, limit) {
  const f = await rbac.scopeFilter(user, 'attachment.view', 'wr', { wrDelegated: 'wr' });
  if (f.sql === '1 = 0') return [];
  // creative side of this project (holds comment.view_internal on it) sees every file; others only shared / PMT files
  const cr = await rbac.scopeFilter(user, 'comment.view_internal', 'wr', { wrDelegated: 'wr' });
  const where = ['a.tenant_id = ?', 'a.deleted_at IS NULL', "a.upload_status = 'UPLOADED'", f.sql, 'a.original_name LIKE ?',
    `(wr.status <> 'DRAFT' OR wr.requester_user_id = ${Number(user.id)} OR wr.created_by = ${Number(user.id)})`, // item 144
    `(${cr.sql} OR a.shared_with_pmt = 1 OR a.uploader_side = 'pmt')`, "a.purpose <> 'avatar'",
    `(a.purpose <> 'raw_file' OR ${cr.sql})`]; // raw (source) files: creative side only
  const params = [user.tenantId, ...f.params, like(term), ...cr.params, ...cr.params];
  // artists (division grant): only projects / tasks they are or were assigned to (same as collabAccess)
  const g = await rbac.grants(user, 'attachment.view');
  if (g.length && g.every((x) => x.role_code === 'ARTIST' && !['tenant', 'platform'].includes(x.scope_type))) {
    where.push(`EXISTS (SELECT 1 FROM task_assignments ta JOIN tasks tk ON tk.id = ta.task_id
                         WHERE ta.assignee_user_id = ? AND (a.task_id IS NULL AND tk.work_request_id = a.work_request_id OR tk.id = a.task_id))`);
    params.push(user.id);
  }
  return select(`SELECT a.public_id, a.original_name, a.mime_type, a.size_bytes, a.uploaded_at, a.task_id, t.task_no, t.title AS task_title,
                        wr.id AS request_id, wr.request_no, wr.title AS request_title
                   FROM attachments a JOIN work_requests wr ON wr.id = a.work_request_id AND wr.deleted_at IS NULL
                   LEFT JOIN tasks t ON t.id = a.task_id
                  WHERE ${where.join(' AND ')} ORDER BY a.uploaded_at DESC, a.id DESC LIMIT ?`, [...params, limit]);
}

async function people(user, term, limit) {
  const admin = (await rbac.grants(user, 'user.view')).some((x) => ['tenant', 'platform'].includes(x.scope_type));
  const hide = await rbac.hidesArtists(user);
  const cols = ['u.name', 'u.email', 'u.phone', 'ds.name'];
  const where = ['u.tenant_id = ?', 'u.deleted_at IS NULL', "u.status = 'active'", "u.user_type = 'staff'",
    `(${cols.map((c) => `${c} LIKE ?`).join(' OR ')})`];
  const params = [user.tenantId, ...cols.map(() => like(term))];
  if (!admin) {
    const wr = await rbac.scopeFilter(user, 'work_request.view', 'wr', { wrDelegated: 'wr' });
    // shares a division with me, or raises a project I can see, or works on a task of a project I can see
    where.push(`(u.id = ? OR EXISTS (SELECT 1 FROM user_role_scopes g JOIN user_role_scopes mg ON mg.scope_type = 'division' AND mg.scope_id = g.scope_id
                                     AND mg.user_id = ? AND mg.revoked_at IS NULL AND mg.valid_from <= UTC_TIMESTAMP(3)
                                     AND (mg.valid_to IS NULL OR mg.valid_to > UTC_TIMESTAMP(3))
                                   WHERE g.user_id = u.id AND g.scope_type = 'division' AND ${ACTIVE})
       OR EXISTS (SELECT 1 FROM work_requests wr WHERE wr.requester_user_id = u.id AND wr.tenant_id = ? AND wr.deleted_at IS NULL AND ${wr.sql})
       OR EXISTS (SELECT 1 FROM task_assignments ta JOIN tasks tk ON tk.id = ta.task_id JOIN work_requests wr ON wr.id = tk.work_request_id
                   WHERE ta.assignee_user_id = u.id AND wr.tenant_id = ? AND wr.deleted_at IS NULL AND ${wr.sql})
       OR EXISTS (SELECT 1 FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code = 'MANAGER'
                    JOIN work_requests wr ON wr.handling_division_id = g.scope_id AND wr.tenant_id = ? AND wr.deleted_at IS NULL AND ${wr.sql}
                   WHERE g.user_id = u.id AND g.scope_type = 'division' AND ${ACTIVE}))`);
    // (last one: the managers of the divisions that handle my projects, so a PMT finds them)
    params.push(user.id, user.id, user.tenantId, ...wr.params, user.tenantId, ...wr.params, user.tenantId, ...wr.params);
  }
  if (hide) {
    // PMT: no artist names (managers and other PMTs stay visible)
    where.push(`(u.id = ? OR EXISTS (SELECT 1 FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
                                       WHERE g.user_id = u.id AND ${ACTIVE} AND r.code IN ('PMT','MANAGER','CREATIVE_HEAD')))`);
    params.push(user.id);
  }
  const rows = await select(`SELECT u.id, u.name, u.email, ds.name AS designation,
                                    (SELECT GROUP_CONCAT(DISTINCT r.name ORDER BY r.priority SEPARATOR ', ') FROM user_role_scopes g
                                       JOIN roles r ON r.id = g.role_id WHERE g.user_id = u.id AND ${ACTIVE}${hide ? " AND r.code IN ('PMT','MANAGER','CREATIVE_HEAD')" : ''}) AS roles,
                                    (SELECT GROUP_CONCAT(DISTINCT d.name ORDER BY d.name SEPARATOR ', ') FROM user_role_scopes g
                                       JOIN divisions d ON d.id = g.scope_id WHERE g.user_id = u.id AND g.scope_type = 'division' AND ${ACTIVE}) AS divisions
                               FROM users u LEFT JOIN designations ds ON ds.id = u.designation_id
                              WHERE ${where.join(' AND ')} ORDER BY (u.name LIKE ?) DESC, u.name LIMIT ?`, [...params, `${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`, limit]);
  // can the member page be opened? (same rule as /team/members/:id: admin, me, or same side of a shared division)
  const team = require('./team.service');
  const mine = admin ? null : await team.myDivisions(user);
  const out = [];
  for (const r of rows) {
    let open = admin || n(r.id) === n(user.id);
    if (!open) {
      const theirs = await select(`SELECT g.scope_id AS d, r.code FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
                                    WHERE g.user_id = ? AND g.scope_type = 'division' AND ${ACTIVE}`, [r.id]);
      open = mine.some((d) => theirs.some((x) => n(x.d) === d.division_id && (d.side === 'requester' ? x.code === 'PMT' : ['MANAGER', 'CREATIVE_LEAD', 'ARTIST'].includes(x.code))));
    }
    out.push({ ...r, id: n(r.id), me: n(r.id) === n(user.id), canOpen: open });
  }
  return out;
}

async function search(user, q = {}) {
  const term = String(q.q || '').trim().replace(/\s+/g, ' ').slice(0, 100);
  if (term.length < 2) throw E.badRequest('Type at least 2 letters');
  if (!(await rbac.grants(user, 'search.global')).length) {
    throw E.forbidden('You do not have permission: search.global', { code: 'SECURITY.PERMISSION_DENIED', permissionCode: 'search.global' });
  }
  const limit = Math.min(Math.max(Number(q.limit) || 6, 1), 25);
  const only = q.type ? String(q.type) : null;
  const run = (k, fn) => (!only || only === k ? fn(user, term, limit) : Promise.resolve([]));
  const [p, t, f, u, c] = await Promise.all([run('projects', projects), run('tasks', tasks), run('files', files), run('people', people),
    run('comments', commentFeed.search)]);
  const out = {
    q: term,
    projects: p.map((r) => ({ ...r, id: n(r.id) })),
    tasks: t.map((r) => ({ ...r, id: n(r.id), request_id: n(r.request_id) })),
    files: f.map((r) => ({ ...r, request_id: n(r.request_id), task_id: r.task_id ? n(r.task_id) : null, size_bytes: n(r.size_bytes) })),
    people: u,
    comments: c,
    limit,
  };
  out.total = out.projects.length + out.tasks.length + out.files.length + out.people.length + out.comments.length;
  await audit.logSafe('DATA.SEARCH_PERFORMED', { resourceType: 'search', metadata: { length: term.length, type: only,
    counts: { projects: out.projects.length, tasks: out.tasks.length, files: out.files.length, people: out.people.length, comments: out.comments.length } } });
  return out;
}

module.exports = { search };
