'use strict';
/*
 * My profile and My team (D-039, legacy PMT_MyTeam / CreativeManager_MyTeam / CreativeUser_MyTeam).
 * A "team" = the people who share a division with me:
 *   PMT                     -> the PMTs of my division(s) (requester side) + the projects they raised
 *   manager / lead / artist -> the creative people of my division(s) (managers, leads, artists)
 * Each member comes with a workload: open tasks, in review, changes / rework, overdue,
 * open projects (PMT), on leave today and today's leave backup.
 * Admin roles are left out of teams (they are not a team member of a division).
 */
const { one, select } = require('../utils/db');
const { E } = require('../utils/errors');
const audit = require('./audit.service');
const cover = require('./cover.service');

const ACTIVE = `g.revoked_at IS NULL AND g.valid_from <= UTC_TIMESTAMP(3) AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))`;
const CREATIVE = ['MANAGER', 'CREATIVE_LEAD', 'ARTIST'];
const REQUESTER = ['PMT'];
const inList = (a) => a.map(() => '?').join(',');
const CLOSED_TASK = "('COMPLETED','CANCELLED')";
const CLOSED_WR = "('COMPLETED','REJECTED','CANCELLED')";

// my division memberships: [{ division_id, name, side: 'creative' | 'requester', roles: [] }]
async function myDivisions(user) {
  const rows = await select(`SELECT g.scope_id AS division_id, d.name, r.code AS role FROM user_role_scopes g
                               JOIN roles r ON r.id = g.role_id AND r.status = 'active' JOIN divisions d ON d.id = g.scope_id
                              WHERE g.user_id = ? AND g.tenant_id = ? AND g.scope_type = 'division' AND ${ACTIVE}
                                AND r.code IN (${inList([...CREATIVE, ...REQUESTER])}) ORDER BY d.name`, [user.id, user.tenantId, ...CREATIVE, ...REQUESTER]);
  const map = new Map();
  for (const r of rows) {
    const key = `${r.division_id}:${REQUESTER.includes(r.role) ? 'requester' : 'creative'}`;
    if (!map.has(key)) map.set(key, { division_id: Number(r.division_id), name: r.name, side: REQUESTER.includes(r.role) ? 'requester' : 'creative', roles: [] });
    map.get(key).roles.push(r.role);
  }
  return [...map.values()];
}

// the divisions whose teams I see: my own, or EVERY division for an admin (user 2026-12-08: "admin ko sab kuch view hai")
async function isAdminViewer(user) {
  const g = await require('./rbac.service').grants(user, 'user.view');
  return g.some((x) => ['tenant', 'platform'].includes(x.scope_type));
}
async function teamDivisions(user) {
  if (!(await isAdminViewer(user))) return myDivisions(user);
  const all = await select("SELECT id, name FROM divisions WHERE tenant_id = ? AND status = 'active' ORDER BY name", [user.tenantId]);
  return all.flatMap((d) => [{ division_id: Number(d.id), name: d.name, side: 'creative', roles: ['ADMIN'] },
    { division_id: Number(d.id), name: d.name, side: 'requester', roles: ['ADMIN'] }]);
}

// workload numbers for a list of users (one query per number family)
const ROUND = require('./deadline.service').ROUND_SQL('t'); // item 105: the deadline of the task or change it is in now
async function workload(ids) {
  if (!ids.length) return {};
  const [tasks, projects, leave, backups] = await Promise.all([
    select(`SELECT ta.assignee_user_id AS uid,
                   SUM(t.status NOT IN ${CLOSED_TASK}) AS open_tasks,
                   SUM(t.status NOT IN ${CLOSED_TASK} AND t.current_revision_no <= 1) AS tasks_running,
                   SUM(t.status NOT IN ${CLOSED_TASK} AND t.current_revision_no > 1) AS changes_running,
                   SUM(t.status IN ('MANAGER_REVIEW','PMT_REVIEW')) AS in_review,
                   SUM(t.status IN ('CHANGES_REQUESTED','CHANGE_ACCEPTED','MANAGER_REWORK')) AS changes,
                   SUM(t.status NOT IN ${CLOSED_TASK} AND ${ROUND} IS NOT NULL AND ${ROUND} < DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE)) AS overdue,
                   -- item 77 (workload board): due today / within the next 7 days (IST)
                   SUM(t.status NOT IN ${CLOSED_TASK} AND ${ROUND} = DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE)) AS due_today,
                   SUM(t.status NOT IN ${CLOSED_TASK} AND ${ROUND} > DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE)
                       AND ${ROUND} <= DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE) + INTERVAL 7 DAY) AS due_week
              FROM task_assignments ta JOIN tasks t ON t.id = ta.task_id AND t.deleted_at IS NULL
             WHERE ta.assignee_user_id IN (${inList(ids)}) AND ta.status IN ('PENDING','ACCEPTED') GROUP BY ta.assignee_user_id`, ids),
    select(`SELECT requester_user_id AS uid, SUM(status <> 'DRAFT' AND status NOT IN ${CLOSED_WR}) AS open_projects,
                   SUM(status = 'DEFERRED') AS waiting_projects
              FROM work_requests WHERE requester_user_id IN (${inList(ids)}) AND deleted_at IS NULL GROUP BY requester_user_id`, ids),
    select(`SELECT u.id AS uid, ${cover.ON_LEAVE('u.id')} AS away, ${cover.LEAVE_TODAY('u.id')} AS day_type FROM users u WHERE u.id IN (${inList(ids)}) HAVING day_type IS NOT NULL`, ids), // item 169
    select(`SELECT c.absent_user_id AS uid, b.name FROM access_covers c JOIN users b ON b.id = c.cover_user_id
             WHERE c.absent_user_id IN (${inList(ids)}) AND c.revoked_at IS NULL AND ${cover.TODAY} BETWEEN c.starts_on AND c.ends_on`, ids),
  ]);
  const out = Object.fromEntries(ids.map((id) => [id, { open_tasks: 0, tasks_running: 0, changes_running: 0, in_review: 0, changes: 0, overdue: 0, due_today: 0, due_week: 0, open_projects: 0, waiting_projects: 0, on_leave: false, leave_today: null, backup: null }]));
  for (const r of tasks) Object.assign(out[r.uid], { open_tasks: Number(r.open_tasks), tasks_running: Number(r.tasks_running), changes_running: Number(r.changes_running), in_review: Number(r.in_review), changes: Number(r.changes), overdue: Number(r.overdue),
    due_today: Number(r.due_today) || 0, due_week: Number(r.due_week) || 0 });
  for (const r of projects) Object.assign(out[r.uid], { open_projects: Number(r.open_projects), waiting_projects: Number(r.waiting_projects) });
  for (const r of leave) Object.assign(out[r.uid], { on_leave: Boolean(Number(r.away)), leave_today: r.day_type }); // item 169: WFH / Short Hours shown, not counted as away
  for (const r of backups) out[r.uid].backup = r.name;
  return out;
}

const load = (n) => (n === 0 ? 'available' : n <= 5 ? 'balanced' : 'overloaded'); // legacy "Available / Balanced / Overloaded"

// GET /team
async function team(user, q = {}) {
  const divs = await teamDivisions(user);
  const groups = [];
  const all = new Set();
  for (const d of divs) {
    const roles = d.side === 'requester' ? REQUESTER : CREATIVE;
    const members = await select(`SELECT u.id, u.public_id, u.name, u.email, u.phone, ds.name AS designation,
                                         GROUP_CONCAT(DISTINCT r.code ORDER BY r.priority) AS roles
                                    FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.status = 'active'
                                    JOIN users u ON u.id = g.user_id AND u.status = 'active' AND u.deleted_at IS NULL
                                    LEFT JOIN designations ds ON ds.id = u.designation_id
                                   WHERE g.tenant_id = ? AND g.scope_type = 'division' AND g.scope_id = ? AND ${ACTIVE}
                                     AND r.code IN (${inList(roles)})
                                   GROUP BY u.id, u.public_id, u.name, u.email, u.phone, ds.name ORDER BY u.name`, [user.tenantId, d.division_id, ...roles]);
    if (!members.length && d.roles.includes('ADMIN')) continue; // admin view: skip empty sides
    members.forEach((m) => all.add(Number(m.id)));
    groups.push({ division: { id: d.division_id, name: d.name }, side: d.side, myRoles: d.roles, members });
  }
  const w = await workload([...all]);
  const term = String(q.q || '').trim().toLowerCase();
  for (const gr of groups) {
    gr.members = gr.members
      .filter((m) => !term || m.name.toLowerCase().includes(term) || m.email.includes(term))
      .map((m) => ({ ...m, id: Number(m.id), roles: String(m.roles || '').split(','), me: Number(m.id) === Number(user.id), ...w[m.id],
        load: load(w[m.id].open_tasks) }))
      // busiest first for the creative side (who has how much work), by name for PMTs
      .sort((a, b) => (gr.side === 'creative' ? b.open_tasks - a.open_tasks : 0) || a.name.localeCompare(b.name));
    const ms = gr.members.filter((m) => !m.roles.every((r) => r === 'MANAGER'));
    gr.totals = { members: gr.members.length, available: ms.filter((m) => m.load === 'available').length, balanced: ms.filter((m) => m.load === 'balanced').length,
      overloaded: ms.filter((m) => m.load === 'overloaded').length, openTasks: gr.members.reduce((s, m) => s + m.open_tasks, 0),
      // tasks (new work) and changes (sent back) counted apart (user 2026-12-08)
      tasksRunning: gr.members.reduce((s, m) => s + m.tasks_running, 0), changesRunning: gr.members.reduce((s, m) => s + m.changes_running, 0),
      openProjects: gr.members.reduce((s, m) => s + m.open_projects, 0), onLeave: gr.members.filter((m) => m.on_leave).length,
      // item 77: the team's deadlines at a glance
      dueToday: gr.members.reduce((s, m) => s + m.due_today, 0), dueWeek: gr.members.reduce((s, m) => s + m.due_week, 0),
      overdue: gr.members.reduce((s, m) => s + m.overdue, 0) };
  }
  return { groups };
}

// may `user` see `memberId` (shares a division on the same side, or admin with user.view at tenant scope)?
async function sharedDivisions(user, memberId) {
  const mine = await myDivisions(user);
  const theirs = await select(`SELECT g.scope_id AS division_id, r.code AS role FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
                                WHERE g.user_id = ? AND g.scope_type = 'division' AND ${ACTIVE}`, [memberId]);
  return mine.filter((d) => theirs.some((t) => Number(t.division_id) === d.division_id
    && (d.side === 'requester' ? REQUESTER : CREATIVE).includes(t.role))).map((d) => d.division_id);
}

// item 208 (user 2026-12-29): an artist looking at a creative teammate (My Team -> member) sees all of that person's work:
// the lists widen to the teammate's tasks / projects (tasks stay closed for the artist, projects open read only, item 207)
async function artistTeammate(user, personId) {
  const rbac = require('./rbac.service');
  if (!Number(personId) || Number(personId) === Number(user.id)) return false;
  const artist = (await rbac.grants(user, 'task.view')).some((g) => g.role_code === 'ARTIST' && g.scope_type === 'division');
  if (!artist) return false;
  const mine = (await myDivisions(user)).filter((d) => d.side === 'creative');
  if (!mine.length) return false;
  const theirs = await select(`SELECT g.scope_id AS division_id, r.code AS role FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
                                WHERE g.user_id = ? AND g.scope_type = 'division' AND ${ACTIVE}`, [Number(personId)]);
  return mine.some((d) => theirs.some((x) => Number(x.division_id) === d.division_id && CREATIVE.includes(x.role)));
}

// GET /team/members/:id: person, workload, their open tasks and projects (within the shared divisions)
async function member(user, memberId) {
  // the browser shows the person's public id (UUID); a number still works (old links)
  const byPublic = isNaN(memberId) ? await one('SELECT id FROM users WHERE public_id = ? AND tenant_id = ? AND deleted_at IS NULL', [String(memberId), user.tenantId]) : null;
  if (isNaN(memberId) && !byPublic) throw E.notFound('Team member');
  const id = byPublic ? Number(byPublic.id) : Number(memberId);
  const u = await one(`SELECT u.id, u.public_id, u.name, u.email, u.phone, ds.name AS designation, jr.title AS job_role, l.name AS location
                         FROM users u LEFT JOIN designations ds ON ds.id = u.designation_id LEFT JOIN job_roles jr ON jr.id = u.job_role_id
                         LEFT JOIN locations l ON l.id = u.location_id
                        WHERE u.id = ? AND u.tenant_id = ? AND u.deleted_at IS NULL`, [id, user.tenantId]);
  if (!u) throw E.notFound('Team member');
  let divs = id === Number(user.id) ? (await myDivisions(user)).map((d) => d.division_id) : await sharedDivisions(user, id);
  if (!divs.length) {
    // admins may look at anyone
    await require('./rbac.service').requireTenantScope(user, 'user.view', { resourceType: 'user', resourceId: id });
    divs = null;
  }
  const divF = (col) => (divs ? ` AND ${col} IN (${inList(divs)})` : '');
  const dp = divs || [];
  const notSent = (a) => `(${a}.status <> 'DRAFT' OR ${a}.requester_user_id = ${Number(user.id)})`; // item 144: only the requester sees a request that is not sent yet
  // item 135: what the viewer may open (an artist: only their own tasks and the projects of those tasks)
  const rbac = require('./rbac.service');
  const mayT = await rbac.scopeFilter(user, 'task.view', 'wr', { artistTaskAlias: 't', taskAlias: 't' });
  const mayW = await rbac.scopeFilter(user, 'work_request.view', 'wr', { wrDelegated: 'wr' });
  const [tasks, projects, w, roles] = await Promise.all([
    select(`SELECT (${mayT.sql}) AS can_open, t.id, t.task_no, t.title, t.status, ${ROUND} AS deadline, t.current_revision_no, t.is_internal, t.legacy_closed, wr.id AS request_id, wr.title AS request_title, wr.priority -- item 153: is_internal
              FROM task_assignments ta JOIN tasks t ON t.id = ta.task_id AND t.deleted_at IS NULL JOIN work_requests wr ON wr.id = t.work_request_id
             WHERE ta.assignee_user_id = ? AND ta.status IN ('PENDING','ACCEPTED') AND t.status NOT IN ${CLOSED_TASK} -- item 202: all their work, also for other teams
             ORDER BY ${ROUND} IS NULL, ${ROUND}, t.id DESC LIMIT 100`, [...mayT.params, id]),
    select(`SELECT (${mayW.sql}) AS can_open, wr.id, wr.request_no, wr.title, wr.status, wr.priority, wr.brand, wr.updated_at
              FROM work_requests wr WHERE wr.requester_user_id = ? AND wr.deleted_at IS NULL AND ${notSent('wr')} AND wr.status NOT IN ${CLOSED_WR}${divF('wr.requester_division_id')}
             ORDER BY wr.updated_at DESC LIMIT 100`, [...mayW.params, id, ...dp]),
    workload([id]),
    select(`SELECT DISTINCT r.code AS role, r.name AS role_name, g.scope_type, d.name AS division FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
              LEFT JOIN divisions d ON d.id = g.scope_id AND g.scope_type = 'division' WHERE g.user_id = ? AND ${ACTIVE} ORDER BY r.code`, [id]),
  ]);
  await audit.logSafe('DATA.USER_VIEWED', { resourceType: 'user', resourceId: id, metadata: { view: 'team_member' } });
  for (const x of [...tasks, ...projects]) x.can_open = Boolean(Number(x.can_open));
  return { ...u, roles, ...w[id], load: load(w[id].open_tasks), tasks, projects };
}

// GET /me/profile: who I am, my divisions, my managers, my team at a glance
async function profile(user) {
  const u = await one(`SELECT u.id, u.name, u.email, u.phone, ds.name AS designation, jr.title AS job_role, dp.name AS department, l.name AS location,
                              u.last_login_at, u.created_at
                         FROM users u LEFT JOIN designations ds ON ds.id = u.designation_id LEFT JOIN job_roles jr ON jr.id = u.job_role_id
                         LEFT JOIN departments dp ON dp.id = u.department_id LEFT JOIN locations l ON l.id = u.location_id WHERE u.id = ?`, [user.id]);
  const [roles, divs] = await Promise.all([
    select(`SELECT DISTINCT r.code AS role, r.name AS role_name, g.scope_type, g.scope_id, d.name AS division FROM user_role_scopes g
              JOIN roles r ON r.id = g.role_id LEFT JOIN divisions d ON d.id = g.scope_id AND g.scope_type = 'division'
             WHERE g.user_id = ? AND ${ACTIVE} ORDER BY r.code, d.name`, [user.id]),
    myDivisions(user),
  ]);
  // my managers: MANAGERs of the divisions where I am a creative member (not myself)
  const creativeDivs = divs.filter((d) => d.side === 'creative').map((d) => d.division_id);
  const managers = creativeDivs.length ? await select(`SELECT DISTINCT u.id, u.name, u.email, d.name AS division, ${cover.ON_LEAVE('u.id')} AS on_leave
        FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code = 'MANAGER' JOIN users u ON u.id = g.user_id AND u.status = 'active'
        JOIN divisions d ON d.id = g.scope_id
       WHERE g.scope_type = 'division' AND g.scope_id IN (${inList(creativeDivs)}) AND ${ACTIVE} AND u.id <> ? ORDER BY d.name, u.name`, [...creativeDivs, user.id]) : [];
  const w = await workload([user.id]);
  return { ...u, roles, divisions: divs, managers: managers.map((m) => ({ ...m, on_leave: Boolean(Number(m.on_leave)) })), workload: w[user.id] };
}

/*
 * Team projects (user 2026-12-08): the projects of my division(s).
 *   PMT side      -> projects raised from my division (requester_division_id)
 *   creative side -> projects my division works on (handling_division_id)
 * Each with tasks running / changes running / done (no artist names: PMT rule).
 * ?status=open (default) | all, ?q= search in title / number / brand.
 */
async function projects(user, q = {}) {
  const divs = await teamDivisions(user);
  const req = divs.filter((d) => d.side === 'requester').map((d) => d.division_id);
  const cre = divs.filter((d) => d.side === 'creative').map((d) => d.division_id);
  if (!req.length && !cre.length) return { items: [], total: 0 };
  const scope = [];
  const params = [];
  if (req.length) { scope.push(`w.requester_division_id IN (${inList(req)})`); params.push(...req); }
  if (cre.length) {
    scope.push(`w.handling_division_id IN (${inList(cre)})`); params.push(...cre);
    // item 202 (user 2026-12-28 "meri team ke sare project ... sister vertical se bhi kaam aaya to bhi"): + projects of other
    // divisions where a member of my team is / was assigned to a task
    scope.push(`EXISTS (SELECT 1 FROM tasks tmt JOIN task_assignments tma ON tma.task_id = tmt.id
                         JOIN user_role_scopes tmg ON tmg.user_id = tma.assignee_user_id AND tmg.scope_type = 'division' AND ${ACTIVE.replace(/g\./g, 'tmg.')}
                         JOIN roles tmr ON tmr.id = tmg.role_id AND tmr.code IN ('ARTIST','CREATIVE_LEAD','MANAGER','CREATIVE_HEAD')
                        WHERE tmt.work_request_id = w.id AND tmt.deleted_at IS NULL AND tmg.scope_id IN (${inList(cre)}))`);
    params.push(...cre);
  }
  const where = ['w.tenant_id = ?', 'w.deleted_at IS NULL', `(w.status <> 'DRAFT' OR w.requester_user_id = ${Number(user.id)})`, // item 144
    `(${scope.join(' OR ')})`];
  params.unshift(user.tenantId);
  if (q.status !== 'all') where.push(`w.status NOT IN ${CLOSED_WR}`);
  if (q.q) { where.push('(w.title LIKE ? OR w.request_no LIKE ? OR w.brand LIKE ?)'); const k = `%${String(q.q).slice(0, 80)}%`; params.push(k, k, k); }
  const limit = Math.min(Number(q.limit) || 50, 200);
  const offset = Math.max(Number(q.offset) || 0, 0);
  const PH = require('../utils/phase');
  // item 135: an artist sees the whole team's projects but may open only the ones with a task of theirs (same rule as the Projects page)
  const may = await require('./rbac.service').scopeFilter(user, 'work_request.view', 'w', { wrDelegated: 'w' });
  // item 207 (user 2026-12-29): an artist also opens (read only) every project of their team listed here
  const peekOk = (await require('./rbac.service').grants(user, 'work_request.view')).some((g) => g.role_code === 'ARTIST' && g.scope_type === 'division');
  const teamSql = cre.length ? `(${scope.slice(req.length ? 1 : 0).join(' OR ')})` : '0';
  const teamParams = cre.length ? [...cre, ...cre] : [];
  const items = await select(`SELECT ((${may.sql})${peekOk ? ` OR ${teamSql}` : ''}) AS can_open, w.id, w.public_id, w.request_no, w.title, w.brand, w.status, w.priority, DATE_FORMAT(w.due_date, '%Y-%m-%d') AS due_date, DATE_FORMAT(${PH.finalDeadlineSql('w')}, '%Y-%m-%d') AS final_deadline,
          w.requester_user_id, w.handling_division_id, ${PH.wrPhaseSql('w')} AS phase, ${PH.wrOverdueSql('w')} AS overdue, -- item 120: table with status + With
          w.updated_at, ru.name AS requester_name, rd.name AS requester_division, hd.name AS handling_division,
          (SELECT GROUP_CONCAT(DISTINCT mu.name ORDER BY mu.name SEPARATOR ', ') FROM work_request_managers m JOIN users mu ON mu.id = m.manager_user_id
            WHERE m.work_request_id = w.id AND m.released_at IS NULL) AS managers,
          (SELECT COUNT(*) FROM tasks t WHERE t.work_request_id = w.id AND t.deleted_at IS NULL AND t.status NOT IN ${CLOSED_TASK} AND t.current_revision_no <= 1) AS tasks_running,
          (SELECT COUNT(*) FROM tasks t WHERE t.work_request_id = w.id AND t.deleted_at IS NULL AND t.status NOT IN ${CLOSED_TASK} AND t.current_revision_no > 1) AS changes_running,
          (SELECT COUNT(*) FROM tasks t WHERE t.work_request_id = w.id AND t.deleted_at IS NULL AND t.status = 'COMPLETED') AS tasks_done
     FROM work_requests w LEFT JOIN users ru ON ru.id = w.requester_user_id
     LEFT JOIN divisions rd ON rd.id = w.requester_division_id LEFT JOIN divisions hd ON hd.id = w.handling_division_id
    WHERE ${where.join(' AND ')} ORDER BY w.updated_at DESC, w.id DESC LIMIT ? OFFSET ?`, [...may.params, ...(peekOk ? teamParams : []), ...params, limit, offset]);
  const [{ n }] = await select(`SELECT COUNT(*) AS n FROM work_requests w WHERE ${where.join(' AND ')}`, params);
  const withMap = await require('./holder.service').forProjects(items, { pmtView: await require('./rbac.service').hidesArtists(user) });
  return { items: items.map((x) => { const w = withMap.get(Number(x.id)); return { ...x, can_open: Boolean(Number(x.can_open)), tasks_running: Number(x.tasks_running), changes_running: Number(x.changes_running), tasks_done: Number(x.tasks_done),
    overdue: Boolean(Number(x.overdue)), phase_label: PH.LABEL[x.phase], with: w ? w.text : null, with_on_hold: Boolean(w && w.on_hold), requester_user_id: undefined, handling_division_id: undefined }; }),
    total: Number(n), limit, offset };
}

// item 178 (user 2026-12-24): "Next 2 weeks" on My Team for managers / leads (admin: every division): per person of the
// creative team, the open tasks / changes due on each of the next 14 days (deadline of the round they are in now), what is
// already overdue, and their leaves (Full day / Half day / Optional Leave / Short Hours / WFH). Weekends + regional
// holidays are marked. Read only; logged DATA.REPORT_VIEWED.
const LEAD_ROLES = ['MANAGER', 'CREATIVE_LEAD', 'ADMIN'];
const AWAY = ['Full day', 'Half day', 'Optional Leave'];
const LEAVE_ORDER = ['Full day', 'Optional Leave', 'Half day', 'Short Hours', 'WFH'];
async function forecast(user, q = {}) {
  const lt = require('../utils/leadTime');
  const holiday = require('./holiday.service');
  const span = Math.min(Math.max(Number(q.days) || 14, 7), 28);
  const divs = (await teamDivisions(user)).filter((d) => d.side === 'creative' && d.roles.some((r) => LEAD_ROLES.includes(r)));
  if (!divs.length) throw E.forbidden('Only managers and Creative Leads see the plan of their team', { code: 'SECURITY.PERMISSION_DENIED' });
  const today = lt.todayIndia(); const last = lt.addDays(today, span - 1);
  const [hol, holNames] = await Promise.all([holiday.set(user.tenantId), holiday.regionalIn(user.tenantId, today, last)]);
  const names = new Map(holNames.map((x) => [x.date, x.name]));
  const days = [];
  for (let i = 0; i < span; i += 1) {
    const d = lt.addDays(today, i); const off = lt.offDay(d, hol);
    days.push({ date: d, weekday: new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' }),
      off: off ? (names.get(d) || (off === 'a Saturday' ? 'Saturday' : off === 'a Sunday' ? 'Sunday' : 'Holiday')) : null });
  }
  const groups = [];
  const ids = new Set();
  for (const d of divs) {
    const members = await select(`SELECT u.id, u.public_id, u.name, GROUP_CONCAT(DISTINCT r.code ORDER BY r.priority) AS roles
                                    FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.status = 'active'
                                    JOIN users u ON u.id = g.user_id AND u.status = 'active' AND u.deleted_at IS NULL
                                   WHERE g.tenant_id = ? AND g.scope_type = 'division' AND g.scope_id = ? AND ${ACTIVE} AND r.code IN (${inList(CREATIVE)})
                                   GROUP BY u.id, u.public_id, u.name ORDER BY u.name`, [user.tenantId, d.division_id, ...CREATIVE]);
    if (!members.length) continue;
    members.forEach((m) => ids.add(Number(m.id)));
    groups.push({ division: { id: d.division_id, name: d.name }, members });
  }
  const list = [...ids];
  const [due, leaves] = list.length ? await Promise.all([
    select(`SELECT ta.assignee_user_id AS uid, t.public_id, t.task_no, t.title, t.current_revision_no AS rev, DATE_FORMAT(${ROUND}, '%Y-%m-%d') AS due
              FROM task_assignments ta JOIN tasks t ON t.id = ta.task_id AND t.deleted_at IS NULL
             WHERE ta.assignee_user_id IN (${inList(list)}) AND ta.status IN ('PENDING','ACCEPTED') AND t.status NOT IN ${CLOSED_TASK}
               AND ${ROUND} IS NOT NULL AND ${ROUND} <= ? ORDER BY ${ROUND}, t.id`, [...list, last]),
    select(`SELECT user_id AS uid, DATE_FORMAT(from_date, '%Y-%m-%d') AS f, DATE_FORMAT(to_date, '%Y-%m-%d') AS t, day_type FROM leaves
             WHERE user_id IN (${inList(list)}) AND deleted_at IS NULL AND to_date >= ? AND from_date <= ?`, [...list, today, last]),
  ]) : [[], []];
  const view = (x) => ({ public_id: x.public_id, task_no: x.task_no, title: x.title, version: `V${x.rev || 1}`, due: x.due });
  for (const g of groups) {
    g.members = g.members.map((m) => {
      const id = Number(m.id);
      const mine = due.filter((x) => Number(x.uid) === id);
      const away = leaves.filter((l) => Number(l.uid) === id);
      const cells = days.map((d) => {
        const lv = away.filter((l) => l.f <= d.date && l.t >= d.date).map((l) => l.day_type);
        const leave = lv.sort((a, b) => LEAVE_ORDER.indexOf(a) - LEAVE_ORDER.indexOf(b))[0] || null; // same order as "On leave" today (item 169)
        const work = mine.filter((x) => x.due === d.date).map(view);
        return { date: d.date, due: work.length, items: work, leave, clash: Boolean(work.length && (AWAY.includes(leave) || d.off)) };
      });
      const overdue = mine.filter((x) => x.due < today).map(view);
      return { id, public_id: m.public_id, name: m.name, roles: String(m.roles || '').split(','), me: id === Number(user.id),
        overdue: overdue.length, overdueItems: overdue, total: cells.reduce((a, c) => a + c.due, 0), daysAway: cells.filter((c) => AWAY.includes(c.leave)).length, cells };
    }).sort((a, b) => (b.total + b.overdue) - (a.total + a.overdue) || a.name.localeCompare(b.name));
  }
  await audit.logSafe('DATA.REPORT_VIEWED', { resourceType: 'team_forecast', recordCount: list.length, filters: { page: 'team-forecast', days: span, from: today, to: last } });
  return { from: today, to: last, days, groups };
}

// item 180 (user 2026-12-24): My Team > Team calendar (replaces the "Next 2 weeks" tab): a month (Mon-Sun weeks) for managers /
// leads (their creative divisions) and the admin (every division). Per day:
//   due     = open tasks / changes assigned to a person whose CURRENT round deadline is that day (a passed day = overdue)
//   done    = rounds (new task or change) that ended that day, with the person who did them (not cancelled)
//   leaves  = who is on leave that day (Full day / Optional Leave / Half day / Short Hours / WFH)
//   off     = Saturday / Sunday / regional holiday name
// Filters: ?month=YYYY-MM (default this month), ?division=<id>, ?user=<id> (must be in my teams). Logged DATA.REPORT_VIEWED.
async function calendar(user, q = {}) {
  const lt = require('../utils/leadTime');
  const holiday = require('./holiday.service');
  const today = lt.todayIndia();
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(q.month || '')) ? String(q.month) : today.slice(0, 7);
  const first = `${month}-01`;
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const wd = (d) => (new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
  const from = lt.addDays(first, -wd(first)); const to = lt.addDays(lastDay, 6 - wd(lastDay));
  let divs = (await teamDivisions(user)).filter((d) => d.side === 'creative' && d.roles.some((r) => LEAD_ROLES.includes(r)));
  if (!divs.length) throw E.forbidden('Only managers and Creative Leads see the calendar of their team', { code: 'SECURITY.PERMISSION_DENIED' });
  const allDivs = divs.map((d) => ({ id: d.division_id, name: d.name }));
  if (q.division) divs = divs.filter((d) => Number(d.division_id) === Number(q.division));
  const people = new Map(); // id -> { id, public_id, name, divisions: [] }
  for (const d of divs) {
    const rows = await select(`SELECT DISTINCT u.id, u.public_id, u.name FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.status = 'active'
                                 JOIN users u ON u.id = g.user_id AND u.status = 'active' AND u.deleted_at IS NULL
                                WHERE g.tenant_id = ? AND g.scope_type = 'division' AND g.scope_id = ? AND ${ACTIVE} AND r.code IN (${inList(CREATIVE)})`,
    [user.tenantId, d.division_id, ...CREATIVE]);
    rows.forEach((u) => { const k = Number(u.id); if (!people.has(k)) people.set(k, { id: k, public_id: u.public_id, name: u.name, divisions: [] }); people.get(k).divisions.push(d.name); });
  }
  const allPeople = [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
  let ids = allPeople.map((p) => p.id);
  if (q.user) ids = ids.filter((id) => id === Number(q.user));
  const [hol, holNames] = await Promise.all([holiday.set(user.tenantId), holiday.regionalIn(user.tenantId, from, to)]);
  const names = new Map(holNames.map((x) => [x.date, x.name]));
  const [due, done, leaves] = ids.length ? await Promise.all([
    select(`SELECT ta.assignee_user_id AS uid, t.public_id, t.task_no, t.title, t.current_revision_no AS rev, DATE_FORMAT(${ROUND}, '%Y-%m-%d') AS d, w.request_no, w.title AS project
              FROM task_assignments ta JOIN tasks t ON t.id = ta.task_id AND t.deleted_at IS NULL JOIN work_requests w ON w.id = t.work_request_id AND w.deleted_at IS NULL
             WHERE ta.assignee_user_id IN (${inList(ids)}) AND ta.status IN ('PENDING','ACCEPTED') AND ta.assignment_role = 'artist' AND t.status NOT IN ${CLOSED_TASK}
               AND ${ROUND} BETWEEN ? AND ? ORDER BY t.id`, [...ids, from, to]),
    select(`SELECT x.uid, x.public_id, x.task_no, x.title, x.rev, x.d, x.request_no, x.project FROM (
              SELECT (SELECT ta.assignee_user_id FROM task_assignments ta WHERE ta.revision_id = r.id AND ta.assignment_role = 'artist' AND ta.status <> 'DECLINED'
                       ORDER BY ta.assigned_at DESC, ta.id DESC LIMIT 1) AS uid,
                     t.public_id, t.task_no, t.title, r.revision_no AS rev, DATE_FORMAT(COALESCE(r.end_date, IF(r.revision_no = 1, t.end_date, NULL)), '%Y-%m-%d') AS d,
                     w.request_no, w.title AS project
                FROM task_revisions r JOIN tasks t ON t.id = r.task_id AND t.deleted_at IS NULL JOIN work_requests w ON w.id = t.work_request_id AND w.deleted_at IS NULL
               WHERE r.tenant_id = ? AND r.status <> 'cancelled' AND NOT (r.revision_no = 1 AND t.status = 'CANCELLED')
                 AND COALESCE(r.end_date, IF(r.revision_no = 1, t.end_date, NULL)) BETWEEN ? AND ?) x
             WHERE x.uid IN (${inList(ids)}) ORDER BY x.d, x.task_no`, [user.tenantId, from, to, ...ids]),
    select(`SELECT user_id AS uid, DATE_FORMAT(from_date, '%Y-%m-%d') AS f, DATE_FORMAT(to_date, '%Y-%m-%d') AS t, day_type FROM leaves
             WHERE user_id IN (${inList(ids)}) AND deleted_at IS NULL AND to_date >= ? AND from_date <= ?`, [...ids, from, to]),
  ]) : [[], [], []];
  const who = (uid) => people.get(Number(uid)) || { name: '—' };
  const item = (x, kind) => ({ kind, user_id: Number(x.uid), name: who(x.uid).name, public_id: x.public_id, task_no: x.task_no, title: x.title,
    version: `V${x.rev || 1}`, project_no: x.request_no, project: x.project });
  const days = [];
  for (let d = from; d <= to; d = lt.addDays(d, 1)) {
    const off = lt.offDay(d, hol);
    const lv = leaves.filter((l) => l.f <= d && l.t >= d).map((l) => ({ user_id: Number(l.uid), name: who(l.uid).name, type: l.day_type }))
      .sort((a, b) => LEAVE_ORDER.indexOf(a.type) - LEAVE_ORDER.indexOf(b.type) || a.name.localeCompare(b.name));
    const open = due.filter((x) => x.d === d).map((x) => ({ ...item(x, d < today ? 'overdue' : 'due') }));
    days.push({ date: d, in_month: d.slice(0, 7) === month, today: d === today,
      off: off ? (names.get(d) || (off === 'a Saturday' ? 'Saturday' : off === 'a Sunday' ? 'Sunday' : 'Holiday')) : null,
      due: open, done: done.filter((x) => x.d === d).map((x) => item(x, 'done')), leaves: lv });
  }
  const inMonth = days.filter((d) => d.in_month);
  const totals = { due: inMonth.reduce((a, d) => a + d.due.filter((x) => x.kind === 'due').length, 0), overdue: inMonth.reduce((a, d) => a + d.due.filter((x) => x.kind === 'overdue').length, 0),
    done: inMonth.reduce((a, d) => a + d.done.length, 0), leave_days: inMonth.reduce((a, d) => a + d.leaves.filter((l) => AWAY.includes(l.type)).length, 0) };
  await audit.logSafe('DATA.REPORT_VIEWED', { resourceType: 'team_calendar', recordCount: ids.length,
    filters: { page: 'team-calendar', month, division: q.division || null, user: q.user || null } });
  return { month, from, to, today, divisions: allDivs, people: allPeople.map((p) => ({ id: p.id, public_id: p.public_id, name: p.name, divisions: p.divisions })), totals, days };
}

module.exports = { artistTeammate, team, member, profile, myDivisions, projects, forecast, calendar };
