'use strict';
/*
 * Item 123 (user 2026-12-18): "admin sab kuch kar sakta hai ... but kiska kar raha vo sab track hona chahiye".
 * The Super Admin (permission user.manage) may correct any project, task (V1) or change (V2+) directly, also when it is
 * completed or cancelled: status, start date, end date, deadline, work pages. Meant for wrong data (mostly migrated).
 * Item 125 (user 2026-12-18 "admin sab kar sakta hai"): also names / descriptions (cancelled work too), task type, project
 * request type / project type / vertical / requester / project manager, task manager, and the artist of any round (done work too).
 * Every save needs a reason and is tracked three ways:
 *   status_history  transition 'admin_correct' (shows on the timeline as "Corrected by the admin" + what changed)
 *   audit_logs      WORK_REQUEST.UPDATED / TASK.UPDATED, action 'admin_correct', before / after of every changed field
 *   row_version     goes up, so an open page cannot overwrite it by mistake
 * No notifications are sent (a correction is not a work step).
 */
const { select, one, exec, insert, tx } = require('../../utils/db');
const { E } = require('../../utils/errors');
const rbac = require('../rbac.service');
const audit = require('../audit.service');
const ctx = require('../../utils/context');

const WR_STATUSES = ['DRAFT', 'REQUESTED', 'DEFERRED', 'MANAGER_ACCEPTED', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED', 'REJECTED', 'CANCELLED'];
const TASK_STATUSES = ['UNASSIGNED', 'ASSIGNED', 'ARTIST_ACCEPTED', 'IN_PROGRESS', 'MANAGER_REVIEW', 'MANAGER_REWORK', 'PMT_REVIEW',
  'CHANGES_REQUESTED', 'CHANGE_ACCEPTED', 'ON_HOLD', 'COMPLETED', 'CANCELLED'];
const CR_STATUSES = ['OPEN', 'ACCEPTED', 'IN_PROGRESS', 'RESOLVED', 'REJECTED', 'CANCELLED'];
const LABEL = { status: 'Status', start_date: 'Start date', end_date: 'End date', deadline: 'Deadline', quantity: 'Work pages', due_date: 'Tentative date', execution_date: 'Go live date',
  title: 'Name', brand: 'Brand', description: 'Description', reason: 'What has to change', request_type_id: 'Type of work', project_type_id: 'Type of project',
  handling_division_id: 'Vertical', requester_user_id: 'Requester', manager_user_id: 'Manager', task_type_id: 'Task type', artist_user_id: 'Artist' };
// item 125: text fields (name and change reason may not be empty) and links to master data / people
const TEXT = { title: [true, 255], brand: [false, 100], description: [false, 20000], reason: [true, 20000] };
const REF = { request_type_id: 'request_types', project_type_id: 'project_types', task_type_id: 'task_types', handling_division_id: 'divisions',
  requester_user_id: 'users', manager_user_id: 'users', artist_user_id: 'users' };
const NULLABLE_REF = ['project_type_id'];

const day = (v) => (v === undefined ? undefined : v === null || v === '' ? null : String(v).slice(0, 10));
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const dbDay = (v) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);

async function guard(actor) { await rbac.requireTenantScope(actor, 'user.manage'); }

// what the request asks to change: only fields that are sent and differ; dates checked, start never after end
function wanted(body, cur, allowed, statuses) {
  const out = {};
  for (const k of allowed) {
    if (body[k] === undefined) continue;
    let v = body[k];
    if (k === 'status') { v = String(v || '').toUpperCase(); if (!statuses.includes(v)) throw E.badRequest(`Unknown status ${v}`); }
    else if (k === 'quantity') { if (v === '' || v === null) continue; v = Number(v); if (!Number.isInteger(v) || v < 0 || v > 100000) throw E.badRequest('Work pages must be a whole number, 0 or more'); }
    else if (TEXT[k]) {
      v = v === null ? '' : String(v).trim();
      if (TEXT[k][0] && !v) throw E.badRequest(`${LABEL[k]} cannot be empty`);
      if (v.length > TEXT[k][1]) throw E.badRequest(`${LABEL[k]} is too long`);
      if (!v) v = null;
    } else if (REF[k]) {
      if (v === '' || v === null) { if (!NULLABLE_REF.includes(k)) continue; v = null; } else { v = Number(v); if (!Number.isInteger(v) || v <= 0) throw E.badRequest(`${LABEL[k]}: choose from the list`); }
    } else { v = day(v); if (v !== null && !isDay(v)) throw E.badRequest(`${LABEL[k]} is not a date (YYYY-MM-DD)`); }
    const old = k === 'status' || k === 'quantity' || TEXT[k] || REF[k] ? (cur[k] === undefined || cur[k] === '' ? null : REF[k] && cur[k] != null ? Number(cur[k]) : cur[k]) : dbDay(cur[k]);
    if (String(old ?? '') !== String(v ?? '')) out[k] = { from: old ?? null, to: v };
  }
  const s = out.start_date ? out.start_date.to : dbDay(cur.start_date);
  const e = out.end_date ? out.end_date.to : dbDay(cur.end_date);
  if (s && e && s > e) throw E.badRequest('The start date cannot be after the end date');
  return out;
}
// item 169 (user 2026-12-24): a corrected date is a working day too (Saturday, Sunday and regional holidays refused)
async function workingDays(actor, ch) {
  const hol = await require('../holiday.service').set(actor.tenantId);
  const lt = require('../../utils/leadTime');
  for (const k of ['start_date', 'end_date', 'deadline', 'due_date', 'execution_date']) {
    const v = ch[k] && ch[k].to;
    if (v && !lt.isWorkingDay(v, hol)) throw E.badRequest(`${LABEL[k]}: ${v} is ${lt.offDay(v, hol)}. Choose a working day`);
  }
}

const short = (v) => { const t = String(v); return t.length > 60 ? `${t.slice(0, 57)}…` : t; };
const shown = (x, side) => { const v = x[`${side}Name`] ?? x[side]; return v === null || v === undefined || v === '' ? 'empty' : short(v); };
const summary = (ch) => Object.entries(ch).map(([k, x]) => `${LABEL[k]}: ${shown(x, 'from')} → ${shown(x, 'to')}`).join('; ');

// item 125: the new ids must exist in this tenant; the log keeps names (people read it), the audit row keeps ids + names
async function resolve(ch, actor, t) {
  for (const [k, x] of Object.entries(ch)) {
    if (!REF[k]) continue;
    const table = REF[k];
    const nameOf = async (id) => {
      if (id === null || id === undefined) return null;
      const [r] = await select(`SELECT name FROM ${table} WHERE id = ? AND tenant_id = ?`, [id, actor.tenantId], t);
      return r ? r.name || `#${id}` : undefined;
    };
    const to = await nameOf(x.to);
    if (to === undefined) throw E.badRequest(`${LABEL[k]}: not found`);
    x.toName = to; x.fromName = await nameOf(x.from) || null;
  }
}
const auditVals = (ch, side) => Object.fromEntries(Object.entries(ch).map(([k, x]) => [k, x[`${side}Name`] !== undefined && x[`${side}Name`] !== null ? `${x[side]} (${x[`${side}Name`]})` : x[side]]));

// item 125: the person on a round = its last artist assignment. Done / cancelled round: the record is corrected (or added);
// an open round without anybody goes through "Give to someone" (the person must be told).
// item 129 (user 2026-12-18 "artist change kiya but Nobody yet"): the artist row must match the round, or the pages
// (they show the active artist, else the one who completed it) show "Nobody yet":
//   state 'done'      -> the row is COMPLETED (also a row that was declined / released before)
//   state 'cancelled' -> the row is RELEASED (the pages show "<name> (stopped)")
//   state 'open'      -> the person who has the round now is replaced; nobody has it -> use "Give to someone"
async function setArtist(t, actor, task, rev, userId, state) {
  const rows = await select("SELECT id, assignee_user_id, status FROM task_assignments WHERE revision_id = ? AND assignment_role = 'artist' ORDER BY id", [rev.id], t);
  if (state === 'open') {
    const active = rows.filter((r) => ['PENDING', 'ACCEPTED'].includes(r.status)).pop();
    if (!active) throw E.unprocessable('Nobody has this round now: use "Give to someone" on the task page.', 'USE_STEPS');
    try { await exec('UPDATE task_assignments SET assignee_user_id = ? WHERE id = ?', [userId, active.id], t); }
    catch (e) { if (/Duplicate/i.test(e.message)) throw E.conflict('This person already has this round', 'ALREADY_ON_ROUND'); throw e; }
    return;
  }
  const status = state === 'done' ? 'COMPLETED' : 'RELEASED';
  // the newest row that is not a "said no" is the one that did the work; else the newest row
  const keep = [...rows].reverse().find((r) => r.status !== 'DECLINED') || rows[rows.length - 1];
  if (keep) {
    await exec(`UPDATE task_assignments SET assignee_user_id = ?, status = ?, released_at = IF(? = 'RELEASED', COALESCE(released_at, UTC_TIMESTAMP(3)), released_at),
                  declined_at = NULL, decline_reason = NULL WHERE id = ?`, [userId, status, status, keep.id], t);
    return;
  }
  await insert('task_assignments', { tenant_id: task.tenant_id, task_id: task.id, revision_id: rev.id, assignee_user_id: userId, assignment_role: 'artist',
    status, assigned_by: actor.id, assigned_at: new Date(), ...(status === 'RELEASED' ? { released_at: new Date(), released_by: actor.id, release_reason: 'admin_correct' } : {}) }, t);
}
// the state of a round after this save: a later round exists -> its saved status; else the (new) status of the task / change
const roundState = (rev, isCurrent, newStatus) => {
  if (!isCurrent) return rev.status === 'cancelled' ? 'cancelled' : 'done';
  if (['COMPLETED', 'RESOLVED'].includes(newStatus)) return 'done';
  if (['CANCELLED', 'REJECTED'].includes(newStatus)) return 'cancelled';
  return 'open';
};
// the artist shown for a round: who has it now, else the newest row that is not a "said no" (the same rule as the pages)
const artistOf = async (t, revId) => { if (!revId) return null; const [r] = await select(`SELECT assignee_user_id AS u FROM task_assignments WHERE revision_id = ? AND assignment_role = 'artist'
  ORDER BY status IN ('PENDING','ACCEPTED') DESC, status <> 'DECLINED' DESC, id DESC LIMIT 1`, [revId], t); return r ? Number(r.u) : null; };

// the project manager = the manager on the project for its own vertical (else the last one)
async function projectManagerRow(t, w) {
  const rows = await select('SELECT id, manager_user_id, division_id, released_at FROM work_request_managers WHERE work_request_id = ? ORDER BY id', [w.id], t);
  return rows.find((r) => !r.released_at && Number(r.division_id) === Number(w.handling_division_id)) || rows.filter((r) => !r.released_at).pop() || rows[rows.length - 1] || null;
}
async function setProjectManager(t, actor, w, userId) {
  const row = await projectManagerRow(t, w);
  if (!row) { await insert('work_request_managers', { tenant_id: w.tenant_id, work_request_id: w.id, manager_user_id: userId, division_id: w.handling_division_id, assigned_by: actor.id, assigned_at: new Date() }, t); return; }
  try { await exec('UPDATE work_request_managers SET manager_user_id = ? WHERE id = ?', [userId, row.id], t); }
  catch (e) {
    if (!/Duplicate/i.test(e.message)) throw e;
    // the person is already a manager on this project (other vertical): the old row is closed instead
    await exec("UPDATE work_request_managers SET released_at = UTC_TIMESTAMP(3), released_by = ?, release_reason = 'admin_correct' WHERE id = ?", [actor.id, row.id], t);
  }
}

// lists for the form (people: everyone with a name, also those who left: old work may need them)
async function options(actor) {
  const tn = actor.tenantId;
  const [users, divisions, requestTypes, projectTypes, taskTypes] = await Promise.all([
    select("SELECT id, name, status FROM users WHERE tenant_id = ? AND deleted_at IS NULL AND user_type = 'staff' AND name IS NOT NULL ORDER BY name", [tn]),
    select('SELECT id, name FROM divisions WHERE tenant_id = ? ORDER BY name', [tn]),
    select('SELECT id, name, status FROM request_types WHERE tenant_id = ? ORDER BY name', [tn]),
    select('SELECT id, name, status FROM project_types WHERE tenant_id = ? ORDER BY name', [tn]),
    select('SELECT id, name, status FROM task_types WHERE tenant_id = ? ORDER BY name', [tn]),
  ]);
  const o = (rows) => rows.map((r) => ({ id: Number(r.id), name: r.name + (r.status && r.status !== 'active' ? ' (inactive)' : '') }));
  return { users: o(users), divisions: o(divisions), request_types: o(requestTypes), project_types: o(projectTypes), task_types: o(taskTypes) };
}
const needReason = (b) => { const r = String(b.reason || '').trim(); if (r.length < 5) throw E.badRequest('Write why you correct this (at least 5 letters)', ['reason is required']); return r.slice(0, 1000); };

// the person's highest role now (the same rule the audit log uses)
async function roleOf(actor, t) {
  const [r] = await select(`SELECT r.code FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
      WHERE g.user_id = ? AND g.revoked_at IS NULL AND g.valid_from <= UTC_TIMESTAMP(3) AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3)) ORDER BY r.priority LIMIT 1`, [actor.id], t);
  return r ? r.code : null;
}

async function history(t, actor, { entityType, entityId, wrId, taskId, divisionId, from, to, reason, changes, extra = {} }) {
  await insert('status_history', {
    tenant_id: actor.tenantId, entity_type: entityType, entity_id: entityId, work_request_id: wrId || null, task_id: taskId || null,
    division_id: divisionId || null, from_status: from, to_status: to, transition_code: 'admin_correct',
    actor_user_id: actor.id, actor_type: 'user', actor_role_code: await roleOf(actor, t),
    reason: `${reason} · ${summary(changes)}`, metadata: { admin_correct: true, changes, ...extra },
    correlation_id: ctx.get().correlationId || null,
  }, t);
}

// ---------------------------------------------------------------- read (for the form)
async function get(actor, type, idRaw) {
  await guard(actor);
  const id = Number(idRaw);
  if (!id) throw E.badRequest('id is required');
  if (type === 'project') {
    const w = await one('SELECT * FROM work_requests WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL', [id, actor.tenantId]);
    if (!w) throw E.notFound('Project');
    const pm = await projectManagerRow(null, w);
    return { type, id, no: w.request_no, title: w.title, statuses: WR_STATUSES, options: await options(actor),
      values: { status: w.status, due_date: dbDay(w.due_date), execution_date: dbDay(w.execution_date), title: w.title, brand: w.brand, description: w.description,
        request_type_id: w.request_type_id, project_type_id: w.project_type_id, handling_division_id: w.handling_division_id,
        requester_user_id: w.requester_user_id, manager_user_id: pm ? Number(pm.manager_user_id) : null } };
  }
  if (type === 'task') {
    const t = await one(`SELECT t.id, t.task_no, t.title, t.description, t.task_type_id, t.responsible_manager_id, t.status, t.quantity, r.id AS rid, r.start_date, r.end_date, r.deadline
        FROM tasks t LEFT JOIN task_revisions r ON r.task_id = t.id AND r.revision_no = 1 WHERE t.id = ? AND t.tenant_id = ? AND t.deleted_at IS NULL`, [id, actor.tenantId]);
    if (!t) throw E.notFound('Task');
    return { type, id, no: t.task_no, title: t.title, version: 'V1', statuses: TASK_STATUSES, options: await options(actor),
      values: { status: t.status, start_date: dbDay(t.start_date), end_date: dbDay(t.end_date), deadline: dbDay(t.deadline), quantity: Number(t.quantity) || 0,
        title: t.title, description: t.description, task_type_id: t.task_type_id, manager_user_id: t.responsible_manager_id, artist_user_id: await artistOf(null, t.rid) } };
  }
  if (type === 'change') {
    const c = await one(`SELECT c.id, c.change_no, c.status, c.quantity, c.reason, c.description, r.id AS rid, r.revision_no, r.start_date, r.end_date, COALESCE(r.deadline, c.deadline) AS deadline, t.title
        FROM change_requests c JOIN task_revisions r ON r.id = c.revision_id JOIN tasks t ON t.id = c.task_id
       WHERE c.id = ? AND c.tenant_id = ? AND c.deleted_at IS NULL AND t.deleted_at IS NULL`, [id, actor.tenantId]);
    if (!c) throw E.notFound('Change');
    return { type, id, no: c.change_no, title: c.title, version: `V${c.revision_no}`, statuses: CR_STATUSES, options: await options(actor),
      values: { status: c.status, start_date: dbDay(c.start_date), end_date: dbDay(c.end_date), deadline: dbDay(c.deadline), quantity: Number(c.quantity) || 0,
        reason: c.reason, description: c.description, artist_user_id: await artistOf(null, c.rid) } };
  }
  throw E.badRequest('Unknown record type');
}

// ---------------------------------------------------------------- save
async function save(actor, type, idRaw, body = {}) {
  await guard(actor);
  const id = Number(idRaw);
  if (!id) throw E.badRequest('id is required');
  const reason = needReason(body);
  const out = await tx(async (t) => {
    if (type === 'project') return saveProject(t, actor, id, body, reason);
    if (type === 'task') return saveTask(t, actor, id, body, reason);
    if (type === 'change') return saveChange(t, actor, id, body, reason);
    throw E.badRequest('Unknown record type');
  });
  return out;
}

async function saveProject(t, actor, id, b, reason) {
  const w = await one('SELECT * FROM work_requests WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL FOR UPDATE', [id, actor.tenantId], t);
  if (!w) throw E.notFound('Project');
  const pm = await projectManagerRow(t, w);
  const cur = { ...w, manager_user_id: pm ? Number(pm.manager_user_id) : null };
  const ch = wanted(b, cur, ['status', 'due_date', 'execution_date', 'title', 'brand', 'description', 'request_type_id', 'project_type_id', 'handling_division_id', 'requester_user_id', 'manager_user_id'], WR_STATUSES);
  await workingDays(actor, ch); // item 169
  if (!Object.keys(ch).length) return { changed: [] };
  await resolve(ch, actor, t);
  const set = []; const args = [];
  if (ch.due_date) { set.push('due_date = ?'); args.push(ch.due_date.to); }
  if (ch.execution_date) { set.push('execution_date = ?'); args.push(ch.execution_date.to); } // item 144
  for (const k of ['title', 'brand', 'request_type_id', 'project_type_id', 'handling_division_id', 'requester_user_id']) if (ch[k]) { set.push(`${k} = ?`); args.push(ch[k].to); }
  if (ch.description) { set.push('description = ?'); args.push(ch.description.to || ''); } // NOT NULL column
  if (ch.requester_user_id) { // the requester's vertical goes with them
    set.push('requester_division_id = COALESCE((SELECT dm.division_id FROM division_members dm WHERE dm.user_id = ? AND dm.valid_to IS NULL ORDER BY dm.is_primary DESC, dm.id LIMIT 1), requester_division_id)');
    args.push(ch.requester_user_id.to);
  }
  if (ch.status) {
    const to = ch.status.to;
    set.push('status = ?'); args.push(to);
    set.push(to === 'ON_HOLD' ? 'status_before_hold = COALESCE(status_before_hold, ?)' : 'status_before_hold = NULL'); if (to === 'ON_HOLD') args.push(w.status);
    if (to === 'COMPLETED') set.push('completed_at = COALESCE(completed_at, UTC_TIMESTAMP(3))'); else set.push('completed_at = NULL');
    if (to === 'CANCELLED') set.push('cancelled_at = COALESCE(cancelled_at, UTC_TIMESTAMP(3))'); else set.push('cancelled_at = NULL');
    if (['MANAGER_ACCEPTED', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED'].includes(to)) set.push('accepted_at = COALESCE(accepted_at, UTC_TIMESTAMP(3))');
  }
  set.push('row_version = row_version + 1', 'updated_by = ?'); args.push(actor.id);
  await exec(`UPDATE work_requests SET ${set.join(', ')} WHERE id = ?`, [...args, id], t);
  // its own tasks move with the vertical (tasks given to a sister vertical stay there)
  if (ch.handling_division_id) await exec('UPDATE tasks SET handling_division_id = ? WHERE work_request_id = ? AND handling_division_id <=> ?', [ch.handling_division_id.to, id, ch.handling_division_id.from], t);
  if (ch.handling_division_id) await exec('UPDATE work_request_managers SET division_id = ? WHERE work_request_id = ? AND released_at IS NULL AND division_id <=> ?', [ch.handling_division_id.to, id, ch.handling_division_id.from], t);
  if (ch.manager_user_id) await setProjectManager(t, actor, { ...w, handling_division_id: ch.handling_division_id ? ch.handling_division_id.to : w.handling_division_id }, ch.manager_user_id.to);
  await history(t, actor, { entityType: 'work_request', entityId: id, wrId: id, divisionId: w.handling_division_id,
    from: w.status, to: ch.status ? ch.status.to : w.status, reason, changes: ch });
  await audit.logEvent('WORK_REQUEST.UPDATED', { action: 'admin_correct', entityType: 'work_request', entityId: id,
    entityPublicId: w.public_id, entityLabel: `${w.request_no} ${w.title}`, workRequestId: id, divisionId: w.handling_division_id, reason,
    changedFields: Object.keys(ch), before: auditVals(ch, 'from'), after: auditVals(ch, 'to'), metadata: { admin_correct: true } }, t);
  return { changed: Object.keys(ch) };
}

// the round follows its status: done -> completed, cancelled -> cancelled, otherwise open
async function roundFollows(t, revId, taskStatus) {
  if (!revId) return;
  if (taskStatus === 'COMPLETED') await exec("UPDATE task_revisions SET status = 'completed', closed_at = COALESCE(closed_at, UTC_TIMESTAMP(3)) WHERE id = ?", [revId], t);
  else if (taskStatus === 'CANCELLED') await exec("UPDATE task_revisions SET status = 'cancelled', closed_at = COALESCE(closed_at, UTC_TIMESTAMP(3)) WHERE id = ?", [revId], t);
  else await exec("UPDATE task_revisions SET status = 'open', closed_at = NULL WHERE id = ?", [revId], t);
}

async function saveTask(t, actor, id, b, reason) {
  const task = await one('SELECT * FROM tasks WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL FOR UPDATE', [id, actor.tenantId], t);
  if (!task) throw E.notFound('Task');
  const r1 = await one('SELECT * FROM task_revisions WHERE task_id = ? AND revision_no = 1', [id], t);
  const cur = { status: task.status, quantity: Number(task.quantity) || 0, start_date: r1 ? r1.start_date : task.start_date,
    end_date: r1 ? r1.end_date : task.end_date, deadline: r1 ? r1.deadline : task.deadline,
    title: task.title, description: task.description, task_type_id: task.task_type_id, manager_user_id: task.responsible_manager_id, artist_user_id: await artistOf(t, r1 && r1.id) };
  const ch = wanted(b, cur, ['status', 'start_date', 'end_date', 'deadline', 'quantity', 'title', 'description', 'task_type_id', 'manager_user_id', 'artist_user_id'], TASK_STATUSES);
  await workingDays(actor, ch); // item 169
  if (!Object.keys(ch).length) return { changed: [] };
  await resolve(ch, actor, t);
  if (ch.artist_user_id) { if (!r1) throw E.unprocessable('This task has no first round', 'NO_ROUND'); await setArtist(t, actor, task, r1, ch.artist_user_id.to, roundState(r1, Number(task.current_revision_id) === Number(r1.id), ch.status ? ch.status.to : task.status)); }
  const onlyV1 = Number(task.current_revision_no) <= 1;
  // round 1 holds the V1 dates; the task row too while V1 is the current round (the app reads both)
  const rs = []; const ra = [];
  for (const k of ['start_date', 'end_date', 'deadline']) if (ch[k]) { rs.push(`${k} = ?`); ra.push(ch[k].to); }
  if (r1 && rs.length) await exec(`UPDATE task_revisions SET ${rs.join(', ')} WHERE id = ?`, [...ra, r1.id], t);
  const set = []; const args = [];
  for (const k of ['start_date', 'end_date', 'deadline']) if (ch[k] && (onlyV1 || !r1)) { set.push(`${k} = ?`); args.push(ch[k].to); }
  if (ch.quantity) { set.push('quantity = ?'); args.push(ch.quantity.to); }
  for (const k of ['title', 'description', 'task_type_id']) if (ch[k]) { set.push(`${k} = ?`); args.push(ch[k].to); }
  if (ch.manager_user_id) { set.push('responsible_manager_id = ?'); args.push(ch.manager_user_id.to); }
  if (ch.status) {
    const to = ch.status.to;
    set.push('status = ?'); args.push(to);
    set.push(to === 'ON_HOLD' ? 'status_before_hold = COALESCE(status_before_hold, ?)' : 'status_before_hold = NULL'); if (to === 'ON_HOLD') args.push(task.status);
    set.push(to === 'COMPLETED' ? 'completed_at = COALESCE(completed_at, UTC_TIMESTAMP(3))' : 'completed_at = NULL');
    set.push(to === 'CANCELLED' ? 'cancelled_at = COALESCE(cancelled_at, UTC_TIMESTAMP(3))' : 'cancelled_at = NULL');
  }
  set.push('row_version = row_version + 1', 'updated_by = ?'); args.push(actor.id);
  await exec(`UPDATE tasks SET ${set.join(', ')} WHERE id = ?`, [...args, id], t);
  if (ch.status) {
    const to = ch.status.to;
    await roundFollows(t, task.current_revision_id, to);
    if (['COMPLETED', 'CANCELLED'].includes(to)) {
      await exec(`UPDATE task_assignments SET status = '${to === 'COMPLETED' ? 'COMPLETED' : 'RELEASED'}' WHERE task_id = ? AND status IN ('PENDING','ACCEPTED')`, [id], t);
      if (Number(task.current_revision_no) > 1) {
        await exec(`UPDATE change_requests SET status = ?, ${to === 'COMPLETED' ? 'resolved_at = COALESCE(resolved_at, UTC_TIMESTAMP(3))' : 'cancelled_at = COALESCE(cancelled_at, UTC_TIMESTAMP(3))'}
          WHERE revision_id = ? AND status IN ('OPEN','ACCEPTED','IN_PROGRESS')`, [to === 'COMPLETED' ? 'RESOLVED' : 'CANCELLED', task.current_revision_id], t);
      }
    }
  }
  await history(t, actor, { entityType: 'task', entityId: id, wrId: task.work_request_id, taskId: id, divisionId: task.handling_division_id,
    from: task.status, to: ch.status ? ch.status.to : task.status, reason, changes: ch,
    extra: { revision_id: r1 ? r1.id : null, version: 1, ...(ch.quantity ? { quantity: ch.quantity.to } : {}), ...(ch.start_date ? { start_fixed: true } : {}) } });
  await audit.logEvent('TASK.UPDATED', { action: 'admin_correct', entityType: 'task', entityId: id, entityPublicId: task.public_id,
    entityLabel: `${task.task_no} ${task.title}`, workRequestId: task.work_request_id, taskId: id, divisionId: task.handling_division_id, reason,
    changedFields: Object.keys(ch), before: auditVals(ch, 'from'), after: auditVals(ch, 'to'), metadata: { admin_correct: true, version: 'V1' } }, t);
  // the project follows its tasks, the same system step the app runs after every task change
  if (ch.status) { const wrs = require('../workRequest.service'); await wrs.systemSync(t, actor, task.work_request_id); }
  return { changed: Object.keys(ch) };
}

async function saveChange(t, actor, id, b, reason) {
  const c = await one('SELECT * FROM change_requests WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL FOR UPDATE', [id, actor.tenantId], t);
  if (!c) throw E.notFound('Change');
  const task = await one('SELECT * FROM tasks WHERE id = ? AND deleted_at IS NULL FOR UPDATE', [c.task_id], t);
  if (!task) throw E.notFound('Task');
  const r = await one('SELECT * FROM task_revisions WHERE id = ?', [c.revision_id], t);
  const cur = { status: c.status, quantity: Number(c.quantity) || 0, start_date: r.start_date, end_date: r.end_date, deadline: r.deadline || c.deadline,
    reason: c.reason, description: c.description, artist_user_id: await artistOf(t, r.id) };
  const ch = wanted(b, cur, ['status', 'start_date', 'end_date', 'deadline', 'quantity', 'reason', 'description', 'artist_user_id'], CR_STATUSES);
  await workingDays(actor, ch); // item 169
  if (!Object.keys(ch).length) return { changed: [] };
  await resolve(ch, actor, t);
  if (ch.artist_user_id) await setArtist(t, actor, task, r, ch.artist_user_id.to, roundState(r, Number(task.current_revision_id) === Number(r.id), ch.status ? ch.status.to : c.status));
  const rs = []; const ra = [];
  for (const k of ['start_date', 'end_date', 'deadline']) if (ch[k]) { rs.push(`${k} = ?`); ra.push(ch[k].to); }
  if (ch.status) {
    const to = ch.status.to;
    rs.push(to === 'RESOLVED' ? "status = 'completed', closed_at = COALESCE(closed_at, UTC_TIMESTAMP(3))"
      : ['CANCELLED', 'REJECTED'].includes(to) ? "status = 'cancelled', closed_at = COALESCE(closed_at, UTC_TIMESTAMP(3))" : "status = 'open', closed_at = NULL");
  }
  if (rs.length) await exec(`UPDATE task_revisions SET ${rs.join(', ')} WHERE id = ?`, [...ra, r.id], t);
  const set = []; const args = [];
  if (ch.deadline) { set.push('deadline = ?'); args.push(ch.deadline.to); }
  if (ch.quantity) { set.push('quantity = ?'); args.push(ch.quantity.to); }
  if (ch.reason) { set.push('reason = ?'); args.push(ch.reason.to); }
  if (ch.description) { set.push('description = ?'); args.push(ch.description.to); }
  if (ch.status) {
    const to = ch.status.to;
    set.push('status = ?'); args.push(to);
    set.push(to === 'RESOLVED' ? 'resolved_at = COALESCE(resolved_at, UTC_TIMESTAMP(3))' : 'resolved_at = NULL');
    set.push(['CANCELLED', 'REJECTED'].includes(to) ? 'cancelled_at = COALESCE(cancelled_at, UTC_TIMESTAMP(3))' : 'cancelled_at = NULL');
  }
  set.push('row_version = row_version + 1');
  await exec(`UPDATE change_requests SET ${set.join(', ')} WHERE id = ?`, [...args, id], t);
  // the current round's dates are also on the task row (the app reads them there)
  const current = Number(task.current_revision_id) === Number(r.id);
  const ts = []; const ta = [];
  if (current) for (const k of ['start_date', 'end_date', 'deadline']) if (ch[k]) { ts.push(`${k} = ?`); ta.push(ch[k].to); }
  ts.push('row_version = row_version + 1', 'updated_by = ?'); ta.push(actor.id);
  await exec(`UPDATE tasks SET ${ts.join(', ')} WHERE id = ?`, [...ta, task.id], t);
  await history(t, actor, { entityType: 'task', entityId: task.id, wrId: task.work_request_id, taskId: task.id, divisionId: task.handling_division_id,
    from: task.status, to: task.status, reason: `${c.change_no} (V${r.revision_no}): ${reason}`, changes: ch,
    extra: { revision_id: r.id, version: r.revision_no, change_id: c.id, ...(ch.quantity ? { quantity: ch.quantity.to } : {}), ...(ch.start_date ? { start_fixed: true } : {}) } });
  await audit.logEvent('TASK.UPDATED', { action: 'admin_correct', entityType: 'change_request', entityId: c.id, entityPublicId: c.public_id,
    entityLabel: `${c.change_no} (V${r.revision_no}) ${task.title}`, workRequestId: task.work_request_id, taskId: task.id, divisionId: task.handling_division_id, reason,
    changedFields: Object.keys(ch), before: auditVals(ch, 'from'), after: auditVals(ch, 'to'), metadata: { admin_correct: true, version: `V${r.revision_no}` } }, t);
  return { changed: Object.keys(ch) };
}

module.exports = { get, save, WR_STATUSES, TASK_STATUSES, CR_STATUSES };
