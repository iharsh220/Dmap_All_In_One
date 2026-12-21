'use strict';
/*
 * Dashboard / overview numbers (docs/DASHBOARD.md). Legacy: adminController.getOverviewData.
 * Scope = the same rules as the lists (rbac.scopeFilter):
 *   work requests  work_request.view  (PMT: requester division; manager: handling division; admin: all)
 *   tasks          task.view          (artist: only tasks they are / were assigned to)
 * Counts are of items CREATED in the window (default last 90 days, max 366);
 * "open" / "overdue" are the current state (no window).
 * Every call writes DATA.REPORT_VIEWED (resource 'dashboard') with the filters.
 */
const { select } = require('../utils/db');
const { E } = require('../utils/errors');
const { checker } = require('../utils/validate');
const rbac = require('./rbac.service');
const audit = require('./audit.service');

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (s) => DATE.test(String(s || '')) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const ymd = (d) => d.toISOString().slice(0, 10);
const IST_TODAY = 'DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE)';
const ROUND = require('./deadline.service').ROUND_SQL('tk'); // item 105: the deadline of the task or change it is in now
const CLOSED_TASK = "('COMPLETED','CANCELLED')";
const CLOSED_WR = "('COMPLETED','REJECTED','CANCELLED')";

function window(q) {
  const v = checker('filter');
  if (q.from) v.need(validDate(q.from), 'from must be YYYY-MM-DD');
  if (q.to) v.need(validDate(q.to), 'to must be YYYY-MM-DD');
  if (q.divisionId) v.int(q.divisionId, 'divisionId');
  v.done();
  const to = q.to || ymd(new Date());
  const from = q.from || ymd(new Date(Date.parse(`${to}T00:00:00Z`) - 89 * 864e5));
  const days = (Date.parse(to) - Date.parse(from)) / 864e5 + 1;
  if (days < 1) throw E.badRequest('Invalid filter', ['from must not be after to']);
  if (days > 366) throw E.badRequest('Invalid filter', ['The window can be at most 366 days']);
  // DATETIME bounds (UTC): [from 00:00, to+1 00:00)
  return { from, to, start: `${from} 00:00:00`, end: `${ymd(new Date(Date.parse(`${to}T00:00:00Z`) + 864e5))} 00:00:00` };
}

const byKey = (rows) => Object.fromEntries(rows.map((r) => [r.k, Number(r.n)]));
const list = (rows) => rows.map((r) => ({ id: r.id ?? null, name: r.name, count: Number(r.n), ...(r.q !== undefined ? { quantity: Number(r.q || 0) } : {}) }));

async function overview(actor, q = {}) {
  if (!(await rbac.grants(actor, 'dashboard.view')).length) {
    throw E.forbidden('You do not have permission: dashboard.view', { code: 'SECURITY.PERMISSION_DENIED', permissionCode: 'dashboard.view' });
  }
  const w = window(q);
  const wrScope = await rbac.scopeFilter(actor, 'work_request.view', 'wr');
  // tasks are scoped through their work request (same as the task list: alias of work_requests + artist rule on the task)
  const tkScope = await rbac.scopeFilter(actor, 'task.view', 'twr', { artistTaskAlias: 'tk' });
  // the people list: managers / admins (task.assign) see everyone in scope, others only themselves
  const seesTeam = (await rbac.grants(actor, 'task.assign')).length > 0;
  const div = q.divisionId ? Number(q.divisionId) : null;

  // base WHERE parts (tenant + not deleted + scope + optional division)
  const WR = (alias = 'wr') => ({ sql: `${alias}.tenant_id = ? AND ${alias}.deleted_at IS NULL AND ${alias}.status <> 'DRAFT' AND ${wrScope.sql}${div ? ` AND ${alias}.handling_division_id = ?` : ''}`,
    p: [actor.tenantId, ...wrScope.params, ...(div ? [div] : [])] });
  const TK = () => ({ sql: `tk.tenant_id = ? AND tk.deleted_at IS NULL AND EXISTS (SELECT 1 FROM work_requests twr WHERE twr.id = tk.work_request_id AND ${tkScope.sql})${div ? ' AND tk.handling_division_id = ?' : ''}`,
    p: [actor.tenantId, ...tkScope.params, ...(div ? [div] : [])] });
  const inWin = (col) => ({ sql: ` AND ${col} >= ? AND ${col} < ?`, p: [w.start, w.end] });
  const run = (sql, parts) => select(sql, parts.flatMap((x) => x.p));
  const cat = (...parts) => parts.map((x) => x.sql).join('');

  const wr = WR(); const tk = TK(); const wrWin = inWin('wr.created_at'); const tkWin = inWin('tk.created_at');

  const [wrStatus, wrOpen, tkStatus, tkOpen, tkDone, crStatus, months, reqTypes, taskTypes, divisions, people] = await Promise.all([
    run(`SELECT wr.status k, COUNT(*) n FROM work_requests wr WHERE ${cat(wr, wrWin)} GROUP BY wr.status`, [wr, wrWin]),
    run(`SELECT COUNT(*) n, SUM(${require('../utils/phase').wrDeadlineSql('wr')} < UTC_DATE()) overdue FROM work_requests wr WHERE ${wr.sql} AND wr.status NOT IN ${CLOSED_WR}`, [wr]),
    run(`SELECT tk.status k, COUNT(*) n, SUM(tk.quantity) q FROM tasks tk WHERE ${cat(tk, tkWin)} GROUP BY tk.status`, [tk, tkWin]),
    run(`SELECT COUNT(*) n, SUM(${ROUND} < ${IST_TODAY}) overdue, SUM(tk.status = 'UNASSIGNED') unassigned FROM tasks tk WHERE ${tk.sql} AND tk.status NOT IN ${CLOSED_TASK}`, [tk]),
    run(`SELECT COUNT(*) n, SUM(tk.quantity) q, SUM(tk.deadline IS NOT NULL AND DATE(tk.completed_at) <= tk.deadline) on_time, SUM(tk.deadline IS NOT NULL) with_deadline
           FROM tasks tk WHERE ${tk.sql} AND tk.status = 'COMPLETED'${inWin('tk.completed_at').sql}`, [tk, inWin('tk.completed_at')]),
    run(`SELECT cr.status k, COUNT(*) n FROM change_requests cr JOIN tasks tk ON tk.id = cr.task_id WHERE cr.deleted_at IS NULL AND ${cat(tk, inWin('cr.created_at'))} GROUP BY cr.status`, [tk, inWin('cr.created_at')]),
    // per month: requests created, tasks created, tasks completed, changes raised
    run(`SELECT m.k,
           (SELECT COUNT(*) FROM work_requests wr WHERE ${wr.sql} AND DATE_FORMAT(wr.created_at, '%Y-%m') = m.k) requests,
           (SELECT COUNT(*) FROM tasks tk WHERE ${tk.sql} AND DATE_FORMAT(tk.created_at, '%Y-%m') = m.k) tasks_created,
           (SELECT COUNT(*) FROM tasks tk WHERE ${tk.sql} AND tk.status = 'COMPLETED' AND DATE_FORMAT(tk.completed_at, '%Y-%m') = m.k) tasks_completed,
           (SELECT COUNT(*) FROM change_requests cr JOIN tasks tk ON tk.id = cr.task_id WHERE cr.deleted_at IS NULL AND ${tk.sql} AND DATE_FORMAT(cr.created_at, '%Y-%m') = m.k) changes
         FROM (SELECT DISTINCT DATE_FORMAT(DATE_SUB(?, INTERVAL n MONTH), '%Y-%m') k FROM
               (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL
                SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9 UNION ALL SELECT 10 UNION ALL SELECT 11) x) m
         WHERE m.k >= DATE_FORMAT(?, '%Y-%m') ORDER BY m.k`,
    [wr, tk, tk, tk, { p: [w.to, w.from] }]),
    run(`SELECT rt.id, COALESCE(rt.name, 'Unassigned') name, COUNT(*) n FROM work_requests wr LEFT JOIN request_types rt ON rt.id = wr.request_type_id
          WHERE ${cat(wr, wrWin)} GROUP BY rt.id, rt.name ORDER BY n DESC LIMIT 10`, [wr, wrWin]),
    run(`SELECT tt.id, COALESCE(tt.name, 'Unassigned') name, COUNT(*) n, SUM(tk.quantity) q FROM tasks tk LEFT JOIN task_types tt ON tt.id = tk.task_type_id
          WHERE ${cat(tk, tkWin)} GROUP BY tt.id, tt.name ORDER BY n DESC LIMIT 10`, [tk, tkWin]),
    run(`SELECT d.id, d.name, COUNT(*) n, SUM(tk.quantity) q FROM tasks tk JOIN divisions d ON d.id = tk.handling_division_id
          WHERE ${cat(tk, tkWin)} GROUP BY d.id, d.name ORDER BY n DESC LIMIT 20`, [tk, tkWin]),
    // people: current artist assignments on tasks in scope + what they finished in the window
    run(`SELECT u.id, u.name,
            SUM(tk.status NOT IN ${CLOSED_TASK}) open_tasks,
            SUM(tk.status NOT IN ${CLOSED_TASK} AND ${ROUND} < ${IST_TODAY}) overdue,
            SUM(tk.status = 'COMPLETED' AND tk.completed_at >= ? AND tk.completed_at < ?) completed,
            SUM(CASE WHEN tk.status = 'COMPLETED' AND tk.completed_at >= ? AND tk.completed_at < ? THEN tk.quantity ELSE 0 END) quantity
          FROM (SELECT DISTINCT task_id, assignee_user_id FROM task_assignments WHERE assignment_role = 'artist' AND status IN ('PENDING','ACCEPTED','COMPLETED')) ta
          JOIN tasks tk ON tk.id = ta.task_id JOIN users u ON u.id = ta.assignee_user_id
         WHERE ${tk.sql}${seesTeam ? '' : ' AND u.id = ?'}
         GROUP BY u.id, u.name HAVING open_tasks > 0 OR completed > 0 ORDER BY completed DESC, open_tasks DESC, u.name LIMIT 50`,
    [{ p: [w.start, w.end, w.start, w.end] }, tk, { p: seesTeam ? [] : [actor.id] }]),
  ]);

  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  const wrBy = byKey(wrStatus); const tkBy = byKey(tkStatus); const crBy = byKey(crStatus);
  const done = tkDone[0];
  const out = {
    window: { from: w.from, to: w.to, divisionId: div },
    workRequests: { created: sum(wrBy), byStatus: wrBy, open: Number(wrOpen[0].n), overdue: Number(wrOpen[0].overdue || 0) },
    tasks: { created: sum(tkBy), byStatus: tkBy, quantityCreated: tkStatus.reduce((a, r) => a + Number(r.q || 0), 0),
      open: Number(tkOpen[0].n), overdue: Number(tkOpen[0].overdue || 0), unassigned: Number(tkOpen[0].unassigned || 0),
      completed: Number(done.n), quantityCompleted: Number(done.q || 0),
      onTimePercent: Number(done.with_deadline) ? Math.round((Number(done.on_time) / Number(done.with_deadline)) * 100) : null },
    changes: { raised: sum(crBy), byStatus: crBy },
    monthly: months.map((m) => ({ month: m.k, requests: Number(m.requests), tasksCreated: Number(m.tasks_created), tasksCompleted: Number(m.tasks_completed), changes: Number(m.changes) })),
    byRequestType: list(reqTypes), byTaskType: list(taskTypes), byDivision: list(divisions),
    people: people.map((r) => ({ userId: r.id, name: r.name, openTasks: Number(r.open_tasks), overdue: Number(r.overdue || 0), completed: Number(r.completed || 0), quantity: Number(r.quantity || 0) })),
  };
  await audit.logEvent('DATA.REPORT_VIEWED', { accessType: 'view', resourceType: 'dashboard', recordCount: out.tasks.created + out.workRequests.created,
    filters: { from: w.from, to: w.to, divisionId: div }, roleCode: (await rbac.grants(actor, 'dashboard.view'))[0].role_code });
  return out;
}

module.exports = { overview };
