'use strict';
/*
 * Item 36: loads the tenant's work (requests, tasks, changes = revisions > 1, people, step times) once per request
 * and derives the legacy admin values from it. Times in the DB are UTC; the admin panel shows IST ("YYYY-MM-DD HH:mm:ss").
 * Who sees what: Super Admin everything; everyone else their team (same rule as the Overview "My team").
 * ?scope={"team":1}|{"division_id":n}|{"user_id":n} (links from the Overview) narrows it the same way.
 */
const { select } = require('../../utils/db');
const { E } = require('../../utils/errors');
const M = require('./legacyMap');
const overview = require('./overview.service');

const ms = (x) => (x ? new Date(String(x).replace(' ', 'T') + (String(x).endsWith('Z') ? '' : 'Z')).getTime() : null);
const IST = 330 * 60000;
const ist = (t) => (t == null ? null : new Date(t + IST).toISOString().slice(0, 19).replace('T', ' '));
const hrs = (a, b) => (a != null && b != null && b >= a ? (b - a) / 36e5 : null);
const day = (v) => (v ? String(v).slice(0, 10) : null);
const fyOf = (d) => { if (!d) return '00'; const y = Number(d.slice(0, 4)); const m = Number(d.slice(5, 7)); const s = m < 4 ? y - 1 : y; return `FY ${s}-${String(s + 1).slice(2)}`; };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthOf = (d) => (d ? MONTHS[Number(d.slice(5, 7)) - 1] : '00');
const group = (rows, key) => { const m = new Map(); for (const r of rows) { const k = r[key]; if (!m.has(k)) m.set(k, []); m.get(k).push(r); } return m; };
const inList = (ids) => (ids.length ? ids.map(Number).join(',') : '0');

async function scopeIds(user, q, isAdmin) {
  let params = {};
  if (q.scope) {
    try { params = JSON.parse(q.scope); } catch (_) { params = null; }
    if (!params || typeof params !== 'object' || Array.isArray(params)) throw E.badRequest('Invalid scope');
  }
  if (isAdmin && !q.scope) return null;
  const s = await overview.resolveScope(user, { division_id: params.division_id, user_id: params.user_id });
  const sql = overview.scopeSql(s);
  if (!sql) return null;
  const tn = Number(user.tenantId);
  const [w, t, c] = await Promise.all([
    select(`SELECT wr.id FROM work_requests wr WHERE wr.tenant_id = ${tn} AND wr.deleted_at IS NULL AND ${sql.wr}`),
    select(`SELECT t.id FROM tasks t WHERE t.tenant_id = ${tn} AND t.deleted_at IS NULL AND ${sql.task}`),
    select(`SELECT r.id FROM task_revisions r JOIN tasks t ON t.id = r.task_id AND t.deleted_at IS NULL WHERE r.tenant_id = ${tn} AND r.revision_no > 1 AND ${sql.change}`),
  ]);
  return { wr: new Set(w.map((x) => x.id)), task: new Set(t.map((x) => x.id)), change: new Set(c.map((x) => x.id)) };
}

// item 122: where a row came from. Migrated rows carry 'LEG' in their number (WR-LEG-, TSK-LEG-, CR-LEG-)
const source = (no) => (/-LEG-/.test(String(no || '')) ? 'Old D-Map' : 'New D-Map');

// item 131: designations from the most senior down (the "top" manager when a vertical has several); others come last
const SENIORITY = ['chro & chief customer experience officer', 'executive vice president', 'senior vice president', 'vice president', 'associate vice president',
  'general manager', 'deputy general manager', 'assistant general manager', 'marketing manager', 'group product manager', 'senior manager', 'senior product manager',
  'manager', 'product manager', 'deputy manager', 'assistant manager', 'assistant product manager', 'senior executive', 'product executive', 'executive',
  'junior executive', 'management trainee', 'trainee'];

const CLIENT_ACTS = ['pmt_approve', 'pmt_request_changes', 'pmt_hold', 'withdraw_change', 'post_completion_change'];

async function load(user, q, isAdmin) {
  const tn = Number(user.tenantId);
  const scope = await scopeIds(user, q, isAdmin);
  const seesDrafts = (await require('./common.service').jobRoleId(user)) === 1;
  const [wrs, tasks, revs, assigns, hist, mgrs, users, divs, rts, pts, tts, metrics, deferrals, reminders, rates, crs, fixes, mgrGrants, briefs] = await Promise.all([
    select(`SELECT wr.*, ${M.wrStatus('wr')} AS lstatus FROM work_requests wr WHERE wr.tenant_id = ${tn} AND wr.deleted_at IS NULL${seesDrafts ? '' : " AND wr.status <> 'DRAFT'"}`), // item 144: not sent yet = not for the managers
    select(`SELECT t.*, ${require('../../utils/phase').roundDeadlineSql('t')} AS round_deadline, ${M.taskStatus('t')} AS lstatus, ${M.taskReviewStage('t')} AS lstage FROM tasks t WHERE t.tenant_id = ${tn} AND t.deleted_at IS NULL`),
    select(`SELECT r.*, ${M.changeStatus('r', 't')} AS lstatus FROM task_revisions r JOIN tasks t ON t.id = r.task_id AND t.deleted_at IS NULL WHERE r.tenant_id = ${tn} ORDER BY r.task_id, r.revision_no`),
    // item 130: also the released artist rows (cancelled work keeps who had it); "said no" rows are left out
    select(`SELECT ta.* FROM task_assignments ta WHERE ta.tenant_id = ${tn} AND ta.assignment_role = 'artist' AND ta.status <> 'DECLINED' ORDER BY ta.assigned_at, ta.id`),
    select(`SELECT entity_type, entity_id, transition_code, actor_user_id, occurred_at, JSON_EXTRACT(metadata, '$.quantity') AS qty FROM status_history
      WHERE tenant_id = ${tn} AND entity_type IN ('work_request','task') AND transition_code <> 'admin_correct' ORDER BY occurred_at, id`),
    select(`SELECT work_request_id, manager_user_id, division_id, released_at FROM work_request_managers WHERE tenant_id = ${tn} ORDER BY assigned_at, id`),
    select(`SELECT u.id, u.name, u.email, u.phone, u.status, (SELECT jr.title FROM job_roles jr WHERE jr.id = u.job_role_id) AS role,
        (SELECT dp.name FROM departments dp WHERE dp.id = u.department_id) AS department, (SELECT ds.name FROM designations ds WHERE ds.id = u.designation_id) AS designation,
        (SELECT l.name FROM locations l WHERE l.id = u.location_id) AS location,
        (SELECT GROUP_CONCAT(dm.division_id ORDER BY dm.is_primary DESC, dm.id) FROM division_members dm WHERE dm.user_id = u.id AND dm.valid_to IS NULL) AS div_ids
      FROM users u WHERE u.tenant_id = ${tn}`),
    select(`SELECT id, name, division_kind FROM divisions WHERE tenant_id = ${tn}`),
    select(`SELECT id, name FROM request_types WHERE tenant_id = ${tn}`),
    select(`SELECT id, name FROM project_types WHERE tenant_id = ${tn}`),
    select(`SELECT id, name FROM task_types WHERE tenant_id = ${tn}`),
    // the latest submission of each revision: its numbers
    select(`SELECT s.task_id, s.revision_id, md.code, sm.value_num FROM submissions s
      JOIN (SELECT revision_id, MAX(id) AS id FROM submissions WHERE tenant_id = ${tn} GROUP BY revision_id) l ON l.id = s.id
      JOIN submission_metrics sm ON sm.submission_id = s.id JOIN metric_definitions md ON md.id = sm.metric_id`),
    select(`SELECT d.work_request_id, COUNT(*) AS n, SUBSTRING_INDEX(GROUP_CONCAT(d.reason ORDER BY d.id DESC SEPARATOR '\n'), '\n', 1) AS reason,
        SUBSTRING_INDEX(GROUP_CONCAT(COALESCE(d.message, '') ORDER BY d.id DESC SEPARATOR '\n'), '\n', 1) AS message
      FROM work_request_deferrals d WHERE d.tenant_id = ${tn} GROUP BY d.work_request_id`),
    select(`SELECT event_code, work_request_id, task_id, change_request_id, COUNT(DISTINCT dedupe_key) AS n FROM notifications
      WHERE tenant_id = ${tn} AND channel = 'email' AND event_code IN ('WORK_REQUEST.ACCEPT_REMINDER','TASK.ACCEPT_REMINDER','PMT.REVIEW_PENDING_REMINDER')
      GROUP BY event_code, work_request_id, task_id, change_request_id`),
    select(`SELECT * FROM rate_cards WHERE tenant_id = ${tn}`),
    select(`SELECT id, revision_id, change_no, quantity, legacy_closed FROM change_requests WHERE tenant_id = ${tn} AND deleted_at IS NULL`),
    // item 123: the Super Admin's corrections (per round): their work pages and start date win over the steps
    select(`SELECT JSON_EXTRACT(metadata, '$.revision_id') AS rev_id, JSON_EXTRACT(metadata, '$.quantity') AS qty, JSON_EXTRACT(metadata, '$.start_fixed') AS sf
      FROM status_history WHERE tenant_id = ${tn} AND transition_code = 'admin_correct' AND entity_type = 'task' ORDER BY occurred_at, id`),
    // item 131: the Managers of each vertical (also former ones: old work may have no current manager)
    select(`SELECT g.user_id, g.scope_id AS division_id, g.valid_from,
        (g.revoked_at IS NULL AND g.valid_from <= UTC_TIMESTAMP(3) AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))) AS active
      FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code = 'MANAGER' WHERE g.tenant_id = ${tn} AND g.scope_type = 'division'`),
    // item 144: brief received from the requester, per person
    select(`SELECT work_request_id, user_id, side, received FROM brief_receipts WHERE tenant_id = ${tn}`),
  ]);

  const byId = (rows) => new Map(rows.map((r) => [r.id, r]));
  const U = byId(users); const D = byId(divs); const RT = byId(rts); const PT = byId(pts); const TT = byId(tts); const W = byId(wrs);
  users.forEach((u) => { u.divisions = u.div_ids ? String(u.div_ids).split(',').map(Number) : []; });
  const name = (id) => (U.get(id) || {}).name || null;
  const divNames = (u) => (u ? u.divisions.map((d) => (D.get(d) || {}).name).filter(Boolean).join(', ') : '');
  const join = (xs) => [...new Set(xs.filter(Boolean))].join(', ') || null;

  const hBy = { work_request: new Map(), task: new Map() };
  for (const h of hist) { const m = hBy[h.entity_type]; if (!m.has(h.entity_id)) m.set(h.entity_id, []); m.get(h.entity_id).push({ code: h.transition_code, actor: h.actor_user_id, t: ms(h.occurred_at), qty: h.qty == null ? null : Number(h.qty) }); }
  const revByTask = group(revs, 'task_id');
  const asgByRev = group(assigns, 'revision_id');
  const mgrByWr = group(mgrs, 'work_request_id');
  const tasksByWr = group(tasks, 'work_request_id');
  const defBy = new Map(deferrals.map((d) => [d.work_request_id, Number(d.n)]));
  const defLast = new Map(deferrals.map((d) => [d.work_request_id, { reason: d.reason, message: d.message || null }]));
  // cr (item 127): undefined = any row, null = not about a change, 'any' = about some change, a number = that change
  const crOk = (r, cr) => cr === undefined || (cr === null ? r.change_request_id == null : cr === 'any' ? r.change_request_id != null : Number(r.change_request_id) === Number(cr));
  const remind = (code, wrId, taskId, cr) => reminders.filter((r) => r.event_code === code && (wrId == null || r.work_request_id === wrId) && (taskId == null || r.task_id === taskId) && crOk(r, cr)).reduce((s, r) => s + Number(r.n), 0);
  const briefBy = group(briefs, 'work_request_id');
  // 'Yes' | 'Not yet' | 'N/A' (not asked): the manager side of a project, or one creative user
  const briefOf = (wrId, userId) => { const r = (briefBy.get(wrId) || []).filter((x) => (userId === undefined ? x.side !== 'artist' : Number(x.user_id) === Number(userId)));
    return !r.length ? 'N/A' : r.some((x) => Number(x.received)) ? 'Yes' : 'Not yet'; };
  const metricBy = new Map(); // revision_id -> { code: value }
  for (const m of metrics) { if (!metricBy.has(m.revision_id)) metricBy.set(m.revision_id, {}); metricBy.get(m.revision_id)[m.code] = Number(m.value_num); }

  // step times of one revision window of a task
  function steps(task, rev, nextRev) {
    const from = rev.revision_no === 1 ? 0 : ms(rev.opened_at);
    const until = nextRev ? ms(nextRev.opened_at) : Infinity;
    const h = (hBy.task.get(task.id) || []).filter((x) => x.t >= from && x.t < until);
    const first = (codes, after = 0) => { const x = h.find((r) => codes.includes(r.code) && r.t >= after); return x || null; };
    const requested = rev.revision_no === 1 ? (first(['create_assign', 'create_unassigned']) || h[0] || { t: ms(task.created_at) }).t : ms(rev.opened_at);
    const accepted = first(['artist_accept']);
    const submitted = first(['submit'], accepted ? accepted.t : 0);
    const cmResp = submitted ? first(['manager_approve', 'manager_reject', 'manager_complete'], submitted.t) : null; // item 151: internal approval too
    const shared = first(['manager_approve']);
    // admin table (user 2026-12-17): the client's first reaction to the shared output, whatever it was (approve, ask changes,
    // hold, cancel a change, ask after approving). Searched in the whole task history: "ask changes" opens the next round at the same moment.
    const all = hBy.task.get(task.id) || [];
    const clientResp = shared ? all.find((r) => CLIENT_ACTS.includes(r.code) && r.t >= shared.t) || null : null;
    // the day the person really started (Start or automatic start); none for old rows without steps
    const started = first(['start', 'auto_start']);
    const lastQty = [...h].reverse().find((x) => ['submit', 'manager_approve'].includes(x.code) && x.qty != null); // item 105 (U22): the approver's corrected number wins
    return {
      pages: lastQty ? lastQty.qty : null,
      started: started && started.t,
      requested, accepted: accepted && accepted.t, submitted: submitted && submitted.t, cmResp: cmResp && cmResp.t, shared: shared && shared.t, clientResp: clientResp && clientResp.t,
      clientChanges: h.filter((x) => x.code === 'pmt_request_changes').length, cmChanges: h.filter((x) => x.code === 'manager_reject').length,
    };
  }
  // 103.3: ONE pages rule for every Dashboard page: the count typed on submit (status_history, since 2026-12-09);
  // older / migrated rows: tasks.quantity (round 1) or change_requests.quantity (a change), both = legacy task_count
  const crBy = new Map(crs.map((c) => [c.revision_id, c]));
  const fixQty = new Map(); const fixStart = new Set();
  for (const f of fixes) { const r = Number(f.rev_id); if (!r) continue; if (f.qty != null && f.qty !== 'null') fixQty.set(r, Number(f.qty)); if (String(f.sf) === 'true' || Number(f.sf) === 1) fixStart.add(r); }
  const startFixed = (revId) => fixStart.has(Number(revId));
  const pagesOf = (task, rev, nextRev) => {
    if (fixQty.has(Number(rev.id))) return fixQty.get(Number(rev.id));
    const p = steps(task, rev, nextRev).pages;
    if (p != null) return p;
    if (rev.revision_no === 1) return Number(task.quantity) || 0;
    const cr = crBy.get(rev.id);
    return (cr && Number(cr.quantity)) || 0;
  };
  // admin table: the person who has (or finished) this round = the last artist given it, not everyone it passed through
  // item 130 (user 2026-12-18): the person who has / did the round; a cancelled round (only released rows): the last one who had it
  const DID = ['PENDING', 'ACCEPTED', 'COMPLETED'];
  const lastArtist = (revId) => { const all = (asgByRev.get(revId) || []).filter((a) => a.assignment_role === 'artist'); const did = all.filter((a) => DID.includes(a.status)); const l = did.length ? did : all;
    return l.length ? U.get(l[l.length - 1].assignee_user_id) || null : null; };
  // who accepted the project (the accept step); old rows: the first manager on it
  const acceptorOf = (w) => { const a = (hBy.work_request.get(w.id) || []).find((x) => x.code === 'accept'); const r = (mgrByWr.get(w.id) || [])[0];
    return U.get(a ? a.actor : r && r.manager_user_id) || null; };
  // the project manager now: the manager on the project for its own vertical (after a handover: the new one), else the acceptor
  const projectManagerOf = (w) => {
    const rows = (mgrByWr.get(w.id) || []).filter((r) => !r.released_at);
    const own = rows.find((r) => Number(r.division_id) === Number(w.handling_division_id)) || rows[0];
    const u = own ? U.get(own.manager_user_id) : acceptorOf(w);
    return u ? { user: u, vertical: (D.get(Number(own ? own.division_id : w.handling_division_id)) || {}).name || divNames(u) || null } : null;
  };
  // the vertical of a person for this work: the task's vertical if they are in it, else their first vertical
  const verticalOf = (u, divId) => u ? (D.get(overview.divisionOf(u.divisions, divId)) || {}).name || null : null;
  // item 131 (user 2026-12-18): "Task manager" = the top manager of the vertical of the creative user who has / did the work:
  // the task's vertical when the person is in it, else their first vertical. Top = a current manager first, then the most senior
  // designation, then the one who became manager first, then the name. The creative user can be that top manager themself
  // (a manager who did the work): the manager and CU verticals are always the same.
  const mgrsByDiv = group(mgrGrants, 'division_id');
  const rank = (u) => { const i = SENIORITY.indexOf(String((u && u.designation) || '').trim().toLowerCase()); return i < 0 ? SENIORITY.length : i; };
  const cuManager = (cu, divId) => {
    if (!cu) return null;
    const div = overview.divisionOf(cu.divisions, divId);
    if (!div) return null;
    const list = (mgrsByDiv.get(div) || []).map((g) => ({ g, u: U.get(g.user_id) })).filter((x) => x.u);
    if (!list.length) return null;
    const now = (x) => (Number(x.g.active) && x.u.status === 'active' ? 0 : 1);
    list.sort((a, b) => now(a) - now(b) || rank(a.u) - rank(b.u) || (ms(a.g.valid_from) || 0) - (ms(b.g.valid_from) || 0) || String(a.u.name).localeCompare(String(b.u.name)));
    return { user: list[0].u, vertical: (D.get(div) || {}).name || null };
  };
  const assignees = (revId) => (asgByRev.get(revId) || []).filter((a) => a.assignment_role === 'artist' && DID.includes(a.status)).map((a) => U.get(a.assignee_user_id)).filter(Boolean);
  const managersOf = (wrId) => (mgrByWr.get(wrId) || []).filter((m) => !m.released_at).map((m) => U.get(m.manager_user_id)).filter(Boolean);
  // task manager: delegated manager on the task, else the responsible manager
  const taskManager = (task) => { const d = (asgByRev.get(task.current_revision_id) || []).find((a) => a.assignment_role === 'delegated_manager'); return U.get(d ? d.assignee_user_id : task.responsible_manager_id) || null; };
  const rateOf = (task, fy) => {
    const art = assignees((revByTask.get(task.id) || [])[0] && revByTask.get(task.id)[0].id)[0];
    const div = task.handling_division_id || (art && art.divisions[0]);
    const fyShort = fy && fy !== '00' ? `FY ${fy.slice(5, 7)}-${fy.slice(-2)}` : null;
    return rates.find((r) => r.task_type_id === task.task_type_id && r.division_id === div && (!fyShort || r.financial_year === fyShort))
      || rates.find((r) => r.task_type_id === task.task_type_id && r.division_id === div) || null;
  };

  return {
    scope, wrs: scope ? wrs.filter((w) => scope.wr.has(w.id)) : wrs, tasks: scope ? tasks.filter((t) => scope.task.has(t.id)) : tasks,
    changes: revs.filter((r) => r.revision_no > 1 && (!scope || scope.change.has(r.id))),
    allTasksByWr: tasksByWr, revByTask, W, U, D, RT, PT, TT, metricBy, defBy, hBy,
    name, divNames, join, steps, pagesOf, crBy, assignees, managersOf, taskManager, rateOf, remind,
    defLast, lastArtist, acceptorOf, projectManagerOf, verticalOf, source, startFixed, cuManager, briefOf,
  };
}

module.exports = { load, ist, ms, hrs, day, fyOf, monthOf, inList };
