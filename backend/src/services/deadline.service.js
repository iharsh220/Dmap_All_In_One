'use strict';
/*
 * Item 105 (D-Map V03, user 2026-12-16): the deadline of one ROUND of a task (round 1 = the task, round 2+ = a change).
 *   - a person and a deadline are always needed when work is given (D-042 C1); a deadline is never in the past
 *   - linked work may get a number of working days instead (tat_days): the date is set when the work before it is approved
 *   - a deadline can be moved; the reason is needed. Late counts from the NEWEST deadline; the first one and the number of
 *     moves stay on the round (first_deadline, deadline_moves), every reason stays in the history (C3)
 *   - expected_deadline = the wish of the project manager for work sent to a sister vertical (C2)
 *   - item 169 (user 2026-12-24): a NEW date is never a Saturday, Sunday or regional holiday (was: allowed with a warning, C13);
 *     a date already there stays (old data)
 * tasks.deadline mirrors round 1 only; a change has its own deadline (task_revisions + change_requests).
 */
const { one, select, exec, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const lead = require('../utils/leadTime');
const wf = require('./workflow.service');
const rbac = require('./rbac.service');
const wrs = require('./workRequest.service');
const holiday = require('./holiday.service');

// SQL: the deadline of the round the task is in now (a = alias of tasks)
const ROUND_SQL = require('../utils/phase').roundDeadlineSql;

// item 119 (C): the last deadline ever set on the task (any round, newest first); shown only when the round has none
const LAST_SQL = (a) => `(SELECT lrd.deadline FROM task_revisions lrd WHERE lrd.task_id = ${a}.id AND lrd.deadline IS NOT NULL ORDER BY lrd.revision_no DESC LIMIT 1)`;

const CLOSED = ['COMPLETED', 'CANCELLED'];
const MAX_TAT = 365;
const day = (v) => (v ? String(v).slice(0, 10) : null);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const nice = (ymd) => (ymd ? `${Number(ymd.slice(8, 10))} ${MONTHS[Number(ymd.slice(5, 7)) - 1]} ${ymd.slice(0, 4)}` : 'no date');

const { isDate } = lead;
// today when it is a working day, else the next one
const nextWorkingDay = (ymd, hol) => (lead.isWorkingDay(ymd, hol) ? ymd : lead.addWorkingDays(ymd, 1, hol));

async function assertDate(tenantId, v, name = 'deadline', { working = true } = {}) {
  if (!isDate(v)) throw E.badRequest(`${name}: choose a real date`, [`${name} must be YYYY-MM-DD`]);
  const today = lead.todayIndia();
  if (v < today) {
    const better = nextWorkingDay(today, await holiday.set(tenantId));
    throw E.badRequest(`The deadline ${nice(v)} is in the past. Choose ${nice(better)} or later.`, [`${name} cannot be in the past (today is ${today})`]);
  }
  if (working) { // item 169
    const hol = await holiday.set(tenantId);
    const off = lead.offDay(v, hol);
    if (off) throw E.badRequest(`${nice(v)} is ${off}. Choose a working day, for example ${nice(nextWorkingDay(v, hol))}.`, [`${name} must be a working day (Monday to Friday, no company holiday)`]);
  }
  return v;
}

const roundOf = (t, task) => one(`SELECT id, revision_no, DATE_FORMAT(deadline, '%Y-%m-%d') AS deadline, DATE_FORMAT(expected_deadline, '%Y-%m-%d') AS expected_deadline,
    DATE_FORMAT(first_deadline, '%Y-%m-%d') AS first_deadline, deadline_moves, tat_days FROM task_revisions WHERE id = ?`, [task.current_revision_id], t);
const current = (task, rev) => (Number(task.current_revision_no) > 1 ? day(rev && rev.deadline) : day(task.deadline) || day(rev && rev.deadline));

// writes the date on every place that keeps it: the round, the task (round 1) or the change (round 2+)
async function write(t, task, rev, { deadline, tatDays = null, first, moves }) {
  await exec('UPDATE task_revisions SET deadline = ?, tat_days = ?, first_deadline = ?, deadline_moves = ? WHERE id = ?',
    [deadline, tatDays, first === undefined ? rev.first_deadline : first, moves === undefined ? rev.deadline_moves : moves, rev.id], t);
  if (Number(task.current_revision_no) === 1) { await exec('UPDATE tasks SET deadline = ? WHERE id = ?', [deadline, task.id], t); task.deadline = deadline; }
  else await exec('UPDATE change_requests SET deadline = ? WHERE revision_id = ?', [deadline, rev.id], t);
}

/*
 * Work is given to a person (create, assign, reassign, accept a change): a deadline must be there.
 * body.deadline = a date; body.tatDays = working days, only while the task waits for linked work;
 * nothing sent = the date already on the round, when it is still ahead.
 * Returns what goes into the log.
 */
async function require_(t, task, body = {}) {
  const rev = await roundOf(t, task);
  const had = current(task, rev);
  const sent = body.deadline !== undefined && body.deadline !== null && body.deadline !== '';
  const tatSent = body.tatDays !== undefined && body.tatDays !== null && body.tatDays !== '';
  if (tatSent && !sent) {
    const n = Number(body.tatDays);
    if (!Number.isInteger(n) || n < 1 || n > MAX_TAT) throw E.badRequest(`Number of days must be a whole number from 1 to ${MAX_TAT}`, ['tatDays must be 1 to 365']);
    const links = require('./links.service');
    const all = await links.waitsFor(task.id, t);
    if (!all.length) throw E.badRequest('A number of days is only for a task that waits for another task. Choose a deadline date.', ['tatDays needs a linked task']);
    if (all.some((l) => !l.done)) { await write(t, task, rev, { deadline: null, tatDays: n }); return { tat_days: n, deadline: null }; }
    const d = lead.addWorkingDays(lead.todayIndia(), n, await holiday.set(task.tenant_id)); // the work before it is done already
    await write(t, task, rev, { deadline: d, tatDays: n }); return { tat_days: n, deadline: d };
  }
  if (sent) {
    const v = await assertDate(task.tenant_id, String(body.deadline), 'deadline', { working: String(body.deadline) !== had }); // item 169: the same old date stays
    if (v === had) return { deadline: v };
    await write(t, task, rev, { deadline: v, ...(had ? { first: rev.first_deadline || had, moves: Number(rev.deadline_moves) + 1 } : {}) });
    return { deadline: v, ...(had ? { previous_deadline: had } : {}) };
  }
  if (!had && rev && rev.tat_days) return { tat_days: Number(rev.tat_days), deadline: null };
  if (!had) throw E.badRequest('Choose a deadline', ['deadline is required']);
  await assertDate(task.tenant_id, had, 'deadline', { working: false }); // the old date has passed: a new one is needed
  return { deadline: had };
}

// the date is allowed, but the manager should know (shown in the window and after saving)
async function warnings(t, { task, wr, deadline, assigneeId = null, expected = null }) {
  const out = [];
  if (!deadline) return out;
  const hol = await holiday.set(task ? task.tenant_id : wr.tenant_id);
  if (!lead.isWorkingDay(deadline, hol)) out.push({ code: 'NOT_A_WORKING_DAY', message: `${nice(deadline)} is ${hol.has(deadline) ? 'a company holiday' : 'a weekend'}. The next working day is ${nice(nextWorkingDay(deadline, hol))}.`, suggest: nextWorkingDay(deadline, hol) });
  if (expected && deadline > expected) out.push({ code: 'LATER_THAN_EXPECTED', message: `The project manager asked for ${nice(expected)}. This is later.` });
  // item 144: the day the requester uses the work; older requests only have the date they needed it by
  const uses = wr && day(wr.execution_date);
  if (uses && deadline > uses) out.push({ code: 'LATER_THAN_NEEDED', message: `The requester wants to go live on ${nice(uses)}. This is later.` });
  const need = wr && !uses && day(wr.due_date);
  if (need && deadline > need) out.push({ code: 'LATER_THAN_NEEDED', message: `The requester needs the project by ${nice(need)}. This is later.` });
  if (assigneeId) {
    const l = await one(`SELECT u.name, l.day_type, DATE_FORMAT(l.from_date, '%Y-%m-%d') AS f, DATE_FORMAT(l.to_date, '%Y-%m-%d') AS e FROM leaves l JOIN users u ON u.id = l.user_id
       WHERE l.user_id = ? AND l.deleted_at IS NULL AND l.day_type IN ('Full day','Half day','Optional Leave') AND l.from_date <= ? AND l.to_date >= ? ORDER BY l.from_date LIMIT 1`,
    [assigneeId, deadline, lead.todayIndia()], t);
    if (l) out.push({ code: 'ON_LEAVE', dayType: l.day_type, message: `${l.name} is on leave (${l.day_type}) ${l.f === l.e ? `on ${nice(l.f)}` : `from ${nice(l.f)} to ${nice(l.e)}`}.` });
  }
  return out;
}

/*
 * PUT /tasks/:id/deadline { deadline, reason, rowVersion, kind? }
 * kind "actual" (default): the manager who handles the task. kind "expected": the project manager, for a sister vertical.
 */
async function change(user, id, body = {}) {
  const kind = body.kind === 'expected' ? 'expected' : 'actual';
  const reason = String(body.reason || '').trim();
  return tx(async (t) => {
    const task = await one(`SELECT * FROM tasks WHERE ${isNaN(id) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL FOR UPDATE`, [id, user.tenantId], t);
    if (!task) throw E.notFound('Task');
    const wr = await one('SELECT * FROM work_requests WHERE id = ?', [task.work_request_id], t);
    const delegated = Number(task.handling_division_id) !== Number(wr.handling_division_id);
    const grant = await rbac.authorize(user, 'task.update', kind === 'expected' ? wrs.scopeOf(wr) : wrs.taskScope(wr, task, false), { t, resourceType: 'task', resourceId: task.id });
    wf.checkVersion('task', task, body.rowVersion);
    if (kind === 'expected' && !delegated) throw E.unprocessable('An expected deadline is only for a task of a sister vertical', 'NOT_DELEGATED');
    if (CLOSED.includes(task.status)) throw E.unprocessable('This task is finished. Its deadline cannot be changed.', 'TASK_CLOSED');
    if (!reason) throw E.badRequest('Write why the deadline changes', ['reason is required']);
    const deadline = await assertDate(task.tenant_id, String(body.deadline || ''));
    const rev = await roundOf(t, task);
    const had = kind === 'expected' ? day(rev.expected_deadline) : current(task, rev);
    if (had === deadline) throw E.conflict(`The deadline is already ${nice(deadline)}`, 'NO_CHANGE');
    if (kind === 'expected') await exec('UPDATE task_revisions SET expected_deadline = ? WHERE id = ?', [deadline, rev.id], t);
    else await write(t, task, rev, { deadline, ...(had ? { first: rev.first_deadline || had, moves: Number(rev.deadline_moves) + 1 } : {}) });
    const version = Number(task.row_version) + 1;
    await exec('UPDATE tasks SET row_version = ?, updated_by = ? WHERE id = ?', [version, user.id, task.id], t);

    const label = `${task.task_no} ${task.title}`;
    const round = Number(task.current_revision_no);
    const what = { [kind === 'expected' ? 'old_expected_deadline' : 'old_deadline']: had, [kind === 'expected' ? 'new_expected_deadline' : 'new_deadline']: deadline, round };
    await wf.record(t, { user, grant, tr: { to_state: task.status, transition_code: kind === 'expected' ? 'change_expected_deadline' : 'change_deadline', audit_event_code: 'TASK.DEADLINE_CHANGED', notify_target: 'none' },
      entityType: 'task', entityId: task.id, entityPublicId: task.public_id, entityLabel: label.slice(0, 255), from: task.status, version, reason,
      workRequest: wr, task, divisionId: task.handling_division_id,
      before: { [kind === 'expected' ? 'expected_deadline' : 'deadline']: had }, after: { [kind === 'expected' ? 'expected_deadline' : 'deadline']: deadline }, metadata: what });

    // who is told: the artist + both managers (with the reason); the requester only the new delivery date (C3, C4)
    const notify = require('./notify.service');
    const base = { tenantId: task.tenant_id, actorId: user.id, eventCode: 'TASK.DEADLINE_CHANGED', entityType: 'task', entityId: task.id, version, workRequest: wr, task, linkPath: `/tasks/${task.public_id}` };
    const pmt = await notify.recipients('pmt', { workRequest: wr, task }, t);
    const team = [...(await notify.recipients('manager', { workRequest: wr, task }, t)), ...(kind === 'actual' ? await notify.recipients('artist', { workRequest: wr, task }, t) : [])].filter((u) => !pmt.includes(u));
    await notify.toUsers(t, { ...base, userIds: team, title: `${kind === 'expected' ? 'Expected deadline' : 'Deadline'} of ${label.slice(0, 120)} is now ${nice(deadline)}${had ? ` (was ${nice(had)})` : ''}. Reason: ${reason.slice(0, 80)}` });
    if (kind === 'actual') await notify.toUsers(t, { ...base, userIds: pmt, title: `New delivery date: ${nice(deadline)} for ${label}`.slice(0, 255) });
    const active = await one("SELECT assignee_user_id AS id FROM task_assignments WHERE task_id = ? AND status IN ('PENDING','ACCEPTED') LIMIT 1", [task.id], t);
    return { id: task.id, kind, deadline, previous: had, rowVersion: version, moves: kind === 'actual' ? Number(rev.deadline_moves) + (had ? 1 : 0) : undefined,
      warnings: await warnings(t, { task, wr, deadline, assigneeId: active && active.id, expected: kind === 'actual' ? day(rev.expected_deadline) : null }) };
  });
}

// linked work (T3): the last task before this one is approved -> days become a real date
async function startTat(t, task) {
  const rev = await roundOf(t, task);
  if (!rev || !rev.tat_days || current(task, rev)) return null;
  const d = lead.addWorkingDays(lead.todayIndia(), Number(rev.tat_days), await holiday.set(task.tenant_id));
  await write(t, task, rev, { deadline: d, tatDays: Number(rev.tat_days) });
  return d;
}

module.exports = { ROUND_SQL, LAST_SQL, isDate, nice, nextWorkingDay, assertDate, roundOf, current, require: require_, warnings, change, startTat };
