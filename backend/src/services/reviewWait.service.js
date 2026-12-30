'use strict';
/*
 * Item 161 (user 2026-12-23): work shared with the requester (task status PMT_REVIEW) must get an answer within
 * review.response_days (7) WORKING days (Mon-Fri, D-Map holidays skipped). The share day itself does not count.
 * - Reminders (jobs/alerts.js pmt_review_reminder) say "day N of 7" + that D-Map pauses their access after that.
 * - After the last day: a window on every page (GET /me/review-block) until they approve, ask for changes or hold.
 * - Only shares made in this D-Map (status_history source 'app') after review.response_start_at count: old and
 *   migrated work waiting with the requester is never blocked suddenly.
 * - The project's manager (Creative Head, covering Creative Lead) or the admin can give extra working days (reason, logged).
 * Who is blocked: the requester of the project only.
 */
const { one, select, exec, insert, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const ctx = require('../utils/context');
const lt = require('../utils/leadTime');
const audit = require('./audit.service');
const rbac = require('./rbac.service');
const settings = require('./settings.service');
const holidays = require('./holiday.service');

const on = (v) => v === true || v === 'true' || v === 1 || v === '1';
// DATETIME columns come back as UTC strings ('YYYY-MM-DD HH:MM:SS.mmm', dateStrings)
const ms = (v) => (v instanceof Date ? v.getTime() : new Date(`${String(v).replace(' ', 'T').replace(/Z$/, '')}Z`).getTime());
const indiaDay = (v) => new Date(ms(v) + 330 * 60000).toISOString().slice(0, 10);

async function rules(tenantId) {
  const days = Number(await settings.get(tenantId, 'review.response_days', 7));
  return { days: Number.isInteger(days) && days > 0 ? days : 7, block: on(await settings.get(tenantId, 'review.block_enabled', true)),
    startAt: String(await settings.get(tenantId, 'review.response_start_at', '') || '') };
}

// working days after `fromDay` up to and including `toDay`
function workingDaysAfter(fromDay, toDay, hol) {
  let n = 0; let d = lt.addDays(fromDay, 1);
  while (d <= toDay) { if (lt.isWorkingDay(d, hol)) n += 1; d = lt.addDays(d, 1); }
  return n;
}

/*
 * The counting shares: tasks in PMT_REVIEW whose last move INTO PMT_REVIEW was made in this D-Map after the start time.
 * where = extra SQL on tk / wr, params for it. Returns rows with since, passed, allowed, left, blocked.
 */
async function waits(tenantId, where = '1 = 1', params = [], t) {
  const r = await rules(tenantId);
  if (!r.startAt) return [];
  const rows = await select(`SELECT tk.id, tk.public_id, tk.task_no, tk.title, tk.current_revision_no, tk.responsible_manager_id, tk.handling_division_id, tk.tenant_id,
          wr.id AS wr_id, wr.public_id AS wr_public_id, wr.request_no, wr.title AS project, wr.requester_user_id, wr.handling_division_id AS wr_div,
          (SELECT MAX(h.occurred_at) FROM status_history h WHERE h.entity_type = 'task' AND h.entity_id = tk.id AND h.to_status = 'PMT_REVIEW'
             AND (h.from_status IS NULL OR h.from_status <> 'PMT_REVIEW')) AS since,
          (SELECT h2.source FROM status_history h2 WHERE h2.entity_type = 'task' AND h2.entity_id = tk.id AND h2.to_status = 'PMT_REVIEW'
             AND (h2.from_status IS NULL OR h2.from_status <> 'PMT_REVIEW') ORDER BY h2.occurred_at DESC, h2.id DESC LIMIT 1) AS since_source
       FROM tasks tk JOIN work_requests wr ON wr.id = tk.work_request_id
      WHERE tk.tenant_id = ? AND tk.status = 'PMT_REVIEW' AND tk.deleted_at IS NULL AND wr.deleted_at IS NULL
        AND wr.status NOT IN ('CANCELLED','REJECTED') AND ${where}`, [tenantId, ...params], t);
  const start = ms(r.startAt);
  const counting = rows.filter((x) => x.since && x.since_source === 'app' && ms(x.since) >= start);
  if (!counting.length) return [];
  const extras = await select(`SELECT task_id, since, extra_days, paused_at FROM review_waits WHERE task_id IN (${counting.map(() => '?').join(',')})`, counting.map((x) => x.id), t);
  const key = (id, s) => `${id}|${ms(s)}`;
  const ex = new Map(extras.map((e) => [key(e.task_id, e.since), e]));
  const hol = await holidays.set(tenantId);
  const today = lt.todayIndia();
  return counting.map((x) => {
    const e = ex.get(key(x.id, x.since)) || {};
    const passed = workingDaysAfter(indiaDay(x.since), today, hol);
    const allowed = r.days + Number(e.extra_days || 0);
    return { ...x, since_day: indiaDay(x.since), passed, allowed, left: Math.max(0, allowed - passed), extra_days: Number(e.extra_days || 0),
      blocked: r.block && passed > allowed, paused_at: e.paused_at || null, days: r.days };
  });
}

// GET /me/review-block: the shared work that blocks me (I am the requester and did not answer in time)
async function blocked(user) {
  const rows = (await waits(user.tenantId, 'wr.requester_user_id = ?', [user.id])).filter((x) => x.blocked);
  return { items: rows.map((x) => ({ task_id: x.id, task_public_id: x.public_id, task_no: x.task_no, title: x.title, version: `V${x.current_revision_no}`,
    request_no: x.request_no, project: x.project, since: x.since, passed: x.passed, allowed: x.allowed, path: `/tasks/${x.public_id}` })) };
}

// for the task page: the answer window of this task (null when it does not count)
async function forTask(task) {
  if (task.status !== 'PMT_REVIEW') return null;
  const [w] = await waits(task.tenant_id, 'tk.id = ?', [task.id]);
  return w ? { since: w.since, passed: w.passed, allowed: w.allowed, left: w.left, extra_days: w.extra_days, blocked: w.blocked, days: w.days } : null;
}

// POST /tasks/:id/review-extra-days { days, reason }: the project's manager or the admin
async function extend(user, taskId, b = {}) {
  const days = Number(b.days);
  if (!Number.isInteger(days) || days < 1 || days > 30) throw E.badRequest('Give 1 to 30 working days', ['days must be a whole number from 1 to 30']);
  const why = String(b.reason || '').trim().slice(0, 500);
  if (!why) throw E.badRequest('Please write the reason', ['reason is required']);
  return tx(async (t) => {
    const task = await one('SELECT * FROM tasks WHERE (id = ? OR public_id = ?) AND tenant_id = ? AND deleted_at IS NULL FOR UPDATE', [Number(taskId) || 0, String(taskId), user.tenantId], t);
    if (!task) throw E.notFound('Task');
    const wr = await one('SELECT * FROM work_requests WHERE id = ?', [task.work_request_id], t);
    const g = await rbac.authorize(user, 'review.manager_decide', require('./workRequest.service').taskScope(wr, task), { resourceType: 'task', resourceId: task.id, t });
    if (await rbac.hidesArtists(user, t)) throw E.forbidden('Only the creative manager or the admin can give extra days');
    const [w] = await waits(task.tenant_id, 'tk.id = ?', [task.id], t);
    if (!w) throw E.unprocessable('This work is not waiting for the requester (or it was shared before the 7-day rule started)', 'NOT_COUNTING');
    await exec(`INSERT INTO review_waits (tenant_id, task_id, since, extra_days) VALUES (?, ?, ?, ?)
                ON DUPLICATE KEY UPDATE extra_days = extra_days + VALUES(extra_days)`, [task.tenant_id, task.id, w.since, days], t);
    const after = { extra_days: w.extra_days + days, allowed: w.allowed + days, passed: w.passed };
    await audit.logEvent('REVIEW.EXTRA_DAYS_GIVEN', { entityType: 'task', entityId: task.id, entityPublicId: task.public_id, entityLabel: `${task.task_no} ${task.title}`.slice(0, 255),
      workRequestId: wr.id, taskId: task.id, divisionId: task.handling_division_id, reason: why, roleCode: g.role_code, scopeType: g.scope_type, scopeId: g.scope_id,
      before: { extra_days: w.extra_days, allowed: w.allowed, blocked: w.blocked }, after: { ...after, days_given: days } }, t);
    await insert('status_history', { tenant_id: task.tenant_id, entity_type: 'task', entity_id: task.id, work_request_id: wr.id, division_id: task.handling_division_id,
      from_status: task.status, to_status: task.status, transition_code: 'review_extra_days', actor_user_id: user.id, actor_type: 'user',
      actor_role_code: g.role_code || null, actor_scope_type: g.scope_type || null, actor_scope_id: g.scope_id || null,
      reason: `${days} more working day${days === 1 ? '' : 's'} to answer: ${why}`.slice(0, 2000), metadata: { review_extra_days: days, allowed: after.allowed },
      correlation_id: ctx.get().correlationId || null }, t);
    await require('./notify.service').tell(t, { user, workRequest: wr, task, to: ['pmt'], eventCode: 'REVIEW.EXTRA_DAYS_GIVEN', version: `x${task.id}.${after.allowed}`,
      title: `You have ${after.allowed - w.passed} more working day${after.allowed - w.passed === 1 ? '' : 's'} to check ${task.task_no} ${task.title}`.slice(0, 255) });
    return { taskId: task.id, extraDays: after.extra_days, allowed: after.allowed, left: Math.max(0, after.allowed - w.passed), blocked: after.allowed < w.passed };
  });
}

// the reminder job: the first time a share blocks the requester -> logged once (audit) + the managers told
async function markPaused(t, w) {
  if (w.paused_at) return false;
  const was = await one('SELECT paused_at FROM review_waits WHERE task_id = ? AND since = ? FOR UPDATE', [w.id, w.since], t);
  if (was && was.paused_at) return false;
  await exec(`INSERT INTO review_waits (tenant_id, task_id, since, paused_at) VALUES (?, ?, ?, UTC_TIMESTAMP(3))
              ON DUPLICATE KEY UPDATE paused_at = COALESCE(paused_at, VALUES(paused_at))`, [w.tenant_id, w.id, w.since], t);
  await audit.logEvent('REVIEW.ACCESS_PAUSED', { entityType: 'task', entityId: w.id, entityPublicId: w.public_id, entityLabel: `${w.task_no} ${w.title}`.slice(0, 255),
    workRequestId: w.wr_id, taskId: w.id, divisionId: w.handling_division_id, actorType: 'system',
    after: { requester_user_id: w.requester_user_id, since: w.since, passed: w.passed, allowed: w.allowed } }, t);
  return true;
}

module.exports = { waits, blocked, forTask, extend, markPaused, workingDaysAfter, rules };
