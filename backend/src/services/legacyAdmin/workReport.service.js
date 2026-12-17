'use strict';
/*
 * Item 36 phase E: the legacy Daily Report page (frontend/admin/work-report.html) on the new work_reports.
 * Writes go through services/workReport.service.js (same rules, WORK_REPORT.* events).
 * Who sees what (legacy rule, kept):
 *   Super Admin       every entry; adds for anyone (vertical -> employee), vertical "Operational" (no division)
 *   manager / lead    "My entries" + "Team entries" (?view=team: self + people sharing a division)
 *   everyone else     own entries
 * Legacy keys: employee_name = user name, no_of_work = quantity, task_type = task type name / operational task.
 * Excel: exceljs (same as legacy); Pivot report = legacy services/workReportPivot.js, unchanged.
 */
const ExcelJS = require('exceljs');
const { select } = require('../../utils/db');
const { E } = require('../../utils/errors');
const audit = require('../audit.service');
const reports = require('../workReport.service');
const G = require('./grid');
const { jobRoleId, isHead } = require('./common.service');
const { buildPivotWorkbook, addOverallSheet } = require('./workReportPivot');

const OPERATIONAL = 'Operational';
const OP_VERTICAL = 'operational';
const STATUSES = ['Completed', 'Ongoing', 'Upcoming'];
const WORK_TYPES = ['Task', 'Changes', OPERATIONAL];
const day = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v == null ? v : String(v).slice(0, 10));
const ist = (v) => {
  if (!v) return null;
  const d = new Date(String(v).replace(' ', 'T') + (String(v).endsWith('Z') ? '' : 'Z'));
  return Number.isNaN(d.getTime()) ? String(v) : new Date(d.getTime() + 330 * 60000).toISOString().replace('T', ' ').slice(0, 19);
};

async function who(user) {
  const r = await jobRoleId(user);
  return { admin: r === 1, manager: r === 2 || r === 3 };
}

// verticals: admin = every active creative (Digilabs) division; others = their first division
async function verticals(user, admin) {
  if (admin) {
    let rows = await select(`SELECT id, name AS title FROM divisions WHERE tenant_id = ? AND status = 'active' AND division_kind = 'creative' ORDER BY name, id`, [user.tenantId]);
    if (!rows.length) rows = await select(`SELECT id, name AS title FROM divisions WHERE tenant_id = ? AND status = 'active' ORDER BY name, id`, [user.tenantId]);
    return rows;
  }
  return select(`SELECT d.id, d.name AS title FROM division_members dm JOIN divisions d ON d.id = dm.division_id AND d.status = 'active'
                  WHERE dm.user_id = ? AND dm.valid_to IS NULL ORDER BY dm.is_primary DESC, dm.id`, [user.id]);
}

// task types per division (legacy: division -> request types -> project types -> task types)
async function taskTypesOf(user, divisionIds) {
  if (!divisionIds.length) return [];
  return select(`SELECT DISTINCT rtd.division_id, tt.id, tt.name AS task_type
                   FROM request_type_divisions rtd
                   JOIN request_type_project_types rtp ON rtp.request_type_id = rtd.request_type_id
                   JOIN project_type_task_types ptt ON ptt.project_type_id = rtp.project_type_id
                   JOIN task_types tt ON tt.id = ptt.task_type_id AND tt.status = 'active' AND tt.tenant_id = ?
                  WHERE rtd.division_id IN (${divisionIds.map(() => '?').join(',')}) ORDER BY tt.name, tt.id`, [user.tenantId, ...divisionIds]);
}

// the manager's team: self + everyone sharing one of their divisions
async function team(user) {
  if (await isHead(user)) { // item 105 (T2): every vertical
    return select(`SELECT DISTINCT u.id, u.name FROM division_members dm JOIN divisions d ON d.id = dm.division_id AND d.division_kind = 'creative'
                     JOIN users u ON u.id = dm.user_id AND u.deleted_at IS NULL WHERE d.tenant_id = ? AND dm.valid_to IS NULL
                   UNION SELECT id, name FROM users WHERE id = ? ORDER BY name, id`, [user.tenantId, user.id]);
  }
  return select(`SELECT DISTINCT u.id, u.name FROM division_members mine
                   JOIN division_members dm ON dm.division_id = mine.division_id AND dm.valid_to IS NULL
                   JOIN users u ON u.id = dm.user_id AND u.deleted_at IS NULL
                  WHERE mine.user_id = ? AND mine.valid_to IS NULL
                 UNION SELECT id, name FROM users WHERE id = ? ORDER BY name, id`, [user.id, user.id]);
}

async function options(user) {
  const { admin, manager } = await who(user);
  const me = await select('SELECT name FROM users WHERE id = ?', [user.id]);
  const all = await verticals(user, admin);
  let taskTypes = await taskTypesOf(user, all.map((d) => d.id));
  // non-admin: the first division that has task types (legacy profile())
  const division = admin ? null : all.find((d) => taskTypes.some((t) => t.division_id === d.id)) || all[0];
  const data = {
    employeeName: me[0] ? me[0].name : '', divisions: admin ? all : division ? [division] : [],
    taskTypes: admin ? taskTypes : taskTypes.filter((t) => division && t.division_id === division.id),
  };
  const tid = user.tenantId;
  if (admin) {
    data.reportDivisions = (await select(`SELECT DISTINCT division_id AS id, vertical AS title FROM work_reports WHERE tenant_id = ? AND deleted_at IS NULL ORDER BY title, id`, [tid]));
    data.reportEmployees = await select(`SELECT DISTINCT w.user_id AS id, u.name FROM work_reports w JOIN users u ON u.id = w.user_id WHERE w.tenant_id = ? AND w.deleted_at IS NULL ORDER BY u.name, w.user_id`, [tid]);
    data.reportTaskTypes = await select(`SELECT DISTINCT w.task_type_id AS id, COALESCE(tt.name, w.operational_task) AS task_type FROM work_reports w
                                           LEFT JOIN task_types tt ON tt.id = w.task_type_id WHERE w.tenant_id = ? AND w.deleted_at IS NULL ORDER BY task_type, id`, [tid]);
    const ids = all.map((d) => d.id);
    data.employees = ids.length ? await select(`SELECT DISTINCT u.id, u.name, dm.division_id FROM users u
        JOIN division_members dm ON dm.user_id = u.id AND dm.valid_to IS NULL
       WHERE u.tenant_id = ? AND u.status = 'active' AND u.deleted_at IS NULL AND dm.division_id IN (${ids.map(() => '?').join(',')})
       ORDER BY u.name, u.id, dm.division_id`, [tid, ...ids]) : [];
    data.activeUsers = await select(`SELECT id, name FROM users WHERE tenant_id = ? AND status = 'active' AND deleted_at IS NULL ORDER BY name, id`, [tid]);
  }
  if (manager) {
    data.team = await team(user);
    const mine = await verticals(user, false);
    data.editTaskTypes = await taskTypesOf(user, mine.map((d) => d.id));
    data.verticalTeam = data.divisions.length ? await select(`SELECT DISTINCT u.id, u.name FROM division_members dm JOIN users u ON u.id = dm.user_id
        WHERE dm.division_id = ? AND dm.valid_to IS NULL AND u.id <> ? AND u.status = 'active' AND u.deleted_at IS NULL ORDER BY u.name, u.id`,
    [data.divisions[0].id, user.id]) : [];
  }
  return { success: true, data: { ...data, userId: Number(user.id), admin, manager, statuses: STATUSES, workTypes: WORK_TYPES,
    operationalWorkType: OPERATIONAL, operationalTaskTypes: reports.OPERATIONAL_TASKS } };
}

// rows the caller may see, in legacy shape
async function rowsFor(user, q) {
  const { admin, manager } = await who(user);
  const w = ['w.tenant_id = ?', 'w.deleted_at IS NULL']; const p = [user.tenantId];
  if (!admin) {
    if (q.view === 'team') {
      if (!manager) throw E.forbidden('Only managers can view team entries', { code: 'SECURITY.PERMISSION_DENIED' });
      const ids = (await team(user)).map((u) => Number(u.id));
      w.push(`w.user_id IN (${ids.map(() => '?').join(',')})`); p.push(...ids);
    } else { w.push('w.user_id = ?'); p.push(user.id); }
  }
  const rows = await select(`SELECT w.id, w.division_id, w.vertical, w.user_id, u.name AS employee_name, w.work_name, w.work_type, w.task_type_id,
                                    COALESCE(tt.name, w.operational_task) AS task_type, w.start_date, w.end_date, w.quantity AS no_of_work,
                                    w.status, w.remark, w.created_at, w.updated_at
                               FROM work_reports w JOIN users u ON u.id = w.user_id LEFT JOIN task_types tt ON tt.id = w.task_type_id
                              WHERE ${w.join(' AND ')}`, p);
  return { admin, rows: rows.map((r) => ({ ...r, start_date: day(r.start_date), end_date: day(r.end_date), no_of_work: Number(r.no_of_work),
    created_at: ist(r.created_at), updated_at: ist(r.updated_at) })) };
}

const KEYS = ['id', 'division_id', 'vertical', 'user_id', 'employee_name', 'work_name', 'work_type', 'task_type_id', 'task_type', 'start_date', 'end_date',
  'no_of_work', 'status', 'remark', 'created_at', 'updated_at'];
// division_id 'operational' = no division (Operational vertical)
const exactMap = { division_id: (r) => (r.division_id === null ? OP_VERTICAL : r.division_id) };
function grid(rows, q) {
  return G.run(rows, q, { keys: KEYS, defaultSort: ['id', 'DESC'], exactMap,
    searchKeys: ['vertical', 'employee_name', 'work_name', 'work_type', 'task_type', 'status', 'remark', 'id'] });
}

async function data(user, q) {
  const { rows } = await rowsFor(user, q);
  const out = grid(rows, q);
  out.total = out.recordsFiltered; out.page = out.pagination.page; out.limit = out.pagination.limit;
  await audit.logSafe('DATA.REPORT_VIEWED', { entityType: 'report', entityLabel: 'Admin daily report',
    details: { page: 'work-report', view: q.view === 'team' ? 'team' : 'own', rows: out.recordsFiltered } });
  return out;
}

async function exportExcel(user, q, res) {
  const { rows } = await rowsFor(user, q);
  const all = grid(rows, { ...q, limit: -1, page: 1 }).data;
  const wb = new ExcelJS.Workbook();
  addOverallSheet(wb, all, 'Work reports');
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  await audit.logSafe('DATA.REPORT_EXPORTED', { entityType: 'report', entityLabel: 'Admin daily report', details: { page: 'work-report', rows: all.length, format: 'xlsx' } });
  res.attachment('work-reports.xlsx').send(buf);
}

// Super Admin pivot workbook (legacy exportPivot)
async function exportPivot(user, q, res) {
  const { admin, rows } = await rowsFor(user, q);
  if (!admin) throw E.forbidden('Only the Super Admin can download the pivot report', { code: 'SECURITY.PERMISSION_DENIED' });
  const DATE = /^\d{4}-\d{2}-\d{2}$/;
  const from = DATE.test(String(q.pivot_from || '')) ? q.pivot_from : null;
  const to = DATE.test(String(q.pivot_to || '')) ? q.pivot_to : from;
  if (!from || !to || from > to) throw E.badRequest('Choose the end date (or a from / to range) of the report');
  if ((Date.parse(to) - Date.parse(from)) / 864e5 > 366) throw E.badRequest('The report period can be at most one year');
  const allEntries = grid(rows, { ...q, limit: -1, page: 1 }).data;
  const periodEntries = allEntries.filter((e) => e.end_date >= from && e.end_date <= to);
  let exact = {};
  try { exact = q.col_exact ? JSON.parse(q.col_exact) : {}; } catch (_) { exact = {}; }
  const divisions = await verticals(user, true);
  const members = await select(`SELECT u.id, TRIM(u.name) AS name, d.id AS division_id, d.name AS vertical FROM users u
      JOIN division_members dm ON dm.user_id = u.id AND dm.valid_to IS NULL
      JOIN divisions d ON d.id = dm.division_id
     WHERE u.tenant_id = ? AND u.status = 'active' AND u.deleted_at IS NULL AND NULLIF(TRIM(u.name), '') IS NOT NULL
       AND dm.id = (SELECT MIN(dm2.id) FROM division_members dm2 WHERE dm2.user_id = u.id AND dm2.valid_to IS NULL
                     AND dm2.division_id IN (${divisions.map(() => '?').join(',') || 'NULL'}))
     ORDER BY u.name, u.id`, [user.tenantId, ...divisions.map((d) => d.id)]);
  const divisionFilter = Array.isArray(exact.division_id) ? exact.division_id.map(String) : null;
  const verticalFilter = Array.isArray(exact.vertical) ? exact.vertical : null;
  const userFilter = Array.isArray(exact.user_id) ? exact.user_id.map(Number) : null;
  const keep = (id, title) => (!divisionFilter || divisionFilter.includes(String(id))) && (!verticalFilter || verticalFilter.includes(title));
  const verticalNames = divisions.filter((d) => keep(d.id, d.title)).map((d) => d.title);
  const roster = members.filter((m) => keep(m.division_id, m.vertical) && (!userFilter || userFilter.includes(Number(m.id))));
  const absentIds = new Set((roster.length ? await select(`SELECT DISTINCT user_id FROM leaves WHERE tenant_id = ? AND deleted_at IS NULL
      AND day_type = 'Full day' AND from_date <= ? AND to_date >= ? AND user_id IN (${roster.map(() => '?').join(',')})`,
  [user.tenantId, from, to, ...roster.map((m) => m.id)]) : []).map((r) => Number(r.user_id)));
  const buf = await buildPivotWorkbook({ periodEntries, allEntries, roster, verticals: verticalNames, absentIds, from, to });
  await audit.logSafe('DATA.REPORT_EXPORTED', { entityType: 'report', entityLabel: 'Admin daily report pivot',
    details: { page: 'work-report', from, to, rows: allEntries.length, format: 'xlsx' } });
  res.attachment(`Daily work-report_${to}.xlsx`).send(buf);
}

// legacy body -> new body
function body(b, isEdit) {
  const op = b.work_type === OPERATIONAL;
  const out = {
    workName: b.work_name, workType: b.work_type, startDate: b.start_date, endDate: b.end_date,
    quantity: b.no_of_work === undefined ? undefined : Number(b.no_of_work), status: b.status, remark: b.remark,
  };
  if (op) out.operationalTask = b.task_type; else if (b.task_type_id !== undefined) out.taskTypeId = Number(b.task_type_id);
  if (!isEdit) {
    if (b.division_id !== undefined && b.division_id !== '') out.divisionId = b.division_id === OP_VERTICAL || b.division_id === null ? null : Number(b.division_id);
    if (b.user_id !== undefined && b.user_id !== null && b.user_id !== '') out.userId = Number(b.user_id);
  }
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}

async function create(user, b) {
  const r = await reports.create(user, body(b || {}, false));
  return { success: true, data: { id: r.id } };
}
async function update(user, id, b) {
  try {
    await reports.update(user, Number(id), body(b || {}, true));
  } catch (e) {
    if (e.code !== 'NO_CHANGE') throw e; // saving without a change is fine in the legacy page
  }
  return { success: true, data: { id: Number(id) } };
}
async function remove(user, id) {
  await reports.remove(user, Number(id), {});
  return { success: true };
}

module.exports = { options, data, exportExcel, exportPivot, create, update, remove };
