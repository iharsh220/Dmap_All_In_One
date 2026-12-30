'use strict';
/*
 * Work requests: PMT raises -> handling division manager accepts / defers /
 * rejects -> tasks -> completed automatically when every task is done.
 */
const crypto = require('crypto');
const { one, select, exec, insert, tx } = require('../utils/db');
const { E, AppError } = require('../utils/errors');
const wf = require('./workflow.service');
const rbac = require('./rbac.service');
const myTurn = require('./myTurn.service');
const seq = require('./sequence.service');
const audit = require('./audit.service');

const PRIORITIES = ['low', 'medium', 'high', 'critical'];
const DEFER_REASONS = ['insufficient_details', 'incorrect_request_type', 'other'];
const label = (wr) => `${wr.request_no} ${wr.title}`.slice(0, 255);
const scopeOf = (wr) => ({ tenant_id: wr.tenant_id, requester_division_id: wr.requester_division_id, requester_user_id: wr.requester_user_id,
  handling_division_id: wr.handling_division_id, project_id: wr.project_id });
// item 26: a task given to another division's manager is handled there. projectSide = the project's
// managers may still act on it (view, approve, cancel, take back); false = only the task's own division
// (assign the artist, accept a change, hold: the task manager's job).
const taskScope = (wr, task, projectSide = true) => ({ ...scopeOf(wr), task_id: task.id,
  legacyTask: task.task_no?.startsWith('TSK-LEG-') && Number(task.handling_division_id) === Number(wr.handling_division_id),
  responsible_manager_id: task.responsible_manager_id,
  handling_division_ids: [...new Set([task.handling_division_id, ...(projectSide ? [wr.handling_division_id] : [])].map(Number))] });
// the project as seen by everyone who handles one of its tasks (task managers of other divisions)
async function viewScope(wr, t) {
  const rows = await select(`SELECT DISTINCT handling_division_id AS d FROM tasks WHERE work_request_id = ? AND deleted_at IS NULL
                               AND handling_division_id <> ?`, [wr.id, wr.handling_division_id], t);
  // work_request_id: lets an artist reach the project of a task they are / were assigned to, in any division (rbac.authorize)
  return { ...scopeOf(wr), work_request_id: wr.id, handling_division_ids: [Number(wr.handling_division_id), ...rows.map((r) => Number(r.d))] };
}

async function lock(t, user, id) {
  const wr = await one(`SELECT * FROM work_requests WHERE ${isNaN(id) ? 'public_id' : 'id'} = ? AND tenant_id = ?
                          AND deleted_at IS NULL FOR UPDATE`, [id, user.tenantId], t);
  if (!wr) throw E.notFound('Work request');
  return wr;
}

// Legacy about_project: { output_devices: [...], target_audience: [...] } (labels from brief_options)
const BRIEF_KEYS = ['output_devices', 'target_audience'];
function cleanBrief(v, errors) {
  if (v === undefined || v === null || v === '') return null;
  let o = v;
  if (typeof o === 'string') { try { o = JSON.parse(o); } catch (_) { errors.push('brief must be JSON'); return null; } }
  if (typeof o !== 'object' || Array.isArray(o)) { errors.push('brief must be an object { output_devices: [], target_audience: [] }'); return null; }
  const out = {};
  for (const k of BRIEF_KEYS) {
    const arr = o[k] === undefined ? [] : o[k];
    if (!Array.isArray(arr) || arr.length > 30 || arr.some((x) => typeof x !== 'string' || !x.trim() || x.length > 100)) {
      errors.push(`brief.${k} must be a list of up to 30 labels`); continue;
    }
    out[k] = [...new Set(arr.map((x) => x.trim()))];
  }
  return out;
}

// "How planned" -> earliest needed-by date (user 2026-12-08, utils/leadTime.js). Later dates are fine, earlier never.
const lead = require('../utils/leadTime');
const phase = require('../utils/phase'); // item 107
const ymd = (v) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);
function dueCheck(priority, due, errors, hol = null, byManager = false, from = undefined) {
  const p = priority || 'medium';
  const earliest = lead.earliestDue(p, from, hol); // item 88: company holidays skipped
  if (!due) return earliest; // not given: set it to the earliest allowed date
  // item 105 (T1 + C13): a manager may choose an early day (the form warns), never a day in the past;
  // item 169: nor a Saturday, Sunday or company holiday
  if (byManager) {
    if (due < lead.todayIndia()) errors.push('dueDate: this day is in the past. Choose today or a later day');
    else if (!lead.isWorkingDay(due, hol)) errors.push(`dueDate: ${due} is ${lead.offDay(due, hol)}. Choose a working day`);
    return due;
  }
  if (due < earliest) {
    errors.push(`dueDate: a ${({ low: 'Visionary', medium: 'Well-timed', high: 'Rushed', critical: 'Delayed' })[p]} request needs at least `
      + `${lead.LEAD_DAYS[p]} working days (Mon-Fri, holidays skipped). Earliest date: ${earliest}`);
  }
  else if (!lead.isWorkingDay(due, hol)) errors.push('dueDate: this is a weekend or a company holiday. Choose a working day'); // item 105 (U5)
  return due;
}

/*
 * Item 144 (user 2026-12-21): "How urgent is your request?" gives a tentative date (due_date, counted by the server); the requester
 * gives the go live date (execution_date, any working day from today: item 169). The final deadline = the latest task / change deadline.
 * send_on (optional) = the request is saved as a DRAFT and goes to the creative team on that working day (job scheduled_requests).
 */
// hol = regional holidays: a NEW go live date must be a working day (item 169); without hol (a date already saved) it is not checked
function useDate(v, errors, { required = true, from = lead.todayIndia(), hol = null } = {}) {
  if (v === undefined || v === null || v === '') { if (required) errors.push('executionDate: choose the go live date'); return null; }
  if (!lead.isDate(v)) errors.push('executionDate must be a real date (YYYY-MM-DD)');
  else if (v < from) errors.push(from > lead.todayIndia() ? 'executionDate: the go live date is before the day the request is sent' : 'executionDate: the go live date is in the past. Choose today or a later day');
  else if (hol && !lead.isWorkingDay(v, hol)) errors.push(`executionDate: the go live date ${v} is ${lead.offDay(v, hol)}. Choose a working day`);
  return v;
}
function sendDate(v, errors, hol) {
  if (v === undefined || v === null || v === '') return null;
  const today = lead.todayIndia();
  if (!lead.isDate(v)) errors.push('sendOn must be a real date (YYYY-MM-DD)');
  else if (v <= today) errors.push('sendOn: choose a day after today, or send the request now');
  else if (v > lead.addDays(today, 365)) errors.push('sendOn: choose a day within one year');
  else if (!lead.isWorkingDay(v, hol)) errors.push('sendOn: this is a weekend or a company holiday. Choose a working day');
  return v;
}
// a draft goes to the creative team now (button or job): the tentative date counts from today
async function sendPatch(wr) {
  const today = lead.todayIndia();
  const need = [];
  useDate(ymd(wr.execution_date), need);
  if (need.length) throw E.badRequest('Open Edit first and choose the go live date', need);
  const soon = lead.earliestDue(wr.priority, today, await require('./holiday.service').set(wr.tenant_id));
  const due = ymd(wr.due_date);
  return { requested_at: new Date(), send_on: null, ...(wr.send_on || !due || due < soon ? { due_date: soon } : {}) };
}

/*
 * Item 215 (user 2026-12-30): no two projects may have the same name ("PMTs keep using the same name, nobody knows which is which").
 * Decided: the whole company, every project (open, done, cancelled, drafts, migrated), capital/small letters and extra spaces
 * do not count ("diwali  Campaign" = "Diwali campaign"). Deleted projects do not count. Older duplicates stay as they are;
 * they are checked again only when their name is changed.
 */
const NAME_SQL = "LOWER(REGEXP_REPLACE(TRIM(title), '[[:space:]]+', ' '))";
// item 220 (manager, 2026-12-30): only OPEN projects count (drafts too). Completed, cancelled and rejected projects may share a name.
const NAME_OPEN = "status NOT IN ('COMPLETED','CANCELLED','REJECTED')";
const normName = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
async function nameTaken(tenantId, title, { exceptId = null, t } = {}) {
  const n = normName(title).slice(0, 255);
  if (!n) return null;
  return one(`SELECT id, request_no FROM work_requests WHERE tenant_id = ? AND deleted_at IS NULL AND ${NAME_OPEN} AND ${NAME_SQL} = ?${exceptId ? ' AND id <> ?' : ''}
               ORDER BY id LIMIT 1`, [tenantId, n, ...(exceptId ? [Number(exceptId)] : [])], t);
}
// up to 3 free names: "<name> – <brand>", "<name> – Dec 2026", "<name> 2", "<name> 3" ...
async function nameIdeas(tenantId, title, brand, t) {
  const base = String(title || '').trim().replace(/\s+/g, ' ').slice(0, 230);
  if (!base) return [];
  const used = new Set((await select(`SELECT ${NAME_SQL} AS n FROM work_requests WHERE tenant_id = ? AND deleted_at IS NULL AND ${NAME_OPEN} AND ${NAME_SQL} LIKE ?`,
    [tenantId, `${normName(base).replace(/[\\%_]/g, (c) => `\\${c}`)}%`], t)).map((r) => r.n));
  const month = new Date(Date.now() + 330 * 60000).toLocaleString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }); // India month
  const b = String(brand || '').trim();
  const cands = [...(b && !normName(base).includes(normName(b)) ? [`${base} – ${b}`] : []), `${base} – ${month}`];
  for (let i = 2; i <= 30; i += 1) cands.push(`${base} ${i}`);
  return cands.filter((c) => !used.has(normName(c))).slice(0, 3);
}
async function nameError(tenantId, title, brand, taken, t) {
  const ideas = await nameIdeas(tenantId, title, brand, t);
  return new AppError(409, 'NAME_TAKEN', `The project name "${String(title).trim()}" is already used by ${taken.request_no}, which is still open. Two open projects with the same name cause confusion in search. Please pick a suggested name or write your own unique name.`,
    { details: { usedBy: taken.request_no, suggestions: ideas } });
}
// GET /work-requests/name-check?title=&brand=&except=<id>: the form checks the name while it is typed
async function nameCheck(user, q = {}) {
  const ok = (await rbac.grants(user, 'work_request.create')).length || (await rbac.grants(user, 'work_request.accept')).length
    || (await rbac.grants(user, 'work_request.update_own')).length;
  if (!ok) throw E.forbidden('You do not have permission: work_request.create', { code: 'SECURITY.PERMISSION_DENIED', permissionCode: 'work_request.create' });
  const title = String(q.title || '').slice(0, 255);
  const taken = await nameTaken(user.tenantId, title, { exceptId: Number(q.except) || null });
  return { free: !taken, usedBy: taken ? taken.request_no : null, suggestions: taken ? await nameIdeas(user.tenantId, title, q.brand) : [] };
}

function validateCreate(b, hol = null, byManager = false) {
  const errors = [];
  if (!String(b.title || '').trim()) errors.push('title is required');
  if (!String(b.description || '').trim()) errors.push('description is required');
  if (!Number(b.requestTypeId)) errors.push('requestTypeId is required');
  if (!byManager && !Number(b.requesterDivisionId)) errors.push('requesterDivisionId is required');
  if (b.priority && !PRIORITIES.includes(b.priority)) errors.push(`priority must be one of ${PRIORITIES.join(', ')}`);
  if (b.dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(b.dueDate)) errors.push('dueDate must be YYYY-MM-DD');
  if (b.brand && String(b.brand).length > 100) errors.push('brand is too long (max 100)');
  b.brief = cleanBrief(b.brief, errors);
  if (byManager) b.sendOn = null; // a project started by a manager is accepted at once
  b.sendOn = sendDate(b.sendOn, errors, hol);
  if (b.sendOn) b.draft = true;
  b.executionDate = useDate(b.executionDate, errors, { required: !(b.draft === true && !b.sendOn), from: b.sendOn || undefined, hol });
  if (!errors.length) b.dueDate = dueCheck(b.priority, b.dueDate, errors, hol, byManager, b.sendOn || undefined);
  if (errors.length) throw E.badRequest('Invalid work request', errors);
}

/*
 * Item 105 (T1, C11): a creative manager starts a project for a requester. The requester is found or gets an account,
 * the project is theirs (they see everything and give the final approval) and it is accepted at once by this manager.
 */
async function createFor(user, b = {}) {
  const requesters = require('./requester.service');
  requesters.validate(b.requester);
  const out = await create(user, { ...b, draft: false }, { requester: b.requester });
  const { person, grant, ...res } = out;
  const invite = await requesters.invite(user, grant, person);
  return { ...res, requester: { id: person.id, name: person.name, email: person.email, division: person.division, isNew: person.isNew, ...(invite ? { invite } : {}) } };
}

async function create(user, b, { requester = null } = {}) {
  const forOther = Boolean(requester);
  validateCreate(b, await require('./holiday.service').set(user.tenantId), forOther); // item 88: holidays skipped
  // item 86: "Repeat" copies an old project into a new request; the old one must be visible to this user (get checks it)
  const repeatOf = b.repeatOf ? await get(user, String(b.repeatOf)) : null;
  return tx(async (t) => {
    // B-18: one person's new requests are saved one after the other; the same request again within 15 seconds (double click,
    // two tabs) is the one already saved. The person's row is the lock, so it must be the first statement.
    await one('SELECT id FROM users WHERE id = ? FOR UPDATE', [user.id], t);
    const twin = await one(`SELECT id, public_id, request_no, status, row_version, handling_division_id, description, due_date, send_on, requester_user_id FROM work_requests
       WHERE created_by = ? AND tenant_id = ? AND title = ? AND request_type_id = ? AND deleted_at IS NULL
         AND created_at >= UTC_TIMESTAMP(3) - INTERVAL 15 SECOND ORDER BY id DESC LIMIT 1 FOR UPDATE`,
    [user.id, user.tenantId, String(b.title).trim().slice(0, 255), Number(b.requestTypeId)], t);
    if (twin && !forOther && String(twin.description) === String(b.description) && ymd(twin.due_date) === (b.dueDate || null) && (twin.status === 'DRAFT') === (b.draft === true)
      && ymd(twin.send_on) === (b.sendOn || null)) {
      return { id: twin.id, publicId: twin.public_id, requestNo: twin.request_no, status: twin.status, rowVersion: Number(twin.row_version),
        team: await teamInfo(t, user.tenantId, twin.handling_division_id), repeatOf: null, alreadySaved: true };
    }
    // item 215: one name = one project (after the double-click check above, so a second click still finds its own save)
    const taken = await nameTaken(user.tenantId, b.title, { t });
    if (taken) throw await nameError(user.tenantId, b.title, b.brand, taken, t);
    const rt = await one("SELECT id FROM request_types WHERE id = ? AND tenant_id = ? AND status = 'active'", [b.requestTypeId, user.tenantId], t);
    if (!rt) throw E.badRequest('Unknown or inactive request type');
    const divs = (await select('SELECT division_id FROM request_type_divisions WHERE request_type_id = ? AND tenant_id = ?',
      [b.requestTypeId, user.tenantId], t)).map((r) => Number(r.division_id));
    if (!divs.length) throw E.unprocessable('No creative division handles this request type');
    const handling = b.handlingDivisionId ? Number(b.handlingDivisionId) : divs[0];
    if (!divs.includes(handling)) throw E.badRequest('handlingDivisionId does not handle this request type');
    if (b.projectTypeId) {
      const pt = await one('SELECT 1 AS ok FROM request_type_project_types WHERE request_type_id = ? AND project_type_id = ?',
        [b.requestTypeId, b.projectTypeId], t);
      if (!pt) throw E.badRequest('projectTypeId does not belong to this request type');
    }
    const draft = b.draft === true;
    const scopeRecord = { tenant_id: user.tenantId, requester_division_id: Number(b.requesterDivisionId) || null, handling_division_id: handling, project_id: b.projectId || null };
    let person = null; let tr; let grant;
    if (forOther) {
      // the manager needs the right to accept work of the team that will do it
      grant = await rbac.authorize(user, 'work_request.accept', scopeRecord, { resourceType: 'work_request', t });
      person = await require('./requester.service').resolve(t, user, grant, requester);
      scopeRecord.requester_division_id = person.divisionId;
      ({ tr } = await wf.resolve(t, { user, system: true, entityType: 'work_request', code: 'create', from: null, scopeRecord }));
      tr = { ...tr, notify_target: 'none' }; // accepted in the same moment: nobody has to act on a "new request"
    } else ({ tr, grant } = await wf.resolve(t, { user, entityType: 'work_request', code: draft ? 'save_draft' : 'create', from: null, scopeRecord }));

    const requestNo = await seq.next(t, user.tenantId, 'work_request', 'WR');
    const row = {
      tenant_id: user.tenantId, public_id: crypto.randomUUID(), request_no: requestNo, requester_user_id: person ? person.id : user.id,
      requester_division_id: scopeRecord.requester_division_id, handling_division_id: handling, project_id: b.projectId || null,
      request_type_id: Number(b.requestTypeId), project_type_id: b.projectTypeId || null, title: String(b.title).trim().slice(0, 255),
      brand: b.brand || null, description: String(b.description), brief: b.brief || null, priority: b.priority || 'medium',
      status: tr.to_state, requested_at: draft ? null : new Date(), due_date: b.dueDate || null, execution_date: b.executionDate || null, send_on: b.sendOn || null, remarks: b.remarks || null,
      row_version: 1, created_by: user.id, updated_by: user.id,
    };
    const id = await insert('work_requests', row, t);
    const wr = { ...row, id };
    await wf.record(t, { user, tr, grant, entityType: 'work_request', entityId: id, entityPublicId: row.public_id,
      entityLabel: label(wr), from: null, version: 1, workRequest: wr, divisionId: handling,
      after: { request_no: requestNo, title: row.title, request_type_id: row.request_type_id, handling_division_id: handling,
        ...(repeatOf ? { repeat_of: repeatOf.request_no, repeat_of_id: repeatOf.id } : {}) },
      ...(b.sendOn ? { metadata: { send_on: b.sendOn } } : {}),
      ...(person ? { metadata: { raised_for: { id: person.id, name: person.name, new_user: person.isNew } } } : {}) });
    if (person) {
      const done = await acceptRow(t, user, { ...wr, row_version: 1 }, { rowVersion: 1, title: `${user.name} started a project for you: ${label(wr)}` });
      return { id, publicId: row.public_id, requestNo, status: done.to, rowVersion: done.rowVersion, person, grant, repeatOf: repeatOf ? repeatOf.request_no : null };
    }
    // legacy "Project Request Submitted!" screen: which team got it, its manager(s), how busy it is
    const team = await teamInfo(t, user.tenantId, handling);
    return { id, publicId: row.public_id, requestNo, status: tr.to_state, rowVersion: 1, sendOn: b.sendOn || null, team, repeatOf: repeatOf ? repeatOf.request_no : null };
  });
}

// item 105 (T1): the normal "accept" step, right after the manager started the project
const acceptRow = (t, user, wr, { rowVersion, title }) => wf.apply(t, { user, entityType: 'work_request', row: wr, code: 'accept', rowVersion,
  scopeRecord: scopeOf(wr), workRequest: wr, entityLabel: label(wr), divisionId: wr.handling_division_id,
  handler: async () => {
    await insert('work_request_managers', { tenant_id: wr.tenant_id, work_request_id: wr.id, manager_user_id: user.id, division_id: wr.handling_division_id, assigned_by: user.id }, t);
    return { patch: { accepted_at: new Date() }, after: { manager_user_id: user.id }, title };
  } });

async function teamInfo(t, tenantId, divisionId) {
  const [div, managers, [busy]] = await Promise.all([
    one('SELECT id, name FROM divisions WHERE id = ?', [divisionId], t),
    select(`SELECT DISTINCT u.name, u.email FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code = 'MANAGER'
              JOIN users u ON u.id = g.user_id AND u.status = 'active' AND u.deleted_at IS NULL
             WHERE g.tenant_id = ? AND g.scope_type = 'division' AND g.scope_id = ? AND g.revoked_at IS NULL
               AND g.valid_from <= UTC_TIMESTAMP(3) AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3)) ORDER BY u.name`, [tenantId, divisionId], t),
    select(`SELECT (SELECT COUNT(*) FROM work_requests WHERE tenant_id = ? AND handling_division_id = ? AND deleted_at IS NULL
                      AND status IN ('REQUESTED','MANAGER_ACCEPTED','IN_PROGRESS')) AS requests,
                   (SELECT COUNT(*) FROM tasks WHERE tenant_id = ? AND handling_division_id = ? AND deleted_at IS NULL
                      AND status NOT IN ('COMPLETED','CANCELLED')) AS tasks`, [tenantId, divisionId, tenantId, divisionId], t),
  ]);
  return { divisionId, division: div ? div.name : null, managers, ongoingWorks: Number(busy.requests) + Number(busy.tasks) };
}

// cancel every open task of a request (request cancelled)
async function cascadeCancelTasks(t, user, wr, reason) {
  const tasks = await select(`SELECT * FROM tasks WHERE work_request_id = ? AND deleted_at IS NULL
                               AND status NOT IN ('COMPLETED','CANCELLED') FOR UPDATE`, [wr.id], t);
  for (const task of tasks) {
    await wf.apply(t, { user, system: true, entityType: 'task', row: task, code: 'cancel', reason,
      workRequest: wr, entityLabel: `${task.task_no} ${task.title}`, divisionId: task.handling_division_id,
      handler: async () => {
        await exec(`UPDATE task_assignments SET status = 'RELEASED', released_at = UTC_TIMESTAMP(3), released_by = ?, release_reason = ?
                     WHERE task_id = ? AND status IN ('PENDING','ACCEPTED')`, [user.id, 'work request cancelled', task.id], t);
        await exec(`UPDATE change_requests SET status = 'CANCELLED', cancelled_at = UTC_TIMESTAMP(3), cancel_reason = ?, row_version = row_version + 1
                     WHERE task_id = ? AND status IN ('OPEN','ACCEPTED','IN_PROGRESS')`, [reason, task.id], t);
        return { patch: { cancelled_at: new Date(), cancel_reason: reason }, metadata: { cascade: 'work_request_cancelled' } };
      } });
  }
  return tasks.length;
}

// ---- item 45: hold with limits ------------------------------------------------------------
// statuses a task can be held from (a project hold stops every open task)
const HOLDABLE = ['UNASSIGNED', 'ASSIGNED', 'ARTIST_ACCEPTED', 'IN_PROGRESS', 'MANAGER_REVIEW', 'MANAGER_REWORK', 'PMT_REVIEW', 'CHANGES_REQUESTED', 'CHANGE_ACCEPTED'];
const ids2sql = (ids) => ids.map(() => '?').join(',');

// "Keep on hold" at most workflow.hold_max_extensions times per item (counted from the log)
async function keepHold(t, entityType, row) {
  const settings = require('./settings.service');
  const max = Number(await settings.get(row.tenant_id, 'workflow.hold_max_extensions', 3));
  const [{ n }] = await select("SELECT COUNT(*) AS n FROM status_history WHERE entity_type = ? AND entity_id = ? AND transition_code = 'keep_hold'",
    [entityType, row.id], t);
  if (Number(n) >= max) throw E.unprocessable(`Kept on hold ${max} times already: resume or cancel it`, 'HOLD_LIMIT');
  return { extension: Number(n) + 1, of: max };
}

// project hold: every open task goes on hold too (system step, own log row each); the ids are kept in the project's log
async function cascadeHold(t, user, wr, reason) {
  const tasks = await select(`SELECT * FROM tasks WHERE work_request_id = ? AND deleted_at IS NULL AND status IN (${ids2sql(HOLDABLE)}) FOR UPDATE`,
    [wr.id, ...HOLDABLE], t);
  for (const task of tasks) {
    await wf.apply(t, { user, system: true, entityType: 'task', row: task, code: 'hold', reason, workRequest: wr,
      entityLabel: `${task.task_no} ${task.title}`, divisionId: task.handling_division_id,
      handler: async () => ({ patch: { status_before_hold: task.status }, metadata: { cascade: 'work_request_held' } }) });
  }
  return tasks.map((x) => Number(x.id));
}

// project resume: only the tasks the project hold stopped come back (a task held on its own stays held)
async function cascadeResume(t, user, wr) {
  const last = await one(`SELECT JSON_EXTRACT(metadata, '$.held_task_ids') AS ids FROM status_history
                           WHERE entity_type = 'work_request' AND entity_id = ? AND transition_code = 'hold' ORDER BY id DESC LIMIT 1`, [wr.id], t);
  let ids = last ? last.ids : null;
  if (typeof ids === 'string') { try { ids = JSON.parse(ids); } catch (_) { ids = null; } }
  if (!Array.isArray(ids) || !ids.length) return 0;
  const tasks = await select(`SELECT * FROM tasks WHERE id IN (${ids2sql(ids)}) AND work_request_id = ? AND status = 'ON_HOLD' AND deleted_at IS NULL FOR UPDATE`,
    [...ids, wr.id], t);
  for (const task of tasks) {
    await wf.apply(t, { user, system: true, entityType: 'task', row: task, code: 'resume', to: (row) => row.status_before_hold, workRequest: wr,
      entityLabel: `${task.task_no} ${task.title}`, divisionId: task.handling_division_id,
      handler: async () => ({ patch: { status_before_hold: null }, metadata: { cascade: 'work_request_resumed' } }) });
  }
  return tasks.length;
}

async function transition(user, id, code, body = {}) {
  return tx(async (t) => {
    const wr = await lock(t, user, id);
    const reason = body.reason ? String(body.reason).trim() : null;
    const handlers = {
      submit_draft: async () => ({ patch: await sendPatch(wr) }),
      accept: async ({ grant }) => {
        // item 114: a project moved from another vertical: its manager sets the right type of work + project type
        const types = await transferTypes(t, user, wr, body);
        await exec(`INSERT IGNORE INTO work_request_managers (tenant_id, work_request_id, manager_user_id, division_id, assigned_by)
                    VALUES (?, ?, ?, ?, ?)`, [wr.tenant_id, wr.id, user.id, wr.handling_division_id, user.id], t);
        // item 144: "Did you receive the brief from the requester?" (left out = answered later on the page)
        await require('./brief.service').record(t, { user, wr, grant, received: body.briefReceived, side: grant && grant.role_code === 'CREATIVE_LEAD' ? 'lead' : 'manager' });
        return { patch: { accepted_at: new Date(), ...(types ? types.patch : {}) }, after: { manager_user_id: user.id, ...(types ? types.after : {}) },
          ...(types ? { metadata: { types_set_after_transfer: types.after, types_before: types.before } } : {}) };
      },
      defer: async () => {
        const r = DEFER_REASONS.includes(body.deferReason) ? body.deferReason : 'other';
        await insert('work_request_deferrals', { tenant_id: wr.tenant_id, work_request_id: wr.id, deferred_by: user.id, reason: r, message: reason }, t);
        return { metadata: { defer_reason: r } };
      },
      resubmit: async () => {
        await exec(`UPDATE work_request_deferrals SET resubmitted_at = UTC_TIMESTAMP(3), resubmitted_by = ?, resubmission_count = resubmission_count + 1
                     WHERE work_request_id = ? AND resubmitted_at IS NULL`, [user.id, wr.id], t);
        return { patch: { requested_at: new Date() } };
      },
      reject: async () => ({ patch: { cancel_reason: reason } }),
      cancel: async () => {
        // item 218 (user 2026-12-30): a finished project reopened only for a new change: the requester cancels the change, not the project
        if (await rbac.hidesArtists(user) && await changeOnlyReopen(wr, t)) throw E.unprocessable(CHANGE_ONLY_MSG, 'CHANGE_ONLY_REOPEN');
        const n = await cascadeCancelTasks(t, user, wr, reason);
        return { patch: { cancelled_at: new Date(), cancel_reason: reason }, metadata: { tasks_cancelled: n } };
      },
      hold: async () => {
        const ids = await cascadeHold(t, user, wr, reason);
        return { patch: { status_before_hold: wr.status }, metadata: { held_task_ids: ids, tasks_held: ids.length } };
      },
      resume: async () => ({ patch: { status_before_hold: null }, metadata: { tasks_resumed: await cascadeResume(t, user, wr) } }),
      keep_hold: async () => ({ metadata: await keepHold(t, 'work_request', wr) }),
      manager_reopen: async () => ({ patch: { completed_at: null }, metadata: { reopened_by: 'manager' } }), // item 97
    };
    if (!handlers[code]) throw E.unprocessable(`Unknown action "${code}"`, 'INVALID_TRANSITION');
    return wf.apply(t, { user, entityType: 'work_request', row: wr, code, rowVersion: body.rowVersion, reason,
      to: code === 'resume' ? (row) => row.status_before_hold : undefined,
      scopeRecord: scopeOf(wr), workRequest: wr, entityLabel: label(wr), divisionId: wr.handling_division_id,
      handler: handlers[code] });
  });
}

// item 218 (user 2026-12-30): the project was finished and is open again ONLY because of a change asked after completion
// (every live task is Completed, or has an open post-completion change). Cancelling the project then also cancels the
// completed work (live WR-LEG-2999), so the requester gets "Cancel this change" on the task instead.
const CHANGE_ONLY_MSG = "This project was finished and is open again only for your change. To drop it, use \"Cancel this change\" on the work (before the artist starts), or ask the creative manager.";
async function changeOnlyReopen(wr, t) {
  if (!['IN_PROGRESS', 'MANAGER_ACCEPTED'].includes(wr.status)) return false;
  const [r] = await select(`SELECT COUNT(*) AS live, COALESCE(SUM(x.status = 'COMPLETED'), 0) AS done,
          COALESCE(SUM(EXISTS (SELECT 1 FROM change_requests c WHERE c.task_id = x.id AND c.revision_id = x.current_revision_id AND c.deleted_at IS NULL
                                 AND c.origin = 'post_completion' AND c.status IN ('OPEN','ACCEPTED','IN_PROGRESS'))), 0) AS ch
     FROM tasks x WHERE x.work_request_id = ? AND x.deleted_at IS NULL AND x.status <> 'CANCELLED'`, [wr.id], t);
  return Number(r.ch) > 0 && Number(r.done) + Number(r.ch) === Number(r.live);
}

// item 114 (user 2026-12-17): a project moved to a sister vertical carries the first team's type of work
// (e.g. "Artwork" done by the web team). Its new manager must set the type of work + project type when accepting.
const wasTransferred = async (wrId, t) => Boolean(await one("SELECT 1 AS x FROM status_history WHERE entity_type = 'work_request' AND entity_id = ? AND transition_code = 'transfer' LIMIT 1", [wrId], t));
async function transferTypes(t, user, wr, body) {
  if (wr.status !== 'REQUESTED' || !(await wasTransferred(wr.id, t))) return null;
  const rtId = Number(body.requestTypeId); const ptId = Number(body.projectTypeId) || null;
  if (!rtId) throw E.badRequest('Choose the type of work', ['This project came from another vertical: choose the type of work and the project type for your team']);
  const rt = await one(`SELECT rt.id, rt.name FROM request_types rt JOIN request_type_divisions d ON d.request_type_id = rt.id AND d.division_id = ?
                         WHERE rt.id = ? AND rt.tenant_id = ? AND rt.status = 'active'`, [wr.handling_division_id, rtId, wr.tenant_id], t);
  if (!rt) throw E.badRequest('Choose the type of work', ['This type of work is not done by your team']);
  const allowed = (await select(`SELECT p.id FROM request_type_project_types x JOIN project_types p ON p.id = x.project_type_id AND p.status = 'active'
                                  WHERE x.request_type_id = ?`, [rtId], t)).map((r) => Number(r.id));
  if (allowed.length && !ptId) throw E.badRequest('Choose the project type', ['Choose the project type for this type of work']);
  if (ptId && !allowed.includes(ptId)) throw E.badRequest('Choose the project type', ['This project type does not belong to the type of work']);
  const pt = ptId ? await one('SELECT name FROM project_types WHERE id = ?', [ptId], t) : null;
  const old = await one(`SELECT rt.name AS rt, pt.name AS pt FROM request_types rt LEFT JOIN project_types pt ON pt.id = ? WHERE rt.id = ?`, [wr.project_type_id, wr.request_type_id], t);
  return { patch: { request_type_id: rtId, project_type_id: ptId },
    before: { request_type_id: wr.request_type_id, request_type: old ? old.rt : null, project_type_id: wr.project_type_id, project_type: old ? old.pt : null },
    after: { request_type_id: rtId, request_type: rt.name, project_type_id: ptId, project_type: pt ? pt.name : null } };
}

// item 65 (user 2026-12-10): "Wrong kind of work selected" -> the manager moves a NEW request to a manager of another
// Digilabs division (same list as "give a task to another team"). The request stays REQUESTED, now with that division;
// that manager accepts it as usual. The PMT and the new manager are told (bell + email). Logged as WORK_REQUEST.TRANSFERRED.
async function transfer(user, id, body = {}) {
  const toId = Number(body.managerUserId); const toDiv = Number(body.divisionId);
  if (!toId || !toDiv) throw E.badRequest('Invalid transfer', ['managerUserId and divisionId are required']);
  const reason = body.reason ? String(body.reason).trim().slice(0, 1000) : null;
  return tx(async (t) => {
    const wr = await lock(t, user, id);
    const grant = await rbac.authorize(user, 'work_request.accept', scopeOf(wr), { resourceType: 'work_request', resourceId: wr.id });
    if (body.rowVersion !== undefined && Number(body.rowVersion) !== Number(wr.row_version)) {
      throw E.conflict('This record was changed by someone else. Reload and try again.', 'STALE_VERSION');
    }
    if (wr.status !== 'REQUESTED') throw E.unprocessable(`Only a new request can be moved to another team (now ${wr.status})`, 'NOT_TRANSFERABLE');
    const { items } = await require('./task.service').taskManagers(user, wr.id);
    const to = items.find((m) => Number(m.id) === toId && Number(m.division_id) === toDiv);
    if (!to) throw E.badRequest('Invalid transfer', ['Pick a manager of another Digilabs division']);
    const from = await one('SELECT name FROM divisions WHERE id = ?', [wr.handling_division_id], t);
    const version = Number(wr.row_version) + 1;
    await exec('UPDATE work_requests SET handling_division_id = ?, row_version = ?, updated_by = ? WHERE id = ?', [toDiv, version, user.id, wr.id], t);
    // item 114: the project manager becomes the new vertical's manager (the one who accepts); nobody of the old team stays on it
    await exec(`UPDATE work_request_managers SET released_at = UTC_TIMESTAMP(3), released_by = ?, release_reason = 'moved to a sister vertical'
                 WHERE work_request_id = ? AND released_at IS NULL`, [user.id, wr.id], t);
    const moved = { ...wr, handling_division_id: toDiv, row_version: version };
    const meta = { transferred_to: { id: to.id, name: to.name, division: to.division }, from_division: from ? from.name : null,
      to_division: to.division, why: 'incorrect_request_type' };
    await wf.record(t, { user, grant, tr: { to_state: wr.status, transition_code: 'transfer', audit_event_code: 'WORK_REQUEST.TRANSFERRED', notify_target: 'none' },
      entityType: 'work_request', entityId: wr.id, entityPublicId: wr.public_id, entityLabel: label(wr), from: wr.status, version, reason,
      workRequest: moved, divisionId: toDiv, before: { handling_division_id: wr.handling_division_id }, after: { handling_division_id: toDiv }, metadata: meta });
    await require('./notify.service').toUsers(t, { tenantId: wr.tenant_id, actorId: user.id, userIds: [wr.requester_user_id, to.id],
      eventCode: 'WORK_REQUEST.TRANSFERRED', entityType: 'work_request', entityId: wr.id, version, workRequest: moved,
      title: `${wr.request_no} moved to ${to.name} (${to.division}): wrong kind of work selected.${reason ? ` Note: ${reason.slice(0, 150)}` : ''}`,
      linkPath: `/work-requests/${wr.public_id}` });
    return { id: wr.id, rowVersion: version, status: wr.status, handlingDivisionId: toDiv, transferredTo: meta.transferred_to };
  });
}

// system moves: start (first task), complete (all tasks done), reopen (change on completed task)
async function systemSync(t, user, wrId) {
  const wr = await one('SELECT * FROM work_requests WHERE id = ? FOR UPDATE', [wrId], t);
  const [{ open, done, total }] = await select(
    `SELECT SUM(status NOT IN ('COMPLETED','CANCELLED')) AS open, SUM(status = 'COMPLETED') AS done, COUNT(*) AS total
       FROM tasks WHERE work_request_id = ? AND deleted_at IS NULL`, [wrId], t);
  let code = null;
  if (wr.status === 'MANAGER_ACCEPTED' && Number(total) > 0) code = 'start';
  else if (wr.status === 'IN_PROGRESS' && Number(open) === 0 && Number(done) > 0) code = 'complete';
  else if (wr.status === 'COMPLETED' && Number(open) > 0) code = 'reopen';
  if (!code) return null;
  const out = await wf.apply(t, { user, system: true, entityType: 'work_request', row: wr, code, workRequest: wr,
    entityLabel: label(wr), divisionId: wr.handling_division_id,
    // item 164: a reopened "Closed in old D-Map" project loses the mark (logged in the step metadata)
    handler: async () => ({ patch: code === 'complete' ? { completed_at: new Date() } : code === 'reopen' ? { completed_at: null, ...(Number(wr.legacy_closed) ? { legacy_closed: 0 } : {}) } : {},
      metadata: { triggered_by_user_id: user.id, tasks_done: Number(done) || 0, tasks_total: Number(total) || 0, ...(code === 'reopen' && Number(wr.legacy_closed) ? { was_closed_in_old_dmap: true } : {}) } }) });
  if (code === 'complete') { // item 24: the PMT is told by the step itself; the project's managers are told too
    const notify = require('./notify.service');
    const ids = await notify.recipients('manager', { workRequest: wr }, t);
    await notify.toUsers(t, { tenantId: wr.tenant_id, actorId: user.id, userIds: ids, eventCode: 'WORK_REQUEST.COMPLETED',
      entityType: 'work_request', entityId: wr.id, version: Number(wr.row_version) + 1, workRequest: wr,
      title: `Project ${wr.request_no} is complete: every task is approved.`, linkPath: `/work-requests/${wr.public_id}` });
  }
  return out;
}

// Default order (D-031 / D-032): my pins, then waiting for me, then open, then latest activity.
// ?sort=newest = plain newest first. Filters: status, mine (I raised it), turn=mine, pinned=true, q (search).
// item 119 (D3): the verticals and managers of the projects I may see (Creative Head / admin filters; one vertical -> no filter shown)
// item 175 (user 2026-12-24): brand suggestions on the request form = the person's own brands only:
// `top` = 5 most used (then most recent), `recent` = the last 10 other brands (not already in `top`). Same brand in another case counts once
// (grouped by the column collation, which ignores case). Drafts and deleted requests are left out.
async function myBrands(user) {
  const rows = await select(`SELECT MIN(TRIM(brand)) AS brand, COUNT(*) AS n, MAX(COALESCE(requested_at, created_at)) AS last_at
                               FROM work_requests
                              WHERE tenant_id = ? AND (requester_user_id = ? OR created_by = ?) AND deleted_at IS NULL
                                AND status <> 'DRAFT' AND brand IS NOT NULL AND TRIM(brand) <> ''
                              GROUP BY TRIM(brand)`, [user.tenantId, user.id, user.id]);
  const at = (r) => new Date(r.last_at).getTime() || 0;
  const view = (r) => ({ brand: r.brand, count: Number(r.n), lastAt: r.last_at });
  const top = [...rows].sort((a, b) => Number(b.n) - Number(a.n) || at(b) - at(a)).slice(0, 5).map(view);
  const inTop = new Set(top.map((r) => r.brand.toLowerCase())); // shown once: "recent" = the last 10 other brands
  const recent = [...rows].sort((a, b) => at(b) - at(a)).filter((r) => !inTop.has(String(r.brand).toLowerCase())).slice(0, 10).map(view);
  return { top, recent };
}

async function filterOptions(user) {
  const f = await rbac.scopeFilter(user, 'work_request.view', 'wr', { wrDelegated: 'wr' });
  const base = `FROM work_requests wr WHERE wr.tenant_id = ? AND wr.deleted_at IS NULL AND wr.status <> 'DRAFT' AND ${f.sql}`;
  // item 204 (user 2026-12-29 point 13): the creative users of my team(s) (divisions where I am manager / lead / head), for the
  // "Creative user" filter: projects / tasks / changes they work or worked on
  const ACT = (a) => `${a}.revoked_at IS NULL AND ${a}.valid_from <= UTC_TIMESTAMP(3) AND (${a}.valid_to IS NULL OR ${a}.valid_to > UTC_TIMESTAMP(3))`;
  const mine = `SELECT mg.scope_id FROM user_role_scopes mg JOIN roles mr ON mr.id = mg.role_id AND mr.code IN ('MANAGER','CREATIVE_LEAD','CREATIVE_HEAD')
                 WHERE mg.user_id = ? AND mg.tenant_id = ? AND mg.scope_type = 'division' AND ${ACT('mg')}`;
  const mineDept = `SELECT md.id FROM divisions md JOIN user_role_scopes mg ON mg.scope_type = 'department' AND mg.scope_id = md.department_id
                     JOIN roles mr ON mr.id = mg.role_id AND mr.code IN ('MANAGER','CREATIVE_LEAD','CREATIVE_HEAD')
                    WHERE mg.user_id = ? AND mg.tenant_id = ? AND ${ACT('mg')}`;
  const [divisions, managers, members] = await Promise.all([
    select(`SELECT DISTINCT d.id, d.name FROM divisions d WHERE d.id IN (SELECT wr.handling_division_id ${base}) ORDER BY d.name`, [user.tenantId, ...f.params]),
    select(`SELECT DISTINCT u.id, u.name FROM work_request_managers m JOIN users u ON u.id = m.manager_user_id
             WHERE m.released_at IS NULL AND m.work_request_id IN (SELECT wr.id ${base}) ORDER BY u.name`, [user.tenantId, ...f.params]),
    select(`SELECT DISTINCT u.id, u.name FROM user_role_scopes g
              JOIN roles r ON r.id = g.role_id AND r.code IN ('ARTIST','CREATIVE_LEAD','MANAGER','CREATIVE_HEAD')
              JOIN users u ON u.id = g.user_id AND u.status = 'active' AND u.deleted_at IS NULL
             WHERE g.tenant_id = ? AND g.scope_type = 'division' AND ${ACT('g')} AND (g.scope_id IN (${mine}) OR g.scope_id IN (${mineDept}))
             ORDER BY u.name`, [user.tenantId, user.id, user.tenantId, user.id, user.tenantId]),
  ]);
  return { divisions, managers, members };
}
// item 119 (D1): who put it on hold last (the actor of the newest hold step)
const HELD_BY = (entity, idSql) => `(SELECT hb.actor_user_id FROM status_history hb WHERE hb.entity_type = '${entity}' AND hb.entity_id = ${idSql}
  AND hb.transition_code IN ('hold','pmt_hold') ORDER BY hb.id DESC LIMIT 1)`;
async function list(user, q = {}) {
  let f = await rbac.scopeFilter(user, 'work_request.view', 'wr', { wrDelegated: 'wr' });
  // item 208: an artist on a teammate's page (My Team -> member) gets the projects the teammate works / worked on (they open
  // read only: item 207 team project)
  if (Number(q.personId) && await require('./team.service').artistTeammate(user, q.personId)) {
    f = { sql: `(${f.sql} OR EXISTS (SELECT 1 FROM tasks ppt JOIN task_assignments ppa ON ppa.task_id = ppt.id WHERE ppt.work_request_id = wr.id AND ppt.deleted_at IS NULL AND ppa.assignee_user_id = ?))`,
      params: [...f.params, Number(q.personId)] };
  }
  const turn = await myTurn.workRequest(user, 'wr');
  const pinSql = "EXISTS (SELECT 1 FROM user_pins up WHERE up.user_id = ? AND up.entity_type = 'work_request' AND up.entity_id = wr.id)";
  const where = ['wr.tenant_id = ?', 'wr.deleted_at IS NULL', f.sql];
  const params = [user.tenantId, ...f.params];
  // B-38: a draft is not sent yet: only the person who wrote it has it in the list
  where.push(draftSql('wr')); params.push(user.id, user.id);
  if (q.status) { where.push('wr.status = ?'); params.push(String(q.status)); }
  // item 107: the 9 statuses (comma list) and the second status
  const ph = phase.keysOf(q.phase); if (ph.length) { where.push(`${phase.wrPhaseSql('wr')} IN (${ph.map(() => '?').join(',')})`); params.push(...ph); }
  if (q.overdue === 'true') where.push(phase.wrOverdueSql('wr'));
  if (['pmt', 'manager', 'artist', 'none'].includes(q.waiting)) { where.push("(SELECT ws2.waiting_on FROM workflow_states ws2 WHERE ws2.entity_type = 'work_request' AND ws2.code = wr.status) = ?"); params.push(q.waiting); }
  if (q.owner === 'me') { where.push('wr.requester_user_id = ?'); params.push(user.id); } // item 144: a requester's own projects
  if (q.mine === 'true') { where.push('(wr.requester_user_id = ? OR wr.created_by = ?)'); params.push(user.id, user.id); } // item 105 (T1): also started by me for someone
  if (q.turn === 'mine') { where.push(`${turn.sql} = 1`); params.push(...turn.params); }
  if (q.pinned === 'true') { where.push(pinSql); params.push(user.id); }
  // item 119 (D1): what I put on hold myself (the project, or a task of it), so I find it and can start it again
  if (q.held === 'mine') {
    where.push(`((wr.status = 'ON_HOLD' AND ${HELD_BY('work_request', 'wr.id')} = ?)
      OR EXISTS (SELECT 1 FROM tasks hx WHERE hx.work_request_id = wr.id AND hx.deleted_at IS NULL AND hx.status = 'ON_HOLD' AND ${HELD_BY('task', 'hx.id')} = ?))`);
    params.push(user.id, user.id);
  }
  if (q.managerId) { where.push('EXISTS (SELECT 1 FROM work_request_managers fm WHERE fm.work_request_id = wr.id AND fm.released_at IS NULL AND fm.manager_user_id = ?)'); params.push(Number(q.managerId)); } // item 119 (D3)
  if (q.divisionId) { where.push('wr.handling_division_id = ?'); params.push(Number(q.divisionId)); } // item 119 (D3)
  // item 204 (user 2026-12-29 point 13): projects a creative user works / worked on (any task of it)
  if (Number(q.memberId)) { where.push('EXISTS (SELECT 1 FROM tasks fmt JOIN task_assignments fma ON fma.task_id = fmt.id WHERE fmt.work_request_id = wr.id AND fmt.deleted_at IS NULL AND fma.assignee_user_id = ?)'); params.push(Number(q.memberId)); }
  // item 206 (user 2026-12-29 My Team -> a member): everything of one person: projects they asked for (PMT) or work / worked on
  if (Number(q.personId)) {
    where.push('(wr.requester_user_id = ? OR EXISTS (SELECT 1 FROM tasks fpt JOIN task_assignments fpa ON fpa.task_id = fpt.id WHERE fpt.work_request_id = wr.id AND fpt.deleted_at IS NULL AND fpa.assignee_user_id = ?))');
    params.push(Number(q.personId), Number(q.personId));
  }
  // item 209: a number of My Team clicked (team.service workload): open_projects | waiting_projects of a requester
  if (Number(q.personId) && q.show === 'open_projects') { where.push("wr.requester_user_id = ? AND wr.status <> 'DRAFT' AND wr.status NOT IN ('COMPLETED','REJECTED','CANCELLED')"); params.push(Number(q.personId)); }
  if (Number(q.personId) && q.show === 'waiting_projects') { where.push("wr.requester_user_id = ? AND wr.status = 'DEFERRED'"); params.push(Number(q.personId)); }
  // item 204 (point 14): also the project number and the requester's (PMT) name
  if (q.q) {
    const like = `%${String(q.q).slice(0, 100).replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    where.push('(MATCH(wr.title, wr.brand, wr.description) AGAINST (? IN BOOLEAN MODE) OR wr.request_no LIKE ? OR wr.title LIKE ? OR EXISTS (SELECT 1 FROM users sru WHERE sru.id = wr.requester_user_id AND sru.name LIKE ?))');
    params.push(String(q.q).slice(0, 100), like, like, like);
  }
  const limit = Math.min(Number(q.limit) || 50, 200);
  const offset = Math.max(Number(q.offset) || 0, 0);
  const order = q.sort === 'newest' ? 'wr.id DESC'
    : "pinned DESC, my_turn DESC, wr.status NOT IN ('COMPLETED','REJECTED','CANCELLED') DESC, wr.updated_at DESC, wr.id DESC";
  const rows = await select(
    `SELECT wr.id, wr.public_id, wr.request_no, wr.title, wr.status, wr.legacy_closed, wr.priority, wr.due_date, ${phase.finalDeadlineSql('wr')} AS final_deadline, wr.execution_date, wr.send_on, wr.row_version,
            wr.requester_user_id, u.name AS requester_name, wr.requester_division_id, wr.handling_division_id,
            hd.name AS handling_division, wr.request_type_id, rt.name AS request_type, wr.created_at, wr.updated_at,
            ws.label AS status_label, ws.waiting_on, ${pinSql} AS pinned, ${turn.sql} AS my_turn,
            ${phase.wrPhaseSql('wr')} AS phase, ${phase.wrOverdueSql('wr')} AS overdue
       FROM work_requests wr
       LEFT JOIN users u ON u.id = wr.requester_user_id
       LEFT JOIN divisions hd ON hd.id = wr.handling_division_id
       LEFT JOIN request_types rt ON rt.id = wr.request_type_id
       LEFT JOIN workflow_states ws ON ws.entity_type = 'work_request' AND ws.code = wr.status
      WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`, [user.id, ...turn.params, ...params, limit, offset]);
  const [{ n }] = await select(`SELECT COUNT(*) AS n FROM work_requests wr WHERE ${where.join(' AND ')}`, params);
  const withMap = await require('./holder.service').forProjects(rows, { pmtView: await rbac.hidesArtists(user) }); // item 119 (A9)
  const items = rows.map((r) => { const w = withMap.get(Number(r.id)); return { ...r, pinned: Boolean(Number(r.pinned)), my_turn: Boolean(Number(r.my_turn)), overdue: Boolean(Number(r.overdue)),
    phase_label: phase.LABEL[r.phase], days_overdue: Number(r.overdue) ? phase.daysOver(r.final_deadline || r.due_date) : 0,
    with: w ? w.text : null, with_on_hold: Boolean(w && w.on_hold), with_me: Boolean(w && w.people.some((x) => Number(x.user_id) === Number(user.id))) }; });
  return { items, total: Number(n), limit, offset };
}

/*
 * Edit a request before a manager accepts it (legacy: the creator edits the same form,
 * e.g. after a "defer"). Only the requester; only DRAFT / REQUESTED / DEFERRED.
 * Body: any of title, description, brand, requestTypeId, projectTypeId, brief, priority, dueDate, remarks; rowVersion.
 */
const EDITABLE = ['DRAFT', 'REQUESTED', 'DEFERRED'];
const mayEdit = async (user, wr) => Number(wr.requester_user_id) === Number(user.id)
  || (await rbac.coveredRequesters(user)).includes(Number(wr.requester_user_id));
// item 152 B (user 2026-12-22): the manager corrects details the requester gave wrong, with a reason. The requester gets a
// bell + email with what changed and why; every change is in the audit log (before / after) and on the project timeline.
const MANAGER_FIELDS = ['title', 'description', 'brand', 'requestTypeId', 'projectTypeId', 'brief', 'priority', 'executionDate'];
const FIELD_LABEL = { title: 'Name', description: 'Description', brand: 'Brand', request_type_id: 'Type of work', project_type_id: 'Type of project',
  brief: 'Where it is used / who it is for', priority: 'Urgency', execution_date: 'Go live date' };
async function update(user, id, b = {}, { byAdmin = false, byManager = false } = {}) {
  return tx(async (t) => {
    const wr = await lock(t, user, id);
    const g = byManager ? await rbac.authorize(user, 'work_request.accept', scopeOf(wr), { resourceType: 'work_request', resourceId: wr.id, t })
      : await rbac.authorize(user, 'work_request.view', scopeOf(wr), { resourceType: 'work_request', resourceId: wr.id });
    const reasonText = byManager ? String(b.reason || '').trim() : '';
    if (byManager) {
      if (['DRAFT', 'CANCELLED', 'REJECTED'].includes(wr.status)) throw E.unprocessable('This project cannot be changed now (not sent yet, or closed).', 'NOT_EDITABLE');
      if (!reasonText) throw E.badRequest('Invalid change', ['reason is required: tell the requester why the details are changed']);
      if (reasonText.length > 500) throw E.badRequest('Invalid change', ['reason is too long (max 500)']);
      b = Object.fromEntries(['rowVersion', ...MANAGER_FIELDS].filter((k) => b[k] !== undefined).map((k) => [k, b[k]]));
    }
    // B-35 (user 2026-12-17): the Super Admin corrects name, brand, time given, remarks and text from the Dashboard, also later
    const admin = byAdmin && ['TENANT_ADMIN', 'PLATFORM_ADMIN'].includes(g.role_code);
    if (admin) {
      if (['CANCELLED', 'REJECTED'].includes(wr.status)) throw E.unprocessable('This project is closed. It cannot be changed.', 'NOT_EDITABLE');
      b = { rowVersion: b.rowVersion, title: b.title, brand: b.brand, priority: b.priority, remarks: b.remarks, description: b.description };
    } else if (!byManager && !(await mayEdit(user, wr))) throw E.forbidden('Only the person who raised this request (or their leave backup) can edit it');
    if (!admin && !byManager && !EDITABLE.includes(wr.status)) throw E.unprocessable('This request can no longer be edited (a manager already accepted it)', 'NOT_EDITABLE');
    if (b.rowVersion !== undefined && Number(b.rowVersion) !== Number(wr.row_version)) {
      throw E.conflict('This record was changed by someone else. Reload and try again.', 'STALE_VERSION');
    }
    const errors = [];
    const patch = {};
    if (b.title !== undefined) { if (!String(b.title).trim()) errors.push('title is required'); else patch.title = String(b.title).trim().slice(0, 255); }
    if (b.description !== undefined) { if (!String(b.description).trim()) errors.push('description is required'); else patch.description = String(b.description); }
    if (b.brand !== undefined) { if (String(b.brand || '').length > 100) errors.push('brand is too long (max 100)'); else patch.brand = String(b.brand || '').trim() || null; }
    if (b.priority !== undefined) { if (!PRIORITIES.includes(b.priority)) errors.push(`priority must be one of ${PRIORITIES.join(', ')}`); else patch.priority = b.priority; }
    // item 144: the day the work is used; a scheduled request may get another day or lose it (send_on: only before it is sent)
    const hol = await require('./holiday.service').set(wr.tenant_id);
    if (b.dueDate !== undefined) {
      if (b.dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(b.dueDate)) errors.push('dueDate must be YYYY-MM-DD');
      else if (b.dueDate && b.dueDate !== ymd(wr.due_date) && !lead.isWorkingDay(b.dueDate, hol)) errors.push(`dueDate: ${b.dueDate} is ${lead.offDay(b.dueDate, hol)}. Choose a working day`); // item 169
      else patch.due_date = b.dueDate || null;
    }
    if (b.sendOn !== undefined) {
      if (wr.status === 'DRAFT') patch.send_on = sendDate(b.sendOn, errors, hol);
      else if (b.sendOn) errors.push('sendOn: this request is already sent');
    }
    const sendOn = 'send_on' in patch ? patch.send_on : ymd(wr.send_on);
    if (b.executionDate !== undefined && !(b.executionDate && b.executionDate === ymd(wr.execution_date) && !sendOn)) patch.execution_date = useDate(b.executionDate, errors, { from: sendOn || undefined, hol: b.executionDate !== ymd(wr.execution_date) ? hol : null });
    else if (patch.send_on) useDate(ymd(wr.execution_date), errors, { from: patch.send_on });
    if (b.remarks !== undefined) patch.remarks = String(b.remarks || '').trim().slice(0, 1000) || null;
    if (b.brief !== undefined) patch.brief = cleanBrief(b.brief, errors);
    const rtId = b.requestTypeId !== undefined ? Number(b.requestTypeId) : Number(wr.request_type_id);
    if (b.requestTypeId !== undefined) {
      const rt = await one("SELECT id FROM request_types WHERE id = ? AND tenant_id = ? AND status = 'active'", [rtId, user.tenantId], t);
      if (!rt) errors.push('Unknown or inactive request type');
      else if (rtId !== Number(wr.request_type_id)) {
        // another kind of work may belong to another creative team
        const divs = (await select('SELECT division_id FROM request_type_divisions WHERE request_type_id = ? AND tenant_id = ?', [rtId, user.tenantId], t))
          .map((r) => Number(r.division_id));
        if (!divs.length) errors.push('No creative division handles this request type');
        else if (byManager && !divs.includes(Number(wr.handling_division_id))) errors.push('This type of work is done by another vertical. Use "Send to sister vertical" to move the project.');
        else {
          patch.request_type_id = rtId;
          if (!divs.includes(Number(wr.handling_division_id))) patch.handling_division_id = divs[0];
        }
      }
    }
    if (b.projectTypeId !== undefined || patch.request_type_id) {
      const ptId = b.projectTypeId !== undefined ? (Number(b.projectTypeId) || null) : wr.project_type_id;
      if (ptId) {
        const ok = await one('SELECT 1 AS ok FROM request_type_project_types WHERE request_type_id = ? AND project_type_id = ?', [rtId, ptId], t);
        if (!ok) errors.push('projectTypeId does not belong to this request type');
      }
      patch.project_type_id = ptId;
    }
    if (!admin && !byManager && !errors.length && patch.due_date) patch.due_date = dueCheck(patch.priority || wr.priority, patch.due_date, errors, hol, false, sendOn || undefined);
    else if (!admin && !byManager && !errors.length && ('priority' in patch || 'due_date' in patch || 'send_on' in patch)) { // item 144: no date given = the tentative date follows the urgency
      const p = patch.priority || wr.priority; const soon = lead.earliestDue(p, sendOn || undefined, hol); const had = ymd(wr.due_date);
      patch.due_date = p !== wr.priority || 'due_date' in patch || 'send_on' in patch || !had || had < soon ? soon : had;
    }
    if (errors.length) throw E.badRequest('Invalid work request', errors);
    // item 215: a new name must be free (the same name with other capitals / spaces is not a new name)
    if (patch.title && normName(patch.title) !== normName(wr.title)) {
      const taken = await nameTaken(wr.tenant_id, patch.title, { exceptId: wr.id, t });
      if (taken) throw await nameError(wr.tenant_id, patch.title, patch.brand !== undefined ? patch.brand : wr.brand, taken, t);
    }

    const changed = Object.keys(patch).filter((k) => JSON.stringify(patch[k] ?? null) !== JSON.stringify(normal(wr[k])));
    if (!changed.length) return { id: wr.id, publicId: wr.public_id, status: wr.status, rowVersion: Number(wr.row_version), changed: [] };
    const sets = changed.map((k) => `${k} = ?`);
    const vals = changed.map((k) => (patch[k] !== null && typeof patch[k] === 'object' ? JSON.stringify(patch[k]) : patch[k]));
    const res = await exec(`UPDATE work_requests SET ${sets.join(', ')}, row_version = row_version + 1, updated_by = ?
                             WHERE id = ? AND row_version = ?`, [...vals, user.id, wr.id, wr.row_version], t);
    if (res.affectedRows !== 1) throw E.conflict('This record was changed by someone else. Reload and try again.', 'STALE_VERSION');
    const before = Object.fromEntries(changed.map((k) => [k, normal(wr[k])])); // B-30: the old text too, not only its length
    const after = Object.fromEntries(changed.map((k) => [k, patch[k]]));
    await audit.logEvent(byManager ? 'WORK_REQUEST.DETAILS_CORRECTED' : 'WORK_REQUEST.UPDATED', { action: byManager ? 'manager_edit' : 'update', entityType: 'work_request', entityId: wr.id, entityPublicId: wr.public_id,
      entityLabel: label({ ...wr, ...patch }), workRequestId: wr.id, divisionId: patch.handling_division_id || wr.handling_division_id, reason: reasonText || undefined,
      roleCode: g.role_code, scopeType: g.scope_type, scopeId: g.scope_id, changedFields: changed, before, after, metadata: { status: wr.status, ...(admin ? { by_admin: true } : {}), ...(byManager ? { by_manager: true } : {}) } }, t);
    if (byManager) await detailsCorrected(t, user, g, wr, patch, changed, before, reasonText);
    // item 105 (T4): a request that waits for the manager was changed (a request sent back is told by "sent again")
    if (admin) {
      await require('./notify.service').tell(t, { user, workRequest: { ...wr, ...patch }, to: ['pmt', 'manager'], eventCode: 'WORK_REQUEST.UPDATED',
        version: `e${Number(wr.row_version) + 1}`, title: `The admin changed the project details: ${label({ ...wr, ...patch })}` });
    } else if (wr.status === 'REQUESTED') {
      await require('./notify.service').tell(t, { user, workRequest: { ...wr, handling_division_id: patch.handling_division_id || wr.handling_division_id }, to: ['manager'], eventCode: 'WORK_REQUEST.UPDATED',
        version: `e${Number(wr.row_version) + 1}`, title: `Request changed by the requester: ${label({ ...wr, ...patch })}` });
    }
    return { id: wr.id, publicId: wr.public_id, status: wr.status, rowVersion: Number(wr.row_version) + 1, changed };
  });
}
// item 152 B: names instead of ids, a short line per changed field ("Urgency: medium -> high")
async function detailsCorrected(t, user, g, wr, patch, changed, before, reason) {
  const nameOf = async (table, id) => (id ? ((await one(`SELECT name FROM ${table} WHERE id = ?`, [id], t)) || {}).name || `#${id}` : 'empty');
  const show = async (k, v) => {
    if (k === 'request_type_id') return nameOf('request_types', v);
    if (k === 'project_type_id') return nameOf('project_types', v);
    if (k === 'brief') { const x = v || {}; return [...(x.output_devices || []), ...(x.target_audience || [])].join(', ') || 'empty'; }
    if (v === null || v === undefined || v === '') return 'empty';
    const s = String(v); return k === 'description' ? 'changed' : s.length > 80 ? `${s.slice(0, 77)}…` : s;
  };
  const lines = [];
  for (const k of changed) lines.push(`${FIELD_LABEL[k] || k}: ${await show(k, before[k])} → ${await show(k, patch[k])}`);
  const roles = await select(`SELECT r.code FROM user_role_scopes s JOIN roles r ON r.id = s.role_id WHERE s.user_id = ? AND s.revoked_at IS NULL ORDER BY r.priority LIMIT 1`, [user.id], t);
  await insert('status_history', { tenant_id: wr.tenant_id, entity_type: 'work_request', entity_id: wr.id, work_request_id: wr.id, division_id: wr.handling_division_id,
    from_status: wr.status, to_status: wr.status, transition_code: 'details_corrected', actor_user_id: user.id, actor_type: 'user',
    actor_role_code: g.role_code || (roles[0] && roles[0].code) || null, actor_scope_type: g.scope_type || null, actor_scope_id: g.scope_id || null,
    reason: `${reason} · ${lines.join('; ')}`.slice(0, 2000), metadata: { details_corrected: true, changed, lines },
    correlation_id: require('../utils/context').get().correlationId || null }, t);
  const notify = require('./notify.service');
  const w = { ...wr, ...patch };
  await notify.toUsers(t, { tenantId: wr.tenant_id, actorId: user.id, userIds: await notify.recipients('pmt', { workRequest: w }, t), eventCode: 'WORK_REQUEST.DETAILS_CORRECTED',
    entityType: 'work_request', entityId: wr.id, version: `dc${Number(wr.row_version) + 1}`, workRequest: w,
    title: `Project details corrected by ${user.name || 'the manager'}: ${label(w)}`.slice(0, 255),
    body: [`Some details of your request were not right, so ${user.name || 'the manager'} updated them.`, `Why: ${reason}`, '', ...lines].join('\n'),
    linkPath: `/work-requests/${wr.public_id}` });
}
// DB values -> comparable values (JSON columns may come back as text, dates as Date)
function normal(v) {
  if (v === undefined || v === null) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'string' && /^[[{]/.test(v)) { try { return JSON.parse(v); } catch (_) { return v; } }
  return v;
}

/*
 * user 2026-12-15: "artist ko projects dikhne chahiye jiske task usko assigned hai; task sare dikhenge but click vo hi
 * karenge jo unke honge". An artist (ARTIST grant, not tenant-wide) opens a project only when one of its tasks is / was
 * assigned to them, in any division (same rule as comments / files on the project, collabAccess). Returns the grant;
 * grant.artistOnly = true means the page marks other people's tasks as not openable.
 */
// item 144: a scheduled request (or old draft) is only for the requester, whoever raised it, their cover and the admin, until it is sent
async function draftGate(user, wr) {
  if (wr.status !== 'DRAFT' || [wr.requester_user_id, wr.created_by].some((x) => Number(x) === Number(user.id))) return;
  if ((await rbac.coveredRequesters(user)).includes(Number(wr.requester_user_id))) return;
  if ((await rbac.grants(user, 'work_request.view')).some((g) => ['TENANT_ADMIN', 'PLATFORM_ADMIN'].includes(g.role_code))) return;
  throw E.notFound('Work request');
}
const draftSql = (a = 'wr') => `(${a}.status <> 'DRAFT' OR ${a}.requester_user_id = ? OR ${a}.created_by = ?)`; // params: user id, user id

// item 207 (user 2026-12-29 "artist ko bhi dikhna chahiye uski team ke projects ... task nai click kar sakta ... actions kuch nai"):
// a creative member (artist) opens, from My Team, a project of their team: the project's team is theirs, or a member of their
// team is / was assigned to one of its tasks (the same projects My Team lists). Read only: details, task list (tasks do not
// open), assets, output file names, comments, updates. Not in the Projects lists / search. Returns the ARTIST grant or null.
const PEEK_ACT = (a) => `${a}.revoked_at IS NULL AND ${a}.valid_from <= UTC_TIMESTAMP(3) AND (${a}.valid_to IS NULL OR ${a}.valid_to > UTC_TIMESTAMP(3))`;
async function peekGrant(user, wr, permission = 'work_request.view', t) {
  const g = (await rbac.grants(user, permission, t)).find((x) => x.role_code === 'ARTIST' && x.scope_type === 'division');
  if (!g) return null;
  const myDivs = `SELECT pg.scope_id FROM user_role_scopes pg JOIN roles pr ON pr.id = pg.role_id AND pr.code IN ('ARTIST','CREATIVE_LEAD','MANAGER','CREATIVE_HEAD')
                   WHERE pg.user_id = ? AND pg.scope_type = 'division' AND ${PEEK_ACT('pg')}`;
  const row = await one(`SELECT 1 AS ok FROM work_requests pw WHERE pw.id = ? AND (pw.handling_division_id IN (${myDivs})
      OR EXISTS (SELECT 1 FROM tasks pt JOIN task_assignments pa ON pa.task_id = pt.id
                   JOIN user_role_scopes mg ON mg.user_id = pa.assignee_user_id AND mg.scope_type = 'division' AND ${PEEK_ACT('mg')}
                   JOIN roles mr ON mr.id = mg.role_id AND mr.code IN ('ARTIST','CREATIVE_LEAD','MANAGER','CREATIVE_HEAD')
                  WHERE pt.work_request_id = pw.id AND pt.deleted_at IS NULL AND mg.scope_id IN (${myDivs})))`, [wr.id, user.id, user.id], t);
  return row ? { ...g, via: 'team_peek', peek: true } : null;
}

async function authorizeView(user, wr) {
  await draftGate(user, wr);
  const meta = { resourceType: 'work_request', resourceId: wr.id };
  let g = null; let denied = null;
  try { g = await rbac.authorize(user, 'work_request.view', await viewScope(wr), meta); } catch (e) { denied = e; }
  const artistOnly = (x) => x && x.role_code === 'ARTIST' && !['tenant', 'platform'].includes(x.scope_type);
  if (g && g.via === 'team_member') return { ...g, artistOnly: true }; // item 202: my team's work: open my team's tasks (+ mine) only
  if (g && !artistOnly(g)) return g;
  const artist = g || (await rbac.grants(user, 'work_request.view')).find(artistOnly);
  if (artist) {
    const mine = await one(`SELECT 1 AS ok FROM task_assignments ta JOIN tasks tk ON tk.id = ta.task_id
                             WHERE ta.assignee_user_id = ? AND tk.work_request_id = ? AND tk.deleted_at IS NULL LIMIT 1`, [user.id, wr.id]);
    if (mine) return { ...artist, artistOnly: true, via: g ? artist.via : 'assignment' };
  }
  const peek = await peekGrant(user, wr); // item 207: my team's project, read only
  if (peek) return { ...peek, artistOnly: true };
  if (denied) throw denied;
  throw E.forbidden('This project has no task of yours', { code: 'SECURITY.SCOPE_VIOLATION', permissionCode: 'work_request.view', ...meta });
}

async function get(user, id) {
  const wr = await one(`SELECT * FROM work_requests WHERE ${isNaN(id) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL`, [id, user.tenantId]);
  if (!wr) throw E.notFound('Work request');
  const g = await authorizeView(user, wr);
  const [tasks, managers, history, [names], pinned] = await Promise.all([
    select(`SELECT t.id, t.public_id, t.task_no, t.title, t.status, t.current_revision_no, ${require('./deadline.service').ROUND_SQL('t')} AS deadline, (SELECT re.expected_deadline FROM task_revisions re WHERE re.id = t.current_revision_id) AS expected_deadline,
                   (SELECT re.tat_days FROM task_revisions re WHERE re.id = t.current_revision_id) AS tat_days, t.row_version, t.complexity, au.name AS assignee_name, au.id AS assignee_user_id,
                   t.task_type_id, t.quantity, t.description, t.created_at, t.start_date, t.current_revision_id, t.work_request_id,
                   IF(t.current_revision_no > 1, (SELECT DATE_FORMAT(rs.start_date, '%Y-%m-%d') FROM task_revisions rs WHERE rs.id = t.current_revision_id),
                      COALESCE(DATE_FORMAT(t.start_date, '%Y-%m-%d'), (SELECT DATE_FORMAT(rs.start_date, '%Y-%m-%d') FROM task_revisions rs WHERE rs.id = t.current_revision_id))) AS round_start, -- item 119 (A3)
                   ${require('./deadline.service').LAST_SQL('t')} AS last_deadline, -- item 119 (C) -- item 78: "Save as template"; item 107: start date for "Upcoming"
                   IF(t.current_revision_no > 1, 'change', 'task') AS kind, t.completed_at, t.is_internal, t.legacy_closed, -- item 151 / 164
                   t.handling_division_id, td.name AS handling_division, t.responsible_manager_id, tm.name AS task_manager_name,
                   (t.handling_division_id <> ?) AS delegated,
                   (SELECT COUNT(*) FROM task_dependencies dd WHERE dd.task_id = t.id) AS links_total, -- item 73: linked work
                   (SELECT COUNT(*) FROM task_dependencies dd JOIN tasks lx ON lx.id = dd.depends_on_task_id
                     WHERE dd.task_id = t.id AND NOT ${require('./links.service').DONE_SQL('lx')}) AS links_open
              FROM tasks t LEFT JOIN task_assignments ta ON ta.id = COALESCE(
                     (SELECT x1.id FROM task_assignments x1 WHERE x1.task_id = t.id AND x1.status IN ('PENDING','ACCEPTED') LIMIT 1),
                     (SELECT MAX(x2.id) FROM task_assignments x2 WHERE x2.task_id = t.id AND x2.revision_id = t.current_revision_id AND x2.status = 'COMPLETED'))
              LEFT JOIN users au ON au.id = ta.assignee_user_id
              LEFT JOIN divisions td ON td.id = t.handling_division_id LEFT JOIN users tm ON tm.id = t.responsible_manager_id
             WHERE t.work_request_id = ? AND t.deleted_at IS NULL ORDER BY t.id`, [wr.handling_division_id, wr.id]),
    // item 27: every manager of the project (project manager + task managers of other divisions)
    select(`SELECT m.manager_user_id, u.name, m.assigned_at, m.division_id, d.name AS division,
                   IF(m.division_id IS NULL OR m.division_id = ?, 'project', 'task') AS role
              FROM work_request_managers m JOIN users u ON u.id = m.manager_user_id LEFT JOIN divisions d ON d.id = m.division_id
             WHERE m.work_request_id = ? AND m.released_at IS NULL ORDER BY role = 'task', m.id`, [wr.handling_division_id, wr.id]),
    select(`SELECT sh.from_status, sh.to_status, sh.transition_code, sh.actor_user_id, u.name AS actor_name, sh.actor_role_code, sh.reason, sh.occurred_at, JSON_EXTRACT(sh.metadata, '$.on_behalf_of') AS on_behalf_of,
                   JSON_UNQUOTE(JSON_EXTRACT(sh.metadata, '$.raised_for.name')) AS raised_for, JSON_UNQUOTE(JSON_EXTRACT(sh.metadata, '$.send_on')) AS send_on
              FROM status_history sh LEFT JOIN users u ON u.id = sh.actor_user_id
             WHERE sh.entity_type = 'work_request' AND sh.entity_id = ? ORDER BY sh.id`, [wr.id]),
    // item 197 (user 2026-12-28): the requester's email + phone in the project details, for everyone who may open the project
    select(`SELECT ru.name AS requester_name, ru.email AS requester_email, ru.phone AS requester_phone, rd.name AS requester_division, hd.name AS handling_division,
                   rt.name AS request_type, pt.name AS project_type
              FROM work_requests w LEFT JOIN users ru ON ru.id = w.requester_user_id
              LEFT JOIN divisions rd ON rd.id = w.requester_division_id LEFT JOIN divisions hd ON hd.id = w.handling_division_id
              LEFT JOIN request_types rt ON rt.id = w.request_type_id LEFT JOIN project_types pt ON pt.id = w.project_type_id
             WHERE w.id = ?`, [wr.id]),
    one("SELECT 1 AS p FROM user_pins WHERE user_id = ? AND entity_type = 'work_request' AND entity_id = ?", [user.id, wr.id]),
  ]);
  const deferral = wr.status === 'DEFERRED' ? await one(`SELECT d.reason, d.message, d.deferred_at, u.name AS deferred_by_name
      FROM work_request_deferrals d LEFT JOIN users u ON u.id = d.deferred_by
     WHERE d.work_request_id = ? AND d.resubmitted_at IS NULL ORDER BY d.id DESC LIMIT 1`, [wr.id]) : null;
  await audit.logSafe('DATA.WORK_REQUEST_VIEWED', { resourceType: 'work_request', resourceId: wr.id, roleCode: g.role_code,
    divisionId: wr.handling_division_id, workRequestId: wr.id });
  // item 105 (U16, C16): also finished work says who did it; the PMT reads a name only when a manager did the work
  const hideNames = await rbac.hidesArtists(user);
  for (const x of tasks) x.is_internal = Boolean(Number(x.is_internal));
  const mgrIds = hideNames ? await rbac.managersAmong(tasks.map((x) => x.assignee_user_id)) : null;
  for (const x of tasks) {
    if (hideNames && x.assignee_name && !mgrIds.has(Number(x.assignee_user_id))) x.assignee_name = rbac.CREATIVE_TEAM;
    delete x.assignee_user_id;
  }
  // project page (user 2026-12-08): every change round of every task, apart from the tasks themselves
  const changes = await select(`SELECT c.id, c.public_id, c.change_no, c.task_id, t.public_id AS task_public_id, t.task_no, t.title AS task_title, c.revision_id, r.revision_no, c.origin,
          c.status AS change_status, c.legacy_closed, -- item 164
          c.reason, c.complexity, DATE_FORMAT(c.deadline, '%Y-%m-%d') AS deadline, u.name AS requested_by_name,
          c.created_at AS requested_at, c.resolved_at, (r.revision_no = t.current_revision_no) AS current,
          c.accepted_at, ua.name AS accepted_by_name, -- item 72: the manager took the change on
          (SELECT MAX(d.decided_at) FROM review_decisions d WHERE d.revision_id = c.revision_id AND d.stage = 'manager' AND d.decision = 'approved') AS manager_approved_at,
          (SELECT MAX(d.decided_at) FROM review_decisions d WHERE d.revision_id = c.revision_id AND d.stage = 'pmt' AND d.decision = 'approved') AS pmt_approved_at,
          IF(r.revision_no = t.current_revision_no, t.status, IF(c.status = 'CANCELLED', 'CANCELLED', 'COMPLETED')) AS status
     FROM change_requests c JOIN tasks t ON t.id = c.task_id AND t.deleted_at IS NULL
     JOIN task_revisions r ON r.id = c.revision_id LEFT JOIN users u ON u.id = c.requested_by LEFT JOIN users ua ON ua.id = c.accepted_by
    WHERE c.work_request_id = ? AND c.deleted_at IS NULL ORDER BY c.id DESC`, [wr.id]);
  for (const c of changes) c.current = Boolean(c.current);
  // item 119 (A2, A9): each task shows its versions (V1, V2 ...) with their status, and who has it now
  const holders = await require('./holder.service').forTasks(tasks, { pmtView: hideNames });
  const revs = tasks.length ? await select(`SELECT r.task_id, r.revision_no, r.status, DATE_FORMAT(r.deadline, '%Y-%m-%d') AS deadline,
          c.status AS change_status FROM task_revisions r LEFT JOIN change_requests c ON c.revision_id = r.id AND c.deleted_at IS NULL
         WHERE r.task_id IN (${tasks.map(() => '?').join(',')}) ORDER BY r.task_id, r.revision_no`, tasks.map((x) => x.id)) : [];
  for (const x of tasks) {
    const w = holders.get(Number(x.id));
    Object.assign(x, { with: w ? w.text : null, with_on_hold: Boolean(w && w.on_hold), with_me: Boolean(w && Number(w.user_id) === Number(user.id)) });
    if (x.deadline) x.last_deadline = null;
    x.versions = revs.filter((r) => Number(r.task_id) === Number(x.id)).map((r) => {
      const current = Number(r.revision_no) === Number(x.current_revision_no);
      const p = current ? phase.taskPhase(x) : r.status === 'cancelled' ? 'cancelled'
        : r.change_status ? phase.changePhase({ status: r.change_status, current: false }, x) : 'completed';
      return { no: Number(r.revision_no), label: `V${r.revision_no}`, phase: p, phase_label: phase.LABEL[p], current, deadline: r.deadline };
    });
    delete x.current_revision_id;
  }
  for (const x of tasks) {
    x.changes_count = changes.filter((c) => c.task_id === x.id).length;
    x.phase = phase.taskPhase(x); x.phase_label = phase.LABEL[x.phase]; x.overdue = phase.taskOverdue(x); // item 107
  }
  // item 119 (A2): the changes tab shows each change in the same words (hold / cancel follow the task)
  for (const c of changes) {
    const tk = tasks.find((x) => Number(x.id) === Number(c.task_id));
    c.phase = tk ? phase.changePhase({ status: c.change_status, current: c.current }, tk) : null; c.phase_label = c.phase ? phase.LABEL[c.phase] : null;
  }
  for (const x of tasks) { x.delegated = Boolean(Number(x.delegated)); x.links_total = Number(x.links_total); x.links_open = Number(x.links_open); }
  // user 2026-12-15: an artist sees every task of the project but opens only their own (is / was assigned)
  // item 202: + the tasks of my team members (a manager / lead whose team works on another division's project)
  const myTaskIds = g.artistOnly && tasks.length ? await rbac.openTaskIds(user, tasks.map((x) => Number(x.id))) : null;
  for (const x of tasks) x.can_open = !myTaskIds || myTaskIds.has(Number(x.id));
  for (const c of changes) c.can_open = !myTaskIds || myTaskIds.has(Number(c.task_id));
  const mine = await mayEdit(user, wr);
  // user 2026-12-08: a teammate's project (PMT grant, not mine, not handed over to me) = view only
  const viewOnly = (g.role_code === 'PMT' && !g.cover && !mine) || Boolean(g.peek); // item 207: team project, read only
  // item 63: completed project, my feedback still missing -> the page asks for it (compulsory)
  const feedbackNeeded = wr.status === 'COMPLETED' ? await require('./feedback.service').needed(user, wr) : false;
  const filesExpiry = await require('./fileExpiry.service').forProject(wr); // item 60
  const feedback = await require('./feedback.service').forProject(wr, g.role_code); // item 90: read-only, not for artists
  // item 146: old D-Map project -> an admin / manager may ask the requester for feedback by hand
  const oldDmap = (await select("SELECT 1 AS x FROM legacy_id_mappings WHERE target_table = 'work_requests' AND target_id = ? LIMIT 1", [wr.id])).length > 0;
  const canAskFeedback = oldDmap && !hideNames && Boolean(await require('./feedback.service').mayAsk(user, wr));
  const tracker = await trackerOf(wr, tasks, history); // item 85
  const briefReceipts = await require('./brief.service').forProject(user, wr, { hideNames }); // item 144
  const finalDate = phase.wrDeadline(wr, tasks);
  // user 2026-12-14: Add task / templates only when this user may add tasks on THIS project (its team), not just anywhere
  const canAddTask = await rbac.allows(user, 'task.create', scopeOf(wr));
  // B-22: hold, resume and delete only for the project's own managers (a sister vertical's manager sees the project, not these buttons)
  const canManage = { hold: await rbac.allows(user, 'work_request.accept', scopeOf(wr)), delete: await rbac.allows(user, 'work_request.delete', scopeOf(wr)) };
  canManage.edit_details = canManage.hold && !['DRAFT', 'CANCELLED', 'REJECTED'].includes(wr.status); // item 152 B
  // user 2026-12-14: "Save as template" = only my team's tasks: the teams of this project's tasks where I may add tasks
  const templateDivisions = [];
  for (const d of [...new Set(tasks.filter((x) => x.status !== 'CANCELLED' && x.task_type_id).map((x) => Number(x.handling_division_id)))]) {
    if (await rbac.allows(user, 'task.create', { ...scopeOf(wr), handling_division_id: d })) templateDivisions.push(d);
  }
  return { ...wr, brief: normal(wr.brief), ...names, pinned: Boolean(pinned), deferral, feedback_needed: Boolean(feedbackNeeded), feedback_later: feedbackNeeded || null, files_expiry: filesExpiry, feedback, can_ask_feedback: canAskFeedback,
    // item 107: the one status + the second status
    phase: phase.wrPhase(wr, tasks), phase_label: phase.LABEL[phase.wrPhase(wr, tasks)], overdue: phase.wrOverdue(wr, tasks), days_overdue: phase.wrOverdue(wr, tasks) ? phase.daysOver(finalDate.date) : 0,
    final_deadline: finalDate.final, brief_receipts: briefReceipts, // item 144
    // item 114: accepting needs the type of work + project type of the new team
    needs_types: wr.status === 'REQUESTED' && await wasTransferred(wr.id),
    change_only_reopen: hideNames && await changeOnlyReopen(wr), // item 218: the requester sees "Cancel this change", not "Cancel request"
    last_step: await lastStep(wr.id), can_manage: canManage, can_edit: EDITABLE.includes(wr.status) && mine, view_only: viewOnly, team_peek: Boolean(g.peek), artist_view: Boolean(g.artistOnly), can_add_task: canAddTask, template_divisions: templateDivisions, tasks, changes, managers, history, tracker };
}

/*
 * Item 85 (idea list 2026-12-11, built 2026-12-14): where the project is, in 5 simple steps for the PMT
 * (shown to everyone on the project page): Request -> Accepted -> In work -> Review -> Delivered.
 * Each step: done_at (system time, from the logs) or expected (planned date). Delivered expected = the latest task
 * deadline (or the "needed by" date). Stopped states (sent back, on hold, cancelled, rejected) are said plainly.
 */
async function trackerOf(wr, tasks, history) {
  const live = tasks.filter((t) => t.status !== 'CANCELLED');
  const first = (code) => { const x = history.find((h) => h.transition_code === code); return x ? x.occurred_at : null; };
  const [tx] = live.length ? await select(`SELECT MIN(CASE WHEN sh.transition_code IN ('start','auto_start') THEN sh.occurred_at END) AS started,
                                                  MIN(CASE WHEN sh.transition_code = 'manager_approve' THEN sh.occurred_at END) AS first_review
                                             FROM status_history sh JOIN tasks t ON t.id = sh.entity_id AND sh.entity_type = 'task'
                                            WHERE t.work_request_id = ? AND t.deleted_at IS NULL AND t.status <> 'CANCELLED'`, [wr.id]) : [{}];
  const hol = await require('./holiday.service').set(wr.tenant_id);
  const lt = require('../utils/leadTime');
  const requested = wr.requested_at || wr.created_at;
  const accepted = ['MANAGER_ACCEPTED', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED'].includes(wr.status) ? first('accept') || requested : null;
  const deadlines = live.map((t) => ymd(t.deadline) || ymd(t.expected_deadline)).filter(Boolean).sort();
  const uses = ymd(wr.execution_date); // item 144: the day the requester uses the work
  const tentative = ymd(wr.due_date);
  const due = uses || tentative;
  const expectedEnd = deadlines.length ? deadlines[deadlines.length - 1] : tentative;
  const completed = wr.status === 'COMPLETED' ? wr.completed_at || first('complete') : null;
  const waitingYou = live.filter((t) => t.status === 'PMT_REVIEW').length;
  const done = live.filter((t) => t.status === 'COMPLETED').length;
  const steps = [
    { key: 'request', label: 'Request', done_at: requested, note: 'Raised' },
    { key: 'accepted', label: 'Accepted', done_at: accepted, expected: accepted ? null : lt.addWorkingDays(ymd(requested) || lt.todayIndia(), 1, hol), note: 'The creative manager takes it on' },
    { key: 'in_work', label: 'In work', done_at: tx && tx.started, note: live.length ? `${live.length} task${live.length === 1 ? '' : 's'}` : 'Tasks not made yet' },
    { key: 'review', label: 'Review', done_at: tx && tx.first_review, note: waitingYou ? `${waitingYou} waiting for the requester's review` : 'First work sent for review' },
    { key: 'delivered', label: 'Delivered', done_at: completed, expected: completed ? null : expectedEnd, note: live.length ? `${done} of ${live.length} approved` : null },
  ];
  // the step where it is now = the first one not done (Review stays "now" while work waits for the requester)
  let now = steps.findIndex((x) => !x.done_at);
  // B-25: while tasks are still worked on, the project is "In work", not "Review"; also when a change is made after a review
  if (accepted && !completed && live.length) now = waitingYou ? 3 : done < live.length ? 2 : 4;
  if (accepted && !completed && now < 3) steps[3].done_at = null;
  if (now === -1) now = steps.length - 1;
  const stopped = { DEFERRED: 'Sent back to the requester for more details', ON_HOLD: 'On hold', CANCELLED: 'Cancelled', REJECTED: 'Not taken (rejected)', DRAFT: wr.send_on ? 'Scheduled, not sent yet' : 'Draft, not sent yet' }[wr.status] || null;
  const today = lt.todayIndia();
  // item 105 (U13): a change (or other open work) has no date yet: the creative manager still has to set it
  const dateComing = !completed && live.some((t) => t.status !== 'COMPLETED' && !ymd(t.deadline) && !ymd(t.expected_deadline));
  const late = !completed && expectedEnd && due && expectedEnd > due ? 'planned_after_due' : !completed && due && today > due ? 'past_due' : null;
  return { steps: steps.map((x, i) => ({ ...x, state: x.done_at && i !== now ? 'done' : i === now ? (stopped ? 'stopped' : 'now') : x.done_at ? 'done' : 'todo' })),
    now: steps[now].key, stopped, needed_by: due, used_on: uses, tentative: !deadlines.length, expected_delivery: completed ? null : expectedEnd, date_coming: dateComing, delivered_on: completed, late,
    tasks: { total: live.length, approved: done, waiting_review: waitingYou } };
}

/*
 * Soft delete (user 2026-12-08): never a real DELETE. Only the project manager (MANAGER of the handling
 * division / a covering lead) and admins (permission work_request.delete). Reason required. The project and
 * its tasks get deleted_at / deleted_by, disappear from every list, stay in the database and the logs.
 */
async function remove(user, id, b = {}) {
  const reason = String(b.reason || '').trim();
  if (!reason) throw E.badRequest('A reason is required to delete', ['reason is required']);
  return tx(async (t) => {
    const wr = await one(`SELECT * FROM work_requests WHERE ${isNaN(id) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL FOR UPDATE`, [id, user.tenantId], t);
    if (!wr) throw E.notFound('Work request');
    const g = await rbac.authorize(user, 'work_request.delete', scopeOf(wr), { resourceType: 'work_request', resourceId: wr.id, t });
    const tasks = await select('SELECT id FROM tasks WHERE work_request_id = ? AND deleted_at IS NULL', [wr.id], t);
    await exec('UPDATE work_requests SET deleted_at = UTC_TIMESTAMP(3), deleted_by = ?, row_version = row_version + 1 WHERE id = ?', [user.id, wr.id], t);
    await exec('UPDATE tasks SET deleted_at = UTC_TIMESTAMP(3), deleted_by = ? WHERE work_request_id = ? AND deleted_at IS NULL', [user.id, wr.id], t);
    await audit.logEvent('WORK_REQUEST.DELETED', { action: 'delete', entityType: 'work_request', entityId: wr.id, entityPublicId: wr.public_id,
      entityLabel: label(wr), workRequestId: wr.id, divisionId: wr.handling_division_id, reason, roleCode: g.role_code, scopeType: g.scope_type, scopeId: g.scope_id,
      before: { status: wr.status, deleted_at: null }, after: { deleted: true }, metadata: { tasks_deleted: tasks.length } }, t);
    await require('./notify.service').forTransition(t, { tenantId: wr.tenant_id, actorId: user.id, target: 'all_parties', eventCode: 'WORK_REQUEST.DELETED',
      entityType: 'work_request', entityId: wr.id, version: `${wr.row_version}d`, workRequest: wr,
      title: `Project deleted: ${wr.request_no} ${wr.title} (${reason})`, linkPath: '/work-requests' });
    return { id: wr.id, deleted: true, tasksDeleted: tasks.length };
  });
}

// item 32 (user 2026-12-08): every update of a project in one list (project steps + every task's steps), newest first.
// PMT (flow rule): no artist names, no unforwarded work (submit / rework), no rework notes, no hand-over details.
const PMT_HIDDEN = new Set(['submit', 'manager_reject', 'change_expected_deadline', 'admin_correct', 'task_edited']); // item 153: task edits // item 123: admin corrections are internal
const INTERNAL_REASON = new Set(['change_deadline', 'artist_decline', 'reassign']); // item 105 (C3): the requester sees the new date, not why
async function activity(user, id, q = {}) {
  const wr = await one(`SELECT * FROM work_requests WHERE ${isNaN(id) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL`, [id, user.tenantId]);
  if (!wr) throw E.notFound('Work request');
  await authorizeView(user, wr);
  const limit = Math.min(Number(q.limit) || 100, 300);
  const rows = await select(
    `SELECT sh.id, sh.entity_type, sh.entity_id, sh.transition_code, sh.from_status, sh.to_status, sh.actor_user_id, u.name AS actor_name,
            sh.actor_role_code, sh.reason, sh.occurred_at, t.task_no, t.title AS task_title, t.current_revision_no, t.is_internal,
            JSON_EXTRACT(sh.metadata, '$.given_to') AS given_to, JSON_EXTRACT(sh.metadata, '$.delegated_to') AS delegated_to,
            JSON_EXTRACT(sh.metadata, '$.transferred_to') AS transferred_to, JSON_EXTRACT(sh.metadata, '$.from_division') AS from_division,
            JSON_UNQUOTE(COALESCE(JSON_EXTRACT(sh.metadata, '$.old_deadline'), JSON_EXTRACT(sh.metadata, '$.old_expected_deadline'))) AS old_deadline,
            JSON_UNQUOTE(COALESCE(JSON_EXTRACT(sh.metadata, '$.new_deadline'), JSON_EXTRACT(sh.metadata, '$.new_expected_deadline'))) AS new_deadline
       FROM status_history sh LEFT JOIN users u ON u.id = sh.actor_user_id
       LEFT JOIN tasks t ON sh.entity_type = 'task' AND t.id = sh.entity_id
      WHERE (sh.entity_type = 'work_request' AND sh.entity_id = ?)
         OR (sh.entity_type = 'task' AND sh.entity_id IN (SELECT id FROM tasks WHERE work_request_id = ? AND deleted_at IS NULL))
      ORDER BY sh.occurred_at DESC, sh.id DESC LIMIT ?`, [wr.id, wr.id, limit]);
  // B-30: edits of the details are no workflow step; they come from the log
  const edits = await select(`SELECT a.id, a.entity_type, a.entity_id, 'edit' AS transition_code, NULL AS from_status, NULL AS to_status, a.actor_user_id, a.actor_name,
            a.actor_role_code, a.reason, a.occurred_at, t.task_no, t.title AS task_title, t.current_revision_no, t.is_internal, a.changed_fields
       FROM audit_logs a LEFT JOIN tasks t ON a.entity_type = 'task' AND t.id = a.entity_id
      WHERE a.tenant_id = ? AND a.work_request_id = ? AND a.event_code IN ('WORK_REQUEST.UPDATED','TASK.UPDATED') AND (a.entity_type <> 'task' OR t.deleted_at IS NULL)
      ORDER BY a.id DESC LIMIT ?`, [user.tenantId, wr.id, limit]);
  const all = edits.length ? [...rows, ...edits].sort((x, y) => String(y.occurred_at).localeCompare(String(x.occurred_at))).slice(0, limit) : rows;
  let items = all;
  if (await rbac.hidesArtists(user)) {
    items = all.filter((x) => !PMT_HIDDEN.has(x.transition_code) && !(x.transition_code === 'edit' && x.entity_type === 'task')).map((x) => ({ ...x, // item 154: the requester sees internal tasks too
      ...(x.actor_role_code === 'ARTIST' ? { actor_user_id: null, actor_name: rbac.CREATIVE_TEAM } : {}), given_to: null,
      ...(INTERNAL_REASON.has(x.transition_code) ? { reason: null } : {}) }));
  }
  return { items, total: items.length };
}

// B-26: the number of the last step of a project (its own or of a task); an open page compares it and loads again when it changed
const lastStep = async (wrId) => Number((await one('SELECT COALESCE(MAX(id), 0) AS n FROM status_history WHERE work_request_id = ?', [wrId])).n);
async function maySee(user, wr) { try { await authorizeView(user, wr); return true; } catch (_) { return false; } }

module.exports = { nameCheck, nameTaken, peekGrant, draftGate, draftSql, sendPatch, myBrands, filterOptions, lastStep, maySee, transfer, remove, create, createFor, update, transition, list, get, lock, systemSync, scopeOf, taskScope, viewScope, label, activity, keepHold };
