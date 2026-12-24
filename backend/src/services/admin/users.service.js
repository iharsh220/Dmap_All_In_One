'use strict';
/*
 * User administration (docs/ADMIN_API.md).
 * - every write needs the permission at tenant scope (rbac.requireTenantScope);
 * - emails must match tenant_settings.auth.allowed_email_domains;
 * - new users and admin resets get a temporary password and must change it
 *   at first login; the password is returned once in the response, never logged;
 * - users are never hard-deleted (history keeps actor ids);
 * - deactivate / delete / reset sign the user out everywhere;
 * - the last active Admin cannot be deactivated, deleted or demoted.
 * Events: USER.* (audit_logs), AUTH.ACCOUNT_UNLOCKED / AUTH.SESSION_REVOKED
 * (auth_events), DATA.USER_VIEWED (data_access_logs).
 */
const crypto = require('crypto');
const { one, select, exec, insert, tx } = require('../../utils/db');
const { E } = require('../../utils/errors');
const { checker, trimOrNull, idOrNull, paging } = require('../../utils/validate');
const rbac = require('../rbac.service');
const audit = require('../audit.service');
const auth = require('../auth.service');
const access = require('./access.service');
const passwordLink = require('../passwordLink.service');

const USER_TYPES = ['staff', 'field', 'service'];
const PROFILE = { name: 'name', phone: 'phone', email: 'email', userType: 'user_type', departmentId: 'department_id',
  jobRoleId: 'job_role_id', designationId: 'designation_id', locationId: 'location_id' };
const REFS = { department_id: 'departments', job_role_id: 'job_roles', designation_id: 'designations', location_id: 'locations' };

// readable temporary password: 14 chars, always letters + digits
function tempPassword() {
  const raw = crypto.randomBytes(12).toString('base64url').replace(/[-_]/g, 'x');
  return `Dm${raw.slice(0, 9)}${crypto.randomInt(100, 999)}`;
}

async function assertRefs(t, tenantId, row) {
  for (const [col, table] of Object.entries(REFS)) {
    if (row[col] === undefined || row[col] === null) continue;
    const r = await one(`SELECT id FROM ${table} WHERE id = ? AND tenant_id = ?`, [row[col], tenantId], t);
    if (!r) throw E.badRequest(`Unknown ${col.replace('_id', '').replace('_', ' ')}: ${row[col]}`);
  }
}

async function lockUser(t, actor, id) {
  const u = await one('SELECT * FROM users WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL FOR UPDATE', [id, actor.tenantId], t);
  if (!u) throw E.notFound('User');
  return u;
}
const notSelf = (actor, id, what) => { if (Number(id) === Number(actor.id)) throw E.unprocessable(`You cannot ${what} your own account`, 'SELF_ACTION'); };

async function isLastAdmin(t, tenantId, userId) {
  const mine = await one(`SELECT COUNT(*) AS n FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
                           WHERE g.user_id = ? AND r.code = 'TENANT_ADMIN' AND ${access.ACTIVE}`, [userId], t);
  if (!Number(mine.n)) return false;
  const others = await one(`SELECT COUNT(DISTINCT g.user_id) AS n FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
                              JOIN users u ON u.id = g.user_id AND u.status = 'active' AND u.deleted_at IS NULL
                             WHERE g.tenant_id = ? AND g.user_id <> ? AND r.code = 'TENANT_ADMIN' AND ${access.ACTIVE}`, [tenantId, userId], t);
  return Number(others.n) === 0;
}

async function revokeSessions(t, userId, reason) {
  const r = await exec(`UPDATE user_sessions SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = ?
                         WHERE user_id = ? AND revoked_at IS NULL AND expires_at > UTC_TIMESTAMP(3)`, [reason, userId], t);
  return r.affectedRows || 0;
}

const actorFields = (g) => ({ roleCode: g.role_code, scopeType: g.scope_type, scopeId: g.scope_id });

// ------------------------------------------------------------------ read
// filters of the Users list (also used by the Excel download, item 172); null = nothing visible
async function listWhere(actor, q) {
  const divs = await rbac.visibleDivisions(actor, 'user.view');
  const where = ['u.tenant_id = ?', 'u.deleted_at IS NULL']; const p = [actor.tenantId];
  if (q.status) { where.push('u.status = ?'); p.push(String(q.status)); }
  if (q.q) { where.push('(u.name LIKE ? OR u.email LIKE ?)'); const s = `%${String(q.q).trim().slice(0, 100)}%`; p.push(s, s); }
  if (q.divisionId) {
    where.push('EXISTS (SELECT 1 FROM division_members dm WHERE dm.user_id = u.id AND dm.valid_to IS NULL AND dm.division_id = ?)');
    p.push(Number(q.divisionId));
  }
  if (q.role) {
    where.push(`EXISTS (SELECT 1 FROM user_role_scopes g JOIN roles r ON r.id = g.role_id WHERE g.user_id = u.id AND r.code = ? AND ${access.ACTIVE})`);
    p.push(String(q.role).toUpperCase());
  }
  if (divs) {
    // division-scoped viewers (managers) see members of their divisions only
    if (!divs.length) return null;
    where.push(`EXISTS (SELECT 1 FROM division_members dm WHERE dm.user_id = u.id AND dm.valid_to IS NULL
                        AND dm.division_id IN (${divs.map(() => '?').join(',')}))`);
    p.push(...divs);
  }
  return { w: where.join(' AND '), p };
}
const LIST_SELECT = `SELECT u.id, u.public_id, u.name, u.email, u.phone, u.user_type, u.status, u.department_id, d.name AS department,
            u.job_role_id, jr.title AS job_role, u.designation_id, ds.name AS designation, u.location_id, l.name AS location,
            u.last_login_at, u.locked_until, u.must_change_password, u.created_at,
            (SELECT GROUP_CONCAT(DISTINCT r.code ORDER BY r.priority) FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
              WHERE g.user_id = u.id AND ${access.ACTIVE}) AS roles,
            (SELECT GROUP_CONCAT(dv.name ORDER BY dm.is_primary DESC, dv.name SEPARATOR ', ') FROM division_members dm
               JOIN divisions dv ON dv.id = dm.division_id WHERE dm.user_id = u.id AND dm.valid_to IS NULL) AS divisions
       FROM users u
       LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN job_roles jr ON jr.id = u.job_role_id
       LEFT JOIN designations ds ON ds.id = u.designation_id LEFT JOIN locations l ON l.id = u.location_id`;

async function list(actor, q = {}) {
  const { limit, offset } = paging(q);
  const f = await listWhere(actor, q);
  if (!f) return { items: [], total: 0, limit, offset };
  const [{ total }] = await select(`SELECT COUNT(*) AS total FROM users u WHERE ${f.w}`, f.p);
  const items = await select(`${LIST_SELECT} WHERE ${f.w} ORDER BY u.name, u.id LIMIT ? OFFSET ?`, [...f.p, limit, offset]);
  for (const it of items) it.roles = it.roles ? it.roles.split(',') : [];
  return { items, total: Number(total), limit, offset };
}

// item 172 (user 2026-12-24): the Users list as Excel, with the same filters (max 5000 rows); logged DATA.LIST_EXPORTED
const ROLE_LABEL = { PMT: 'Requester (PMT)', MANAGER: 'Creative Manager', CREATIVE_LEAD: 'Creative Lead', ARTIST: 'Artist',
  TENANT_ADMIN: 'Super Admin', CREATIVE_HEAD: 'Creative Head', PLATFORM_ADMIN: 'Platform Admin' };
async function exportList(actor, q, res) {
  const f = await listWhere(actor, q);
  const rows = f ? await select(`${LIST_SELECT} WHERE ${f.w} ORDER BY u.name, u.id LIMIT 5000`, f.p) : [];
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Users');
  ws.columns = [['Name', 'name', 26], ['Email', 'email', 32], ['Phone', 'phone', 16], ['Role', 'roles', 28], ['Division', 'divisions', 28],
    ['Department', 'department', 18], ['Designation', 'designation', 22], ['Job role', 'job_role', 20], ['Location', 'location', 16],
    ['Status', 'status', 12], ['Last sign-in', 'last_login_at', 18], ['Added on', 'created_at', 14]].map(([header, key, width]) => ({ header, key, width }));
  const day = (v) => (v ? new Date(new Date(v).getTime() + 330 * 60000).toISOString().slice(0, 16).replace('T', ' ') : '');
  for (const r of rows) {
    ws.addRow({ ...r, roles: r.roles ? r.roles.split(',').map((c) => ROLE_LABEL[c] || c).join(', ') : 'No role',
      status: r.status === 'active' ? 'Active' : r.status === 'inactive' ? 'Not active' : r.status, last_login_at: day(r.last_login_at) || 'Never', created_at: day(r.created_at).slice(0, 10) });
  }
  ws.getRow(1).font = { bold: true }; ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = { from: 'A1', to: 'L1' };
  await audit.logEvent('DATA.LIST_EXPORTED', { accessType: 'export', resourceType: 'user', recordCount: rows.length, exportFormat: 'xlsx',
    filters: { q: q.q || null, role: q.role || null, divisionId: q.divisionId || null, status: q.status || null } });
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.set('Content-Disposition', `attachment; filename="dmap-users-${new Date().toISOString().slice(0, 10)}.xlsx"`);
  res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  return undefined;
}

async function get(actor, id) {
  const divs = await rbac.visibleDivisions(actor, 'user.view');
  const u = await one(
    `SELECT u.id, u.public_id, u.name, u.email, u.phone, u.user_type, u.status, u.department_id, u.job_role_id,
            u.designation_id, u.location_id, u.email_verified_at, u.last_login_at, u.last_login_ip, u.failed_login_count,
            u.locked_until, u.password_changed_at, u.password_expires_at, u.must_change_password, u.created_by,
            u.created_at, u.updated_at
       FROM users u WHERE u.id = ? AND u.tenant_id = ? AND u.deleted_at IS NULL`, [id, actor.tenantId]);
  if (!u) throw E.notFound('User');
  const divisions = await select(
    `SELECT dm.division_id, dv.name, dm.is_primary, dm.valid_from FROM division_members dm JOIN divisions dv ON dv.id = dm.division_id
      WHERE dm.user_id = ? AND dm.valid_to IS NULL ORDER BY dm.is_primary DESC, dv.name`, [id]);
  if (divs && !divisions.some((d) => divs.includes(Number(d.division_id)))) {
    throw E.forbidden('This user is outside your divisions', { code: 'SECURITY.SCOPE_VIOLATION', permissionCode: 'user.view',
      resourceType: 'user', resourceId: id });
  }
  const grants = (await access.listGrants(actor, id).catch(() => ({ items: [] }))).items;
  const [sess] = await select(`SELECT COUNT(*) AS n FROM user_sessions WHERE user_id = ? AND revoked_at IS NULL
                                  AND (expires_at > UTC_TIMESTAMP(3) OR refresh_expires_at > UTC_TIMESTAMP(3))`, [id]);
  await audit.logSafe('DATA.USER_VIEWED', { resourceType: 'user', resourceId: String(id) });
  return { ...u, divisions, grants, activeSessions: Number(sess.n) };
}

// ----------------------------------------------------------------- write
function validateProfile(b, { creating }) {
  const v = checker('user');
  v.str(b.name, 'name', { required: creating, max: 150 })
    .email(b.email, 'email', { required: creating })
    .str(b.phone, 'phone', { max: 20 })
    .oneOf(b.userType, 'userType', USER_TYPES);
  for (const k of ['departmentId', 'jobRoleId', 'designationId', 'locationId']) v.int(b[k], k);
  if (b.temporaryPassword !== undefined) {
    try { auth.checkPolicy(b.temporaryPassword); } catch (e) { v.errors.push(`temporaryPassword: ${e.message}`); }
  }
  if (b.grants !== undefined) v.need(Array.isArray(b.grants), 'grants must be a list');
  if (b.divisionIds !== undefined) v.need(Array.isArray(b.divisionIds) && b.divisionIds.every((x) => Number(x) > 0), 'divisionIds must be a list of ids');
  v.done();
}

async function create(actor, b = {}) {
  const g = await rbac.requireTenantScope(actor, 'user.manage', { resourceType: 'user' });
  validateProfile(b, { creating: true });
  const email = String(b.email).trim().toLowerCase();
  await auth.assertEmailAllowed(actor.tenantId, email);
  // sendInvite: true -> no password is handed over; the user gets a one-time link by email (D-029)
  const invite = b.sendInvite === true;
  if (invite && b.temporaryPassword !== undefined) throw E.badRequest('Invalid user', ['Use either sendInvite or temporaryPassword, not both']);
  const generated = b.temporaryPassword === undefined;
  const password = generated ? tempPassword() : String(b.temporaryPassword);
  const hash = await auth.hashPassword(password);
  let link = null;

  const out = await tx(async (t) => {
    const dup = await one('SELECT id, deleted_at FROM users WHERE tenant_id = ? AND email = ?', [actor.tenantId, email], t);
    if (dup) throw E.conflict(dup.deleted_at ? 'A deleted user has this email. Restore is not supported yet; use another email.' : 'A user with this email already exists', 'DUPLICATE');
    const row = {
      tenant_id: actor.tenantId, public_id: crypto.randomUUID(), user_type: b.userType || 'staff', name: String(b.name).trim(),
      email, phone: trimOrNull(b.phone), password_hash: hash, password_algo: 'bcrypt',
      department_id: idOrNull(b.departmentId), job_role_id: idOrNull(b.jobRoleId), designation_id: idOrNull(b.designationId),
      location_id: idOrNull(b.locationId), status: 'active', must_change_password: 1, password_changed_at: new Date(),
      created_by: actor.id, updated_by: actor.id,
    };
    await assertRefs(t, actor.tenantId, row);
    const id = await insert('users', row, t);
    await insert('password_history', { user_id: id, password_hash: hash }, t);
    await audit.logEvent('USER.CREATED', { ...actorFields(g), entityType: 'user', entityId: id, entityPublicId: row.public_id,
      entityLabel: email, after: { ...row, password_hash: undefined } }, t);
    for (const d of b.divisionIds || []) await addDivisionInTx(t, actor, g, id, { divisionId: d, isPrimary: d === b.divisionIds[0] });
    for (const gr of b.grants || []) await access.grantInTx(t, actor, g, id, gr || {});
    if (invite) link = await passwordLink.issue(t, { tenantId: actor.tenantId, userId: id, purpose: 'invite' });
    return { id, publicId: row.public_id };
  });
  if (invite) {
    const sent = await passwordLink.email({ tenantId: actor.tenantId, user: { id: out.id, name: String(b.name).trim(), email }, purpose: 'invite',
      token: link.token, expires: link.expires, actorFields: actorFields(g) });
    return { ...out, email, invite: sent };
  }
  return { ...out, email, mustChangePassword: true, ...(generated ? { temporaryPassword: password } : {}) };
}

async function update(actor, id, b = {}) {
  const g = await rbac.requireTenantScope(actor, 'user.manage', { resourceType: 'user', resourceId: id });
  validateProfile(b, { creating: false });
  if (b.name !== undefined && !String(b.name || '').trim()) throw E.badRequest('Invalid user', ['name cannot be empty']);
  if (b.email !== undefined) await auth.assertEmailAllowed(actor.tenantId, String(b.email).trim().toLowerCase());
  return tx(async (t) => {
    const u = await lockUser(t, actor, id);
    const changes = {};
    for (const [k, col] of Object.entries(PROFILE)) {
      if (b[k] === undefined) continue;
      let val = col.endsWith('_id') ? idOrNull(b[k]) : trimOrNull(b[k]);
      if (col === 'email') val = val.toLowerCase();
      if (String(val) !== String(u[col])) changes[col] = val;
    }
    const fields = Object.keys(changes);
    if (!fields.length) return { id: u.id, changed: [] };
    await assertRefs(t, actor.tenantId, changes);
    if (changes.email) {
      const dup = await one('SELECT id FROM users WHERE tenant_id = ? AND email = ? AND id <> ?', [actor.tenantId, changes.email, u.id], t);
      if (dup) throw E.conflict('A user with this email already exists', 'DUPLICATE');
    }
    await exec(`UPDATE users SET ${fields.map((f) => `${f} = ?`).join(', ')}, updated_by = ? WHERE id = ?`,
      [...fields.map((f) => changes[f]), actor.id, u.id], t);
    await audit.logEvent('USER.UPDATED', { ...actorFields(g), entityType: 'user', entityId: u.id, entityLabel: changes.email || u.email,
      changedFields: fields, before: Object.fromEntries(fields.map((f) => [f, u[f]])), after: changes }, t);
    return { id: u.id, changed: fields };
  });
}

// B-08 (user 2026-12-17): someone with open work is switched off: allowed, but the managers of that work are told at once
// (one message per manager, bell + email) and the admin sees what is still open.
async function tellOpenWork(t, actor, u) {
  const notify = require('../notify.service');
  const open = await select(`SELECT tk.*, ta.assignee_user_id FROM task_assignments ta JOIN tasks tk ON tk.id = ta.task_id JOIN work_requests wr ON wr.id = tk.work_request_id
      WHERE ta.assignee_user_id = ? AND ta.status IN ('PENDING','ACCEPTED') AND tk.tenant_id = ? AND tk.deleted_at IS NULL AND wr.deleted_at IS NULL
        AND tk.status NOT IN ('COMPLETED','CANCELLED') ORDER BY tk.id`, [u.id, actor.tenantId], t);
  const by = new Map();
  for (const task of open) {
    const wr = await one('SELECT * FROM work_requests WHERE id = ?', [task.work_request_id], t);
    for (const m of await notify.recipients('manager', { workRequest: wr, task }, t)) {
      if (Number(m) === Number(u.id)) continue;
      if (!by.has(m)) by.set(m, []);
      by.get(m).push(task);
    }
  }
  const version = Date.now();
  for (const [m, list] of by) {
    const n = list.length;
    await notify.toUsers(t, { tenantId: actor.tenantId, actorId: actor.id, includeActor: true, userIds: [m], eventCode: 'USER.DEACTIVATED', entityType: 'user', entityId: u.id, version,
      title: `${u.name} is not active any more. ${n} task${n === 1 ? ' needs' : 's need'} someone else`,
      body: list.slice(0, 20).map((x) => `${x.task_no} ${x.title}`).join('\n') + (n > 20 ? `\nand ${n - 20} more` : ''), linkPath: n === 1 ? `/tasks/${list[0].public_id}` : '/tasks' });
  }
  const projects = await one(`SELECT COUNT(*) AS n FROM work_request_managers m JOIN work_requests wr ON wr.id = m.work_request_id
      WHERE m.manager_user_id = ? AND m.released_at IS NULL AND wr.deleted_at IS NULL AND wr.status IN ('REQUESTED','MANAGER_ACCEPTED','IN_PROGRESS','ON_HOLD')`, [u.id], t);
  return { openTasks: open.map((x) => ({ id: x.id, publicId: x.public_id, taskNo: x.task_no, title: x.title, status: x.status })), managersTold: by.size, openProjects: Number(projects.n) };
}

async function setStatus(actor, id, action, b = {}) {
  const g = await rbac.requireTenantScope(actor, 'user.manage', { resourceType: 'user', resourceId: id });
  if (action === 'deactivate') {
    checker('request').str(b.reason, 'reason', { required: true, max: 255 }).done();
    notSelf(actor, id, 'deactivate');
  }
  return tx(async (t) => {
    const u = await lockUser(t, actor, id);
    if (action === 'activate') {
      if (u.status === 'active') throw E.conflict('User is already active', 'NO_CHANGE');
      await exec(`UPDATE users SET status = 'active', failed_login_count = 0, locked_until = NULL, updated_by = ? WHERE id = ?`, [actor.id, u.id], t);
      await audit.logEvent('USER.ACTIVATED', { ...actorFields(g), entityType: 'user', entityId: u.id, entityLabel: u.email,
        reason: trimOrNull(b.reason), changedFields: ['status'], before: { status: u.status }, after: { status: 'active' } }, t);
      return { id: u.id, status: 'active' };
    }
    if (u.status === 'inactive') throw E.conflict('User is already inactive', 'NO_CHANGE');
    if (await isLastAdmin(t, actor.tenantId, u.id)) throw E.unprocessable('This is the last active Admin of the organization', 'LAST_ADMIN');
    await exec(`UPDATE users SET status = 'inactive', updated_by = ? WHERE id = ?`, [actor.id, u.id], t);
    const n = await revokeSessions(t, u.id, 'user_disabled');
    const work = await tellOpenWork(t, actor, u);
    await audit.logEvent('USER.DEACTIVATED', { ...actorFields(g), entityType: 'user', entityId: u.id, entityLabel: u.email,
      reason: String(b.reason).trim(), changedFields: ['status'], before: { status: u.status }, after: { status: 'inactive' },
      metadata: { sessions_revoked: n, open_tasks: work.openTasks.length, open_projects: work.openProjects, managers_told: work.managersTold } }, t);
    return { id: u.id, status: 'inactive', sessionsRevoked: n, openTasks: work.openTasks, openProjects: work.openProjects, managersTold: work.managersTold };
  });
}

async function remove(actor, id, b = {}) {
  const g = await rbac.requireTenantScope(actor, 'user.manage', { resourceType: 'user', resourceId: id });
  checker('request').str(b.reason, 'reason', { required: true, max: 255 }).done();
  notSelf(actor, id, 'delete');
  const reason = String(b.reason).trim();
  return tx(async (t) => {
    const u = await lockUser(t, actor, id);
    if (await isLastAdmin(t, actor.tenantId, u.id)) throw E.unprocessable('This is the last active Admin of the organization', 'LAST_ADMIN');
    const work = await tellOpenWork(t, actor, u);
    const open = await select(`SELECT g.id FROM user_role_scopes g WHERE g.user_id = ? AND g.revoked_at IS NULL`, [u.id], t);
    for (const x of open) await access.revokeInTx(t, actor, g, x.id, `user deleted: ${reason}`.slice(0, 255), { force: true });
    await exec(`UPDATE division_members SET valid_to = UTC_TIMESTAMP(3), removed_by = ?, remove_reason = ?
                 WHERE user_id = ? AND valid_to IS NULL`, [actor.id, 'user deleted', u.id], t);
    await exec(`UPDATE users SET status = 'inactive', deleted_at = UTC_TIMESTAMP(3), updated_by = ? WHERE id = ?`, [actor.id, u.id], t);
    const n = await revokeSessions(t, u.id, 'user_disabled');
    await audit.logEvent('USER.DELETED', { ...actorFields(g), entityType: 'user', entityId: u.id, entityLabel: u.email, reason,
      before: { status: u.status }, metadata: { grants_revoked: open.length, sessions_revoked: n, open_tasks: work.openTasks.length, open_projects: work.openProjects, managers_told: work.managersTold } }, t);
    return { id: u.id, deleted: true, grantsRevoked: open.length, sessionsRevoked: n, openTasks: work.openTasks, openProjects: work.openProjects, managersTold: work.managersTold };
  });
}

async function unlock(actor, id) {
  await rbac.requireTenantScope(actor, 'user.unlock', { resourceType: 'user', resourceId: id });
  return tx(async (t) => {
    const u = await lockUser(t, actor, id);
    if (!u.locked_until && !u.failed_login_count && u.status !== 'locked') throw E.conflict('User is not locked', 'NO_CHANGE');
    await exec(`UPDATE users SET failed_login_count = 0, locked_until = NULL,
                       status = IF(status = 'locked', 'active', status), updated_by = ? WHERE id = ?`, [actor.id, u.id], t);
    await audit.logEvent('AUTH.ACCOUNT_UNLOCKED', { userId: u.id, email: u.email,
      metadata: { by_user_id: actor.id, failed_login_count: u.failed_login_count } }, t);
    return { id: u.id, unlocked: true };
  });
}

async function resetPassword(actor, id, b = {}) {
  const g = await rbac.requireTenantScope(actor, 'user.reset_password', { resourceType: 'user', resourceId: id });
  notSelf(actor, id, 'reset (use change password for)');
  if (b.temporaryPassword !== undefined) {
    try { auth.checkPolicy(b.temporaryPassword); } catch (e) { throw E.badRequest('Invalid request', [`temporaryPassword: ${e.message}`]); }
  }
  const generated = b.temporaryPassword === undefined;
  const password = generated ? tempPassword() : String(b.temporaryPassword);
  const hash = await auth.hashPassword(password);
  const out = await tx(async (t) => {
    const u = await lockUser(t, actor, id);
    await exec(`UPDATE users SET password_hash = ?, password_algo = 'bcrypt', password_changed_at = UTC_TIMESTAMP(3),
                       password_expires_at = NULL, must_change_password = 1, failed_login_count = 0, locked_until = NULL,
                       updated_by = ? WHERE id = ?`, [hash, actor.id, u.id], t);
    await insert('password_history', { user_id: u.id, password_hash: hash }, t);
    const n = await revokeSessions(t, u.id, 'admin_revoked');
    await audit.logEvent('USER.PASSWORD_RESET_BY_ADMIN', { ...actorFields(g), entityType: 'user', entityId: u.id, entityLabel: u.email,
      reason: trimOrNull(b.reason), metadata: { sessions_revoked: n, generated } }, t);
    return { id: u.id, sessionsRevoked: n };
  });
  return { ...out, mustChangePassword: true, ...(generated ? { temporaryPassword: password } : {}) };
}

// email a one-time "set password" link (D-029): invite when the user never signed in, else password reset.
// The current password keeps working until the link is used (deactivate the user to lock them out now).
async function sendPasswordLink(actor, id, b = {}) {
  const g = await rbac.requireTenantScope(actor, 'user.reset_password', { resourceType: 'user', resourceId: id });
  notSelf(actor, id, 'send a password link to');
  let user; let link; let purpose;
  await tx(async (t) => {
    user = await lockUser(t, actor, id);
    if (user.status !== 'active') throw E.unprocessable('The user is not active', 'USER_INACTIVE');
    purpose = user.last_login_at ? 'password_reset' : 'invite';
    link = await passwordLink.issue(t, { tenantId: actor.tenantId, userId: user.id, purpose });
  });
  const sent = await passwordLink.email({ tenantId: actor.tenantId, user, purpose, token: link.token, expires: link.expires,
    actorFields: { ...actorFields(g), reason: trimOrNull(b.reason) } });
  return { id: user.id, ...sent };
}

async function revokeAllSessions(actor, id, b = {}) {
  await rbac.requireTenantScope(actor, 'user.manage', { resourceType: 'user', resourceId: id });
  return tx(async (t) => {
    const u = await lockUser(t, actor, id);
    const n = await revokeSessions(t, u.id, 'admin_revoked');
    await audit.logEvent('AUTH.SESSION_REVOKED', { userId: u.id, email: u.email, outcome: 'success',
      metadata: { by_user_id: actor.id, sessions_revoked: n, reason: trimOrNull(b.reason) } }, t);
    return { id: u.id, sessionsRevoked: n };
  });
}

// ----------------------------------------------------------- divisions
async function addDivisionInTx(t, actor, g, userId, b) {
  const div = await one("SELECT id, name, status FROM divisions WHERE id = ? AND tenant_id = ?", [b.divisionId, actor.tenantId], t);
  if (!div) throw E.badRequest(`Unknown division: ${b.divisionId}`);
  const has = await one('SELECT id FROM division_members WHERE user_id = ? AND division_id = ? AND valid_to IS NULL', [userId, div.id], t);
  if (has) throw E.conflict(`Already a member of ${div.name}`, 'DUPLICATE');
  if (b.isPrimary) await exec('UPDATE division_members SET is_primary = 0 WHERE user_id = ? AND valid_to IS NULL', [userId], t);
  const id = await insert('division_members', { tenant_id: actor.tenantId, user_id: userId, division_id: div.id,
    is_primary: b.isPrimary ? 1 : 0, added_by: actor.id }, t);
  await audit.logEvent('USER.DIVISION_MEMBER_ADDED', { ...actorFields(g), entityType: 'user', entityId: userId, divisionId: div.id,
    after: { division_id: div.id, division: div.name, is_primary: Boolean(b.isPrimary) } }, t);
  return id;
}

async function addDivision(actor, userId, b = {}) {
  const g = await rbac.requireTenantScope(actor, 'user.manage', { resourceType: 'user', resourceId: userId });
  checker('membership').int(b.divisionId, 'divisionId', { required: true }).done();
  return tx(async (t) => {
    const u = await lockUser(t, actor, userId);
    return { id: await addDivisionInTx(t, actor, g, u.id, { divisionId: Number(b.divisionId), isPrimary: b.isPrimary === true }) };
  });
}

async function removeDivision(actor, userId, divisionId, b = {}) {
  const g = await rbac.requireTenantScope(actor, 'user.manage', { resourceType: 'user', resourceId: userId });
  checker('request').str(b.reason, 'reason', { required: true, max: 255 }).done();
  return tx(async (t) => {
    const u = await lockUser(t, actor, userId);
    const r = await exec(`UPDATE division_members SET valid_to = UTC_TIMESTAMP(3), removed_by = ?, remove_reason = ?
                           WHERE user_id = ? AND division_id = ? AND valid_to IS NULL`, [actor.id, String(b.reason).trim(), u.id, divisionId], t);
    if (!r.affectedRows) throw E.notFound('Membership');
    await audit.logEvent('USER.DIVISION_MEMBER_REMOVED', { ...actorFields(g), entityType: 'user', entityId: u.id,
      divisionId: Number(divisionId), reason: String(b.reason).trim(), before: { division_id: Number(divisionId) } }, t);
    return { ok: true };
  });
}

module.exports = { exportList, list, get, create, update, setStatus, remove, unlock, resetPassword, sendPasswordLink, revokeAllSessions, addDivision, removeDivision, tempPassword };
