'use strict';
/*
 * Item 122 (user 2026-12-18): after the legacy migration, an Excel list of every task and change
 * that has no start date, no end date or no work-page count (legacy task_count = quantity).
 * "Gap now?" = Yes only when the work is at the step where the value is due (start: started; end + work pages: submitted).
 *   Sheet "Tasks"   = the first version (V1) of each task
 *   Sheet "Changes" = every later version (V2, V3 ...)
 *   Sheet "Fixes done" = what part 09 changed (old value -> new value), from migration_issues
 * Read-only: only SELECTs. Cancelled / deleted rows are left out (nothing is expected from them).
 * "Data source" = Old D-Map (row came from the legacy DB, via legacy_id_mappings) or New D-Map.
 */
const ExcelJS = require('exceljs');

const STARTED = ['IN_PROGRESS', 'MANAGER_REVIEW', 'MANAGER_REWORK', 'PMT_REVIEW', 'CHANGES_REQUESTED', 'CHANGE_ACCEPTED', 'COMPLETED'];
const SUBMITTED = ['MANAGER_REVIEW', 'PMT_REVIEW', 'COMPLETED'];

// one row per version (round); quantity of V1 = tasks.quantity, of V2+ = change_requests.quantity
const SQL = `
SELECT w.request_no AS project_no, w.title AS project, w.status AS project_status,
       d.name AS vertical, mu.name AS manager,
       t.id AS task_id, t.task_no, t.title AS task, t.status AS task_status, t.current_revision_no,
       r.revision_no, r.status AS round_status, r.start_date, r.end_date, r.deadline,
       c.change_no, c.status AS change_status,
       CASE WHEN r.revision_no = 1 THEN t.quantity ELSE c.quantity END AS work_count,
       (SELECT COUNT(*) FROM submissions s WHERE s.revision_id = r.id) AS submissions,
       mt.legacy_id AS legacy_task_id, mc.legacy_id AS legacy_change_id
  FROM task_revisions r
  JOIN tasks t ON t.id = r.task_id AND t.deleted_at IS NULL AND t.status <> 'CANCELLED'
  JOIN work_requests w ON w.id = t.work_request_id AND w.deleted_at IS NULL AND w.status NOT IN ('CANCELLED','REJECTED','DRAFT')
  LEFT JOIN divisions d ON d.id = t.handling_division_id
  LEFT JOIN users mu ON mu.id = t.responsible_manager_id
  LEFT JOIN change_requests c ON c.revision_id = r.id AND c.deleted_at IS NULL
  LEFT JOIN legacy_id_mappings mt ON mt.legacy_table = 'tasks' AND mt.target_table = 'tasks' AND mt.target_id = t.id
  LEFT JOIN legacy_id_mappings mc ON mc.legacy_table = 'issue_assignments' AND mc.target_table = 'task_revisions' AND mc.target_id = r.id
 WHERE r.status <> 'cancelled' AND (c.id IS NULL OR c.status NOT IN ('CANCELLED','REJECTED'))
   AND (r.start_date IS NULL OR r.end_date IS NULL OR COALESCE(CASE WHEN r.revision_no = 1 THEN t.quantity ELSE c.quantity END, 0) = 0)
 ORDER BY w.request_no, t.task_no, r.revision_no`;

// what the row should already have at its stage ("Yes" = a real gap, "Not yet" = the work has not reached that step)
function stage(x) {
  const current = Number(x.revision_no) === Number(x.current_revision_no);
  const done = x.round_status === 'completed';
  const started = done || Number(x.submissions) > 0 || (current && STARTED.includes(x.task_status));
  const submitted = done || Number(x.submissions) > 0 || (current && SUBMITTED.includes(x.task_status));
  const miss = [];
  if (!x.start_date) miss.push(['Start date', started]);
  if (!x.end_date) miss.push(['End date', submitted]);
  if (!Number(x.work_count)) miss.push(['Work pages', submitted]); // typed on submit: due once the work is sent
  return { missing: miss.map((m) => m[0]).join(', '), should: miss.some((m) => m[1]) ? 'Yes' : 'Not yet' };
}

const COLS = [
  ['Data source', 13], ['Project no', 16], ['Project', 34], ['Project status', 16], ['Vertical', 18], ['Manager', 20],
  ['Task no', 18], ['Task', 34], ['Task status', 18], ['Version', 9], ['Change no', 16], ['Round status', 12],
  ['Start date', 12], ['End date', 12], ['Deadline', 12], ['Work pages', 11], ['Missing', 28], ['Gap now?', 10], ['Old D-Map id', 13],
];

function sheet(wb, name, rows) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = COLS.map(([header, width]) => ({ header, width }));
  ws.getRow(1).font = { bold: true };
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLS.length } };
  for (const x of rows) {
    const s = stage(x);
    const legacy = Number(x.revision_no) === 1 ? x.legacy_task_id : (x.legacy_change_id || null);
    ws.addRow([x.legacy_task_id ? 'Old D-Map' : 'New D-Map', x.project_no, x.project, x.project_status, x.vertical || '', x.manager || '',
      x.task_no, x.task, x.task_status, `V${x.revision_no}`, x.change_no || '', x.round_status,
      x.start_date || '', x.end_date || '', x.deadline || '', Number(x.work_count) || 0, s.missing, s.should, legacy ? Number(legacy) : '']);
  }
  return ws;
}

async function gapsWorkbook(conn) {
  const [rows] = await conn.query(SQL);
  const tasks = rows.filter((x) => Number(x.revision_no) === 1);
  const changes = rows.filter((x) => Number(x.revision_no) > 1);
  const [fixes] = await conn.query(`SELECT legacy_table, legacy_id, field_name, legacy_value, message, created_at
      FROM migration_issues WHERE message LIKE 'Data fix %' ORDER BY id`);
  const wb = new ExcelJS.Workbook();
  wb.created = new Date();
  sheet(wb, 'Tasks', tasks);
  sheet(wb, 'Changes', changes);
  const fx = wb.addWorksheet('Fixes done', { views: [{ state: 'frozen', ySplit: 1 }] });
  fx.columns = [{ header: 'Fix', width: 7 }, { header: 'Old D-Map table', width: 18 }, { header: 'Old D-Map id', width: 13 },
    { header: 'Field', width: 22 }, { header: 'Old value', width: 30 }, { header: 'What was done', width: 110 }];
  fx.getRow(1).font = { bold: true };
  fx.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: 6 } };
  for (const f of fixes) {
    const code = (/^Data fix ([A-Z]\d+)/.exec(f.message) || [])[1] || '';
    fx.addRow([code, f.legacy_table, f.legacy_id ? Number(f.legacy_id) : '', f.field_name || '', f.legacy_value || '', f.message]);
  }
  const count = (list) => ({ rows: list.length, old: list.filter((x) => x.legacy_task_id).length, gap_now: list.filter((x) => stage(x).should === 'Yes').length });
  return { wb, summary: { tasks: count(tasks), changes: count(changes), fixes: fixes.length } };
}

module.exports = { gapsWorkbook };
