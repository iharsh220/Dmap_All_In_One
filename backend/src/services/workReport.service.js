'use strict';
/*
 * Daily work report (docs/WORK_REPORTS.md). Legacy rules, permission based (D-027 pattern):
 *   work_report.create  any scope   own entries: list / add / edit / delete
 *   work_report.view    tenant      view / export everyone's entries (admin, auditor)
 *   work_report.manage  division    view + add / edit / delete team entries; tenant = anyone + "Operational" vertical
 * Work types: Task / Changes (task_type_id) or Operational (operational_task from a fixed list).
 * Vertical (division) is fixed once saved; the employee of an entry never changes.
 * Events: WORK_REPORT.CREATED / UPDATED / DELETED (before / after),
 * DATA.REPORT_VIEWED (team list) / DATA.REPORT_EXPORTED.
 */
const { one, select, exec, insert, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const { checker, paging } = require('../utils/validate');
const rbac = require('./rbac.service');
const audit = require('./audit.service');

const WORK_TYPES = ['Task', 'Changes', 'Operational'];
const OPERATIONAL_TASKS = ['Meeting', 'MIS Report Creation', 'PPT Creation', 'R&D', 'Coordination'];
const STATUSES = ['Completed', 'Ongoing', 'Upcoming'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const FIELDS = ['user_id', 'division_id', 'task_type_id', 'operational_task', 'vertical', 'work_name', 'work_type', 'start_date', 'end_date', 'quantity', 'status', 'remark'];
const day = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v == null ? v : String(v).slice(0, 10));
const validDate = (s) => DATE.test(String(s || '')) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const deny = (perm, code = 'SECURITY.PERMISSION_DENIED') => E.forbidden(`You do not have permission: ${perm}`, { code, permissionCode: perm });
const has = async (actor, perm) => (await rbac.grants(actor, perm)).length > 0;
const tenantWide = async (actor, perm) => (await rbac.grants(actor, perm)).some((g) => ['tenant', 'platform'].includes(g.scope_type));

// user ids covered by a permission (division members); null = whole tenant
async function covered(actor, perm) {
  if (await tenantWide(actor, perm)) return null;
  if (!(await has(actor, perm))) return [];
  const divs = await rbac.visibleDivisions(actor, perm);
  if (!divs.length) return [];
  return (await select(`SELECT DISTINCT user_id FROM division_members WHERE tenant_id = ? AND valid_to IS NULL
                         AND division_id IN (${divs.map(() => '?').join(',')})`, [actor.tenantId, ...divs])).map((r) => Number(r.user_id));
}
// writable user ids: own (create) + team (manage); null = all
async function writable(actor) {
  const team = await covered(actor, 'work_report.manage');
  if (team === null) return null;
  const ids = new Set(team);
  if (await has(actor, 'work_report.create')) ids.add(Number(actor.id));
  if (!ids.size) throw deny('work_report.create');
  return [...ids];
}
const ok = (ids, uid) => ids === null || ids.includes(Number(uid));
// team READ access (legacy: artists see only their own entries even though ARTIST holds work_report.view):
// work_report.view at tenant scope = everyone; otherwise the team of work_report.manage; [] = none
async function readable(actor) {
  if (await tenantWide(actor, 'work_report.view')) return null;
  return covered(actor, 'work_report.manage');
}
async function roleOf(actor) {
  for (const p of ['work_report.manage', 'work_report.view', 'work_report.create']) { const g = (await rbac.grants(actor, p))[0]; if (g) return g.role_code; }
  return null;
}

const SELECT = `SELECT w.id, w.user_id, u.name AS user_name, w.division_id, w.vertical, w.task_type_id,
                       COALESCE(tt.name, w.operational_task) AS task_type, w.operational_task, w.work_name, w.work_type,
                       w.start_date, w.end_date, w.quantity, w.status, w.remark, w.created_at, w.updated_at
                  FROM work_reports w JOIN users u ON u.id = w.user_id LEFT JOIN task_types tt ON tt.id = w.task_type_id`;
const shape = (r) => r && ({ ...r, start_date: day(r.start_date), end_date: day(r.end_date) });

async function where(actor, q) {
  const view = q.view || 'own';
  const v = checker('filter');
  v.oneOf(view, 'view', ['own', 'team']);
  if (q.from) v.need(validDate(q.from), 'from must be YYYY-MM-DD');
  if (q.to) v.need(validDate(q.to), 'to must be YYYY-MM-DD');
  for (const k of ['userId', 'divisionId', 'taskTypeId']) if (q[k]) v.int(q[k], k);
  if (q.status) String(q.status).split(',').forEach((x) => v.oneOf(x.trim(), 'status', STATUSES));
  if (q.workType) String(q.workType).split(',').forEach((x) => v.oneOf(x.trim(), 'workType', WORK_TYPES));
  v.done();
  const w = ['w.tenant_id = ?', 'w.deleted_at IS NULL']; const p = [actor.tenantId];
  if (view === 'own') {
    if (!(await has(actor, 'work_report.create')) && !(await has(actor, 'work_report.view'))) throw deny('work_report.create');
    w.push('w.user_id = ?'); p.push(actor.id);
  } else {
    const ids = await readable(actor);
    if (ids !== null && !ids.length) throw deny('work_report.manage');
    if (ids !== null) { const all = [...new Set([...ids, Number(actor.id)])]; w.push(`w.user_id IN (${all.map(() => '?').join(',')})`); p.push(...all); }
  }
  if (q.userId) { w.push('w.user_id = ?'); p.push(Number(q.userId)); }
  if (q.divisionId) { w.push('w.division_id = ?'); p.push(Number(q.divisionId)); }
  if (q.taskTypeId) { w.push('w.task_type_id = ?'); p.push(Number(q.taskTypeId)); }
  if (q.from) { w.push('w.end_date >= ?'); p.push(q.from); }
  if (q.to) { w.push('w.start_date <= ?'); p.push(q.to); }
  for (const [k, col] of [['status', 'w.status'], ['workType', 'w.work_type']]) {
    if (!q[k]) continue; const vals = String(q[k]).split(',').map((x) => x.trim());
    w.push(`${col} IN (${vals.map(() => '?').join(',')})`); p.push(...vals);
  }
  if (q.q) { const like = `%${String(q.q).trim().slice(0, 100).replace(/[\\%_]/g, '\\$&')}%`; w.push('(w.work_name LIKE ? OR u.name LIKE ? OR w.remark LIKE ?)'); p.push(like, like, like); }
  const filters = Object.fromEntries(Object.entries({ view, ...q }).filter(([k, x]) => x !== undefined && x !== '' && !['limit', 'offset'].includes(k)));
  return { sql: w.join(' AND '), p, filters, view };
}

async function list(actor, q = {}) {
  const w = await where(actor, q);
  const { limit, offset } = paging(q);
  const [{ total }] = await select(`SELECT COUNT(*) AS total FROM work_reports w JOIN users u ON u.id = w.user_id WHERE ${w.sql}`, w.p);
  const items = (await select(`${SELECT} WHERE ${w.sql} ORDER BY w.start_date DESC, w.id DESC LIMIT ? OFFSET ?`, [...w.p, limit, offset])).map(shape);
  if (w.view === 'team') await audit.logEvent('DATA.REPORT_VIEWED', { accessType: 'search', resourceType: 'work_report', recordCount: items.length, filters: w.filters, roleCode: await roleOf(actor) });
  return { items, total: Number(total), limit, offset };
}

async function get(actor, id) {
  const row = shape(await one(`${SELECT} WHERE w.id = ? AND w.tenant_id = ? AND w.deleted_at IS NULL`, [id, actor.tenantId]));
  const canRead = row && (Number(row.user_id) === Number(actor.id) || ok(await readable(actor), row.user_id));
  if (!canRead) throw E.notFound('Work report');
  const js = (x) => (typeof x === 'string' ? JSON.parse(x) : x);
  const history = await select(`SELECT id, occurred_at, event_code, actor_user_id, actor_name, changed_fields, before_data, after_data, reason
                                  FROM audit_logs WHERE tenant_id = ? AND entity_type = 'work_report' AND entity_id = ? ORDER BY id`, [actor.tenantId, id]);
  return { ...row, history: history.map((h) => ({ id: h.id, occurred_at: h.occurred_at, event_code: h.event_code, actor_user_id: h.actor_user_id,
    actor_name: h.actor_name, reason: h.reason, changed_fields: js(h.changed_fields), before: js(h.before_data), after: js(h.after_data) })) };
}

async function options(actor) {
  const ids = await writable(actor);
  const divisions = await select(`SELECT DISTINCT d.id, d.name FROM division_members dm JOIN divisions d ON d.id = dm.division_id
                                   WHERE dm.user_id = ? AND dm.valid_to IS NULL AND d.status = 'active' ORDER BY d.name`, [actor.id]);
  const taskTypes = await select("SELECT id, name FROM task_types WHERE tenant_id = ? AND status = 'active' ORDER BY name", [actor.tenantId]);
  const w = ["u.tenant_id = ?", "u.status = 'active'", 'u.deleted_at IS NULL']; const p = [actor.tenantId];
  if (ids !== null) { w.push(`u.id IN (${ids.map(() => '?').join(',')})`); p.push(...ids); }
  const users = await select(`SELECT u.id, u.name FROM users u WHERE ${w.join(' AND ')} ORDER BY u.name LIMIT 500`, p);
  return { workTypes: WORK_TYPES, operationalTasks: OPERATIONAL_TASKS, statuses: STATUSES, divisions, taskTypes, users,
    canUseOperationalVertical: ids === null };
}

// body -> row. cur = existing row (edit) or null (create)
async function toRow(actor, b, cur, ownerId, allIds) {
  const v = checker('work report');
  const m = (k, col) => (b[k] !== undefined ? b[k] : cur ? cur[col] : undefined);
  const row = { work_name: m('workName', 'work_name'), work_type: m('workType', 'work_type'), start_date: m('startDate', 'start_date'),
    end_date: m('endDate', 'end_date'), quantity: m('quantity', 'quantity'), status: m('status', 'status'), remark: m('remark', 'remark') };
  if (row.start_date && !row.end_date) row.end_date = row.start_date;
  v.str(row.work_name, 'workName', { required: true, max: 4000 }).oneOf(row.work_type, 'workType', WORK_TYPES, { required: true })
    .oneOf(row.status, 'status', STATUSES, { required: true }).str(row.remark, 'remark', { max: 4000 });
  v.need(validDate(day(row.start_date)), 'startDate is required (YYYY-MM-DD)').need(validDate(day(row.end_date)), 'endDate must be YYYY-MM-DD');
  v.need(Number.isInteger(Number(row.quantity)) && Number(row.quantity) >= 1 && Number(row.quantity) <= 100000, 'quantity must be a whole number 1-100000');
  if (cur && b.divisionId !== undefined && (b.divisionId === null ? null : Number(b.divisionId)) !== (cur.division_id === null ? null : Number(cur.division_id))) {
    v.errors.push('The vertical (division) of an existing entry cannot be changed');
  }
  // division: kept on edit; create: given, or the owner's primary division; null only for tenant-wide managers (Operational vertical)
  let divisionId = cur ? cur.division_id : b.divisionId;
  if (!cur && (divisionId === undefined || divisionId === '')) {
    const d = await one('SELECT division_id FROM division_members WHERE user_id = ? AND valid_to IS NULL ORDER BY is_primary DESC, id LIMIT 1', [ownerId]);
    divisionId = d ? d.division_id : undefined;
  }
  let vertical = cur ? cur.vertical : null;
  if (!cur) {
    if (divisionId === null || divisionId === undefined) {
      if (allIds !== null || divisionId === undefined) v.errors.push('divisionId is required');
      vertical = 'Operational';
    } else {
      const d = await one(`SELECT d.name, EXISTS(SELECT 1 FROM division_members dm WHERE dm.division_id = d.id AND dm.user_id = ? AND dm.valid_to IS NULL) AS member
                             FROM divisions d WHERE d.id = ? AND d.tenant_id = ?`, [ownerId, divisionId, actor.tenantId]);
      if (!d) v.errors.push('divisionId: unknown division');
      else if (!Number(d.member)) v.errors.push('The employee is not a member of this division');
      else vertical = d.name;
    }
  }
  let taskTypeId = null; let operationalTask = null;
  if (row.work_type === 'Operational') {
    operationalTask = b.operationalTask !== undefined ? b.operationalTask : cur && cur.operational_task;
    v.oneOf(operationalTask, 'operationalTask', OPERATIONAL_TASKS, { required: true });
  } else {
    taskTypeId = b.taskTypeId !== undefined ? b.taskTypeId : cur && cur.task_type_id;
    v.int(taskTypeId, 'taskTypeId', { required: true });
    if (taskTypeId && Number(taskTypeId) > 0) v.need(await one("SELECT id FROM task_types WHERE id = ? AND tenant_id = ? AND status = 'active'", [taskTypeId, actor.tenantId]), 'taskTypeId: unknown or inactive task type');
  }
  // B-17 (user 2026-12-17): work that is done or going on cannot be in the future; "Upcoming" may
  const today = require('../utils/leadTime').todayIndia();
  if (row.status !== 'Upcoming' && day(row.start_date) > today) v.errors.push(`startDate cannot be in the future (today is ${today}); use the status "Upcoming"`);
  if (row.status === 'Completed' && day(row.end_date) > today) v.errors.push(`endDate of completed work cannot be in the future (today is ${today})`);
  v.done();
  if (day(row.end_date) < day(row.start_date)) throw E.badRequest('Invalid work report', ['endDate must not be before startDate']);
  return { division_id: divisionId === undefined ? null : divisionId, vertical: String(vertical).slice(0, 100), task_type_id: taskTypeId ? Number(taskTypeId) : null,
    operational_task: operationalTask, work_name: String(row.work_name).trim(), work_type: row.work_type, start_date: day(row.start_date),
    end_date: day(row.end_date), quantity: Number(row.quantity), status: row.status,
    remark: row.remark === null || row.remark === undefined || String(row.remark).trim() === '' ? null : String(row.remark).trim() };
}
const pick = (r) => Object.fromEntries(FIELDS.filter((k) => k in r).map((k) => [k, k.endsWith('_date') ? day(r[k]) : r[k]]));

async function create(actor, b = {}) {
  const ownerId = b.userId === undefined || b.userId === null || b.userId === '' ? Number(actor.id) : Number(b.userId);
  if (!Number.isInteger(ownerId) || ownerId < 1) throw E.badRequest('Invalid work report', ['userId must be a positive id']);
  const ids = await writable(actor);
  if (!ok(ids, ownerId)) throw deny('work_report.manage', 'SECURITY.SCOPE_VIOLATION');
  const emp = await one("SELECT id, name, status FROM users WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL", [ownerId, actor.tenantId]);
  if (!emp) throw E.notFound('Employee');
  if (emp.status !== 'active') throw E.badRequest('Invalid work report', ['This employee is not active']);
  const row = await toRow(actor, b, null, ownerId, ids);
  return tx(async (t) => {
    const id = await insert('work_reports', { tenant_id: actor.tenantId, user_id: ownerId, ...row }, t);
    await audit.logEvent('WORK_REPORT.CREATED', { entityType: 'work_report', entityId: id, entityLabel: `${emp.name}: ${row.work_name}`.slice(0, 255),
      divisionId: row.division_id, roleCode: await roleOf(actor), after: { user_id: ownerId, ...pick(row) }, metadata: { on_behalf: ownerId !== Number(actor.id) } }, t);
    return { id, user_id: ownerId, user_name: emp.name, ...row };
  });
}

async function update(actor, id, b = {}) {
  if (!(Number.isInteger(Number(id)) && Number(id) > 0)) throw E.notFound('Work report');
  if (b.userId !== undefined && b.userId !== null) throw E.badRequest('Invalid work report', ['The employee of an entry cannot change']);
  const ids = await writable(actor);
  return tx(async (t) => {
    const cur = await one('SELECT * FROM work_reports WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL FOR UPDATE', [id, actor.tenantId], t);
    if (!cur || !ok(ids, cur.user_id)) throw E.notFound('Work report');
    const row = await toRow(actor, b, cur, cur.user_id, ids);
    const before = pick(cur); const after = pick({ ...cur, ...row });
    const changed = FIELDS.filter((k) => String(before[k] ?? '') !== String(after[k] ?? ''));
    if (!changed.length) throw E.conflict('Nothing to change', 'NO_CHANGE');
    await exec(`UPDATE work_reports SET ${Object.keys(row).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...Object.values(row), id], t);
    await audit.logEvent('WORK_REPORT.UPDATED', { entityType: 'work_report', entityId: id, entityLabel: String(after.work_name).slice(0, 255), divisionId: cur.division_id,
      roleCode: await roleOf(actor), changedFields: changed, before: Object.fromEntries(changed.map((k) => [k, before[k]])),
      after: Object.fromEntries(changed.map((k) => [k, after[k]])), reason: b.reason ? String(b.reason).slice(0, 500) : null }, t);
    return { id, ...after, changed };
  });
}

async function remove(actor, id, b = {}) {
  if (!(Number.isInteger(Number(id)) && Number(id) > 0)) throw E.notFound('Work report');
  const ids = await writable(actor);
  return tx(async (t) => {
    const cur = await one('SELECT * FROM work_reports WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL FOR UPDATE', [id, actor.tenantId], t);
    if (!cur || !ok(ids, cur.user_id)) throw E.notFound('Work report');
    await exec('UPDATE work_reports SET deleted_at = UTC_TIMESTAMP(3) WHERE id = ?', [id], t);
    await audit.logEvent('WORK_REPORT.DELETED', { entityType: 'work_report', entityId: id, entityLabel: String(cur.work_name).slice(0, 255), divisionId: cur.division_id,
      roleCode: await roleOf(actor), before: pick(cur), reason: b.reason ? String(b.reason).slice(0, 500) : null }, t);
    return { id, deleted: true };
  });
}

const MAX_EXPORT = 10000;
const cell = (x) => { let s = x == null ? '' : String(x); if (/^[=+\-@]/.test(s)) s = `'${s}`; return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
async function exportReports(actor, q, res) {
  const format = q.format || 'csv';
  if (!['csv', 'json'].includes(format)) throw E.badRequest('Invalid export', ['format must be csv or json']);
  const w = await where(actor, q);
  const rows = (await select(`${SELECT} WHERE ${w.sql} ORDER BY w.start_date DESC, w.id DESC LIMIT ?`, [...w.p, MAX_EXPORT + 1])).map(shape);
  const truncated = rows.length > MAX_EXPORT; if (truncated) rows.pop();
  await audit.logEvent('DATA.REPORT_EXPORTED', { accessType: 'export', resourceType: 'work_report', recordCount: rows.length, exportFormat: format,
    filters: { ...w.filters, truncated }, roleCode: await roleOf(actor) });
  res.set('X-Export-Rows', String(rows.length)); res.set('X-Export-Truncated', String(truncated));
  if (format === 'json') return { items: rows, truncated };
  const cols = ['id', 'user_name', 'vertical', 'work_name', 'work_type', 'task_type', 'start_date', 'end_date', 'quantity', 'status', 'remark', 'created_at'];
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="work-report-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(`﻿${cols.join(',')}\r\n${rows.map((r) => cols.map((c) => cell(r[c])).join(',')).join('\r\n')}\r\n`);
  return undefined;
}

module.exports = { list, get, options, create, update, remove, exportReports, OPERATIONAL_TASKS };
