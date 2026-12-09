'use strict';
/*
 * Item 36: GET <api>/datatable/admin/overview/data (legacy getOverviewData, same JSON).
 * Scope (legacy resolveOverviewScope): Super Admin = everyone; others = themselves + everyone sharing a division
 * (division_members). ?division_id / ?user_id narrow it inside that (403 outside, 400 bad id). ?from / ?to = created range.
 * Work counts for the people when assigned to them or raised by them; work on a request they manage counts when it is
 * unassigned or assigned to their team (legacy session 14 rule).
 * Gap: change pages are not stored per change in the new DB (pages live on the task), so change pages = 0.
 */
const { select } = require('../../utils/db');
const { E } = require('../../utils/errors');
const audit = require('../audit.service');
const M = require('./legacyMap');
const { jobRoleId, WORK_REQUEST_STATUSES, TASK_STATUSES, ISSUE_STATUSES } = require('./common.service');

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ids = (list) => (list && list.length ? list.map(Number).filter(Number.isInteger).join(',') : '0');
const num = (v) => Number(v || 0);
const round1 = (v) => (v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10);
// legacy job_role id from the grants: 1 admin, 2 manager, 3 lead, 4 creative user, 0 others
const JRID = (u) => `(SELECT COALESCE(MIN(CASE WHEN r.code IN ('PLATFORM_ADMIN','TENANT_ADMIN') THEN 1 WHEN r.code = 'MANAGER' THEN 2
  WHEN r.code = 'CREATIVE_LEAD' THEN 3 WHEN r.code = 'ARTIST' THEN 4 END), 0) FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
  WHERE g.user_id = ${u}.id AND g.revoked_at IS NULL)`;
const parseId = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

async function resolveScope(user, q) {
  const isAdmin = (await jobRoleId(user)) === 1;
  const divisionId = q.division_id ? parseId(q.division_id) : null;
  const userId = q.user_id ? parseId(q.user_id) : null;
  if ((q.division_id && !divisionId) || (q.user_id && !userId)) throw E.badRequest('Invalid division_id or user_id');
  const t = user.tenantId;
  const own = await select(`SELECT DISTINCT d.id, d.name AS title FROM division_members dm JOIN divisions d ON d.id = dm.division_id
    WHERE dm.user_id = ? AND dm.valid_to IS NULL ORDER BY d.name`, [user.id]);
  const divisions = isAdmin ? await select('SELECT id, name AS title FROM divisions WHERE tenant_id = ? ORDER BY name', [t]) : own;
  const divIds = divisions.map((d) => d.id);
  const roster = await select(`SELECT u.id, u.name, u.status, ${JRID('u')} AS jrid,
      (SELECT jr.title FROM job_roles jr WHERE jr.id = u.job_role_id) AS role,
      (SELECT GROUP_CONCAT(dm.division_id) FROM division_members dm WHERE dm.user_id = u.id AND dm.valid_to IS NULL) AS division_ids
    FROM users u WHERE u.tenant_id = ? AND u.deleted_at IS NULL AND ${isAdmin ? '1 = 1'
    : `(u.id = ${Number(user.id)} OR u.id IN (SELECT dm.user_id FROM division_members dm WHERE dm.valid_to IS NULL AND dm.division_id IN (${ids(divIds)})))`}
    ORDER BY u.name`, [t]);
  roster.forEach((u) => { u.division_ids = u.division_ids ? String(u.division_ids).split(',').map(Number) : []; });
  if (divisionId && !divIds.includes(divisionId)) throw E.forbidden('You cannot view this division', { code: 'SECURITY.SCOPE_VIOLATION', area: 'legacy_admin.overview' });
  if (userId && !roster.some((u) => u.id === userId)) throw E.forbidden('You cannot view this user', { code: 'SECURITY.SCOPE_VIOLATION', area: 'legacy_admin.overview' });
  let people = isAdmin ? null : roster.map((u) => u.id);
  if (divisionId) people = roster.filter((u) => u.division_ids.includes(divisionId)).map((u) => u.id);
  let team = people;
  if (userId) {
    people = [userId];
    if (!divisionId) {
      const mine = (roster.find((u) => u.id === userId) || {}).division_ids || [];
      team = roster.filter((u) => u.id === userId || u.division_ids.some((d) => mine.includes(d))).map((u) => u.id);
    }
  }
  return { isAdmin, me: user.id, divisionId, userId, divisions, own, roster, people, team, jobRole: isAdmin ? 1 : 0 };
}

// scope conditions for tasks (alias t), requests (wr), changes (r + its task t), feedback (f); null = everything
function scopeSql(s) {
  if (!s.people) return null;
  const P = ids(s.people); const T = ids(s.team || s.people);
  const assigned = (a, list) => `EXISTS (SELECT 1 FROM task_assignments ta WHERE ta.task_id = ${a}.id AND ${M.ASSIGNED} AND ta.assignee_user_id IN (${list}))`;
  const unassigned = (a) => `NOT EXISTS (SELECT 1 FROM task_assignments ta WHERE ta.task_id = ${a}.id AND ${M.ASSIGNED})`;
  const managed = (w) => `EXISTS (SELECT 1 FROM work_request_managers m WHERE m.work_request_id = ${w} AND m.released_at IS NULL AND m.manager_user_id IN (${P}))`;
  const task = (a) => `(${assigned(a, P)} OR EXISTS (SELECT 1 FROM work_requests sw WHERE sw.id = ${a}.work_request_id
      AND (sw.requester_user_id IN (${P}) OR (${managed('sw.id')} AND (${unassigned(a)} OR ${assigned(a, T)})))))`;
  return {
    task: task('t'),
    change: `(r.opened_by IN (${P}) OR ${task('t')})`,
    wr: `(wr.requester_user_id IN (${P}) OR EXISTS (SELECT 1 FROM tasks st WHERE st.work_request_id = wr.id AND st.deleted_at IS NULL AND ${task('st')})
      OR (${managed('wr.id')} AND NOT EXISTS (SELECT 1 FROM tasks st2 WHERE st2.work_request_id = wr.id AND st2.deleted_at IS NULL)))`,
    feedback: `(f.user_id IN (${P}) OR EXISTS (SELECT 1 FROM tasks t WHERE t.id = f.task_id AND ${task('t')}))`,
  };
}

const counts = (col, list) => list.map((s) => `SUM(${col} = '${s}') AS \`s_${s}\``).join(', ');
const countsFrom = (row, list) => Object.fromEntries(list.map((s) => [s, num(row[`s_${s}`])]));

async function data(user, q) {
  const s = await resolveScope(user, q);
  const sc = scopeSql(s);
  const and = (k) => (sc ? ` AND ${sc[k]}` : '');
  const from = DATE.test(q.from || '') ? q.from : null;
  const to = DATE.test(q.to || '') ? q.to : null;
  const range = (c) => `${from ? ` AND ${c} >= '${from}'` : ''}${to ? ` AND ${c} < DATE_ADD('${to}', INTERVAL 1 DAY)` : ''}`;
  const tn = Number(user.tenantId);
  const pageDivs = s.divisionId ? [s.divisionId] : s.own.map((d) => d.id);
  const pageDivSql = pageDivs.length ? `AND EXISTS (SELECT 1 FROM task_assignments ta JOIN division_members dm ON dm.user_id = ta.assignee_user_id AND dm.valid_to IS NULL
      WHERE ta.task_id = t.id AND ${M.ASSIGNED} AND dm.division_id IN (${ids(pageDivs)}))` : 'AND 1 = 0';

  // legacy-shaped rows
  const W = `(SELECT wr.*, ${M.wrStatus('wr')} AS lstatus FROM work_requests wr WHERE wr.tenant_id = ${tn} AND wr.deleted_at IS NULL)`;
  const T = `(SELECT t.*, ${M.taskStatus('t')} AS lstatus, ${M.taskReviewStage('t')} AS lstage FROM tasks t WHERE t.tenant_id = ${tn} AND t.deleted_at IS NULL)`;
  const C = `(SELECT r.id, r.task_id, r.opened_by, r.opened_at, r.end_date, t.id AS tid, ${M.changeStatus('r', 't')} AS lstatus
      FROM task_revisions r JOIN tasks t ON t.id = r.task_id AND t.deleted_at IS NULL WHERE r.tenant_id = ${tn} AND r.revision_no > 1${and('change')})`;
  const open = "t.lstatus NOT IN ('completed','cancelled','rejected','draft')";

  const [wrRow, taskRow, chRow, pagesRow, clientRow, fbRow, monthly, byVertical, byTaskType, workload, topClients, peopleRows] = await Promise.all([
    select(`SELECT COUNT(*) AS total, ${counts('wr.lstatus', WORK_REQUEST_STATUSES)} FROM ${W} wr WHERE 1 = 1${range('wr.created_at')}${and('wr')}`),
    select(`SELECT COUNT(*) AS total, ${counts('t.lstatus', TASK_STATUSES)},
        SUM(${open} AND t.deadline < CURDATE()) AS overdue,
        SUM(${open} AND t.deadline BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 7 DAY)) AS due_7_days,
        SUM(t.lstatus = 'completed' AND t.lstage = 'final_approved') AS final_approved
      FROM ${T} t WHERE 1 = 1${range('t.created_at')}${and('task')}`),
    select(`SELECT COUNT(*) AS total, ${counts('c.lstatus', ISSUE_STATUSES)}, COUNT(DISTINCT c.task_id) AS tasks_with_changes
      FROM ${C} c WHERE 1 = 1${range('c.opened_at')}`),
    select(`SELECT SUM(t.quantity) AS pages FROM ${T} t WHERE t.lstatus = 'completed' ${pageDivSql}${range('t.end_date')}${and('task')}`),
    select(`SELECT COUNT(DISTINCT wr.requester_user_id) AS clients, COUNT(DISTINCT wr.request_type_id) AS verticals FROM ${W} wr WHERE 1 = 1${range('wr.created_at')}${and('wr')}`),
    select(`SELECT COUNT(*) AS total, AVG(f.rating_functionality) AS functionality, AVG(f.rating_timeliness) AS timeliness, AVG(f.rating_communication) AS communication,
        SUM(f.recommendation_score >= 9) AS promoters, SUM(f.recommendation_score <= 6) AS detractors, COUNT(f.recommendation_score) AS scored
      FROM task_feedback f WHERE f.tenant_id = ${tn} AND f.deleted_at IS NULL${range('f.created_at')}${and('feedback')}`),
    select(`SELECT m.month,
        (SELECT COUNT(*) FROM ${W} wr WHERE DATE_FORMAT(wr.created_at, '%Y-%m') = m.month${and('wr')}) AS requests,
        (SELECT COUNT(*) FROM ${T} t WHERE DATE_FORMAT(t.created_at, '%Y-%m') = m.month${and('task')}) AS tasks_created,
        (SELECT COUNT(*) FROM ${T} t WHERE t.lstatus = 'completed' AND DATE_FORMAT(t.end_date, '%Y-%m') = m.month${and('task')}) AS tasks_completed,
        (SELECT COUNT(*) FROM ${C} c WHERE DATE_FORMAT(c.opened_at, '%Y-%m') = m.month) AS changes
      FROM (SELECT DATE_FORMAT(DATE_SUB(${to ? `'${to}'` : 'CURDATE()'}, INTERVAL n MONTH), '%Y-%m') AS month FROM
        (SELECT 0 n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6
         UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9 UNION ALL SELECT 10 UNION ALL SELECT 11) k) m ORDER BY m.month`),
    select(`SELECT COALESCE(rt.name, 'Unassigned') AS name, COUNT(*) AS requests, SUM(wr.lstatus = 'completed') AS completed,
        SUM(wr.lstatus IN ('accepted','assigned','in_progress')) AS active, SUM(wr.lstatus = 'pending') AS pending
      FROM ${W} wr LEFT JOIN request_types rt ON rt.id = wr.request_type_id WHERE 1 = 1${range('wr.created_at')}${and('wr')}
      GROUP BY name ORDER BY requests DESC LIMIT 12`),
    select(`SELECT COALESCE(tt.name, 'Unassigned') AS name, COUNT(*) AS tasks, SUM(t.lstatus = 'completed') AS completed
      FROM ${T} t LEFT JOIN task_types tt ON tt.id = t.task_type_id WHERE 1 = 1${range('t.created_at')}${and('task')}
      GROUP BY name ORDER BY tasks DESC LIMIT 10`),
    select(`SELECT u.name, (SELECT jr.title FROM job_roles jr WHERE jr.id = u.job_role_id) AS role,
        SUM(${open}) AS open_tasks, SUM(${open} AND t.deadline < CURDATE()) AS overdue, SUM(t.lstatus = 'completed') AS completed
      FROM (SELECT DISTINCT ta.task_id, ta.assignee_user_id FROM task_assignments ta WHERE ${M.ASSIGNED}) ta
      JOIN ${T} t ON t.id = ta.task_id JOIN users u ON u.id = ta.assignee_user_id
      WHERE 1 = 1${range('t.created_at')}${s.people ? ` AND ta.assignee_user_id IN (${ids(s.people)})` : ''}
      GROUP BY u.id, u.name ORDER BY open_tasks DESC, completed DESC LIMIT 10`),
    select(`SELECT u.name, (SELECT GROUP_CONCAT(d.name ORDER BY d.name SEPARATOR ', ') FROM division_members dm JOIN divisions d ON d.id = dm.division_id
          WHERE dm.user_id = u.id AND dm.valid_to IS NULL) AS division, COUNT(*) AS requests, SUM(wr.lstatus = 'completed') AS completed
      FROM ${W} wr JOIN users u ON u.id = wr.requester_user_id WHERE 1 = 1${range('wr.created_at')}${and('wr')}
      GROUP BY u.id, u.name ORDER BY requests DESC LIMIT 10`),
    select(`SELECT u.id, u.name, u.status, ${JRID('u')} AS jrid, (SELECT jr.title FROM job_roles jr WHERE jr.id = u.job_role_id) AS role,
        (SELECT GROUP_CONCAT(d.name ORDER BY d.name SEPARATOR ', ') FROM division_members dm JOIN divisions d ON d.id = dm.division_id
          WHERE dm.user_id = u.id AND dm.valid_to IS NULL) AS divisions,
        COALESCE(p.projects, 0) AS projects, COALESCE(rq.requested, 0) AS requested, COALESCE(mg.managed, 0) AS managed,
        COALESCE(tk.tasks, 0) AS tasks, COALESCE(tk.completed, 0) AS tasks_completed, COALESCE(tk.open_tasks, 0) AS open_tasks,
        COALESCE(tk.overdue, 0) AS overdue, COALESCE(tk.work_pages, 0) AS work_pages,
        COALESCE(ch.changes, 0) AS changes, COALESCE(ch.completed, 0) AS changes_completed, COALESCE(ch.open_changes, 0) AS open_changes
      FROM users u
      LEFT JOIN (SELECT x.uid, COUNT(DISTINCT x.wid) AS projects FROM (
          SELECT wr.requester_user_id AS uid, wr.id AS wid FROM ${W} wr WHERE 1 = 1${range('wr.created_at')}
          UNION SELECT m.manager_user_id, wr.id FROM work_request_managers m JOIN ${W} wr ON wr.id = m.work_request_id WHERE 1 = 1${range('wr.created_at')}
          UNION SELECT ta.assignee_user_id, wr.id FROM task_assignments ta JOIN ${T} t ON t.id = ta.task_id JOIN ${W} wr ON wr.id = t.work_request_id
            WHERE ${M.ASSIGNED}${range('wr.created_at')}) x GROUP BY x.uid) p ON p.uid = u.id
      LEFT JOIN (SELECT wr.requester_user_id AS uid, COUNT(*) AS requested FROM ${W} wr WHERE 1 = 1${range('wr.created_at')} GROUP BY uid) rq ON rq.uid = u.id
      LEFT JOIN (SELECT m.manager_user_id AS uid, COUNT(DISTINCT wr.id) AS managed FROM work_request_managers m JOIN ${W} wr ON wr.id = m.work_request_id
          WHERE 1 = 1${range('wr.created_at')} GROUP BY uid) mg ON mg.uid = u.id
      LEFT JOIN (SELECT ta.assignee_user_id AS uid, COUNT(*) AS tasks, SUM(t.lstatus = 'completed') AS completed, SUM(${open}) AS open_tasks,
          SUM(${open} AND t.deadline < CURDATE()) AS overdue, SUM(t.quantity) AS work_pages
          FROM (SELECT DISTINCT ta.task_id, ta.assignee_user_id FROM task_assignments ta WHERE ${M.ASSIGNED}) ta JOIN ${T} t ON t.id = ta.task_id
          WHERE 1 = 1${range('t.created_at')} GROUP BY uid) tk ON tk.uid = u.id
      LEFT JOIN (SELECT ta.assignee_user_id AS uid, COUNT(DISTINCT c.id) AS changes, COUNT(DISTINCT IF(c.lstatus = 'completed', c.id, NULL)) AS completed,
          COUNT(DISTINCT IF(c.lstatus NOT IN ('completed','cancelled','rejected'), c.id, NULL)) AS open_changes
          FROM ${C.replace(and('change'), '')} c JOIN task_assignments ta ON ta.task_id = c.task_id AND ta.revision_id = c.id AND ${M.ASSIGNED}
          WHERE 1 = 1${range('c.opened_at')} GROUP BY uid) ch ON ch.uid = u.id
      WHERE u.tenant_id = ${tn} AND u.deleted_at IS NULL AND ${s.people ? `u.id IN (${ids(s.people)})` : '1 = 1'}
        ${s.people ? '' : 'AND COALESCE(p.projects, 0) + COALESCE(tk.tasks, 0) + COALESCE(ch.changes, 0) > 0'}
      ORDER BY projects DESC, tasks DESC, u.name`),
  ]);

  await audit.logSafe('DATA.REPORT_VIEWED', { entityType: 'report', entityLabel: 'Admin overview', details: { from, to, division_id: s.divisionId, user_id: s.userId } });
  const fb = fbRow[0] || {};
  return {
    success: true,
    data: {
      range: { from, to },
      scope: {
        mode: s.isAdmin ? 'all' : 'team', me: s.me, division_id: s.divisionId, user_id: s.userId,
        divisions: s.divisions.map((d) => ({ id: d.id, title: d.title })),
        people: s.roster.map((u) => ({ id: u.id, name: u.name, role: u.role, job_role_id: num(u.jrid), active: u.status === 'active', division_ids: u.division_ids })),
      },
      work_requests: { total: num(wrRow[0].total), status_counts: countsFrom(wrRow[0], WORK_REQUEST_STATUSES) },
      tasks: {
        total: num(taskRow[0].total), status_counts: countsFrom(taskRow[0], TASK_STATUSES), overdue: num(taskRow[0].overdue),
        due_7_days: num(taskRow[0].due_7_days), final_approved: num(taskRow[0].final_approved),
        work_pages: num(pagesRow[0].pages), completed_work_pages: num(pagesRow[0].pages),
      },
      changes: { total: num(chRow[0].total), status_counts: countsFrom(chRow[0], ISSUE_STATUSES), tasks_with_changes: num(chRow[0].tasks_with_changes), change_pages: 0, completed_change_pages: 0 },
      clients: { total: num(clientRow[0].clients), verticals: num(clientRow[0].verticals) },
      feedback: {
        total: num(fb.total), functionality: round1(fb.functionality), timeliness: round1(fb.timeliness), communication: round1(fb.communication),
        nps: num(fb.scored) ? Math.round(((num(fb.promoters) - num(fb.detractors)) / num(fb.scored)) * 100) : null,
      },
      monthly: monthly.map((r) => ({ month: r.month, requests: num(r.requests), tasks_created: num(r.tasks_created), tasks_completed: num(r.tasks_completed), changes: num(r.changes) })),
      by_vertical: byVertical.map((r) => ({ name: r.name, requests: num(r.requests), completed: num(r.completed), active: num(r.active), pending: num(r.pending) })),
      by_task_type: byTaskType.map((r) => ({ name: r.name, tasks: num(r.tasks), completed: num(r.completed) })),
      workload: workload.map((r) => ({ name: r.name, role: r.role, open_tasks: num(r.open_tasks), overdue: num(r.overdue), completed: num(r.completed) })),
      top_clients: topClients.map((r) => ({ name: r.name, division: r.division, requests: num(r.requests), completed: num(r.completed) })),
      people: peopleRows.map((r) => ({
        id: r.id, name: r.name, role: r.role, job_role_id: num(r.jrid), active: r.status === 'active', divisions: r.divisions,
        projects: num(r.projects), requested: num(r.requested), managed: num(r.managed),
        tasks: num(r.tasks), tasks_completed: num(r.tasks_completed), open_tasks: num(r.open_tasks), overdue: num(r.overdue), work_pages: num(r.work_pages),
        changes: num(r.changes), changes_completed: num(r.changes_completed), open_changes: num(r.open_changes), change_pages: 0,
      })),
    },
  };
}

module.exports = { data, resolveScope, scopeSql };
