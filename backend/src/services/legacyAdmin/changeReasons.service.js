'use strict';
/*
 * Item 177 (user 2026-12-24): change reasons report (Dashboard > Reports > Change reasons).
 * One row per DONE change (V2, V3 ...: an end date, not cancelled). Filter by the completed date (End Date).
 *   change types = what the change was about (change_request_types; a change with 2 types counts once for each type)
 *   asked by     = Requester review / Requester after completion / Manager (change_requests.origin; filter)
 *   artist       = whose work was changed = the person who did the round before the change
 *   done by      = who did the change
 * Summary (from the filtered rows): by change type, brand, artist, division, asked by.
 * Who sees what: Dashboard scope (Super Admin all; a manager / Creative Lead their team). Logged: DATA.REPORT_VIEWED /
 * DATA.REPORT_EXPORTED.
 */
const ExcelJS = require('exceljs');
const { select } = require('../../utils/db');
const audit = require('../audit.service');
const G = require('./grid');
const Mdl = require('./model');
const { jobRoleId } = require('./common.service');
const { E } = require('../../utils/errors');

const { day, monthOf, fyOf } = Mdl;
const ASKED = { pmt_review: 'Requester review', post_completion: 'Requester after completion', manager_initiated: 'Manager' };
const NO_TYPE = 'Type not given';
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);

async function rowsOf(user, q) {
  const jr = await jobRoleId(user);
  if (![1, 2, 3].includes(jr)) throw E.forbidden('Only managers and the admin can open this report', { code: 'SECURITY.SCOPE_VIOLATION', area: 'legacy_admin.change_reasons' });
  const tn = Number(user.tenantId);
  const [m, crs, types] = await Promise.all([
    Mdl.load(user, q, jr === 1),
    select('SELECT id, revision_id, change_no, origin, reason FROM change_requests WHERE tenant_id = ? AND deleted_at IS NULL', [tn]),
    select(`SELECT crt.change_request_id, ct.name FROM change_request_types crt JOIN change_types ct ON ct.id = crt.change_type_id
             JOIN change_requests cr ON cr.id = crt.change_request_id AND cr.tenant_id = ? ORDER BY ct.name`, [tn]),
  ]);
  const crByRev = new Map(crs.map((c) => [c.revision_id, c]));
  const typesBy = new Map();
  types.forEach((t) => { if (!typesBy.has(t.change_request_id)) typesBy.set(t.change_request_id, []); typesBy.get(t.change_request_id).push(t.name); });
  const tasks = new Map(m.tasks.map((t) => [t.id, t]));
  const rows = [];
  for (const r of m.changes) {
    const t = tasks.get(r.task_id);
    if (!t || r.status === 'cancelled' || r.lstatus === 'cancelled') continue;
    const end = day(r.end_date);
    if (!end) continue; // not done yet
    const w = m.W.get(t.work_request_id) || {};
    const cr = crByRev.get(r.id) || {};
    const prev = (m.revByTask.get(t.id) || []).filter((x) => x.revision_no < r.revision_no).pop();
    const before = prev ? m.lastArtist(prev.id) : null; const did = m.lastArtist(r.id);
    const list = typesBy.get(cr.id) || [];
    rows.push({
      row_id: `${t.id}-${r.revision_no}`,
      change_no: cr.change_no || null, change_types: list.length ? list.join(', ') : NO_TYPE,
      asked_by: ASKED[cr.origin] || 'Requester review', reason: cr.reason ? String(cr.reason).slice(0, 300) : null,
      version: `V${r.revision_no}`, task_no: t.task_no || null, task_name: t.title,
      brand: String(w.brand || '').trim() || 'No brand', project_no: w.request_no || null, project_name: w.title || null,
      division: (m.D.get(t.handling_division_id) || {}).name || null, task_type: (m.TT.get(t.task_type_id) || {}).name || null,
      artist: before ? before.name : null, done_by: did ? did.name : null,
      end_date: end, month: `${monthOf(end)} ${end.slice(0, 4)}`, fy: fyOf(end),
    });
  }
  return rows;
}

// count per name; a cell "A, B" of change types counts for A and for B
function group(rows, key, split) {
  const g = new Map(); const seen = new Map(); // brand: one spelling per lower-case name
  for (const x of rows) {
    const names = split ? String(x[key]).split(', ') : [x[key] || '—'];
    for (const raw of names) {
      const k = String(raw).toLowerCase();
      if (!seen.has(k)) seen.set(k, raw);
      g.set(k, (g.get(k) || 0) + 1);
    }
  }
  return [...g.entries()].map(([k, n]) => ({ name: seen.get(k), changes: n, pct: pct(n, rows.length) })).sort((a, b) => b.changes - a.changes || a.name.localeCompare(b.name));
}

const run = (rows, q) => G.run(rows, q, {
  keys: Object.keys(rows[0] || { row_id: 1 }), defaultSort: ['end_date', 'DESC'],
  searchKeys: ['change_no', 'change_types', 'reason', 'task_no', 'task_name', 'brand', 'project_no', 'project_name', 'division', 'task_type', 'artist', 'done_by'],
  summary: (r) => ({
    changes: r.length, tasks: new Set(r.map((x) => x.task_no)).size,
    by_type: group(r, 'change_types', true), by_brand: group(r, 'brand'), by_artist: group(r.filter((x) => x.artist), 'artist'),
    by_division: group(r, 'division'), by_asked: group(r, 'asked_by'),
  }),
});

async function data(user, q) {
  const out = run(await rowsOf(user, q), q);
  await audit.logSafe('DATA.REPORT_VIEWED', { accessType: q.search ? 'search' : 'view', resourceType: 'change_reasons', recordCount: out.recordsFiltered,
    filters: { page: 'change-reasons', search: q.search || null, col_exact: q.col_exact || null, col_ranges: q.col_ranges || null, col_searches: q.col_searches || null } });
  return out;
}

const COLS = [['Change No.', 'change_no', 18], ['Change types', 'change_types', 30], ['Asked by', 'asked_by', 22], ['Reason', 'reason', 50], ['Version', 'version', 9],
  ['Task No.', 'task_no', 16], ['Task', 'task_name', 34], ['Brand', 'brand', 22], ['Project No.', 'project_no', 18], ['Project', 'project_name', 34],
  ['Division', 'division', 20], ['Task Type', 'task_type', 24], ['Artist (work changed)', 'artist', 22], ['Done by', 'done_by', 22], ['End Date', 'end_date'],
  ['Month', 'month'], ['Financial Year', 'fy']];

function sheet(wb, name, cols, rows) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = cols.map(([header, key, width]) => ({ header, key, width: width || 14 }));
  ws.getRow(1).font = { bold: true };
  rows.forEach((r) => ws.addRow(Object.fromEntries(cols.map(([, k]) => [k, r[k] === null || r[k] === undefined ? '' : r[k]]))));
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
}

// Excel of what the page shows: one sheet per breakdown + "Changes"
async function exportExcel(user, q, res) {
  const out = run(await rowsOf(user, q), { ...q, limit: -1, page: 1 });
  const s = out.summary; const wb = new ExcelJS.Workbook();
  [['By change type', 'Change type', s.by_type], ['By brand', 'Brand', s.by_brand], ['By artist', 'Artist (work changed)', s.by_artist],
    ['By division', 'Division', s.by_division], ['By asked by', 'Asked by', s.by_asked]]
    .forEach(([name, label, list]) => sheet(wb, name, [[label, 'name', 30], ['Changes', 'changes'], ['% of changes', 'pct']], list));
  sheet(wb, 'Changes', COLS, out.data);
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  await audit.logSafe('DATA.REPORT_EXPORTED', { accessType: 'export', resourceType: 'change_reasons', recordCount: out.data.length, exportFormat: 'xlsx',
    filters: { search: q.search || null, col_exact: q.col_exact || null, col_ranges: q.col_ranges || null, col_searches: q.col_searches || null } });
  res.attachment(`dmap-change-reasons_${Mdl.ist(Date.now()).slice(0, 10)}.xlsx`).send(buf);
}

module.exports = { data, exportExcel, ASKED };
