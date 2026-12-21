'use strict';
/*
 * Item 142 (user 2026-12-21, sheet "Table" of projects_2026-12-18.xlsx): the 4 breakdown tables under "Status at a glance".
 *   GET /datatable/admin/overview/breakdown         { from, to, division_id, user_id, f, table?, fresh? }
 *   GET /datatable/admin/overview/breakdown/export  the same + table (one table) or all; Excel with the data behind it
 *
 * What is counted = the same rows as Status at a glance (same period by created date, division and person):
 *   project  not a draft; its vertical = the requested vertical; month / FY = the project end date
 *   task     version 1;   its vertical = the Task Manager Vertical; month / FY = the version 1 end date; pages = work pages
 *   change   version 2+;  its vertical = the Task Manager Vertical; month / FY = the change end date; pages = change pages
 * Every status counts, also cancelled (a cancelled change has 0 pages, as in the Changes list).
 * Creative user table: a project is counted in the row of every person who worked on it and once in the grand total.
 * f = {"master": {...}, "vertical": {...}, "creative": {...}, "requester": {...}, "division": {...}}: a table shows what fits
 * the master filters AND its own. The master sort counts until the table has its own sort.
 */
const ExcelJS = require('exceljs');
const { select } = require('../../utils/db');
const { E } = require('../../utils/errors');
const audit = require('../audit.service');
const PH = require('../../utils/phase');
const Mdl = require('./model');
const W = require('./work.service');
const COLUMNS = require('./gridColumns');
const { jobRoleId } = require('./common.service');

const NONE = 'Not assigned';
const NO_DATE = 'No end date';
const TABLES = {
  vertical: { title: 'Digilabs Vertical Wise Breakdown', sheet: 'Digilabs vertical', dims: [['vertical', 'Digilabs Vertical']] },
  creative: { title: 'Assigned Creative User Wise Breakdown', sheet: 'Creative user', dims: [['cu_vertical', 'CU Vertical'], ['cu', 'Assigned Creative User']] },
  requester: { title: 'Requester Assigned by Wise Breakdown', sheet: 'Requester', dims: [['requester', 'Requester Name']] },
  division: { title: 'Requester Division Wise Breakdown', sheet: 'Client division', dims: [['client_division', 'Client Division']] },
};
const FILTERS = ['fy', 'month', 'status', 'vertical', 'cu_vertical', 'cu', 'requester', 'client_division'];
const NUMS = ['projects', 'tasks', 'changes', 'task_pages', 'change_pages', 'pages', 'task_pct', 'change_pct'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// ---- the rows behind the numbers (kept for a moment, so a filter click does not read everything again)
const KEEP_MS = 2 * 60000; const KEEP_MAX = 12;
const cache = new Map();

async function facts(user, q) {
  const from = DATE.test(q.from || '') ? q.from : null;
  const to = DATE.test(q.to || '') ? q.to : null;
  const key = JSON.stringify([user.tenantId, user.id, from, to, q.division_id || null, q.user_id || null]);
  const hit = cache.get(key);
  if (hit && String(q.fresh) !== '1' && Date.now() - hit.at < KEEP_MS) return hit.data;
  const isAdmin = (await jobRoleId(user)) === 1;
  const scope = q.division_id || q.user_id ? { scope: JSON.stringify({ division_id: q.division_id, user_id: q.user_id }) } : {};
  const [m, routes] = await Promise.all([Mdl.load(user, scope, isAdmin),
    select(`SELECT request_type_id, CASE WHEN COUNT(*) = 1 THEN MIN(division_id) END AS division_id FROM request_type_divisions WHERE tenant_id = ? GROUP BY request_type_id`, [user.tenantId])]);
  const data = build(m, new Map(routes.map((r) => [Number(r.request_type_id), r.division_id])), from, to);
  for (const [k, v] of cache) if (Date.now() - v.at >= KEEP_MS) cache.delete(k);
  while (cache.size >= KEEP_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { at: Date.now(), data });
  return data;
}

function build(m, routes, from, to) {
  const created = (v) => (v ? Mdl.ist(Mdl.ms(v)).slice(0, 10) : null);
  const inRange = (v) => { const d = created(v); return !(from && (!d || d < from)) && !(to && (!d || d > to)); };
  const divName = (id) => (m.D.get(Number(id)) || {}).name || NONE;
  const when = (end) => ({ end, fy: end ? Mdl.fyOf(end) : NO_DATE, month: end ? Mdl.monthOf(end) : NO_DATE });
  const known = (v) => (!v || v === 'N/A' ? NONE : v);
  const all = new Map(); m.allTasksByWr.forEach((l) => l.forEach((t) => all.set(t.id, t)));

  const client = new Map(); // per project: who asked + which division + its end date
  const clientOf = (id) => {
    if (!client.has(id)) {
      const w = m.W.get(id);
      const x = w ? W.wrInfo(m, w) : null;
      client.set(id, { no: w ? w.request_no : null, project: w ? w.title : null, project_id: id,
        requester_id: w ? w.requester_user_id : 0, requester: known(x && x.requester && x.requester.name), client_division: known(x && x.clientDivision), wrEnd: x ? x.end : null });
    }
    return client.get(id);
  };
  const person = (cu, divId) => ({ cu_id: cu ? cu.id : 0, cu: cu ? cu.name : NONE, cu_vertical: cu ? known(m.verticalOf(cu, divId)) : NONE });
  const V1 = new Map();
  const v1Of = (t) => {
    if (!V1.has(t.id)) { const revs = m.revByTask.get(t.id) || []; const r1 = revs[0] || { id: null, revision_no: 1 }; V1.set(t.id, { revs, r1, vertical: known(W.managerColumns(m, t, r1).task_manager_vertical) }); }
    return V1.get(t.id);
  };

  const people = new Map(); // project -> the creative users of its tasks and changes
  const worked = (wid, p) => { if (!people.has(wid)) people.set(wid, new Map()); people.get(wid).set(`${p.cu_vertical}|${p.cu_id}`, p); };
  const tasks = []; const changes = [];
  for (const t of m.tasks) {
    const v = v1Of(t); const p = person(m.lastArtist(v.r1.id), t.handling_division_id);
    worked(t.work_request_id, p);
    if (!inRange(t.created_at)) continue;
    const end = Mdl.day(v.r1.end_date) || (v.revs.length > 1 ? null : Mdl.day(t.end_date));
    tasks.push({ kind: 'task', id: t.id, code: t.task_no, name: t.title, type: (m.TT.get(t.task_type_id) || {}).name || null, ...clientOf(t.work_request_id), ...p, vertical: v.vertical,
      status: W.v1Now(t).current_status, ...when(end), pages: m.pagesOf(t, v.r1, v.revs[1]) });
  }
  for (const r of m.changes) {
    const t = all.get(r.task_id); if (!t) continue;
    const v = v1Of(t); const p = person(m.lastArtist(r.id), t.handling_division_id);
    worked(t.work_request_id, p);
    if (!inRange(r.opened_at)) continue;
    changes.push({ kind: 'change', id: r.id, code: (m.crBy.get(r.id) || {}).change_no || null, version: `V${r.revision_no}`, task_id: t.id, task_no: t.task_no, name: t.title, type: (m.TT.get(t.task_type_id) || {}).name || null,
      ...clientOf(t.work_request_id), ...p, vertical: v.vertical, status: W.changeNow(t, r).current_status, ...when(Mdl.day(r.end_date)),
      pages: r.status === 'cancelled' ? 0 : m.pagesOf(t, r, v.revs[v.revs.indexOf(r) + 1]) });
  }
  const projects = m.wrs.filter((w) => w.status !== 'DRAFT' && inRange(w.created_at)).map((w) => {
    const c = clientOf(w.id);
    return { kind: 'project', id: w.id, code: w.request_no, name: w.title, type: (m.PT.get(w.project_type_id) || {}).name || null, ...c, vertical: divName(routes.get(Number(w.request_type_id)) || w.handling_division_id),
      status: PH.LABEL[PH.wrPhase(w, m.allTasksByWr.get(w.id) || [])], ...when(c.wrEnd), people: people.has(w.id) ? [...people.get(w.id).values()] : [person(null)] };
  });
  return { projects, tasks, changes, at: new Date().toISOString() };
}

// ---- filters, rows, totals
function readFilters(q) {
  let f = {};
  if (q.f) { try { f = JSON.parse(q.f); } catch (_) { f = null; } }
  if (!f || typeof f !== 'object' || Array.isArray(f)) throw E.badRequest('Invalid filters');
  const part = (k) => {
    const src = f[k] && typeof f[k] === 'object' ? f[k] : {};
    const out = {};
    for (const n of FILTERS) { const v = [].concat(src[n] || []).filter((x) => typeof x === 'string' && x).slice(0, 300); if (v.length) out[n] = new Set(v); }
    const search = typeof src.search === 'string' ? src.search.trim().toLowerCase().slice(0, 100) : '';
    const sort = src.sort && typeof src.sort === 'object' && typeof src.sort.key === 'string' ? { key: src.sort.key, dir: src.sort.dir === 'asc' ? 'asc' : 'desc' } : null;
    return { is: out, search, sort };
  };
  return Object.fromEntries(['master', ...Object.keys(TABLES)].map((k) => [k, part(k)]));
}

const PERSON = ['cu', 'cu_vertical'];
const fits = (x, is) => FILTERS.every((k) => !is[k] || is[k].has(x[k]));
// a project has several creative users: the ones that fit both filters
const peopleOf = (p, sets) => p.people.filter((c) => sets.every((is) => PERSON.every((k) => !is[k] || is[k].has(c[k]))));
const projectFits = (p, sets) => sets.every((is) => FILTERS.every((k) => PERSON.includes(k) || !is[k] || is[k].has(p[k]))) && peopleOf(p, sets).length > 0;

const blank = () => ({ projects: 0, tasks: 0, changes: 0, task_pages: 0, change_pages: 0 });
const finish = (r) => { const pages = r.task_pages + r.change_pages; return { ...r, pages, task_pct: pages ? r.task_pages / pages : null, change_pct: pages ? r.change_pages / pages : null }; };

function tableOf(name, d, f) {
  const def = TABLES[name];
  const sets = [f.master.is, f[name].is];
  const rowKey = { vertical: (x) => x.vertical, creative: (x) => `${x.cu_vertical}|${x.cu_id}`, requester: (x) => String(x.requester_id), division: (x) => x.client_division }[name];
  const label = (x) => def.dims.map(([k]) => x[k]);
  const words = f[name].search;
  const hit = (x) => !words || label(x).some((v) => String(v).toLowerCase().includes(words));
  const rows = new Map();
  const row = (x) => { const k = rowKey(x); if (!rows.has(k)) rows.set(k, { ...Object.fromEntries(def.dims.map(([n]) => [n, x[n]])), ...blank() }); return rows.get(k); };
  const total = blank();
  const used = { projects: [], tasks: [], changes: [] };
  for (const p of d.projects) {
    if (!projectFits(p, sets)) continue;
    const places = (name === 'creative' ? peopleOf(p, sets) : [p]).filter(hit);
    if (!places.length) continue;
    places.forEach((x) => { row(x).projects += 1; });
    total.projects += 1; used.projects.push(p);
  }
  for (const t of d.tasks) { if (!hit(t) || !sets.every((is) => fits(t, is))) continue; const r = row(t); r.tasks += 1; r.task_pages += t.pages; total.tasks += 1; total.task_pages += t.pages; used.tasks.push(t); }
  for (const c of d.changes) { if (!hit(c) || !sets.every((is) => fits(c, is))) continue; const r = row(c); r.changes += 1; r.change_pages += c.pages; total.changes += 1; total.change_pages += c.pages; used.changes.push(c); }

  const s = f[name].sort || f.master.sort || { key: 'pages', dir: 'desc' };
  const dims = def.dims.map(([k]) => k);
  // the master bar sorts by "name": the name column of each table
  const key = s.key === 'name' ? dims[dims.length - 1] : dims.includes(s.key) || NUMS.includes(s.key) ? s.key : 'pages';
  const sign = s.dir === 'asc' ? 1 : -1;
  const byText = (a, b, k) => String(a[k]).localeCompare(String(b[k]));
  const list = [...rows.values()].map(finish).sort((a, b) => {
    const [x, y] = [a[key], b[key]];
    if (x === NONE || y === NONE) { if (x !== y) return x === NONE ? 1 : -1; } // "Not assigned" stays last when sorted by name
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return (typeof x === 'number' ? x - y : byText(a, b, key)) * sign || dims.reduce((o, k) => o || byText(a, b, k), 0);
  });
  return { table: { key: name, title: def.title, dims: def.dims.map(([k, l]) => ({ key: k, label: l })), rows: list, total: finish(total), sort: { key, dir: s.dir } }, used };
}

const MONTHS = ['April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December', 'January', 'February', 'March', NO_DATE];
function optionsOf(d) {
  const every = [...d.projects, ...d.tasks, ...d.changes];
  const has = (k, list = every) => [...new Set(list.map((x) => x[k]))];
  const text = (list) => list.sort((a, b) => (a === NONE) - (b === NONE) || a.localeCompare(b));
  const work = [...d.tasks, ...d.changes, ...d.projects.flatMap((p) => p.people)];
  const months = new Set(has('month'));
  const statuses = new Set(has('status'));
  return {
    fy: has('fy').sort((a, b) => (a === NO_DATE) - (b === NO_DATE) || b.localeCompare(a)), month: MONTHS.filter((x) => months.has(x)),
    status: PH.PHASES.map((p) => p.label).filter((x) => statuses.has(x)), vertical: text(has('vertical')), cu_vertical: text(has('cu_vertical', work)), cu: text(has('cu', work)),
    requester: text(has('requester')), client_division: text(has('client_division')),
  };
}

const wanted = (q) => {
  if (!q.table || q.table === 'all') return Object.keys(TABLES);
  if (!Object.prototype.hasOwnProperty.call(TABLES, q.table)) throw E.badRequest('Unknown table');
  return [q.table];
};

async function data(user, q) {
  const f = readFilters(q); const names = wanted(q);
  const d = await facts(user, q);
  return { success: true, data: { tables: Object.fromEntries(names.map((n) => [n, tableOf(n, d, f).table])), options: optionsOf(d), refreshed_at: d.at } };
}

// ---- Excel: one sheet per table (as in the team's file) + the projects, tasks and changes behind the numbers
const FILTER_WORDS = { fy: 'Financial year', month: 'Month', status: 'Status', vertical: 'Digilabs vertical', cu_vertical: 'CU vertical', cu: 'Creative user', requester: 'Requester', client_division: 'Client division' };
const saying = (p) => [...Object.entries(p.is).map(([k, v]) => `${FILTER_WORDS[k]}: ${[...v].join(', ')}`), ...(p.search ? [`Search: ${p.search}`] : [])].join('; ');
const thin = { style: 'thin', color: { argb: 'FFD5D9E2' } };
const BORDER = { top: thin, left: thin, bottom: thin, right: thin };
const fill = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });

function tableSheet(wb, name, t, f, about) {
  const def = TABLES[name]; const n = def.dims.length; const last = n + 9;
  const ws = wb.addWorksheet(def.sheet, { views: [{ state: 'frozen', ySplit: 6, xSplit: n }] });
  ws.mergeCells(1, 1, 1, last); ws.getCell(1, 1).value = def.title; ws.getCell(1, 1).font = { bold: true, size: 14 };
  ws.mergeCells(2, 1, 2, last); ws.getCell(2, 1).value = about;
  ws.mergeCells(3, 1, 3, last); ws.getCell(3, 1).value = `Filters: ${[saying(f.master), saying(f[name])].filter(Boolean).join('; ') || 'none'}. Month and financial year = the end date of the project, task or change.`;
  [2, 3].forEach((r) => { ws.getCell(r, 1).font = { size: 10, color: { argb: 'FF667085' } }; ws.getCell(r, 1).alignment = { wrapText: true, vertical: 'top' }; });
  ws.getRow(3).height = 28;
  [['No. of Count', n + 1], ['No. of Works / Pages', n + 4], ['Percentage of No. of Works / Pages', n + 7]].forEach(([title, c]) => { ws.mergeCells(5, c, 5, c + 2); ws.getCell(5, c).value = title; });
  const head = [...def.dims.map((d) => d[1]), 'Project Count', 'Task Count', 'Change Count', 'Sum of No. of Task Pages', 'Sum of No. of Change Pages', 'Total No. of Works', '% No. of Task Pages', '% No. of Change Pages', 'Total'];
  ws.getRow(6).values = head;
  const values = (r, first) => [...first, r.projects, r.tasks, r.changes, r.task_pages, r.change_pages, r.pages, r.task_pct, r.change_pct, r.pages ? 1 : null].map((v) => (v === null ? '–' : v));
  t.rows.forEach((r) => ws.addRow(values(r, def.dims.map(([k]) => r[k]))));
  ws.addRow(values(t.total, ['Grand Total', ...Array(n - 1).fill('')]));
  const end = ws.rowCount;
  for (let i = 5; i <= end; i += 1) {
    for (let c = 1; c <= last; c += 1) {
      const cell = ws.getCell(i, c);
      if (i === 5 && c <= n) continue;
      cell.border = BORDER;
      cell.alignment = i < 7 ? { horizontal: 'center', vertical: 'middle', wrapText: true } : { horizontal: c <= n ? 'left' : 'right' };
      if (i < 7 || i === end) { cell.font = { bold: true }; cell.fill = fill(i < 7 ? 'FFE8E4FB' : 'FFF1F3F8'); }
      if (i > 6 && c > n) cell.numFmt = c > n + 6 ? '0.0%' : '#,##0';
    }
  }
  ws.getRow(6).height = 32;
  for (let c = 1; c <= last; c += 1) ws.getColumn(c).width = c <= n ? 32 : 15;
}

// item 143 (user 2026-12-21): the data sheets have every column of the Projects / Tasks / Changes tables (dates, TATs, counters ...),
// then what the breakdown adds. A TAT is text ("29h 10m") as in the page's own export: a duration format loses the days in some viewers.
function listSheet(wb, name, cols, extra, rows, facts) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  const all = [...cols, ...extra.map(([title, key]) => [`x_${key}`, title, 'text'])];
  ws.columns = all.map(([key, header, type]) => ({ key, header, width: type === 'name' ? 42 : Math.min(30, Math.max(12, header.length + 2)) }));
  const own = new Map(facts.map((x) => [Number(x.id), x]));
  const id = { 'Projects data': 'work_request_id', 'Tasks data': 'task_id', 'Changes data': 'issue_id' }[name];
  const cell = (type, v) => {
    if (v === null || v === undefined) return '';
    return ['number', 'money', 'id'].includes(type) && typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
  };
  for (const r of rows) {
    const x = own.get(Number(r[id])); if (!x) continue;
    ws.addRow({ ...Object.fromEntries(cols.map(([k, , type]) => [k, cell(type, r[k])])),
      ...Object.fromEntries(extra.map(([, k]) => [`x_${k}`, (k === 'who' ? x.people.map((p) => p.cu).join(', ') : x[k]) ?? ''])) });
  }
  ws.getRow(1).eachCell((c) => { c.font = { bold: true }; c.fill = fill('FFE8E4FB'); c.border = BORDER; });
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: all.length } };
}

async function exportExcel(user, q, res) {
  const f = readFilters(q); const names = wanted(q);
  const d = await facts(user, { ...q, fresh: '1' }); // a file is always made from the data of this moment
  const about = `Work created ${q.from || q.to ? `${q.from || 'from the start'} to ${q.to || 'today'}` : 'at any time'}${q.division_id || q.user_id ? ', for the division / person chosen on the page' : ''}. Made on ${Mdl.ist(Date.now()).slice(0, 16)} (IST).`;
  const wb = new ExcelJS.Workbook();
  const used = { projects: new Set(), tasks: new Set(), changes: new Set() };
  for (const n of names) {
    const out = tableOf(n, d, f);
    tableSheet(wb, n, out.table, f, about);
    Object.keys(used).forEach((k) => out.used[k].forEach((x) => used[k].add(x)));
  }
  const isAdmin = (await jobRoleId(user)) === 1; // cost columns: Super Admin only, as in the tables
  const gq = { limit: -1, page: 1, ...(q.division_id || q.user_id ? { scope: JSON.stringify({ division_id: q.division_id, user_id: q.user_id }) } : {}) };
  const [pr, tk, ch] = await Promise.all([W.projects(user, gq), W.tasks(user, gq), W.changes(user, gq)]);
  const cols = (k) => COLUMNS[k].filter((c) => isAdmin || c[3] !== 'admin');
  listSheet(wb, 'Projects data', cols('projects'), [['Project No.', 'code'], ['Digilabs Vertical', 'vertical'], ['Creative Users', 'who']], pr.data, [...used.projects]);
  listSheet(wb, 'Tasks data', cols('tasks'), [['Task No.', 'code'], ['Project No.', 'no'], ['Project Name', 'project']], tk.data, [...used.tasks]);
  listSheet(wb, 'Changes data', cols('changes'), [['Change No.', 'code'], ['Task No.', 'task_no'], ['Project No.', 'no'], ['Project Name', 'project']], ch.data, [...used.changes]);
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  await audit.logSafe('DATA.REPORT_EXPORTED', { accessType: 'export', resourceType: 'overview_breakdown', recordCount: used.projects.size + used.tasks.size + used.changes.size, exportFormat: 'xlsx',
    filters: { tables: names, from: q.from || null, to: q.to || null, division_id: q.division_id || null, user_id: q.user_id || null, ...Object.fromEntries(['master', ...names].map((k) => [k, saying(f[k])]).filter(([, v]) => v)) } });
  const day = Mdl.ist(Date.now()).slice(0, 10);
  res.attachment(`${names.length > 1 ? 'dmap-report' : `dmap-${names[0]}-breakdown`}_${day}.xlsx`).send(buf);
}

module.exports = { data, exportExcel };
