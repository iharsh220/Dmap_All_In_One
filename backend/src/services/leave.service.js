'use strict';
/*
 * Leaves (docs/LEAVES.md). Same model as legacy DMap: a leave is a RECORD
 * (no approval step). Who may do what (D-027):
 *   own leaves         leave.apply (any scope)  list / add / edit / delete own
 *   team leaves        leave.view  -> see leaves of members of the divisions the grant covers
 *                      leave.manage -> add / edit / delete them (legacy: Creative Manager / Lead)
 *   everyone           leave.view / leave.manage at tenant scope (admin; auditor read only)
 *   checker_remark     leave.manage at tenant scope only (legacy: Super Admin)
 * Days: Saturdays and Sundays are not counted; Half day = 0.5 per working day.
 * Full day and WFH may span days (WFH at most 2 calendar days); every other
 * day type is one day (to_date = from_date).
 * Events: LEAVE.CREATED / UPDATED / DELETED (before / after), list and export
 * write DATA.REPORT_VIEWED / DATA.REPORT_EXPORTED (resource 'leave').
 * Email on create (legacy "Leave applied"): to the employee, CC the managers
 * of the employee's divisions + LEAVE_CC_EMAIL (managers themselves: only
 * LEAVE_CC_EMAIL). Sent by the outbox worker (notification + delivery log).
 */
const { one, select, exec, insert, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const { checker, paging } = require('../utils/validate');
const rbac = require('./rbac.service');
const audit = require('./audit.service');
const notify = require('./notify.service');
const env = require('../config/env');

const DAY_TYPES = ['Full day', 'Half day', 'Short Hours', 'WFH', 'Optional Leave'];
const MULTI_DAY = ['Full day', 'WFH'];
const LEAVE_TYPES = ['Unplanned', 'Planned', 'Policy']; // 'Policy' + 'Same-day Info': values of the old D-Map (live data, 2026-12-15)
const INFORM = ['Inform', 'Not Inform', 'Same-day Info'];
const REASONS = ['Emergency', 'Medical', 'Family Emergency', 'Feeling not well', 'Go Early', 'Personal', 'Hospitalized', 'WFH',
  'Short Leave', 'Optional', 'Sick Leave', 'Going Early', 'Reached late', 'FWFH', 'RWFH'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const FIELDS = ['user_id', 'from_date', 'to_date', 'day_type', 'leave_type', 'inform_status', 'leave_reason', 'days_count',
  'vertical', 'remark', 'checker_remark'];
const MANAGER_ROLES = ['MANAGER', 'CREATIVE_LEAD', 'CREATIVE_HEAD'];

const day = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v || '').slice(0, 10));
const validDate = (s) => DATE.test(String(s || '')) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
  && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

// working days between two YYYY-MM-DD dates (both included), Half day = 0.5 each
function daysCount(from, to, dayType) {
  const a = Date.parse(`${from}T00:00:00Z`); const b = Date.parse(`${to}T00:00:00Z`);
  let n = 0;
  for (let x = a; x <= b; x += 864e5) { const wd = new Date(x).getUTCDay(); if (wd !== 0 && wd !== 6) n += 1; }
  return dayType === 'Half day' ? n * 0.5 : n;
}

// ---------------------------------------------------------------- access
// user ids covered by a permission: null = whole tenant, [] = none (own leaves come from leave.apply)
async function coveredUsers(actor, perm) {
  const list = await rbac.grants(actor, perm);
  if (!list.length) return [];
  if (list.some((g) => g.scope_type === 'tenant' || g.scope_type === 'platform')) return null;
  let divs;
  try { divs = await rbac.visibleDivisions(actor, perm); } catch (e) { return []; }
  if (!divs.length) return [];
  const rows = await select(`SELECT DISTINCT user_id FROM division_members
                              WHERE tenant_id = ? AND valid_to IS NULL AND division_id IN (${divs.map(() => '?').join(',')})`,
  [actor.tenantId, ...divs]);
  return rows.map((r) => Number(r.user_id));
}

// { ids: null | number[], grant } for reading (view) or writing (manage); own leaves included via leave.apply
async function scope(actor, mode) {
  const perm = mode === 'write' ? 'leave.manage' : 'leave.view';
  const team = await coveredUsers(actor, perm);
  const own = (await rbac.grants(actor, 'leave.apply')).length > 0;
  if (team === null) return { ids: null, all: true };
  const ids = new Set(team);
  if (own) ids.add(Number(actor.id));
  if (!ids.size) {
    throw E.forbidden(`You do not have permission: ${perm}`, { code: 'SECURITY.PERMISSION_DENIED', permissionCode: perm });
  }
  return { ids: [...ids], all: false };
}
const allowed = (s, userId) => s.ids === null || s.ids.includes(Number(userId));
const isTenantManager = async (actor) => (await rbac.grants(actor, 'leave.manage'))
  .some((g) => g.scope_type === 'tenant' || g.scope_type === 'platform');
async function roleOf(actor) {
  for (const p of ['leave.manage', 'leave.view', 'leave.apply']) {
    const g = (await rbac.grants(actor, p))[0];
    if (g) return g.role_code;
  }
  return null;
}

// ---------------------------------------------------------------- read
const SELECT = `SELECT l.id, l.user_id, u.name AS user_name, u.email AS user_email, l.from_date, l.to_date, l.day_type,
                       l.leave_type, l.inform_status, l.leave_reason, l.days_count, l.vertical, l.remark, l.checker_remark,
                       l.import_id, l.created_by, cb.name AS created_by_name, l.updated_by, l.created_at, l.updated_at
                  FROM leaves l JOIN users u ON u.id = l.user_id LEFT JOIN users cb ON cb.id = l.created_by`;
const shape = (r) => r && ({ ...r, from_date: day(r.from_date), to_date: day(r.to_date), days_count: Number(r.days_count) });

// filters shared by list / kpis / export
async function where(actor, q, s) {
  const v = checker('filter');
  const w = ['l.tenant_id = ?', 'l.deleted_at IS NULL']; const p = [actor.tenantId];
  const view = q.view || 'own';
  v.oneOf(view, 'view', ['own', 'team']);
  if (q.from) v.need(validDate(q.from), 'from must be YYYY-MM-DD');
  if (q.to) v.need(validDate(q.to), 'to must be YYYY-MM-DD');
  if (q.userId) v.int(q.userId, 'userId');
  if (q.divisionId) v.int(q.divisionId, 'divisionId');
  for (const [k, list] of [['dayType', DAY_TYPES], ['leaveType', LEAVE_TYPES], ['informStatus', INFORM], ['leaveReason', REASONS]]) {
    if (q[k]) String(q[k]).split(',').forEach((x) => v.oneOf(x.trim(), k, list));
  }
  v.done();
  // team view / KPIs / export need leave.view; own view needs leave.apply
  const need = view === 'team' ? 'leave.view' : 'leave.apply';
  if (!(await rbac.grants(actor, need)).length) {
    throw E.forbidden(`You do not have permission: ${need}`, { code: 'SECURITY.PERMISSION_DENIED', permissionCode: need });
  }
  if (view === 'own') { w.push('l.user_id = ?'); p.push(actor.id); }
  else if (s.ids !== null) { w.push(`l.user_id IN (${s.ids.map(() => '?').join(',')})`); p.push(...s.ids); }
  if (q.userId) { w.push('l.user_id = ?'); p.push(Number(q.userId)); }
  if (q.divisionId) {
    w.push('l.user_id IN (SELECT user_id FROM division_members WHERE division_id = ? AND valid_to IS NULL)'); p.push(Number(q.divisionId));
  }
  // a leave overlapping the window counts
  if (q.from) { w.push('l.to_date >= ?'); p.push(q.from); }
  if (q.to) { w.push('l.from_date <= ?'); p.push(q.to); }
  const cols = { dayType: 'l.day_type', leaveType: 'l.leave_type', informStatus: 'l.inform_status', leaveReason: 'l.leave_reason' };
  for (const [k, col] of Object.entries(cols)) {
    if (!q[k]) continue;
    const vals = String(q[k]).split(',').map((x) => x.trim());
    w.push(`${col} IN (${vals.map(() => '?').join(',')})`); p.push(...vals);
  }
  if (q.q) { w.push('(u.name LIKE ? OR u.email LIKE ?)'); const like = `%${String(q.q).trim().slice(0, 100).replace(/[\\%_]/g, '\\$&')}%`; p.push(like, like); }
  const filters = Object.fromEntries(Object.entries({ view, ...q }).filter(([k, x]) => x !== undefined && x !== '' && !['limit', 'offset'].includes(k)));
  return { sql: w.join(' AND '), p, filters };
}

async function list(actor, q = {}) {
  const s = await scope(actor, 'read');
  const w = await where(actor, q, s);
  const { limit, offset } = paging(q);
  const [{ total }] = await select(`SELECT COUNT(*) AS total FROM leaves l JOIN users u ON u.id = l.user_id WHERE ${w.sql}`, w.p);
  const items = (await select(`${SELECT} WHERE ${w.sql} ORDER BY l.from_date DESC, l.id DESC LIMIT ? OFFSET ?`, [...w.p, limit, offset])).map(shape);
  if (w.filters.view === 'team') {
    await audit.logEvent('DATA.REPORT_VIEWED', { accessType: 'search', resourceType: 'leave', recordCount: items.length,
      filters: w.filters, roleCode: await roleOf(actor) });
  }
  return { items, total: Number(total), limit, offset };
}

async function get(actor, id) {
  const s = await scope(actor, 'read');
  const row = shape(await one(`${SELECT} WHERE l.id = ? AND l.tenant_id = ? AND l.deleted_at IS NULL`, [id, actor.tenantId]));
  if (!row || !allowed(s, row.user_id)) throw E.notFound('Leave');
  const history = await select(`SELECT id, occurred_at, event_code, actor_user_id, actor_name, changed_fields, before_data, after_data, reason
                                  FROM audit_logs WHERE tenant_id = ? AND entity_type = 'leave' AND entity_id = ? ORDER BY id`, [actor.tenantId, id]);
  const emails = await select(`SELECT n.id, n.recipient_user_id, n.status, n.skip_reason, n.sent_at, n.created_at
                                 FROM notifications n WHERE n.tenant_id = ? AND n.dedupe_key LIKE ? ORDER BY n.id`,
  [actor.tenantId, `LEAVE.CREATED:leave:${id}:%`]);
  const js = (x) => (typeof x === 'string' ? JSON.parse(x) : x);
  return { ...row, history: history.map((h) => ({ ...h, changed_fields: js(h.changed_fields), before: js(h.before_data), after: js(h.after_data), before_data: undefined, after_data: undefined })), emails };
}

// employees the actor may record leaves for (dropdown)
async function users(actor, q = {}) {
  const s = await scope(actor, 'write').catch(async (e) => {
    if ((await rbac.grants(actor, 'leave.apply')).length) return { ids: [Number(actor.id)] };
    throw e;
  });
  const w = ["u.tenant_id = ?", "u.status = 'active'", 'u.deleted_at IS NULL']; const p = [actor.tenantId];
  if (s.ids !== null) { w.push(`u.id IN (${s.ids.map(() => '?').join(',')})`); p.push(...s.ids); }
  if (q.q) { w.push('(u.name LIKE ? OR u.email LIKE ?)'); const like = `%${String(q.q).trim().slice(0, 100).replace(/[\\%_]/g, '\\$&')}%`; p.push(like, like); }
  const items = await select(`SELECT u.id, u.name, u.email,
                                     (SELECT d.name FROM division_members dm JOIN divisions d ON d.id = dm.division_id
                                       WHERE dm.user_id = u.id AND dm.valid_to IS NULL ORDER BY dm.is_primary DESC, dm.id LIMIT 1) AS division
                                FROM users u WHERE ${w.join(' AND ')} ORDER BY u.name, u.id LIMIT 500`, p);
  return { items };
}

// ---------------------------------------------------------------- write
// body -> full leave row (create: defaults; update: merged with the current row)
async function toRow(actor, b, current) {
  const v = checker('leave');
  const row = {
    from_date: b.fromDate ?? current?.from_date, to_date: b.toDate ?? (b.fromDate && current ? b.fromDate : current?.to_date),
    day_type: b.dayType ?? current?.day_type ?? 'Full day', leave_type: b.leaveType ?? current?.leave_type ?? 'Unplanned',
    inform_status: b.informStatus ?? current?.inform_status ?? 'Inform', leave_reason: b.leaveReason ?? current?.leave_reason ?? 'Feeling not well',
    vertical: b.vertical !== undefined ? b.vertical : current?.vertical, remark: b.remark !== undefined ? b.remark : current?.remark,
    checker_remark: current?.checker_remark ?? null,
  };
  v.need(validDate(row.from_date), 'fromDate is required (YYYY-MM-DD)');
  if (!MULTI_DAY.includes(row.day_type)) row.to_date = row.from_date;
  if (row.to_date === undefined || row.to_date === null) row.to_date = row.from_date;
  v.need(validDate(row.to_date), 'toDate must be YYYY-MM-DD');
  v.oneOf(row.day_type, 'dayType', DAY_TYPES).oneOf(row.leave_type, 'leaveType', LEAVE_TYPES)
    .oneOf(row.inform_status, 'informStatus', INFORM).oneOf(row.leave_reason, 'leaveReason', REASONS)
    .str(row.vertical, 'vertical', { max: 100 }).str(row.remark, 'remark', { max: 2000 });
  if (b.checkerRemark !== undefined) {
    if (!(await isTenantManager(actor))) v.errors.push('checkerRemark can only be set by a leave admin');
    v.str(b.checkerRemark, 'checkerRemark', { max: 2000 });
    row.checker_remark = b.checkerRemark === null || String(b.checkerRemark).trim() === '' ? null : String(b.checkerRemark).trim();
  }
  v.done();
  if (row.to_date < row.from_date) throw E.badRequest('Invalid leave', ['toDate must not be before fromDate']);
  const span = (Date.parse(row.to_date) - Date.parse(row.from_date)) / 864e5 + 1;
  if (row.day_type === 'WFH' && span > 2) throw E.badRequest('Invalid leave', ['WFH is allowed for at most 2 days']);
  if (span > 366) throw E.badRequest('Invalid leave', ['A leave can span at most 366 days']);
  row.days_count = daysCount(row.from_date, row.to_date, row.day_type);
  for (const k of ['vertical', 'remark']) row[k] = row[k] === null || row[k] === undefined || String(row[k]).trim() === '' ? null : String(row[k]).trim();
  return row;
}

const pick = (r) => (r ? Object.fromEntries(FIELDS.filter((k) => k in r).map((k) => [k, k.endsWith('_date') ? day(r[k]) : k === 'days_count' ? Number(r[k]) : r[k]])) : null);
const fmt = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });

async function employeeOf(t, tenantId, userId) {
  return one(`SELECT u.id, u.name, u.email, u.status,
                     (SELECT dm.division_id FROM division_members dm WHERE dm.user_id = u.id AND dm.valid_to IS NULL ORDER BY dm.is_primary DESC, dm.id LIMIT 1) AS division_id,
                     (SELECT d.name FROM division_members dm JOIN divisions d ON d.id = dm.division_id WHERE dm.user_id = u.id AND dm.valid_to IS NULL
                       ORDER BY dm.is_primary DESC, dm.id LIMIT 1) AS division
                FROM users u WHERE u.id = ? AND u.tenant_id = ? AND u.deleted_at IS NULL`, [userId, tenantId], t);
}

// CC list: active managers / leads holding a division grant on one of the employee's divisions
// (none when the employee is a manager / lead themselves) + LEAVE_CC_EMAIL
async function ccFor(t, tenantId, emp) {
  const ph = MANAGER_ROLES.map(() => '?').join(',');
  const isManager = await one(`SELECT 1 AS x FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
                                WHERE g.user_id = ? AND g.tenant_id = ? AND g.revoked_at IS NULL AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))
                                  AND r.code IN (${ph}, 'TENANT_ADMIN') LIMIT 1`, [emp.id, tenantId, ...MANAGER_ROLES], t);
  const mgrs = isManager ? [] : await select(`SELECT DISTINCT u.email FROM division_members dm
      JOIN user_role_scopes g ON g.scope_type = 'division' AND g.scope_id = dm.division_id AND g.tenant_id = dm.tenant_id
       AND g.revoked_at IS NULL AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))
      JOIN roles r ON r.id = g.role_id AND r.code IN (${ph})
      JOIN users u ON u.id = g.user_id AND u.status = 'active' AND u.deleted_at IS NULL
     WHERE dm.user_id = ? AND dm.valid_to IS NULL AND dm.tenant_id = ? AND u.id <> ?
     ORDER BY u.email`, [...MANAGER_ROLES, emp.id, tenantId, emp.id], t);
  const own = String(emp.email || '').toLowerCase();
  return [...new Set([...mgrs.map((m) => String(m.email).toLowerCase()), ...env.mail.leaveCc])].filter((x) => x && x !== own);
}

// quiet: an import sends no message per row (B-36)
async function create(actor, b = {}, { quiet = false } = {}) {
  const userId = b.userId === undefined || b.userId === null || b.userId === '' ? Number(actor.id) : Number(b.userId);
  if (!Number.isInteger(userId) || userId < 1) throw E.badRequest('Invalid leave', ['userId must be a positive id']);
  let s;
  if (userId === Number(actor.id) && (await rbac.grants(actor, 'leave.apply')).length) s = { ids: [userId] };
  else s = await scope(actor, 'write');
  if (!allowed(s, userId)) {
    throw E.forbidden('You can add leaves only for yourself or your team', { code: 'SECURITY.SCOPE_VIOLATION', permissionCode: 'leave.manage',
      resourceType: 'user', resourceId: userId });
  }
  const row = await toRow(actor, b, null);
  return tx(async (t) => {
    const emp = await employeeOf(t, actor.tenantId, userId);
    if (!emp) throw E.notFound('Employee');
    if (emp.status !== 'active') throw E.badRequest('Invalid leave', ['This employee is not active']);
    if (!row.vertical) row.vertical = emp.division || null;
    const id = await insert('leaves', { tenant_id: actor.tenantId, user_id: userId, ...row, created_by: actor.id, updated_by: actor.id }, t);
    const after = { user_id: userId, ...pick(row) };
    const label = `${emp.name}: ${row.day_type} ${row.from_date === row.to_date ? row.from_date : `${row.from_date} to ${row.to_date}`}`.slice(0, 255);
    await audit.logEvent('LEAVE.CREATED', { entityType: 'leave', entityId: id, entityLabel: label, divisionId: emp.division_id,
      roleCode: await roleOf(actor), after, metadata: { on_behalf: userId !== Number(actor.id), ...(quiet ? { imported: true } : {}) } }, t);
    if (quiet) return { id, ...shape({ ...row, user_id: userId, user_name: emp.name }) };

    const dateLabel = row.from_date === row.to_date ? fmt(row.from_date) : `${fmt(row.from_date)} to ${fmt(row.to_date)}`;
    const cc = await ccFor(t, actor.tenantId, emp);
    const body = [`Employee: ${emp.name} (${emp.email})`, `Division: ${row.vertical || '-'}`, `Day type: ${row.day_type}`, `Dates: ${dateLabel}`,
      `Days: ${row.days_count}`, `Reason: ${row.leave_reason}`, `Leave type: ${row.leave_type}`,
      `Informed: ${row.inform_status === 'Not Inform' ? 'Not informed in advance' : row.inform_status === 'Same-day Info' ? 'Informed the same day' : 'Informed'}`,
      row.remark ? `Remark: ${row.remark}` : null, userId !== Number(actor.id) ? `Recorded by: ${actor.name || 'D-Map'}` : null].filter(Boolean).join('\n');
    await notify.toUsers(t, { tenantId: actor.tenantId, actorId: actor.id, userIds: [userId], includeActor: true, eventCode: 'LEAVE.CREATED',
      templateCode: 'leave.applied', entityType: 'leave', entityId: id, version: 1, linkPath: `/leaves/${id}`,
      title: `Leave applied: ${emp.name} - ${row.day_type}, ${dateLabel}`, body, payload: { cc } });
    return { id, ...shape({ ...row, user_id: userId, user_name: emp.name }), email: { cc: cc.length } };
  });
}

async function update(actor, id, b = {}) {
  if (b.userId !== undefined && b.userId !== null) throw E.badRequest('Invalid leave', ['The employee of a leave cannot change (delete it and add a new one)']);
  const s = await scope(actor, 'write').catch(async (e) => {
    if ((await rbac.grants(actor, 'leave.apply')).length) return { ids: [Number(actor.id)] };
    throw e;
  });
  return tx(async (t) => {
    const cur = await one('SELECT * FROM leaves WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL FOR UPDATE', [id, actor.tenantId], t);
    if (!cur || !allowed(s, cur.user_id)) throw E.notFound('Leave');
    const curP = { ...cur, from_date: day(cur.from_date), to_date: day(cur.to_date) };
    const row = await toRow(actor, b, curP);
    const before = pick(curP); const after = pick({ ...curP, ...row });
    const changed = FIELDS.filter((k) => String(before[k] ?? '') !== String(after[k] ?? ''));
    if (!changed.length) throw E.conflict('Nothing to change', 'NO_CHANGE');
    await exec(`UPDATE leaves SET ${Object.keys(row).map((k) => `${k} = ?`).join(', ')}, updated_by = ? WHERE id = ?`, [...Object.values(row), actor.id, id], t);
    const emp = await employeeOf(t, actor.tenantId, cur.user_id);
    await audit.logEvent('LEAVE.UPDATED', { entityType: 'leave', entityId: id, entityLabel: `${emp ? emp.name : cur.user_id}: leave ${after.from_date}`,
      divisionId: emp && emp.division_id, roleCode: await roleOf(actor), changedFields: changed,
      before: Object.fromEntries(changed.map((k) => [k, before[k]])), after: Object.fromEntries(changed.map((k) => [k, after[k]])),
      reason: b.reason ? String(b.reason).slice(0, 500) : null }, t);
    return { id, ...after, changed };
  });
}

async function remove(actor, id, b = {}) {
  const s = await scope(actor, 'write').catch(async (e) => {
    if ((await rbac.grants(actor, 'leave.apply')).length) return { ids: [Number(actor.id)] };
    throw e;
  });
  return tx(async (t) => {
    const cur = await one('SELECT * FROM leaves WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL FOR UPDATE', [id, actor.tenantId], t);
    if (!cur || !allowed(s, cur.user_id)) throw E.notFound('Leave');
    await exec('UPDATE leaves SET deleted_at = UTC_TIMESTAMP(3), updated_by = ? WHERE id = ?', [actor.id, id], t);
    const emp = await employeeOf(t, actor.tenantId, cur.user_id);
    await audit.logEvent('LEAVE.DELETED', { entityType: 'leave', entityId: id, entityLabel: `${emp ? emp.name : cur.user_id}: leave ${day(cur.from_date)}`,
      divisionId: emp && emp.division_id, roleCode: await roleOf(actor), before: pick(cur),
      reason: b.reason ? String(b.reason).slice(0, 500) : null }, t);
    return { id, deleted: true };
  });
}

// ---------------------------------------------------------------- KPIs + export
async function kpis(actor, q = {}) {
  const s = await scope(actor, 'read');
  const w = await where(actor, { view: 'team', ...q }, s);
  const base = `FROM leaves l JOIN users u ON u.id = l.user_id WHERE ${w.sql}`;
  const [tot] = await select(`SELECT COUNT(*) AS leaves, COALESCE(SUM(l.days_count), 0) AS days, COUNT(DISTINCT l.user_id) AS people ${base}`, w.p);
  const by = async (col) => (await select(`SELECT ${col} AS k, COUNT(*) AS n, COALESCE(SUM(l.days_count), 0) AS days ${base} GROUP BY ${col} ORDER BY n DESC`, w.p))
    .map((r) => ({ key: r.k, count: Number(r.n), days: Number(r.days) }));
  const top = (await select(`SELECT l.user_id, u.name, COUNT(*) AS n, COALESCE(SUM(l.days_count), 0) AS days ${base} GROUP BY l.user_id, u.name ORDER BY days DESC, n DESC LIMIT 10`, w.p))
    .map((r) => ({ userId: r.user_id, name: r.name, count: Number(r.n), days: Number(r.days) }));
  const out = { total: { leaves: Number(tot.leaves), days: Number(tot.days), people: Number(tot.people) },
    byDayType: await by('l.day_type'), byLeaveType: await by('l.leave_type'), byInform: await by('l.inform_status'),
    byReason: await by('l.leave_reason'), byVertical: await by('l.vertical'), byMonth: await by("DATE_FORMAT(l.from_date, '%Y-%m')"), topPeople: top };
  await audit.logEvent('DATA.REPORT_VIEWED', { accessType: 'view', resourceType: 'leave_kpis', recordCount: out.total.leaves,
    filters: w.filters, roleCode: await roleOf(actor) });
  return out;
}

const MAX_EXPORT = 10000;
const cell = (x) => {
  let s = x === null || x === undefined ? '' : String(x);
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
async function exportLeaves(actor, q, res) {
  const format = q.format || 'csv';
  if (!['csv', 'json'].includes(format)) throw E.badRequest('Invalid export', ['format must be csv or json']);
  const s = await scope(actor, 'read');
  const w = await where(actor, { view: 'team', ...q }, s);
  const rows = (await select(`${SELECT} WHERE ${w.sql} ORDER BY l.from_date DESC, l.id DESC LIMIT ?`, [...w.p, MAX_EXPORT + 1])).map(shape);
  const truncated = rows.length > MAX_EXPORT; if (truncated) rows.pop();
  await audit.logEvent('DATA.REPORT_EXPORTED', { accessType: 'export', resourceType: 'leave', recordCount: rows.length, exportFormat: format,
    filters: { ...w.filters, truncated }, roleCode: await roleOf(actor) });
  const stamp = new Date().toISOString().slice(0, 10);
  res.set('X-Export-Rows', String(rows.length)); res.set('X-Export-Truncated', String(truncated));
  if (format === 'json') return { items: rows, truncated };
  const cols = ['id', 'user_name', 'user_email', 'from_date', 'to_date', 'day_type', 'days_count', 'leave_type', 'inform_status', 'leave_reason',
    'vertical', 'remark', 'checker_remark', 'created_by_name', 'created_at'];
  const csv = `﻿${cols.join(',')}\r\n${rows.map((r) => cols.map((c) => cell(r[c])).join(',')).join('\r\n')}\r\n`;
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="leaves-${stamp}.csv"`);
  res.send(csv);
  return undefined;
}

const options = () => ({ dayTypes: DAY_TYPES, multiDayTypes: MULTI_DAY, leaveTypes: LEAVE_TYPES, informStatus: INFORM, reasons: REASONS });

// scope: also used by the legacy admin Leaves page (services/legacyAdmin/leaves.service.js)
module.exports = { list, get, users, create, update, remove, kpis, exportLeaves, options, daysCount, scope, SELECT, shape, DAY_TYPES, LEAVE_TYPES, INFORM, REASONS };
