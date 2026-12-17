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
 * Leave cover (D-038) adds grants that are not in user_role_scopes:
 *   - backup of a PMT on leave: that PMT's PMT rights, only on the requests the PMT raised;
 *   - Creative Lead while every manager of their division is on leave: MANAGER rights there.
 * Denials throw 403 with a SECURITY.PERMISSION_DENIED / SCOPE_VIOLATION
 * event that the error handler records after rollback.
 */
const { select } = require('../utils/db');
const { E } = require('../utils/errors');
const cover = require('./cover.service');

const REQUESTER_SIDE_ROLES = new Set(['PMT']);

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
  user._grants[permissionCode] = rows.concat(extra);
  return user._grants[permissionCode];
}

// D-038: grants coming from a leave cover (computed once per request)
async function coverGrants(user, permissionCode, t) {
  if (!user._cover) {
    const [absents, leadDivs] = await Promise.all([cover.absentsCoveredBy(user.id, t), cover.leadCoverDivisions(user.id, t)]);
    user._cover = { absents, leadDivs };
  }
  const out = [];
  const { absents, leadDivs } = user._cover;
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
    if (m) for (const d of leadDivs) out.push({ role_code: 'MANAGER', priority: m.priority, scope_type: 'division', scope_id: d, cover: 'manager_leave' });
  }
  return out;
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
  if (c.userId && Number(c.userId) === Number(user.id)) c.roleCode = g.role_code;
}

async function authorize(user, permissionCode, rec, { resourceType, resourceId, t } = {}) {
  const list = await grants(user, permissionCode, t);
  const deny = (code) => E.forbidden(`You do not have permission: ${permissionCode}`, {
    code, permissionCode, resourceType, resourceId, details: { scopes: list.map((g) => `${g.role_code}@${g.scope_type}:${g.scope_id}`) },
  });
  if (!list.length) throw deny('SECURITY.PERMISSION_DENIED');
  if (!rec) { remember(user, list[0]); return list[0]; }
  const depts = list.some((g) => g.scope_type === 'department')
    ? await divisionDepartments([...(rec.handling_division_ids || [rec.handling_division_id]), rec.requester_division_id], t) : {};
  const g = list.find((x) => covers(x, rec, depts));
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
  throw deny('SECURITY.SCOPE_VIOLATION');
}

// same check as authorize, without the 403 and without a log row: for "show this button?" flags on a page
async function allows(user, permissionCode, rec, t) {
  const list = await grants(user, permissionCode, t);
  if (!list.length) return false;
  if (!rec) return true;
  const depts = list.some((g) => g.scope_type === 'department')
    ? await divisionDepartments([...(rec.handling_division_ids || [rec.handling_division_id]), rec.requester_division_id], t) : {};
  return list.some((x) => covers(x, rec, depts));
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
async function scopeFilter(user, permissionCode, alias, { artistTaskAlias, ignoreRoles, taskAlias, taskOnly = false, wrDelegated } = {}) {
  let list = await grants(user, permissionCode);
  if (ignoreRoles) list = list.filter((g) => !ignoreRoles.includes(g.role_code));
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

module.exports = { managersAmong, authorize, allows, grants, scopeFilter, requireTenantScope, visibleDivisions, coveredRequesters, hidesArtists, CREATIVE_TEAM };
