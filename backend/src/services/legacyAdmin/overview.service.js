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
const PH = require('../../utils/phase');
const { jobRoleId, isHead, WORK_REQUEST_STATUSES, TASK_STATUSES, ISSUE_STATUSES } = require('./common.service');

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TODAY = 'DATE(DATE_ADD(UTC_TIMESTAMP(), INTERVAL 330 MINUTE))'; // today in IST (the grids + browser use IST days)
const ids = (list) => (list && list.length ? list.map(Number).filter(Number.isInteger).join(',') : '0');
const num = (v) => Number(v || 0);
const round1 = (v) => (v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10);
// legacy job_role id from the grants: 1 admin, 2 manager, 3 lead, 4 creative user, 0 others
const JRID = (u) => `(SELECT COALESCE(MIN(CASE WHEN r.code IN ('PLATFORM_ADMIN','TENANT_ADMIN') THEN 1 WHEN r.code IN ('MANAGER','CREATIVE_HEAD') THEN 2
  WHEN r.code = 'CREATIVE_LEAD' THEN 3 WHEN r.code = 'ARTIST' THEN 4 END), 0) FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
  WHERE g.user_id = ${u}.id AND g.revoked_at IS NULL)`;
const parseId = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

async function resolveScope(user, q) {
  const jr = await jobRoleId(user);
  const isAdmin = jr === 1;
  const everyone = isAdmin || await isHead(user); // item 105 (T2)
  // item 119 (D4, user 2026-12-17): the creative team (artists) see only their own work in the Dashboard; managers and leads their team
  const selfOnly = !everyone && ![2, 3].includes(jr);
  const divisionId = q.division_id ? parseId(q.division_id) : null;
  const userId = q.user_id ? parseId(q.user_id) : null;
  if ((q.division_id && !divisionId) || (q.user_id && !userId)) throw E.badRequest('Invalid division_id or user_id');
  const t = user.tenantId;
  const own = await select(`SELECT DISTINCT d.id, d.name AS title FROM division_members dm JOIN divisions d ON d.id = dm.division_id
    WHERE dm.user_id = ? AND dm.valid_to IS NULL ORDER BY d.name`, [user.id]);
  const divisions = everyone ? await select('SELECT id, name AS title FROM divisions WHERE tenant_id = ? ORDER BY name', [t]) : own;
  const divIds = divisions.map((d) => d.id);
  const roster = await select(`SELECT u.id, u.name, u.status, ${JRID('u')} AS jrid,
      (SELECT jr.title FROM job_roles jr WHERE jr.id = u.job_role_id) AS role,
      (SELECT GROUP_CONCAT(dm.division_id) FROM division_members dm WHERE dm.user_id = u.id AND dm.valid_to IS NULL) AS division_ids
    FROM users u WHERE u.tenant_id = ? AND u.deleted_at IS NULL AND ${everyone ? '1 = 1' : selfOnly ? `u.id = ${Number(user.id)}`
    : `(u.id = ${Number(user.id)} OR u.id IN (SELECT dm.user_id FROM division_members dm WHERE dm.valid_to IS NULL AND dm.division_id IN (${ids(divIds)})))`}
    ORDER BY u.name`, [t]);
  roster.forEach((u) => { u.division_ids = u.division_ids ? String(u.division_ids).split(',').map(Number) : []; });
  if (divisionId && !divIds.includes(divisionId)) throw E.forbidden('You cannot view this division', { code: 'SECURITY.SCOPE_VIOLATION', area: 'legacy_admin.overview' });
  if (userId && !roster.some((u) => u.id === userId)) throw E.forbidden('You cannot view this user', { code: 'SECURITY.SCOPE_VIOLATION', area: 'legacy_admin.overview' });
  let people = everyone ? null : roster.map((u) => u.id);
  if (divisionId) people = roster.filter((u) => u.division_ids.includes(divisionId)).map((u) => u.id);
  let team = people;
  if (userId) {
    people = [userId];
    if (!divisionId) {
      const mine = (roster.find((u) => u.id === userId) || {}).division_ids || [];
      team = roster.filter((u) => u.id === userId || u.division_ids.some((d) => mine.includes(d))).map((u) => u.id);
    }
  }
  // An explicit person keeps the person scope. Admins can also filter by a vertical.
  const verts = selfOnly || userId ? null : divisionId ? [divisionId] : everyone ? null : own.map((d) => Number(d.id));
  const verticalWork = verts && verts.length ? await workOfVerticals(t, verts) : {};
  return { isAdmin, everyone, me: user.id, divisionId, userId, divisions, own, roster, people, team, verts, ...verticalWork, jobRole: isAdmin ? 1 : 0 };
}

// Same membership preference as the Task Manager Vertical column in both exports.
function divisionOf(divisions, handling) {
  return divisions.includes(Number(handling)) ? Number(handling) : divisions[0];
}

// V1 determines the manager for the task and every change, including sister-vertical work.
async function workOfVerticals(tn, verts) {
  const [rows, dms, grants] = await Promise.all([
    select(`SELECT r.id, r.task_id, t.handling_division_id, t.responsible_manager_id,
        ta.assignee_user_id, ta.status
      FROM task_revisions r JOIN tasks t ON t.id = r.task_id AND t.deleted_at IS NULL
      LEFT JOIN task_assignments ta ON ta.revision_id = r.id AND ta.tenant_id = r.tenant_id
        AND ta.assignment_role = 'artist' AND ta.status <> 'DECLINED'
      WHERE r.tenant_id = ? AND t.tenant_id = ? AND r.revision_no = 1 ORDER BY ta.assigned_at, ta.id`, [tn, tn]),
    select('SELECT user_id, division_id FROM division_members WHERE tenant_id = ? AND valid_to IS NULL ORDER BY is_primary DESC, id', [tn]),
    // model.cuManager also considers former managers for historical work.
    select(`SELECT DISTINCT g.scope_id FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code = 'MANAGER'
      JOIN users u ON u.id = g.user_id AND u.tenant_id = g.tenant_id WHERE g.tenant_id = ? AND g.scope_type = 'division'`, [tn]),
  ]);
  const managed = new Set(grants.map((g) => Number(g.scope_id)));
  // Match model.lastArtist: latest active/completed artist, else latest released artist.
  const did = (row) => ['PENDING', 'ACCEPTED', 'COMPLETED'].includes(row.status);
  const artists = new Map();
  for (const row of rows) {
    const previous = artists.get(row.id);
    if (!previous || did(row) || !did(previous)) artists.set(row.id, row);
  }
  const divsOf = new Map();
  for (const d of dms) {
    if (!divsOf.has(d.user_id)) divsOf.set(d.user_id, []);
    divsOf.get(d.user_id).push(Number(d.division_id));
  }
  const want = new Set(verts.map(Number));
  const vertTasks = [];
  const feedbackTasks = [];
  for (const row of artists.values()) {
    const div = (uid) => divisionOf(divsOf.get(uid) || [], row.handling_division_id);
    const artistDiv = div(row.assignee_user_id);
    if (want.has(artistDiv)) feedbackTasks.push(row.task_id);
    const managerDiv = managed.has(artistDiv) ? artistDiv : div(row.responsible_manager_id);
    if (want.has(managerDiv)) vertTasks.push(row.task_id);
  }
  return { vertTasks, feedbackTasks };
}

// scope conditions for tasks (alias t), requests (wr), changes (r + its task t), feedback (f); null = everything
function scopeSql(s) {
  if (!s.people) return null;
  const P = ids(s.people); const T = ids(s.team || s.people);
  const assigned = (a, list) => `EXISTS (SELECT 1 FROM task_assignments ta WHERE ta.task_id = ${a}.id AND ${M.ASSIGNED} AND ta.assignee_user_id IN (${list}))`;
  const unassigned = (a) => `NOT EXISTS (SELECT 1 FROM task_assignments ta WHERE ta.task_id = ${a}.id AND ${M.ASSIGNED})`;
  const managed = (w) => `EXISTS (SELECT 1 FROM work_request_managers m WHERE m.work_request_id = ${w} AND m.released_at IS NULL AND m.manager_user_id IN (${P}))`;
  const byPerson = (a) => `(${assigned(a, P)} OR EXISTS (SELECT 1 FROM work_requests sw WHERE sw.id = ${a}.work_request_id
      AND (sw.requester_user_id IN (${P}) OR (${managed('sw.id')} AND (${unassigned(a)} OR ${assigned(a, T)})))))`;
  // Requested Vertical is the request type in Excel. For types routed to several
  // divisions (or missing a mapping), use the division selected on the request.
  const requested = s.vertTasks
    ? `(wr.status <> 'DRAFT' AND COALESCE((SELECT CASE WHEN COUNT(*) = 1 THEN MIN(rd.division_id) END
        FROM request_type_divisions rd WHERE rd.tenant_id = wr.tenant_id AND rd.request_type_id = wr.request_type_id),
        wr.handling_division_id) IN (${ids(s.verts)}))`
    : null;
  // Keep the existing feedback and personal scopes.
  const noArtist = (a) => `NOT EXISTS (SELECT 1 FROM task_assignments na WHERE na.task_id = ${a}.id AND na.assignment_role = 'artist' AND na.status <> 'DECLINED')`;
  const task = s.feedbackTasks && !s.everyone
    ? (a) => `(${a}.id IN (${ids(s.feedbackTasks)}) OR (${noArtist(a)} AND ${byPerson(a)}))`
    : byPerson;
  return {
    task: s.vertTasks ? `t.id IN (${ids(s.vertTasks)})` : byPerson('t'),
    change: s.vertTasks ? `r.task_id IN (${ids(s.vertTasks)})` : `(r.opened_by IN (${P}) OR ${byPerson('t')})`,
    wr: requested || `(wr.requester_user_id IN (${P}) OR EXISTS (SELECT 1 FROM tasks st WHERE st.work_request_id = wr.id AND st.deleted_at IS NULL AND ${task('st')})
      OR (${managed('wr.id')} AND NOT EXISTS (SELECT 1 FROM tasks st2 WHERE st2.work_request_id = wr.id AND st2.deleted_at IS NULL)))`,
    feedback: `(f.user_id IN (${P}) OR EXISTS (SELECT 1 FROM tasks t WHERE t.id = f.task_id AND ${task('t')}))`,
  };
}

/*
 * 103.3: pages with the SAME rule as the Tasks / Changes grids and the Main report (model.pagesOf: the count typed
 * on submit, else tasks.quantity / change_requests.quantity).
 *   KPI Task pages   = completed tasks in scope, by the task end date (= Tasks grid "completed pages")
 *   KPI Change pages = completed changes in scope (not cancelled), by the change end date
 *   People table     = pages of the tasks / changes assigned to the person (same rows as their Tasks / Changes counts)
 */
async function pageTotals(user, sc, from, to) {
  const Mdl = require('./model'); // lazy: model.js requires this file
  const m = await Mdl.load(user, {}, true);
  const tn = Number(user.tenantId);
  const [tIds, cIds] = sc ? await Promise.all([
    select(`SELECT t.id FROM tasks t WHERE t.tenant_id = ${tn} AND t.deleted_at IS NULL AND ${sc.task}`),
    select(`SELECT r.id FROM task_revisions r JOIN tasks t ON t.id = r.task_id AND t.deleted_at IS NULL WHERE r.tenant_id = ${tn} AND r.revision_no > 1 AND ${sc.change}`),
  ]) : [null, null];
  const inTask = tIds ? new Set(tIds.map((x) => x.id)) : null;
  const inChange = cIds ? new Set(cIds.map((x) => x.id)) : null;
  const inDay = (d) => !(from && (!d || d < from)) && !(to && (!d || d > to));
  const istDay = (v) => (v ? Mdl.ist(Mdl.ms(v)).slice(0, 10) : null);
  const add = (map, id, n) => map.set(id, (map.get(id) || 0) + n);
  const out = { taskPages: 0, changePages: 0, userTaskPages: new Map(), userChangePages: new Map() };
  const all = []; m.allTasksByWr.forEach((l) => all.push(...l));
  for (const t of all) {
    const revs = m.revByTask.get(t.id) || [];
    const r1 = revs[0] || { id: null, revision_no: 1 };
    const pages = m.pagesOf(t, r1, revs[1]);
    // the task = V1: its end date is round 1's (tasks.end_date follows the current round), same as the Tasks grid
    const v1End = Mdl.day(r1.end_date) || (revs.length > 1 ? null : Mdl.day(t.end_date));
    if (t.lstatus === 'completed' && (!inTask || inTask.has(t.id)) && inDay(v1End)) out.taskPages += pages;
    // people: every artist on any round of the task (the same set as their "Tasks" count), created in range
    if (inDay(istDay(t.created_at))) new Set(revs.flatMap((r) => m.assignees(r.id).map((u) => u.id))).forEach((uid) => add(out.userTaskPages, uid, pages));
    revs.forEach((r, i) => {
      if (r.revision_no < 2 || r.status === 'cancelled') return;
      const p = m.pagesOf(t, r, revs[i + 1]);
      if (r.lstatus === 'completed' && (!inChange || inChange.has(r.id)) && inDay(Mdl.day(r.end_date))) out.changePages += p;
      if (inDay(istDay(r.opened_at))) new Set(m.assignees(r.id).map((u) => u.id)).forEach((uid) => add(out.userChangePages, uid, p));
    });
  }
  return out;
}

const counts = (col, list) => list.map((s) => `SUM(${col} = '${s}') AS \`s_${s}\``).join(', ');
const countsFrom = (row, list) => Object.fromEntries(list.map((s) => [s, num(row[`s_${s}`])]));

async function data(user, q) {
  const s = await resolveScope(user, q);
  const sc = scopeSql(s);
  const and = (k) => (sc ? ` AND ${sc[k]}` : '');
  const from = DATE.test(q.from || '') ? q.from : null;
  const to = DATE.test(q.to || '') ? q.to : null;
  // 103.3: created / opened times are UTC in the DB; the grids show IST days, so ranges and months count by the IST day.
  // end_date columns are plain DATEs (no shift).
  const istOf = (c) => (/end_date$/.test(c) ? c : `DATE_ADD(${c}, INTERVAL 330 MINUTE)`);
  const range = (c) => `${from ? ` AND ${istOf(c)} >= '${from}'` : ''}${to ? ` AND ${istOf(c)} < DATE_ADD('${to}', INTERVAL 1 DAY)` : ''}`;
  const tn = Number(user.tenantId);

  // legacy-shaped rows
  const W = `(SELECT wr.*, ${M.wrStatus('wr')} AS lstatus FROM work_requests wr WHERE wr.tenant_id = ${tn} AND wr.deleted_at IS NULL)`;
  // v1_end = the task's (V1) end date, like the Tasks grid: round 1's end, else tasks.end_date while it has no change
  const T = `(SELECT t.*, ${M.taskStatus('t')} AS lstatus, ${M.taskReviewStage('t')} AS lstage,
      COALESCE((SELECT r1.end_date FROM task_revisions r1 WHERE r1.task_id = t.id AND r1.revision_no = 1), IF(t.current_revision_no > 1, NULL, t.end_date)) AS v1_end
    FROM tasks t WHERE t.tenant_id = ${tn} AND t.deleted_at IS NULL)`;
  const C = `(SELECT r.id, r.task_id, r.opened_by, r.opened_at, r.end_date, t.id AS tid, ${M.changeStatus('r', 't')} AS lstatus
      FROM task_revisions r JOIN tasks t ON t.id = r.task_id AND t.deleted_at IS NULL WHERE r.tenant_id = ${tn} AND r.revision_no > 1${and('change')})`;
  const open = "t.lstatus NOT IN ('completed','cancelled','rejected','draft')";

  // item 115: the table on top: the 9 statuses (rows) x projects / tasks / changes (columns), same rule as the "Status" column
  // a change = round 2+ of a task: cancelled stays cancelled, the round the task is on now follows the task, an older round is completed
  const matrixP = Promise.all([
    select(`SELECT ${PH.wrPhaseSql('wr')} AS k, COUNT(*) AS n FROM work_requests wr WHERE wr.tenant_id = ${tn} AND wr.deleted_at IS NULL AND wr.status <> 'DRAFT'${range('wr.created_at')}${and('wr')} GROUP BY k`),
    // item 128 (user 2026-12-18): the task column = the task itself (V1), like the Tasks grid: once a change was asked,
    // V1 is done (Completed, or Cancelled with the task); the change's status is counted only in the Changes column
    select(`SELECT IF(t.current_revision_no > 1, IF(t.status = 'CANCELLED', 'cancelled', 'completed'), ${PH.taskPhaseSql('t')}) AS k, COUNT(*) AS n FROM tasks t WHERE t.tenant_id = ${tn} AND t.deleted_at IS NULL${range('t.created_at')}${and('task')} GROUP BY k`),
    select(`SELECT CASE WHEN r.status = 'cancelled' THEN 'cancelled' WHEN r.id = t.current_revision_id THEN ${PH.taskPhaseSql('t')} ELSE 'completed' END AS k, COUNT(*) AS n
      FROM task_revisions r JOIN tasks t ON t.id = r.task_id AND t.deleted_at IS NULL WHERE r.tenant_id = ${tn} AND r.revision_no > 1${and('change')}${range('r.opened_at')} GROUP BY k`),
  ]);
  const [wrRow, taskRow, chRow, pg, clientRow, fbRow, monthly, byVertical, byTaskType, workload, topClients, peopleRows] = await Promise.all([
    select(`SELECT COUNT(*) AS total, ${counts('wr.lstatus', WORK_REQUEST_STATUSES)} FROM ${W} wr WHERE 1 = 1${range('wr.created_at')}${and('wr')}`),
    select(`SELECT COUNT(*) AS total, ${counts('t.lstatus', TASK_STATUSES)},
        SUM(${open} AND t.deadline < ${TODAY}) AS overdue,
        SUM(${open} AND t.deadline BETWEEN ${TODAY} AND DATE_ADD(${TODAY}, INTERVAL 7 DAY)) AS due_7_days,
        SUM(t.lstatus = 'completed' AND t.lstage = 'final_approved') AS final_approved
      FROM ${T} t WHERE 1 = 1${range('t.created_at')}${and('task')}`),
    select(`SELECT COUNT(*) AS total, ${counts('c.lstatus', ISSUE_STATUSES)}, COUNT(DISTINCT c.task_id) AS tasks_with_changes
      FROM ${C} c WHERE 1 = 1${range('c.opened_at')}`),
    pageTotals(user, sc, from, to),
    select(`SELECT COUNT(DISTINCT wr.requester_user_id) AS clients, COUNT(DISTINCT wr.request_type_id) AS verticals FROM ${W} wr WHERE 1 = 1${range('wr.created_at')}${and('wr')}`),
    select(`SELECT COUNT(*) AS total, AVG(f.rating_functionality) AS functionality, AVG(f.rating_timeliness) AS timeliness, AVG(f.rating_communication) AS communication,
        SUM(f.recommendation_score >= 9) AS promoters, SUM(f.recommendation_score <= 6) AS detractors, COUNT(f.recommendation_score) AS scored
      FROM task_feedback f WHERE f.tenant_id = ${tn} AND f.deleted_at IS NULL${range('f.created_at')}${and('feedback')}`),
    select(`SELECT m.month,
        (SELECT COUNT(*) FROM ${W} wr WHERE DATE_FORMAT(DATE_ADD(wr.created_at, INTERVAL 330 MINUTE), '%Y-%m') = m.month${and('wr')}) AS requests,
        (SELECT COUNT(*) FROM ${T} t WHERE DATE_FORMAT(DATE_ADD(t.created_at, INTERVAL 330 MINUTE), '%Y-%m') = m.month${and('task')}) AS tasks_created,
        (SELECT COUNT(*) FROM ${T} t WHERE t.lstatus = 'completed' AND DATE_FORMAT(t.v1_end, '%Y-%m') = m.month${and('task')}) AS tasks_completed,
        (SELECT COUNT(*) FROM ${C} c WHERE DATE_FORMAT(DATE_ADD(c.opened_at, INTERVAL 330 MINUTE), '%Y-%m') = m.month) AS changes
      FROM (SELECT DATE_FORMAT(DATE_SUB(${to ? `'${to}'` : TODAY}, INTERVAL n MONTH), '%Y-%m') AS month FROM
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
        SUM(${open}) AS open_tasks, SUM(${open} AND t.deadline < ${TODAY}) AS overdue, SUM(t.lstatus = 'completed') AS completed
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
        COALESCE(tk.overdue, 0) AS overdue,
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
          SUM(${open} AND t.deadline < ${TODAY}) AS overdue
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

  const [mw, mt, mc] = await matrixP;
  const by = (rows) => Object.fromEntries(rows.map((r) => [r.k, num(r.n)]));
  const [cw, ct, cc] = [by(mw), by(mt), by(mc)];
  const statusMatrix = {
    rows: PH.PHASES.map((p) => ({ key: p.key, label: p.label, projects: cw[p.key] || 0, tasks: ct[p.key] || 0, changes: cc[p.key] || 0 })),
    totals: { projects: mw.reduce((s, r) => s + (r.k === 'draft' ? 0 : num(r.n)), 0), tasks: mt.reduce((s, r) => s + num(r.n), 0), changes: mc.reduce((s, r) => s + num(r.n), 0) },
  };
  await audit.logSafe('DATA.REPORT_VIEWED', { entityType: 'report', entityLabel: 'Admin overview', details: { from, to, division_id: s.divisionId, user_id: s.userId } });
  const fb = fbRow[0] || {};
  return {
    success: true,
    data: {
      range: { from, to },
      status_matrix: statusMatrix,
      scope: {
        mode: s.everyone ? 'all' : 'team', me: s.me, division_id: s.divisionId, user_id: s.userId,
        divisions: s.divisions.map((d) => ({ id: d.id, title: d.title })),
        people: s.roster.map((u) => ({ id: u.id, name: u.name, role: u.role, job_role_id: num(u.jrid), active: u.status === 'active', division_ids: u.division_ids })),
      },
      work_requests: { total: num(wrRow[0].total), status_counts: countsFrom(wrRow[0], WORK_REQUEST_STATUSES) },
      tasks: {
        total: num(taskRow[0].total), status_counts: countsFrom(taskRow[0], TASK_STATUSES), overdue: num(taskRow[0].overdue),
        due_7_days: num(taskRow[0].due_7_days), final_approved: num(taskRow[0].final_approved),
        work_pages: pg.taskPages, completed_work_pages: pg.taskPages,
      },
      changes: { total: num(chRow[0].total), status_counts: countsFrom(chRow[0], ISSUE_STATUSES), tasks_with_changes: num(chRow[0].tasks_with_changes), change_pages: pg.changePages, completed_change_pages: pg.changePages },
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
        tasks: num(r.tasks), tasks_completed: num(r.tasks_completed), open_tasks: num(r.open_tasks), overdue: num(r.overdue), work_pages: pg.userTaskPages.get(r.id) || 0,
        changes: num(r.changes), changes_completed: num(r.changes_completed), open_changes: num(r.open_changes), change_pages: pg.userChangePages.get(r.id) || 0,
      })),
    },
  };
}

module.exports = { divisionOf, data, resolveScope, scopeSql };
