'use strict';
/*
 * Item 73 (user 2026-12-11): linked work. A task can WAIT FOR other tasks of the same project
 * (e.g. Web "Video framer" waits for Graphic "Frames" and Video "Video").
 *   - table task_dependencies: task_id waits for depends_on_task_id (legacy table, now used)
 *   - a linked task is DONE when its manager approved it (the output can be used), or it is in PMT review /
 *     completed, or it was cancelled (a cancelled task never blocks)
 *   - the waiting task can be assigned and accepted, but NOT started (start + the daily auto start) until every
 *     linked task is done
 *   - when the LAST linked task becomes done: the waiting task's manager(s) + artist get a bell + email
 *     "Linked work approved, you can start now" (TASK.UNBLOCKED)
 *   - links are set by the manager on Add task ("Waits for") or later (PUT /tasks/:id/links); logged TASK.LINKED
 * Defaults chosen 2026-12-14 (user: "baki jo list diye complete karo"); see docs/progress/PLAN-73-LINKED-TASKS.md.
 */
const { one, select, exec } = require('../utils/db');
const { E } = require('../utils/errors');
const audit = require('./audit.service');

const DONE_SQL = (a) => `(${a}.status IN ('PMT_REVIEW','COMPLETED','CANCELLED') OR ${a}.deleted_at IS NOT NULL
  OR EXISTS (SELECT 1 FROM review_decisions rd WHERE rd.task_id = ${a}.id AND rd.stage = 'manager' AND rd.decision = 'approved'))`;

// what a task waits for, with each link's state
async function waitsFor(taskId, t) {
  const rows = await select(`SELECT d.depends_on_task_id AS id, x.public_id, x.task_no, x.title, x.status, dv.name AS division,
                                    ${DONE_SQL('x')} AS done
                               FROM task_dependencies d JOIN tasks x ON x.id = d.depends_on_task_id
                               LEFT JOIN divisions dv ON dv.id = x.handling_division_id
                              WHERE d.task_id = ? ORDER BY x.id`, [taskId], t);
  return rows.map((r) => ({ ...r, done: Boolean(Number(r.done)) }));
}
// tasks that wait for this one
async function unlocks(taskId, t) {
  return select(`SELECT x.id, x.public_id, x.task_no, x.title, x.status, dv.name AS division FROM task_dependencies d
                   JOIN tasks x ON x.id = d.task_id AND x.deleted_at IS NULL LEFT JOIN divisions dv ON dv.id = x.handling_division_id
                  WHERE d.depends_on_task_id = ? ORDER BY x.id`, [taskId], t);
}
async function blocked(taskId, t) {
  return (await waitsFor(taskId, t)).filter((l) => !l.done);
}
async function isDone(taskId, t) {
  const r = await one(`SELECT ${DONE_SQL('x')} AS done FROM tasks x WHERE x.id = ?`, [taskId], t);
  return Boolean(r && Number(r.done));
}

// start / auto start refuse while a linked task is not done
async function assertFree(t, task) {
  const open = await blocked(task.id, t);
  if (open.length) {
    throw E.unprocessable(`Waiting for linked work: ${open.map((l) => `${l.task_no} ${l.title}${l.division ? ` (${l.division})` : ''}`).join(', ')}. You can start when it is approved.`,
      'TASK_WAITING', { waiting_for: open.map((l) => l.task_no) });
  }
}

// validates + saves the links of a task (replace). Same project only, not itself, no loop.
async function save(t, { user, task, ids }) {
  const want = [...new Set((ids || []).map(Number).filter(Boolean))].filter((x) => x !== Number(task.id));
  if (want.length) {
    const rows = await select(`SELECT id FROM tasks WHERE id IN (${want.map(() => '?').join(',')}) AND work_request_id = ? AND deleted_at IS NULL`,
      [...want, task.work_request_id], t);
    if (rows.length !== want.length) throw E.badRequest('Linked tasks must be tasks of the same project');
    // loop check: none of the wanted tasks may (directly or not) wait for this task
    const seen = new Set(); let frontier = [...want];
    while (frontier.length) {
      if (frontier.includes(Number(task.id))) throw E.unprocessable('These links would make tasks wait for each other', 'LINK_LOOP');
      const next = await select(`SELECT depends_on_task_id AS id FROM task_dependencies WHERE task_id IN (${frontier.map(() => '?').join(',')})`, frontier, t);
      frontier.forEach((x) => seen.add(x));
      frontier = next.map((r) => Number(r.id)).filter((x) => !seen.has(x));
    }
  }
  const before = (await select('SELECT depends_on_task_id AS id FROM task_dependencies WHERE task_id = ?', [task.id], t)).map((r) => Number(r.id));
  const add = want.filter((x) => !before.includes(x)); const drop = before.filter((x) => !want.includes(x));
  if (!add.length && !drop.length) return { waits_for: want, changed: false };
  if (drop.length) await exec(`DELETE FROM task_dependencies WHERE task_id = ? AND depends_on_task_id IN (${drop.map(() => '?').join(',')})`, [task.id, ...drop], t);
  for (const d of add) {
    await exec('INSERT IGNORE INTO task_dependencies (tenant_id, task_id, depends_on_task_id, created_by) VALUES (?, ?, ?, ?)', [task.tenant_id, task.id, d, user.id], t);
  }
  await audit.logEvent('TASK.LINKED', { entityType: 'task', entityId: task.id, entityLabel: `${task.task_no} ${task.title}`.slice(0, 255),
    workRequestId: task.work_request_id, taskId: task.id, divisionId: task.handling_division_id,
    before: { waits_for: before }, after: { waits_for: want }, metadata: { added: add, removed: drop } }, t);
  return { waits_for: want, changed: true };
}

// manager changes the links later: PUT /tasks/:id/links { waitsFor: [taskId, ...] }
async function update(user, taskId, body = {}) {
  const { tx } = require('../utils/db');
  const rbac = require('./rbac.service');
  const wrs = require('./workRequest.service');
  return tx(async (t) => {
    const task = await one(`SELECT * FROM tasks WHERE ${isNaN(taskId) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL FOR UPDATE`, [taskId, user.tenantId], t);
    if (!task) throw E.notFound('Task');
    const wr = await one('SELECT * FROM work_requests WHERE id = ?', [task.work_request_id], t);
    await rbac.authorize(user, 'task.assign', wrs.taskScope(wr, task, false), { resourceType: 'task', resourceId: task.id });
    if (['COMPLETED', 'CANCELLED'].includes(task.status)) throw E.unprocessable('A finished task cannot get new links', 'TASK_CLOSED');
    const out = await save(t, { user, task, ids: body.waitsFor });
    const waiting = (await blocked(task.id, t)).map((l) => l.task_no);
    const deadline = waiting.length ? null : await require('./deadline.service').startTat(t, task); // nothing left to wait for: the days start now
    return { ...out, waiting, ...(deadline ? { deadline } : {}) };
  });
}

// after a task became DONE (manager approval / cancel): tell every task that now has nothing left to wait for
async function afterDone(t, { user, task }) {
  const notify = require('./notify.service');
  const waiting = await unlocks(task.id, t);
  const freed = [];
  for (const w of waiting) {
    if (['COMPLETED', 'CANCELLED'].includes(w.status)) continue;
    if ((await blocked(w.id, t)).length) continue;
    const full = await one('SELECT * FROM tasks WHERE id = ?', [w.id], t);
    const dueOn = await require('./deadline.service').startTat(t, full); // item 105 (T3): days become a date now
    const wr = await one('SELECT * FROM work_requests WHERE id = ?', [full.work_request_id], t);
    const ids = [...new Set([...(await notify.recipients('manager', { task: full }, t)), ...(await notify.recipients('artist', { task: full }, t))])];
    const links = await waitsFor(w.id, t);
    await notify.toUsers(t, { tenantId: full.tenant_id, actorId: user ? user.id : null, userIds: ids, eventCode: 'TASK.UNBLOCKED',
      entityType: 'task', entityId: full.id, version: `${full.row_version}.l${task.id}`, workRequest: wr, task: full,
      title: `Linked work approved (${links.map((l) => l.task_no).join(', ')}). You can start ${full.task_no} ${full.title} now.${dueOn ? ` Deadline: ${require('./deadline.service').nice(dueOn)}.` : ''}`.slice(0, 255),
      linkPath: `/tasks/${full.public_id}` });
    await audit.logSafe('TASK.UNBLOCKED', { entityType: 'task', entityId: full.id, entityLabel: `${full.task_no} ${full.title}`.slice(0, 255),
      workRequestId: full.work_request_id, taskId: full.id, divisionId: full.handling_division_id,
      metadata: { freed_by: task.task_no, links: links.map((l) => l.task_no), ...(dueOn ? { deadline: dueOn } : {}), told: ids.length } });
    freed.push(full.task_no);
  }
  return freed;
}

module.exports = { waitsFor, unlocks, blocked, isDone, assertFree, save, update, afterDone, DONE_SQL };
