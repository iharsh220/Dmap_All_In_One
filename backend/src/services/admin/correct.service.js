'use strict';
/*
 * Item 123 (user 2026-12-18): "admin sab kuch kar sakta hai ... but kiska kar raha vo sab track hona chahiye".
 * The Super Admin (permission user.manage) may correct any project, task (V1) or change (V2+) directly, also when it is
 * completed or cancelled: status, start date, end date, deadline, work pages. Meant for wrong data (mostly migrated).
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
const LABEL = { status: 'Status', start_date: 'Start date', end_date: 'End date', deadline: 'Deadline', quantity: 'Work pages', due_date: 'Needed by' };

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
    else { v = day(v); if (v !== null && !isDay(v)) throw E.badRequest(`${LABEL[k]} is not a date (YYYY-MM-DD)`); }
    const old = k === 'status' || k === 'quantity' ? cur[k] : dbDay(cur[k]);
    if (String(old ?? '') !== String(v ?? '')) out[k] = { from: old ?? null, to: v };
  }
  const s = out.start_date ? out.start_date.to : dbDay(cur.start_date);
  const e = out.end_date ? out.end_date.to : dbDay(cur.end_date);
  if (s && e && s > e) throw E.badRequest('The start date cannot be after the end date');
  return out;
}

const summary = (ch) => Object.entries(ch).map(([k, x]) => `${LABEL[k]}: ${x.from ?? 'empty'} → ${x.to ?? 'empty'}`).join('; ');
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
    const w = await one('SELECT id, request_no, title, status, due_date FROM work_requests WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL', [id, actor.tenantId]);
    if (!w) throw E.notFound('Project');
    return { type, id, no: w.request_no, title: w.title, values: { status: w.status, due_date: dbDay(w.due_date) }, statuses: WR_STATUSES };
  }
  if (type === 'task') {
    const t = await one(`SELECT t.id, t.task_no, t.title, t.status, t.quantity, r.start_date, r.end_date, r.deadline
        FROM tasks t LEFT JOIN task_revisions r ON r.task_id = t.id AND r.revision_no = 1 WHERE t.id = ? AND t.tenant_id = ? AND t.deleted_at IS NULL`, [id, actor.tenantId]);
    if (!t) throw E.notFound('Task');
    return { type, id, no: t.task_no, title: t.title, version: 'V1', statuses: TASK_STATUSES,
      values: { status: t.status, start_date: dbDay(t.start_date), end_date: dbDay(t.end_date), deadline: dbDay(t.deadline), quantity: Number(t.quantity) || 0 } };
  }
  if (type === 'change') {
    const c = await one(`SELECT c.id, c.change_no, c.status, c.quantity, r.revision_no, r.start_date, r.end_date, COALESCE(r.deadline, c.deadline) AS deadline, t.title
        FROM change_requests c JOIN task_revisions r ON r.id = c.revision_id JOIN tasks t ON t.id = c.task_id
       WHERE c.id = ? AND c.tenant_id = ? AND c.deleted_at IS NULL AND t.deleted_at IS NULL`, [id, actor.tenantId]);
    if (!c) throw E.notFound('Change');
    return { type, id, no: c.change_no, title: c.title, version: `V${c.revision_no}`, statuses: CR_STATUSES,
      values: { status: c.status, start_date: dbDay(c.start_date), end_date: dbDay(c.end_date), deadline: dbDay(c.deadline), quantity: Number(c.quantity) || 0 } };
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
  const ch = wanted(b, w, ['status', 'due_date'], WR_STATUSES);
  if (!Object.keys(ch).length) return { changed: [] };
  const set = []; const args = [];
  if (ch.due_date) { set.push('due_date = ?'); args.push(ch.due_date.to); }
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
  await history(t, actor, { entityType: 'work_request', entityId: id, wrId: id, divisionId: w.handling_division_id,
    from: w.status, to: ch.status ? ch.status.to : w.status, reason, changes: ch });
  await audit.logEvent('WORK_REQUEST.UPDATED', { action: 'admin_correct', entityType: 'work_request', entityId: id,
    entityPublicId: w.public_id, entityLabel: `${w.request_no} ${w.title}`, workRequestId: id, divisionId: w.handling_division_id, reason,
    changedFields: Object.keys(ch), before: Object.fromEntries(Object.entries(ch).map(([k, x]) => [k, x.from])),
    after: Object.fromEntries(Object.entries(ch).map(([k, x]) => [k, x.to])), metadata: { admin_correct: true } }, t);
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
    end_date: r1 ? r1.end_date : task.end_date, deadline: r1 ? r1.deadline : task.deadline };
  const ch = wanted(b, cur, ['status', 'start_date', 'end_date', 'deadline', 'quantity'], TASK_STATUSES);
  if (!Object.keys(ch).length) return { changed: [] };
  const onlyV1 = Number(task.current_revision_no) <= 1;
  // round 1 holds the V1 dates; the task row too while V1 is the current round (the app reads both)
  const rs = []; const ra = [];
  for (const k of ['start_date', 'end_date', 'deadline']) if (ch[k]) { rs.push(`${k} = ?`); ra.push(ch[k].to); }
  if (r1 && rs.length) await exec(`UPDATE task_revisions SET ${rs.join(', ')} WHERE id = ?`, [...ra, r1.id], t);
  const set = []; const args = [];
  for (const k of ['start_date', 'end_date', 'deadline']) if (ch[k] && (onlyV1 || !r1)) { set.push(`${k} = ?`); args.push(ch[k].to); }
  if (ch.quantity) { set.push('quantity = ?'); args.push(ch.quantity.to); }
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
    changedFields: Object.keys(ch), before: Object.fromEntries(Object.entries(ch).map(([k, x]) => [k, x.from])),
    after: Object.fromEntries(Object.entries(ch).map(([k, x]) => [k, x.to])), metadata: { admin_correct: true, version: 'V1' } }, t);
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
  const cur = { status: c.status, quantity: Number(c.quantity) || 0, start_date: r.start_date, end_date: r.end_date, deadline: r.deadline || c.deadline };
  const ch = wanted(b, cur, ['status', 'start_date', 'end_date', 'deadline', 'quantity'], CR_STATUSES);
  if (!Object.keys(ch).length) return { changed: [] };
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
    changedFields: Object.keys(ch), before: Object.fromEntries(Object.entries(ch).map(([k, x]) => [k, x.from])),
    after: Object.fromEntries(Object.entries(ch).map(([k, x]) => [k, x.to])), metadata: { admin_correct: true, version: `V${r.revision_no}` } }, t);
  return { changed: Object.keys(ch) };
}

module.exports = { get, save, WR_STATUSES, TASK_STATUSES, CR_STATUSES };
