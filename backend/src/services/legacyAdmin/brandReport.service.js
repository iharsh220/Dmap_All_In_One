'use strict';
/*
 * Item 176 (user 2026-12-24): brand-wise report on the Dashboard (Reports > Brand report).
 * One row per round of work that is DONE (new task = round 1, every change = a later round): it has an end date and is
 * not cancelled. The page filters these rows (completed date = end date, division, brand, ...) and the summary groups
 * them per brand:
 *   projects      = different projects with done work in the rows
 *   tasks/changes = done new tasks / done changes
 *   on time       = end date on or before the deadline of that round; late = after it; no deadline = not counted in the %
 *   change rounds = for the done new tasks: how many changes were asked on them so far (not cancelled), on average
 * Brand = the project's brand; "Pfizer" and "pfizer " are one brand; no brand = "No brand".
 * Who sees what: Dashboard scope (Super Admin all; a manager / Creative Lead their team). Logged: DATA.REPORT_VIEWED /
 * DATA.REPORT_EXPORTED.
 */
const ExcelJS = require('exceljs');
const audit = require('../audit.service');
const G = require('./grid');
const Mdl = require('./model');
const { jobRoleId } = require('./common.service');
const { E } = require('../../utils/errors');

const { day, monthOf, fyOf } = Mdl;
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
const NO_BRAND = 'No brand';
const dayMs = (d) => Date.parse(`${d}T00:00:00Z`);

async function rowsOf(user, q) {
  const jr = await jobRoleId(user);
  if (![1, 2, 3].includes(jr)) throw E.forbidden('Only managers and the admin can open this report', { code: 'SECURITY.SCOPE_VIOLATION', area: 'legacy_admin.brand_report' });
  const m = await Mdl.load(user, q, jr === 1);
  const changeIds = new Set(m.changes.map((r) => r.id));
  const spelling = new Map(); // lower-case brand -> first spelling seen
  const rows = [];
  for (const t of m.tasks) {
    const w = m.W.get(t.work_request_id) || {};
    const raw = String(w.brand || '').trim();
    const key = raw.toLowerCase();
    if (raw && !spelling.has(key)) spelling.set(key, raw);
    const revs = m.revByTask.get(t.id) || [];
    const changesAsked = revs.filter((r) => r.revision_no > 1 && r.status !== 'cancelled' && r.lstatus !== 'cancelled').length;
    for (const r of revs) {
      const first = r.revision_no === 1;
      if (!first && !changeIds.has(r.id)) continue; // a change outside this user's scope
      if (r.status === 'cancelled' || r.lstatus === 'cancelled' || (first && t.status === 'CANCELLED')) continue;
      const end = day(r.end_date) || (first ? day(t.end_date) : null);
      if (!end) continue; // not done yet
      const deadline = day(r.deadline) || (first ? day(t.deadline) : null);
      const late = deadline && end > deadline ? Math.round((dayMs(end) - dayMs(deadline)) / 86400000) : 0;
      rows.push({
        row_id: `${t.id}-${r.revision_no}`,
        brand: raw ? key : '', kind: first ? 'New task' : 'Change', version: `V${r.revision_no}`,
        task_no: t.task_no || null, task_name: t.title, change_no: first ? null : (m.crBy.get(r.id) || {}).change_no || null,
        project_no: w.request_no || null, project_name: w.title || null,
        division: (m.D.get(t.handling_division_id) || {}).name || null,
        task_type: (m.TT.get(t.task_type_id) || {}).name || null,
        deadline, end_date: end,
        on_time: !deadline ? 'No deadline' : late > 0 ? 'Late' : 'On time', days_late: late,
        changes_asked: first ? changesAsked : null,
        month: `${monthOf(end)} ${end.slice(0, 4)}`, fy: fyOf(end),
      });
    }
  }
  rows.forEach((x) => { x.brand = x.brand ? spelling.get(x.brand) : NO_BRAND; });
  return rows;
}

// per brand, from the rows left after the page filters
function byBrand(rows) {
  const g = new Map();
  for (const x of rows) {
    if (!g.has(x.brand)) g.set(x.brand, { brand: x.brand, projects: new Set(), tasks: 0, changes: 0, on_time: 0, late: 0, no_deadline: 0, days_late: 0, changes_asked: 0 });
    const a = g.get(x.brand);
    if (x.project_no) a.projects.add(x.project_no);
    if (x.kind === 'New task') { a.tasks += 1; a.changes_asked += x.changes_asked || 0; } else a.changes += 1;
    if (x.on_time === 'On time') a.on_time += 1; else if (x.on_time === 'Late') { a.late += 1; a.days_late += x.days_late; } else a.no_deadline += 1;
  }
  return [...g.values()].map((a) => ({
    brand: a.brand, projects: a.projects.size, tasks: a.tasks, changes: a.changes, done: a.tasks + a.changes,
    on_time: a.on_time, late: a.late, no_deadline: a.no_deadline, on_time_pct: pct(a.on_time, a.on_time + a.late),
    avg_days_late: a.late ? Math.round((a.days_late / a.late) * 10) / 10 : 0,
    avg_changes: a.tasks ? Math.round((a.changes_asked / a.tasks) * 10) / 10 : 0,
    days_late_total: a.days_late, changes_asked: a.changes_asked, // for the Total row of the page
  })).sort((a, b) => b.done - a.done || a.brand.localeCompare(b.brand));
}

const run = (rows, q) => G.run(rows, q, {
  keys: Object.keys(rows[0] || { row_id: 1 }), defaultSort: ['end_date', 'DESC'],
  searchKeys: ['brand', 'project_no', 'project_name', 'task_no', 'task_name', 'change_no', 'task_type', 'division'],
  summary: (r) => {
    const onTime = r.filter((x) => x.on_time === 'On time').length; const late = r.filter((x) => x.on_time === 'Late').length;
    return { rounds: r.length, brands: new Set(r.map((x) => x.brand)).size, on_time: onTime, late, on_time_pct: pct(onTime, onTime + late),
      projects: new Set(r.map((x) => x.project_no).filter(Boolean)).size, by_brand: byBrand(r) };
  },
});

async function data(user, q) {
  const out = run(await rowsOf(user, q), q);
  await audit.logSafe('DATA.REPORT_VIEWED', { accessType: q.search ? 'search' : 'view', resourceType: 'brand_report', recordCount: out.recordsFiltered,
    filters: { page: 'brand-report', search: q.search || null, col_exact: q.col_exact || null, col_ranges: q.col_ranges || null, col_searches: q.col_searches || null } });
  return out;
}

const BRAND_COLS = [['Brand', 'brand', 28], ['Projects', 'projects'], ['Tasks done', 'tasks'], ['Changes done', 'changes'], ['Total done', 'done'],
  ['On time', 'on_time'], ['Late', 'late'], ['No deadline', 'no_deadline'], ['On time %', 'on_time_pct'], ['Avg days late', 'avg_days_late'],
  ['Avg changes per task', 'avg_changes', 20]];
const WORK_COLS = [['Brand', 'brand', 24], ['Type', 'kind'], ['Version', 'version', 9], ['Task No.', 'task_no', 16], ['Task', 'task_name', 34], ['Change No.', 'change_no', 16],
  ['Project No.', 'project_no', 18], ['Project', 'project_name', 34], ['Division', 'division', 20], ['Task Type', 'task_type', 24], ['Deadline', 'deadline'],
  ['End Date', 'end_date'], ['On time', 'on_time'], ['Days late', 'days_late'], ['Changes asked on the task', 'changes_asked', 22], ['Month', 'month'], ['Financial Year', 'fy']];

function sheet(wb, name, cols, rows) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = cols.map(([header, key, width]) => ({ header, key, width: width || 14 }));
  ws.getRow(1).font = { bold: true };
  rows.forEach((r) => ws.addRow(Object.fromEntries(cols.map(([, k]) => [k, r[k] === null || r[k] === undefined ? '' : r[k]]))));
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
}

// Excel of what the page shows (same filters): "By brand" + "Work" (every done task / change)
async function exportExcel(user, q, res) {
  const out = run(await rowsOf(user, q), { ...q, limit: -1, page: 1 });
  const brands = out.summary.by_brand;
  const wb = new ExcelJS.Workbook();
  sheet(wb, 'By brand', BRAND_COLS, brands);
  sheet(wb, 'Work', WORK_COLS, out.data);
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  await audit.logSafe('DATA.REPORT_EXPORTED', { accessType: 'export', resourceType: 'brand_report', recordCount: out.data.length, exportFormat: 'xlsx',
    filters: { search: q.search || null, col_exact: q.col_exact || null, col_ranges: q.col_ranges || null, col_searches: q.col_searches || null, brands: brands.length } });
  res.attachment(`dmap-brand-report_${Mdl.ist(Date.now()).slice(0, 10)}.xlsx`).send(buf);
}

module.exports = { data, exportExcel, byBrand };
