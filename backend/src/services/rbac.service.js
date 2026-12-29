'use strict';
/*
 * Scoped permission checks (docs/RBAC.md section 4).
 * A grant covers a record when:
 *   platform / tenant scope  -> any record of the tenant
 *   division scope           -> PMT: record.requester_division_id; other roles: record.handling_division_id
 *   department scope         -> the matching division belongs to that department
 *   project scope            -> record.project_id
 *   requester scope          -> record.requester_user_id (leave backup of that PMT, D-038)
 *   artist + assignment      -> a task the artist is / was assigned to, in any division (item 57)
 *   anyone + assignment      -> item 194: a person of ANY role who is / was assigned to a task (e.g. a manager of a
 *                               sister vertical doing the work) gets the ARTIST rights on that task and its project only
 *   team member's work       -> item 202: a MANAGER / CREATIVE_LEAD / CREATIVE_HEAD (division or department scope) SEES
 *                               (TEAM_VIEW rights only: see + comment) a task that a member of their team is / was assigned to, in any
 *                               division, and that task's project (there they open their team's tasks + their own only)
 * Leave cover (D-038) adds grants that are not in user_role_scopes:
 *   - backup of a PMT on leave: that PMT's PMT rights, only on the requests the PMT raised;
 *   - Creative Lead covering an away manager (item 146): the LEAD_COVER part of the MANAGER rights in that vertical.
 * Item 146 (user 2026-12-21): the Creative Lead's own role does not give the LEAD_BLOCKED rights (decisions of the manager),
 * except in a vertical that has no active manager at all.
 * Denials throw 403 with a SECURITY.PERMISSION_DENIED / SCOPE_VIOLATION
 * event that the error handler records after rollback.
 */
const { select } = require('../utils/db');
const { E } = require('../utils/errors');
const cover = require('./cover.service');

const REQUESTER_SIDE_ROLES = new Set(['PMT']);

// item 202 (user 2026-12-28 "task ke manager ko dikhna chahiye ... sister vertical se bhi kaam aaya to bhi dikhna chahiye"):
// the people who lead a team see the work of their team members wherever it is. Only seeing: no assign / review / approve.
const TEAM_ROLES = new Set(['MANAGER', 'CREATIVE_LEAD', 'CREATIVE_HEAD']);
const TEAM_VIEW = new Set(['task.view', 'work_request.view', 'attachment.view', 'comment.view', 'comment.view_internal', 'comment.create']); // + comment on it
const teamGrant = (g) => TEAM_ROLES.has(g.role_code) && (g.scope_type === 'division' || g.scope_type === 'department');
// SQL: task `taskCol` has / had an assignee who is a creative member of the grant's division (or of its department)
function memberSql(g, taskCol) {
  const div = g.scope_type === 'division' ? 'tmg.scope_id = ?' : 'tmg.scope_id IN (SELECT tmd.id FROM divisions tmd WHERE tmd.department_id = ?)';
  return { sql: `EXISTS (SELECT 1 FROM task_assignments tma JOIN user_role_scopes tmg ON tmg.user_id = tma.assignee_user_id AND tmg.scope_type = 'division'
                   AND tmg.revoked_at IS NULL AND tmg.valid_from <= UTC_TIMESTAMP(3) AND (tmg.valid_to IS NULL OR tmg.valid_to > UTC_TIMESTAMP(3))
                  JOIN roles tmr ON tmr.id = tmg.role_id AND tmr.code IN ('ARTIST','CREATIVE_LEAD','MANAGER','CREATIVE_HEAD')
                 WHERE tma.task_id = ${taskCol} AND ${div})`, params: [g.scope_id] };
}
const isManager = (g) => g.role_code === 'MANAGER' && g.scope_type === 'division' && !g.cover;
function visibleTaskSql(g, alias, userId) {
  const m = memberSql(g, alias + '.id');
  if (!userId || !isManager(g)) return m;
  return { sql: `((${alias}.task_no LIKE 'TSK-LEG-%' AND ${alias}.responsible_manager_id = ?) OR ${m.sql})`, params: [userId, ...m.params] };
}
const projectMemberSql = (g, wrCol, userId) => {
  const m = visibleTaskSql(g, 'tmt', userId);
  return { sql: `EXISTS (SELECT 1 FROM tasks tmt WHERE tmt.work_request_id = ${wrCol} AND tmt.deleted_at IS NULL AND ${m.sql})`, params: m.params };
};
// the grant through which the person sees this task / project as their team's work (null = not their team's)
async function teamWork(user, permissionCode, rec, list, t) {
  if (!TEAM_VIEW.has(permissionCode) || !rec || !(rec.task_id || rec.work_request_id)) return null;
  for (const g of list.filter(teamGrant)) {
    const m = rec.task_id ? memberSql(g, '?') : projectMemberSql(g, '?', user.id);
    const [row] = await select(`SELECT ${m.sql} AS ok`, [rec.task_id || rec.work_request_id, ...m.params], t);
    if (row && Number(row.ok)) return { ...g, via: 'team_member' };
  }
  return null;
}
// of these tasks, the ones I may open on a project I see only partly: mine (assigned) + my team's (item 202)
async function openTaskIds(user, taskIds, t) {
  if (!taskIds.length) return new Set();
  const own = await select(`SELECT DISTINCT task_id FROM task_assignments WHERE assignee_user_id = ? AND task_id IN (${taskIds.map(() => '?').join(',')})`, [user.id, ...taskIds], t);
  const out = new Set(own.map((r) => Number(r.task_id)));
  for (const g of (await grants(user, 'task.view', t)).filter(teamGrant)) {
    const m = visibleTaskSql(g, 'tk', user.id);
    const rows = await select(`SELECT tk.id FROM tasks tk WHERE tk.id IN (${taskIds.map(() => '?').join(',')}) AND ${m.sql}`, [...taskIds, ...m.params], t);
    for (const r of rows) out.add(Number(r.id));
  }
  return out;
}

async function grants(user, permissionCode, t) {
  user._grants = user._grants || {};
  if (user._grants[permissionCode]) return user._grants[permissionCode];
  const rows = await select(
    `SELECT r.code AS role_code, r.priority, g.scope_type, g.scope_id
       FROM user_role_scopes g
       JOIN roles r            ON r.id = g.role_id AND r.status = 'active'
       JOIN role_permissions rp ON rp.role_id = r.id
       JOIN permissions p      ON p.id = rp.permission_id AND p.code = ?
      WHERE g.user_id = ? AND g.tenant_id = ? AND g.revoked_at IS NULL
        AND g.valid_from <= UTC_TIMESTAMP(3) AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))
      ORDER BY r.priority, g.id`, [permissionCode, user.id, user.tenantId], t);
  const extra = await coverGrants(user, permissionCode, t);
  const own = cover.LEAD_BLOCKED.has(permissionCode) ? rows.filter((g) => g.role_code !== 'CREATIVE_LEAD'
    || (g.scope_type === 'division' && user._cover.full.includes(Number(g.scope_id)))) : rows;
  user._grants[permissionCode] = own.concat(extra);
  return user._grants[permissionCode];
}

// D-038: grants coming from a leave cover (computed once per request)
async function coverGrants(user, permissionCode, t) {
  if (!user._cover) {
    const [absents, lead] = await Promise.all([cover.absentsCoveredBy(user.id, t), cover.leadState(user.id, t)]);
    user._cover = { absents, leadDivs: lead.cover, full: lead.full };
  }
  const out = [];
  const { absents } = user._cover;
  const leadDivs = cover.LEAD_COVER.has(permissionCode) ? user._cover.leadDivs : [];
  if (absents.length) {
    const rows = await select(`SELECT DISTINCT g.user_id, r.priority FROM user_role_scopes g
         JOIN roles r ON r.id = g.role_id AND r.status = 'active' AND r.code = 'PMT'
         JOIN role_permissions rp ON rp.role_id = r.id JOIN permissions p ON p.id = rp.permission_id AND p.code = ?
        WHERE g.user_id IN (${absents.map(() => '?').join(',')}) AND g.revoked_at IS NULL
          AND g.valid_from <= UTC_TIMESTAMP(3) AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))`, [permissionCode, ...absents], t);
    for (const r of rows) out.push({ role_code: 'PMT', priority: r.priority, scope_type: 'requester', scope_id: Number(r.user_id), cover: 'pmt_backup' });
  }
  if (leadDivs.length) {
    const [m] = await select(`SELECT r.priority FROM roles r JOIN role_permissions rp ON rp.role_id = r.id
         JOIN permissions p ON p.id = rp.permission_id AND p.code = ? WHERE r.code = 'MANAGER' AND r.status = 'active' LIMIT 1`, [permissionCode], t);
    if (m) for (const d of leadDivs) out.push({ role_code: 'MANAGER', priority: m.priority, scope_type: 'division', scope_id: d.division_id, cover: 'manager_leave', absent: d.absent });
  }
  return out;
}

// ------------------------------------------------------------------ item 194
// user 2026-12-28 ("project koi bhi manager ka ho, kaam jo karega unko project details and task access dikhna chahiye"):
// whoever works on a task sees that task and its project, whatever their role (a Content manager doing a Graphic task).
// They get the ARTIST rights there only (see, accept, start, submit, comment, files), never the manager decisions.
let artistSet = null; let artistAt = 0;
async function artistPermissions(t) {
  if (!artistSet || Date.now() - artistAt > 300000) {
    const rows = await select(`SELECT p.code FROM roles r JOIN role_permissions rp ON rp.role_id = r.id JOIN permissions p ON p.id = rp.permission_id
                                WHERE r.code = 'ARTIST' AND r.status = 'active'`, [], t);
    artistSet = new Set(rows.map((x) => x.code)); artistAt = Date.now();
  }
  return artistSet;
}
async function assignedAnywhere(user, t) {
  if (user._assigned === undefined) {
    const [row] = await select('SELECT 1 AS ok FROM task_assignments WHERE assignee_user_id = ? LIMIT 1', [user.id], t);
    user._assigned = Boolean(row);
  }
  return user._assigned;
}
// the list of grants plus "ARTIST through an assignment" when the person has no ARTIST grant for this right
async function withAssignment(user, permissionCode, list, t) {
  if (list.some((g) => g.role_code === 'ARTIST' || g.scope_type === 'tenant' || g.scope_type === 'platform')) return list;
  if (!(await artistPermissions(t)).has(permissionCode) || !(await assignedAnywhere(user, t))) return list;
  return list.concat({ role_code: 'ARTIST', priority: 999, scope_type: 'assignment', scope_id: null, via: 'assignment' });
}
// /auth/me: the work buttons (accept / start / submit) for a person of another role who has a task to do
async function assignmentPermissions(user, codes) {
  if (!(await assignedAnywhere(user))) return codes;
  const art = await artistPermissions();
  const add = ['task.accept', 'task.decline', 'task.start', 'task.submit'].filter((c) => art.has(c) && !codes.includes(c));
  return add.length ? codes.concat(add) : codes;
}

async function divisionDepartments(ids, t) {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return {};
  const rows = await select(`SELECT id, department_id FROM divisions WHERE id IN (${list.map(() => '?').join(',')})`, list, t);
  return Object.fromEntries(rows.map((r) => [r.id, r.department_id]));
}

function covers(g, rec, depts) {
  if (g.scope_type === 'platform' || g.scope_type === 'tenant') return true;
  // item 26: a delegated task is handled in another division; its scope record can list several
  // handling divisions (the task's own + the project's, where the project manager may still act)
  const divs = REQUESTER_SIDE_ROLES.has(g.role_code) ? [rec.requester_division_id] : (rec.handling_division_ids || [rec.handling_division_id]);
  if (g.scope_type === 'division') return divs.some((d) => Number(d) === Number(g.scope_id));
  if (g.scope_type === 'department') return divs.some((d) => Number(depts[d]) === Number(g.scope_id));
  if (g.scope_type === 'project') return rec.project_id && Number(rec.project_id) === Number(g.scope_id);
  if (g.scope_type === 'requester') return rec.requester_user_id && Number(rec.requester_user_id) === Number(g.scope_id);
  return false;
}

// Returns the grant used (role + scope, for the audit trail) or throws 403.
// rec = null means "has the permission anywhere" (e.g. list endpoints).
// B-29: the role that allowed this request, so every log row of it can name the role
function remember(user, g) {
  const c = require('../utils/context').get();
  if (c.userId && Number(c.userId) === Number(user.id)) {
    c.roleCode = g.role_code;
    // item 146: every log row of this request says "for <away manager>"
    if (g.cover === 'manager_leave') c.onBehalf = onBehalfOf(g);
  }
}
const onBehalfOf = (g) => ({ type: 'manager_leave', division_id: Number(g.scope_id) || null, user_ids: (g.absent || []).map((a) => a.id),
  name: (g.absent || []).map((a) => a.name).join(', ') || null, label: 'the manager (away)' });

// item 146: the rights the app shows buttons for (/auth/me). Same as the checks: a Creative Lead loses the
// manager decisions unless covering (or the vertical has no manager)
async function effectivePermissions(user, codes) {
  const out = [];
  for (const code of new Set(codes)) {
    if (!cover.LEAD_BLOCKED.has(code)) { out.push(code); continue; }
    if ((await grants(user, code)).length) out.push(code);
  }
  for (const code of cover.LEAD_COVER) if (!out.includes(code) && (await grants(user, code)).length) out.push(code);
  return out;
}

// Imported tasks inherited the project division. The task's real team = the team(s) of the person who has the task now
// (latest artist assignment), until a real delegation replaces that historical information.
// item 205 (user 2026-12-29 "old me aa raha new me proper hai"): as in the new flow, a manager who has the task
// themselves (sister vertical manager given the task, or a manager doing their own task) manages and approves it too.
// A person in several teams: every team counts (the acting manager's own team is picked for the artist list).
async function legacyDivisions(rec, t) {
  if (!rec.legacyTask || !rec.task_id) return [];
  const rows = await select(`SELECT DISTINCT g.scope_id FROM task_assignments a
    JOIN user_role_scopes g ON g.user_id = a.assignee_user_id AND g.tenant_id = a.tenant_id
    JOIN roles r ON r.id = g.role_id AND r.status = 'active' AND r.code IN ('ARTIST','CREATIVE_LEAD','MANAGER','CREATIVE_HEAD')
    WHERE a.id = (SELECT x.id FROM task_assignments x WHERE x.task_id = ? AND x.assignment_role = 'artist'
                  ORDER BY x.assigned_at DESC, x.id DESC LIMIT 1)
      AND a.status IN ('PENDING','ACCEPTED','COMPLETED')
      AND g.scope_type = 'division' AND g.revoked_at IS NULL AND g.valid_from <= UTC_TIMESTAMP(3)
      AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))
      AND NOT EXISTS (SELECT 1 FROM status_history h WHERE h.entity_type = 'task' AND h.entity_id = a.task_id
                      AND h.transition_code IN ('delegate','give_back'))`, [rec.task_id], t);
  return rows.map((r) => Number(r.scope_id));
}

// one team for the artist list / task types: the acting manager's own team among them, else the only one, else null
async function legacyDivision(rec, t, userId = 0) {
  const divs = await legacyDivisions(rec, t);
  if (!divs.length) return null;
  if (userId) {
    const mine = await select(`SELECT g.scope_id FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code = 'MANAGER'
      WHERE g.user_id = ? AND g.scope_type = 'division' AND g.revoked_at IS NULL AND g.valid_from <= UTC_TIMESTAMP(3)
        AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))`, [userId], t);
    const hit = divs.find((d) => mine.some((m) => Number(m.scope_id) === d));
    if (hit) return hit;
  }
  return divs.length === 1 ? divs[0] : null;
}

async function matchingGrant(user, list, rec, depts, t) {
  const direct = list.find((g) => covers(g, rec, depts));
  if (!rec.legacyTask || !rec.task_id || (direct && direct.role_code !== 'ARTIST')) return direct;
  const managers = list.filter((g) => g.role_code === 'MANAGER' && g.scope_type === 'division');
  if (!managers.length) return direct;
  const named = managers.find(isManager);
  if (named && Number(rec.responsible_manager_id) === Number(user.id)) return named;
  const divs = await legacyDivisions(rec, t);
  return managers.find((g) => divs.includes(Number(g.scope_id))) || direct;
}

async function authorize(user, permissionCode, rec, { resourceType, resourceId, t } = {}) {
  const list = await withAssignment(user, permissionCode, await grants(user, permissionCode, t), t); // item 194
  const deny = (code) => E.forbidden(`You do not have permission: ${permissionCode}`, {
    code, permissionCode, resourceType, resourceId, details: { scopes: list.map((g) => `${g.role_code}@${g.scope_type}:${g.scope_id}`) },
  });
  if (!list.length) throw deny('SECURITY.PERMISSION_DENIED');
  if (!rec) { remember(user, list[0]); return list[0]; }
  const depts = list.some((g) => g.scope_type === 'department')
    ? await divisionDepartments([...(rec.handling_division_ids || [rec.handling_division_id]), rec.requester_division_id], t) : {};
  const g = await matchingGrant(user, list, rec, depts, t);
  if (g) { remember(user, g); return g; }
  // item 57: an artist reaches a task they are / were assigned to even when it belongs to a division
  // where they hold no ARTIST grant (legacy assignments across divisions, or the artist moved division).
  // Same rule as the task lists ("artists: only tasks they are / were assigned to"); only that task, nothing else.
  if (rec.task_id) {
    const a = list.find((x) => x.role_code === 'ARTIST');
    if (a) {
      const [row] = await select('SELECT 1 AS ok FROM task_assignments WHERE task_id = ? AND assignee_user_id = ? LIMIT 1', [rec.task_id, user.id], t);
      if (row) return { ...a, via: 'assignment' };
    }
  } else if (rec.work_request_id) {
    // user 2026-12-15: same for the project of such a task (project page, its comments and files); the caller
    // still limits what the artist sees there (only their own tasks open)
    const a = list.find((x) => x.role_code === 'ARTIST');
    if (a) {
      const [row] = await select(`SELECT 1 AS ok FROM task_assignments ta JOIN tasks tk ON tk.id = ta.task_id
                                   WHERE tk.work_request_id = ? AND ta.assignee_user_id = ? AND tk.deleted_at IS NULL LIMIT 1`, [rec.work_request_id, user.id], t);
      if (row) return { ...a, via: 'assignment' };
    }
  }
  // item 202: my team member's work in another division (after "my own assignment", which may act)
  const tw = await teamWork(user, permissionCode, rec, list, t);
  if (tw) { remember(user, tw); return tw; }
  throw deny('SECURITY.SCOPE_VIOLATION');
}

// same check as authorize, without the 403 and without a log row: for "show this button?" flags on a page
async function allows(user, permissionCode, rec, t) {
  const list = await grants(user, permissionCode, t);
  if (!list.length) return false;
  if (!rec) return true;
  const depts = list.some((g) => g.scope_type === 'department')
    ? await divisionDepartments([...(rec.handling_division_ids || [rec.handling_division_id]), rec.requester_division_id], t) : {};
  return Boolean(await matchingGrant(user, list, rec, depts, t));
}

// requesters whose DRAFT / DEFERRED requests are also "mine" today (PMT backup)
async function coveredRequesters(user) {
  if (!user._cover) await coverGrants(user, '__none__');
  return user._cover.absents;
}

/*
 * SQL filter for lists: returns { sql, params } to AND into a WHERE clause.
 * alias = table alias that has handling_division_id / requester_division_id / project_id.
 */
// taskAlias (item 26): tasks alias; a delegated task counts for its own division (tasks.handling_division_id)
//   and, unless taskOnly, also for the project's division. wrDelegated: work_requests alias; a project also
//   counts for a division that handles one of its tasks (the task manager sees the project).
async function scopeFilter(user, permissionCode, alias, { artistTaskAlias, ignoreRoles, taskAlias, taskOnly = false, wrDelegated, noCover = false } = {}) {
  let list = await withAssignment(user, permissionCode, await grants(user, permissionCode)); // item 194
  if (ignoreRoles) list = list.filter((g) => !ignoreRoles.includes(g.role_code));
  if (noCover) list = list.filter((g) => !g.cover); // item 146: only the person's own roles
  if (!list.length) return { sql: '1 = 0', params: [] };
  const parts = []; const params = [];
  for (const g of list) {
    if (g.scope_type === 'platform' || g.scope_type === 'tenant') return { sql: '1 = 1', params: [] };
    const reqSide = REQUESTER_SIDE_ROLES.has(g.role_code);
    const cols = reqSide ? [`${alias}.requester_division_id`]
      : taskAlias ? (taskOnly ? [`${taskAlias}.handling_division_id`] : [`${alias}.handling_division_id`, `${taskAlias}.handling_division_id`])
        : [`${alias}.handling_division_id`];
    const del = !reqSide && wrDelegated
      ? (cond) => [`EXISTS (SELECT 1 FROM tasks dlt WHERE dlt.work_request_id = ${wrDelegated}.id AND dlt.deleted_at IS NULL AND ${cond('dlt.handling_division_id')})`] : () => [];
    const any = (cond) => `(${[...cols.map(cond), ...del(cond)].join(' OR ')})`;
    const nCols = cols.length + (del(() => '').length);
    if (g.role_code === 'ARTIST' && artistTaskAlias) {
      // artists: only tasks they are / were assigned to (RBAC.md "extra rules")
      parts.push(`${artistTaskAlias}.id IN (SELECT ta.task_id FROM task_assignments ta WHERE ta.assignee_user_id = ?)`);
      params.push(user.id);
    } else if (g.role_code === 'ARTIST' && permissionCode === 'work_request.view') {
      // user 2026-12-15: an artist sees the projects that have a task they are / were assigned to (any division), not the whole division
      parts.push(`${alias}.id IN (SELECT atk.work_request_id FROM tasks atk JOIN task_assignments ata ON ata.task_id = atk.id
                                   WHERE ata.assignee_user_id = ? AND atk.deleted_at IS NULL)`);
      params.push(user.id);
    } else if (g.scope_type === 'division') { parts.push(any((c) => `${c} = ?`)); for (let i = 0; i < nCols; i += 1) params.push(g.scope_id); }
    else if (g.scope_type === 'department') {
      parts.push(any((c) => `${c} IN (SELECT d.id FROM divisions d WHERE d.department_id = ?)`)); for (let i = 0; i < nCols; i += 1) params.push(g.scope_id);
    }
    else if (g.scope_type === 'project') { parts.push(`${alias}.project_id = ?`); params.push(g.scope_id); }
    // item 202: + my team members' work in other divisions (tasks they are / were assigned to, and those projects)
    if (teamGrant(g) && TEAM_VIEW.has(permissionCode)) {
      const tcol = artistTaskAlias || taskAlias;
      const m = tcol ? visibleTaskSql(g, tcol, user.id) : permissionCode === 'work_request.view' ? projectMemberSql(g, `${alias}.id`, user.id) : null;
      if (m) { parts.push(m.sql); params.push(...m.params); }
    }
    else if (g.scope_type === 'requester') { parts.push(`${alias}.requester_user_id = ?`); params.push(g.scope_id); }
  }
  return parts.length ? { sql: `(${parts.join(' OR ')})`, params } : { sql: '1 = 0', params: [] };
}

// Admin actions (users, grants, master data, handover) need the permission at
// tenant (or platform) scope: a division-scoped grant is not enough.
async function requireTenantScope(user, permissionCode, { resourceType, resourceId, t } = {}) {
  const list = await grants(user, permissionCode, t);
  const g = list.find((x) => x.scope_type === 'tenant' || x.scope_type === 'platform');
  if (g) return g;
  throw E.forbidden(`You do not have permission: ${permissionCode} (tenant scope needed)`, {
    code: list.length ? 'SECURITY.SCOPE_VIOLATION' : 'SECURITY.PERMISSION_DENIED', permissionCode, resourceType, resourceId,
    details: { scopes: list.map((x) => `${x.role_code}@${x.scope_type}:${x.scope_id}`) },
  });
}

// Division ids a user may see for a permission: null = all (tenant/platform scope).
async function visibleDivisions(user, permissionCode) {
  const list = await grants(user, permissionCode);
  if (list.some((g) => g.scope_type === 'tenant' || g.scope_type === 'platform')) return null;
  const ids = new Set(list.filter((g) => g.scope_type === 'division').map((g) => Number(g.scope_id)));
  const depts = list.filter((g) => g.scope_type === 'department').map((g) => g.scope_id);
  if (depts.length) {
    const rows = await select(`SELECT id FROM divisions WHERE department_id IN (${depts.map(() => '?').join(',')})`, depts);
    rows.forEach((r) => ids.add(Number(r.id)));
  }
  if (!list.length) throw E.forbidden(`You do not have permission: ${permissionCode}`, { code: 'SECURITY.PERMISSION_DENIED', permissionCode });
  return [...ids];
}

/*
 * PMT never sees which artist works on their project (user 2026-12-08): true when every active role
 * of the user is PMT (no creative / admin / auditor role). The API then sends "Creative team" instead
 * of artist names. Managers stay visible.
 */
const CREATIVE_TEAM = 'Creative team';
async function hidesArtists(user, t) {
  if (user._hidesArtists !== undefined) return user._hidesArtists;
  const roles = await select(`SELECT DISTINCT r.code FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.status = 'active'
                               WHERE g.user_id = ? AND g.revoked_at IS NULL AND g.valid_from <= UTC_TIMESTAMP(3)
                                 AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))`, [user.id], t);
  user._hidesArtists = roles.length > 0 && roles.every((r) => r.code === 'PMT');
  return user._hidesArtists;
}

// item 105 (C16): which of these users are managers (their name may be shown to the PMT)
async function managersAmong(ids, t) {
  const list = [...new Set(ids.map(Number).filter(Boolean))];
  if (!list.length) return new Set();
  const rows = await select(`SELECT DISTINCT g.user_id FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
      WHERE r.code IN ('MANAGER','CREATIVE_HEAD') AND g.revoked_at IS NULL AND g.user_id IN (${list.map(() => '?').join(',')})`, list, t);
  return new Set(rows.map((r) => Number(r.user_id)));
}

module.exports = { legacyDivision, openTaskIds, teamGrant, memberSql, projectMemberSql, effectivePermissions, assignmentPermissions, onBehalfOf, managersAmong, authorize, allows, grants, scopeFilter, requireTenantScope, visibleDivisions, coveredRequesters, hidesArtists, CREATIVE_TEAM };
