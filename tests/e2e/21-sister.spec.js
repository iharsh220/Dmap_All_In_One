'use strict';
// C. Sister vertical: a task given to another division of the same department
const { LINK, test, expect, q, one, api, btn, modal, write, openWr, openTask, wrRow, taskRow, tracked, refused, workday, ist } = require('./support/fx');
const F = require('./support/flow');
const delegate = async (id, to, divisionId, by = 'mgr', o = {}) => api(by, 'POST', `/tasks/${id}/transitions/delegate`, { rowVersion: (await taskRow(id)).row_version, managerUserId: to, divisionId, ...o });
const step = async (who, id, code, body = {}) => api(who, 'POST', `/tasks/${id}/transitions/${code}`, { rowVersion: (await taskRow(id)).row_version, ...body });
const active = (id) => one('SELECT * FROM task_assignments WHERE task_id = ? AND status IN ("PENDING","ACCEPTED")', [id]);
const typeOf = async (who, wr, taskId) => F.ok(await api(who, 'GET', `/work-requests/${wr}/task-types?taskId=${taskId}`), 'types').items[0].id;
// a Graphic project with one task at the Video manager
async function given({ wr, to = 'vMgr', div = 'Video' } = {}) {
  const P = await require('./support/fx').loadPeople(); const w = wr || await F.accepted();
  const t = F.ok(await api('mgr', 'POST', `/work-requests/${w.id}/tasks`, { title: F.uniq('sister'), complexity: 'medium', quantity: 2, deadline: workday(8), delegateManagerId: P[to].id, delegateDivisionId: P.div[div] }), 'give to another team');
  return { wr: await wrRow(w.id), task: await taskRow(t.id) };
}
async function working(state, o) {
  const P = await require('./support/fx').loadPeople(); const { wr, task } = await given(o); const S = ['ASSIGNED', 'ARTIST_ACCEPTED', 'IN_PROGRESS', 'MANAGER_REVIEW', 'PMT_REVIEW', 'COMPLETED'].indexOf(state);
  F.ok(await step('vMgr', task.id, 'assign', { assigneeUserId: P.vArt.id, taskTypeId: await typeOf('vMgr', wr.id, task.id), deadline: workday(7) }), 'assign');
  if (S >= 1) F.ok(await step('vArt', task.id, 'artist_accept', { startDate: workday(0) }), 'accept');
  if (S >= 2 && (await taskRow(task.id)).status === 'ARTIST_ACCEPTED') F.ok(await step('vArt', task.id, 'start'), 'start');
  if (S >= 3) F.ok(await step('vArt', task.id, 'submit', await F.submitBody(task.id, 'vArt')), 'submit');
  if (S >= 4) F.ok(await step('vMgr', task.id, 'manager_approve'), 'approve'); if (S >= 5) F.ok(await step('pmt', task.id, 'pmt_approve'), 'final');
  return { wr: await wrRow(wr.id), task: await taskRow(task.id) };
}
test('SIS-01 Give an existing task to another team, then the full flow on the screens', async ({ as, P }) => {
  const w = await F.accepted(); const t = await F.newTask(w); const m = await as('mgr'); await openTask(m, t.public_id); await btn(m, 'Send to sister vertical').click(); const d = modal(m);
  await d.locator('label.person', { hasText: P.vMgr.name }).first().click(); if (await d.locator('textarea').count()) await d.locator('textarea').first().fill('Video part'); const r = await write(m, d.locator('.modal-foot .btn-primary'), /delegate/);
  expect(await taskRow(t.id)).toMatchObject({ status: 'UNASSIGNED', handling_division_id: P.div.Video, responsible_manager_id: P.vMgr.id }); expect(await active(t.id), 'the first artist is taken off').toBeFalsy(); const { h } = await tracked(r.corr, { who: 'mgr' });
  expect(JSON.stringify(h[0].metadata), 'the history says to whom').toContain(P.vMgr.name); expect.soft((await q('SELECT id FROM notifications WHERE correlation_id = ? AND recipient_user_id = ?', [r.corr, P.vMgr.id])).length).toBe(1);
  expect.soft((await q('SELECT id FROM notifications WHERE correlation_id = ? AND recipient_user_id = ?', [r.corr, P.art.id])).length, 'the artist who lost the task is told').toBeGreaterThan(0);
});
test('SIS-02 Sister manager assigns, artist works, sister manager approves, PMT completes', async ({ P }) => {
  const { wr, task } = await working('COMPLETED'); expect(task.status).toBe('COMPLETED'); expect(wr.status).toBe('COMPLETED');
  const h = await q('SELECT h.to_status, h.actor_user_id a, h.division_id d FROM status_history h WHERE entity_type = "task" AND entity_id = ? ORDER BY id', [task.id]); const who = (s) => Number(h.filter((x) => x.to_status === s).pop().a);
  expect(who('ASSIGNED')).toBe(P.vMgr.id); expect(who('MANAGER_REVIEW')).toBe(P.vArt.id); expect(who('PMT_REVIEW')).toBe(P.vMgr.id); expect(who('COMPLETED')).toBe(P.pmt.id);
  const r = await one('SELECT * FROM review_decisions WHERE task_id = ? AND stage = "manager"', [task.id]); expect(r.reviewer_user_id).toBe(P.vMgr.id);
});
test('SIS-03 Project manager approves the sister team\'s work (one approval is enough)', async ({ as, P }) => {
  const { task } = await working('MANAGER_REVIEW'); const m = await as('mgr'); await openTask(m, task.public_id); await btn(m, 'Check and approve').click(); const r = await write(m, modal(m).locator('.modal-foot .btn').last(), /manager_approve/); expect((await taskRow(task.id)).status).toBe('PMT_REVIEW'); await tracked(r.corr, { who: 'mgr', to: 'PMT_REVIEW' });
  expect.soft((await q('SELECT id FROM notifications WHERE task_id = ? AND recipient_user_id = ? AND correlation_id = ?', [task.id, P.vMgr.id, r.corr])).length, 'the sister manager is told that the other manager approved').toBeGreaterThan(0);
});
test('SIS-04 Project manager cannot assign, hold or accept a change once the task is given', async ({ as, P }) => {
  const { wr, task } = await given(); const m = await as('mgr'); await openTask(m, task.public_id); for (const b of ['Choose person and deadline', 'Put on hold']) await expect(btn(m, b)).toHaveCount(0);
  await refused(wr.id, () => step('mgr', task.id, 'assign', { assigneeUserId: P.art.id, taskTypeId: 1 }), { status: 403 }); await refused(wr.id, () => step('mgr', task.id, 'hold', { reason: 'x' }), { status: 403 });
  await refused(wr.id, () => step('vMgr', task.id, 'assign', { assigneeUserId: P.art.id, taskTypeId: task.task_type_id || 1 })); // artist of the wrong division
});
test('SIS-05 Sister manager cannot touch the other tasks or the project', async ({ as }) => {
  const { wr } = await given(); const own = await F.newTask(await wrRow(wr.id)); const v = await as('vMgr'); await openWr(v, wr.public_id); for (const b of ['Add task', 'Put project on hold', 'Delete project']) await expect.soft(btn(v, b), `sister manager: no "${b}" button`).toHaveCount(0, { timeout: 2000 });
  for (const [c, b] of [['reassign', { assigneeUserId: 1, reason: 'x' }], ['cancel', { reason: 'x' }], ['hold', { reason: 'x' }]]) await refused(wr.id, () => step('vMgr', own.id, c, b), { status: 403 });
  for (const c of ['hold', 'cancel']) await refused(wr.id, async () => api('vMgr', 'POST', `/work-requests/${wr.id}/transitions/${c}`, { rowVersion: (await wrRow(wr.id)).row_version, reason: 'x' }), { status: 403 });
  await refused(wr.id, () => api('vMgr', 'POST', `/work-requests/${wr.id}/tasks`, { title: 'mine', taskTypeId: 1, complexity: 'low', assigneeUserId: 1, deadline: workday(5) }), { status: 403 }); await refused(wr.id, () => api('vMgr', 'DELETE', `/tasks/${own.id}`, { reason: 'x' }), { status: 403 });
});
test('SIS-06 PMT and artists cannot give a task to another team', async ({ P }) => {
  const { wr, task } = await F.taskIn('ASSIGNED'); for (const w of ['pmt', 'art', 'vMgr']) await refused(wr.id, () => delegate(task.id, P.vMgr.id, P.div.Video, w), { status: 403 });
});
test('SIS-07 Wrong targets are refused', async ({ P }) => {
  const { wr, task } = await F.taskIn('ASSIGNED'); await refused(wr.id, () => delegate(task.id, P.mgr.id, P.div.Graphic)); await refused(wr.id, () => delegate(task.id, P.vArt.id, P.div.Video)); await refused(wr.id, () => delegate(task.id, P.vMgr.id, P.div.Shoot)); await refused(wr.id, () => delegate(task.id, 99999999));
  await q('UPDATE users SET status = "inactive" WHERE id = ?', [P.sMgr.id]); try { await refused(wr.id, () => delegate(task.id, P.sMgr.id, P.div.Shoot)); } finally { await q('UPDATE users SET status = "active" WHERE id = ?', [P.sMgr.id]); }
});
test('SIS-08 Give to a manager who is on leave: the screen warns', async ({ as, P }) => {
  const { wr, task } = await F.taskIn('ASSIGNED'); const [{ insertId }] = [await q('INSERT INTO leaves (tenant_id, user_id, from_date, to_date, day_type, days_count, reason, created_by) VALUES (1, ?, ?, ?, \'Full day\', 1, "E2E", ?)', [P.vMgr.id, ist(), workday(1), P.vMgr.id])];
  try { const i = (await api('mgr', 'GET', `/work-requests/${wr.id}/task-managers`)).body.items.find((x) => x.id === P.vMgr.id); expect(i.on_leave, 'the list marks the manager as on leave').toBeTruthy();
    const m = await as('mgr'); await openTask(m, task.public_id); await btn(m, 'Send to sister vertical').click(); await expect(modal(m).locator('label.person', { hasText: P.vMgr.name }).first()).toContainText(/leave/i); } finally { await q('DELETE FROM leaves WHERE id = ?', [insertId]); }
});
test('SIS-09 Give back with an artist already working', async ({ P }) => {
  const { wr, task } = await working('ASSIGNED'); const r = await step('vMgr', task.id, 'give_back', { reason: 'Not our work' }); expect(r.status).toBe(200); expect(await taskRow(task.id)).toMatchObject({ status: 'UNASSIGNED', handling_division_id: P.div.Graphic, responsible_manager_id: P.mgr.id });
  expect(await active(task.id)).toBeFalsy(); expect((await one('SELECT release_reason x FROM task_assignments WHERE task_id = ? ORDER BY id DESC LIMIT 1', [task.id])).x).toContain('Not our work'); await refused(wr.id, () => step('vArt', task.id, 'artist_accept')); await refused(wr.id, () => step('vMgr', task.id, 'give_back', { reason: 'again' }));
  expect.soft((await q('SELECT id FROM notifications WHERE correlation_id = ? AND recipient_user_id = ?', [r.corr, P.vArt.id])).length, 'the sister artist is told').toBeGreaterThan(0);
});
test('SIS-10 Work in progress cannot be given away or given back silently', async ({ P }) => { const { wr, task } = await working('IN_PROGRESS'); await refused(wr.id, () => step('vMgr', task.id, 'give_back', { reason: 'x' })); const b = await F.taskIn('IN_PROGRESS'); await refused(b.wr.id, () => delegate(b.task.id, P.vMgr.id, P.div.Video)); });
test('SIS-11 Give to Video, back, to Shoot, and two sister teams on one project', async ({ P }) => {
  const { wr, task } = await given(); F.ok(await step('vMgr', task.id, 'give_back', { reason: 'full' }), 'back'); F.ok(await delegate(task.id, P.sMgr.id, P.div.Shoot), 'shoot'); const b = await given({ wr });
  expect(await taskRow(task.id)).toMatchObject({ handling_division_id: P.div.Shoot, responsible_manager_id: P.sMgr.id }); expect(await taskRow(b.task.id)).toMatchObject({ handling_division_id: P.div.Video, responsible_manager_id: P.vMgr.id });
  const mg = await q('SELECT manager_user_id u FROM work_request_managers WHERE work_request_id = ? AND released_at IS NULL', [wr.id]); expect(mg.map((x) => Number(x.u)).sort()).toEqual([P.mgr.id, P.sMgr.id, P.vMgr.id].sort());
  await refused(wr.id, () => step('vMgr', task.id, 'assign', { assigneeUserId: P.vArt.id, taskTypeId: 1 }), { status: 403 }); // Video lost this one
});
test('SIS-12 Project manager moves the task directly from Video to Shoot', async ({ P }) => { const { wr, task } = await given(); F.ok(await delegate(task.id, P.sMgr.id, P.div.Shoot), 'to shoot'); expect((await taskRow(task.id)).responsible_manager_id).toBe(P.sMgr.id); const o = await one('SELECT released_at r FROM work_request_managers WHERE work_request_id = ? AND manager_user_id = ?', [wr.id, P.vMgr.id]); expect(o.r, 'the Video manager leaves the project').toBeTruthy();
  expect.soft((await q('SELECT id FROM notifications WHERE task_id = ? AND recipient_user_id = ? ORDER BY id', [task.id, P.vMgr.id])).length, 'the Video manager is told that the task left (2 notices: given, taken)').toBeGreaterThan(1); });
test('SIS-13 Change request on a finished sister task goes to the sister manager', async ({ P }) => {
  const { wr, task } = await working('COMPLETED'); const r = await step('pmt', task.id, 'post_completion_change', { reason: 'New logo', deadline: workday(6), quantity: 1 }); expect(r.status).toBe(200); expect((await wrRow(wr.id)).status).toBe('IN_PROGRESS'); expect.soft((await q('SELECT id FROM notifications WHERE correlation_id = ? AND recipient_user_id = ?', [r.corr, P.vMgr.id])).length, 'the sister manager gets the bell').toBeGreaterThan(0);
  await refused(wr.id, () => step('mgr', task.id, 'accept_change', { assigneeUserId: P.art.id, deadline: workday(9) }), { status: 403 }); F.ok(await step('vMgr', task.id, 'accept_change', { assigneeUserId: P.vArt2.id, deadline: workday(9) }), 'accept'); expect((await active(task.id)).assignee_user_id).toBe(P.vArt2.id); expect((await taskRow(task.id)).current_revision_no).toBe(2);
});
test('SIS-14 Send a new CHANGE to a sister vertical, their manager accepts it', async ({ P }) => { const { wr, task } = await F.taskIn('COMPLETED'); F.ok(await step('pmt', task.id, 'post_completion_change', { reason: 'Make a video of it', deadline: workday(9) }), 'change'); F.ok(await delegate(task.id, P.vMgr.id, P.div.Video, 'mgr', { expectedDeadline: workday(9) }), 'give'); expect(await taskRow(task.id)).toMatchObject({ status: 'CHANGES_REQUESTED', handling_division_id: P.div.Video, current_revision_no: 2 }); F.ok(await step('vMgr', task.id, 'accept_change', { assigneeUserId: P.vArt.id, deadline: workday(9) }), 'accept and give'); expect((await wrRow(wr.id)).status).toBe('IN_PROGRESS'); });
test('SIS-15 Hold, resume and cancel the project while a sister task is open', async ({ P }) => {
  const { wr, task } = await working('IN_PROGRESS'); const go = async (c, b) => api('mgr', 'POST', `/work-requests/${wr.id}/transitions/${c}`, { rowVersion: (await wrRow(wr.id)).row_version, ...b }); F.ok(await go('hold', { reason: 'Client asked to wait' }), 'hold'); expect((await taskRow(task.id)).status).toBe('ON_HOLD'); await refused(wr.id, () => step('vMgr', task.id, 'resume')); await refused(wr.id, () => step('vArt', task.id, 'submit', { comment: 'x', quantity: 1, link: LINK }));
  F.ok(await go('resume'), 'resume'); expect((await taskRow(task.id)).status).toBe('IN_PROGRESS'); const r = await go('cancel', { reason: 'Project dropped' }); F.ok(r, 'cancel'); expect(await taskRow(task.id)).toMatchObject({ status: 'CANCELLED' });
  const told = async (u) => (await q('SELECT id FROM notifications WHERE correlation_id = ? AND recipient_user_id = ?', [r.corr, u])).length; expect.soft(await told(P.vMgr.id), 'sister manager told about the cancel').toBeGreaterThan(0); expect.soft(await told(P.vArt.id), 'sister artist told about the cancel').toBeGreaterThan(0);
});
test('SIS-16 A project with an open sister task is not completed early', async () => { const { wr } = await given(); const t = await F.newTask(await wrRow(wr.id)); for (const [w, c, b] of [['art', 'artist_accept', { startDate: workday(0) }], ['art', 'start'], ['art', 'submit', 'S'], ['mgr', 'manager_approve'], ['pmt', 'pmt_approve']]) { if (c === 'start' && (await taskRow(t.id)).status !== 'ARTIST_ACCEPTED') continue; F.ok(await step(w, t.id, c, b === 'S' ? await F.submitBody(t.id, 'art') : b), c); } expect((await wrRow(wr.id)).status).toBe('IN_PROGRESS'); });
test('SIS-17 PMT sees the sister manager, never the sister artist', async ({ as, P }) => { const { wr, task } = await working('PMT_REVIEW'); const p = await as('pmt'); await openWr(p, wr.public_id); await expect(p.locator('body')).toContainText(P.vMgr.name); await expect(p.locator('body')).not.toContainText(P.vArt.name); for (const u of [`/tasks/${task.id}`, `/work-requests/${wr.id}`, `/work-requests/${wr.id}/activity`]) expect.soft(JSON.stringify((await api('pmt', 'GET', u)).body), u).not.toContain(P.vArt.name); await openTask(p, task.public_id); await expect(p.locator('body')).not.toContainText(P.vArt.name); });
test('SIS-18 The sister team sees the task in its own lists, other teams do not', async ({ as }) => { const { wr, task } = await given(); const v = await as('vMgr'); await v.goto('tasks'); await expect(v.locator('.item-card', { hasText: task.title }).first()).toBeAttached(); const w = await api('wMgr', 'GET', `/tasks/${task.id}`); expect(w.status).toBe(403); expect((await api('wMgr', 'GET', `/work-requests/${wr.id}`)).status).toBe(403); expect((await q('SELECT id FROM security_events WHERE correlation_id = ?', [w.corr])).length).toBeGreaterThan(0); });
test('SIS-19 Admin sees the whole sister path in Updates', async ({ as, P }) => { const { wr } = await working('COMPLETED'); const a = await as('admin'); await openWr(a, wr.public_id); await a.getByRole('tab', { name: /Updates/ }).click(); const u = a.locator('.pj-upd'); for (const x of [P.mgr.name, P.vMgr.name, P.vArt.name, P.pmt.name]) await expect(u).toContainText(x); });
test('SIS-20 A sister manager who has left: the task is not stuck', async ({ P }) => { const { wr, task } = await given(); await q('UPDATE users SET status = "inactive" WHERE id = ?', [P.vMgr.id]); try { const r = await step('mgr', task.id, 'give_back', { reason: 'Manager left' }); expect(r.status, 'the project manager can take it back').toBe(200); expect((await taskRow(task.id)).handling_division_id).toBe(P.div.Graphic); } finally { await q('UPDATE users SET status = "active" WHERE id = ?', [P.vMgr.id]); } void wr; });
module.exports = { given, working, step, delegate };
