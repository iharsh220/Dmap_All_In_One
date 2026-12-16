'use strict';
const { test, expect, q, one, api, mailsOf, btn, modal, write, openWr, openTask, wrRow, taskRow, tracked, refused, workday } = require('./support/fx');
const F = require('./support/flow');
const bell = async (corr, uid) => (await q('SELECT id FROM notifications WHERE correlation_id = ? AND recipient_user_id = ?', [corr, uid])).length;
const pick = async (p, name) => modal(p).locator('label.person', { hasText: name }).first().click();
const assignee = (id) => one('SELECT a.*, u.name FROM task_assignments a JOIN users u ON u.id = a.assignee_user_id WHERE a.task_id = ? AND a.status IN ("PENDING","ACCEPTED")', [id]);
async function addSelf(p, { title, type, qty = 3, dl = workday(8), who, cx = 'High' }) {
  await btn(p, 'Add task').click(); await modal(p).locator('.choice-card', { hasText: 'Self' }).click(); const m = modal(p); await m.getByLabel('Title').fill(title);
  const s = m.getByLabel('Task type'); await s.selectOption(type ? String(type) : { index: 1 }); if (who) await m.getByLabel('Who will do it').selectOption(String(who));
  await m.locator('label, button', { hasText: new RegExp(`^\\s*${cx}`) }).first().click(); await m.getByLabel('Deadline').fill(dl); await m.getByLabel('Quantity').fill(String(qty)); await m.getByLabel('Instructions').fill('Use the brand colours');
  return write(p, btn(m, 'Create task'), /\/tasks$/);
}
test('MGR-01 Accept a request', async ({ as, P }) => {
  const w = await F.newWr(); const m = await as('mgr'); await openWr(m, w.public_id); let r; const ms = await mailsOf(async () => { r = await write(m, btn(m, 'Accept request'), /accept/); });
  const x = await wrRow(w.id); expect(x.status).toBe('MANAGER_ACCEPTED'); expect(x.accepted_at).toBeTruthy(); await tracked(r.corr, { who: 'mgr', to: 'MANAGER_ACCEPTED' }); expect(await bell(r.corr, P.pmt.id)).toBe(1); expect(ms.some((y) => y.to.includes(P.pmt.email.toLowerCase())), 'mail to the PMT').toBe(true);
  await m.reload(); await expect(m.locator('.detail-head')).toContainText(/Accepted/);
});
test('MGR-02 Reject a request', async ({ as, P }) => {
  const w = await F.newWr(); const m = await as('mgr'); await openWr(m, w.public_id); await btn(m, 'Reject').click(); await btn(modal(m), 'Reject').click(); await m.waitForTimeout(300); expect((await wrRow(w.id)).status, 'no reason = not saved').toBe('REQUESTED');
  await modal(m).locator('textarea').fill('Outside our work'); const r = await write(m, btn(modal(m), 'Reject'), /reject/); expect((await wrRow(w.id)).status).toBe('REJECTED'); await tracked(r.corr, { who: 'mgr', to: 'REJECTED', reason: 'Outside our work' }); expect(await bell(r.corr, P.pmt.id)).toBe(1);
});
test('MGR-03 Add a task for my team (Self)', async ({ as, P }) => {
  const w = await F.accepted(); const m = await as('mgr'); await openWr(m, w.public_id); let r; const title = F.uniq('self'); const dl = workday(8);
  const ms = await mailsOf(async () => { r = await addSelf(m, { title, who: P.art.id, dl }); }); const t = await one('SELECT * FROM tasks WHERE title = ?', [title]);
  expect(t).toMatchObject({ status: 'ASSIGNED', quantity: 3, complexity: 'high', deadline: dl, description: 'Use the brand colours', work_request_id: w.id, handling_division_id: P.div.Graphic, current_revision_no: 1 });
  expect((await assignee(t.id)).assignee_user_id).toBe(P.art.id); expect((await wrRow(w.id)).status).toBe('IN_PROGRESS'); await tracked(r.corr, { who: 'mgr', to: 'ASSIGNED' }); expect(await bell(r.corr, P.art.id)).toBe(1); expect(ms.some((y) => y.to.includes(P.art.email.toLowerCase()))).toBe(true);
});
test('MGR-04 Add a task without an artist, assign later', async ({ as, P }) => {
  const w = await F.accepted(); const m = await as('mgr'); await openWr(m, w.public_id); const title = F.uniq('later'); await addSelf(m, { title }); let t = await one('SELECT * FROM tasks WHERE title = ?', [title]); expect(t.status).toBe('UNASSIGNED');
  await openTask(m, t.public_id); await btn(m, 'Assign').click(); await pick(m, P.art2.name); const r = await write(m, btn(modal(m), 'Assign'), /assign/); t = await taskRow(t.id); expect(t.status).toBe('ASSIGNED'); expect((await assignee(t.id)).assignee_user_id).toBe(P.art2.id); expect(await bell(r.corr, P.art2.id)).toBe(1); await tracked(r.corr, { who: 'mgr', to: 'ASSIGNED' });
});
test('MGR-05 Give a task to myself or a teammate', async ({ as, P }) => {
  const w = await F.accepted(); const m = await as('mgr'); await openWr(m, w.public_id); const title = F.uniq('mine'); await addSelf(m, { title, who: P.mgr.id }); const t = await one('SELECT * FROM tasks WHERE title = ?', [title]);
  await openTask(m, t.public_id); await btn(m, 'Accept task').click(); await write(m, btn(modal(m), 'Accept task'), /artist_accept/); if ((await taskRow(t.id)).status === 'ARTIST_ACCEPTED') { await m.waitForTimeout(700); await write(m, btn(m, 'Start work'), /start/); }
  expect((await taskRow(t.id)).status).toBe('IN_PROGRESS'); await m.waitForTimeout(700); await btn(m, 'Submit work').click(); await m.waitForTimeout(400); await modal(m).locator('.sf-grid input').first().fill('2'); await modal(m).getByLabel('Note for the reviewer').fill('Done by me'); await write(m, btn(modal(m), 'Submit for review'), /submit/); expect((await taskRow(t.id)).status).toBe('MANAGER_REVIEW');
});
async function template(m, w) { await btn(m, 'Save as template').click(); const name = F.uniq('tpl'); await modal(m).getByLabel('Template name').fill(name); const r = await write(m, btn(modal(m), 'Save template'), /template/); expect(r.status).toBeLessThan(300); void w; return { name, r }; }
test('MGR-06 Add tasks from a template', async ({ as, P }) => {
  const a = await F.accepted(); await F.newTask(a); await F.newTask(a); const m = await as('mgr'); await openWr(m, a.public_id); const { name } = await template(m, a); const w = await F.accepted(); await openWr(m, w.public_id); await btn(m, 'Add task').click(); await modal(m).locator('.choice-card', { hasText: 'From a template' }).click();
  const card = modal(m).locator('.tpl-card', { hasText: name }); await card.waitFor(); await btn(card, 'Use').click();
  await modal(m).locator('.tpl-row').first().waitFor(); await modal(m).locator('.tpl-row').nth(1).locator('label.tpl-on').click(); await modal(m).locator('.tpl-row').first().getByLabel('Who will do it').first().selectOption(String(P.art2.id)); const r = await write(m, btn(modal(m), 'Add the tasks'), /from-template/);
  const ts = await q('SELECT * FROM tasks WHERE work_request_id = ?', [w.id]); expect(ts.length, 'only the ticked row').toBe(1); expect((await assignee(ts[0].id)).assignee_user_id).toBe(P.art2.id); await tracked(r.corr, { who: 'mgr' });
});
test('MGR-07 Save project tasks as a template', async ({ as, P }) => { const w = await F.accepted(); const t = await F.newTask(w); const m = await as('mgr'); await openWr(m, w.public_id); const { name, r } = await template(m, w);
  const x = await one('SELECT * FROM task_templates WHERE name = ?', [name]); expect(x.division_id).toBe(P.div.Graphic); const i = await q('SELECT * FROM task_template_items WHERE template_id = ?', [x.id]); expect(i.length).toBe(1); expect(i[0]).toMatchObject({ title: t.title, task_type_id: t.task_type_id, quantity: t.quantity, complexity: t.complexity }); await tracked(r.corr, { who: 'mgr' });
  await m.goto('task-templates'); await expect(m.locator('body')).toContainText(name); });
test('MGR-08 Task templates page', async ({ as }) => {
  const m = await as('mgr'); await m.goto('task-templates'); await m.getByRole('button', { name: /new template|make a template/i }).first().click(); const name = F.uniq('page'); const d = modal(m); await d.getByLabel(/name/i).first().fill(name); await d.getByLabel('Title').first().fill('Banner'); await d.getByLabel('Task type').first().selectOption({ index: 1 }); await d.getByLabel('Complexity').first().selectOption('low');
  const r = await write(m, d.locator('.modal-foot .btn-primary'), /task-templates/); expect(r.status).toBeLessThan(300); await m.locator('input[type=search]').first().fill(name); const c = m.locator('.tpl-card', { hasText: name }); await expect(c).toBeVisible();
  await c.getByRole('button', { name: /edit/i }).click(); await modal(m).getByLabel('Title').first().fill('Banner 2'); await write(m, modal(m).locator('.modal-foot .btn-primary'), /task-templates/, 'PUT'); const x = await one('SELECT i.title FROM task_template_items i JOIN task_templates t ON t.id = i.template_id WHERE t.name = ?', [name]); expect(x.title).toBe('Banner 2');
  await m.locator('input[type=search]').first().fill(name); await m.locator('.tpl-card', { hasText: name }).getByRole('button', { name: /delete/i }).click(); await write(m, modal(m).locator('.modal-foot .btn-danger'), /task-templates/, 'DELETE'); await m.reload(); await m.waitForTimeout(800); await expect(m.locator('.tpl-card', { hasText: name })).toHaveCount(0);
});
async function others(p, title, mgrName) { await btn(p, 'Add task').click(); await modal(p).locator('.choice-card', { hasText: 'Others' }).click(); await modal(p).getByLabel('Title').fill(title); await pick(p, mgrName); await modal(p).getByLabel('Deadline').fill(workday(9)); return write(p, btn(modal(p), 'Give the task'), /\/tasks$/); }
test('MGR-09 Give a task to another team (Others)', async ({ as, P }) => {
  const w = await F.accepted(); const m = await as('mgr'); await openWr(m, w.public_id); const title = F.uniq('others'); const r = await others(m, title, P.vMgr.name); let t = await one('SELECT * FROM tasks WHERE title = ?', [title]); expect(t).toMatchObject({ status: 'UNASSIGNED', handling_division_id: P.div.Video, responsible_manager_id: P.vMgr.id }); expect(await bell(r.corr, P.vMgr.id)).toBe(1); await tracked(r.corr, { who: 'mgr' });
  await expect(m.locator('.item-card', { hasText: title })).toContainText(P.vMgr.name); const v = await as('vMgr'); await openTask(v, t.public_id); await btn(v, 'Assign').click(); await modal(v).getByLabel('Task type').selectOption({ index: 1 }); if (await modal(v).getByLabel('Complexity').count()) await modal(v).getByLabel('Complexity').selectOption('low'); await pick(v, P.vArt.name);
  const a = await write(v, btn(modal(v), 'Assign'), /assign/); t = await taskRow(t.id); expect(t.status).toBe('ASSIGNED'); expect(t.task_type_id).toBeGreaterThan(0); expect((await assignee(t.id)).assignee_user_id).toBe(P.vArt.id); await tracked(a.corr, { who: 'vMgr', to: 'ASSIGNED' });
});
test('MGR-10 Other team gives the task back', async ({ as, P }) => {
  const w = await F.accepted(); const t = F.ok(await api('mgr', 'POST', `/work-requests/${w.id}/tasks`, { title: F.uniq('back'), delegateManagerId: P.vMgr.id, delegateDivisionId: P.div.Video }), 'others'); const v = await as('vMgr'); await openTask(v, t.id); await btn(v, 'Give back to project team').click(); await modal(v).locator('textarea').fill('Our team is full this week');
  const r = await write(v, btn(modal(v), 'Give back'), /give_back/); expect(await taskRow(t.id)).toMatchObject({ handling_division_id: P.div.Graphic, responsible_manager_id: P.mgr.id, status: 'UNASSIGNED' }); await tracked(r.corr, { who: 'vMgr', reason: 'Our team is full this week' }); expect(await bell(r.corr, P.mgr.id)).toBe(1);
});
test('MGR-11 Reassign a task to another artist', async ({ as, P }) => {
  const { task } = await F.taskIn('IN_PROGRESS'); const m = await as('mgr'); await openTask(m, task.public_id); await btn(m, 'Change person').click(); await pick(m, P.art2.name); await btn(modal(m), 'Change person').click(); await m.waitForTimeout(300); expect((await assignee(task.id)).assignee_user_id, 'a reason is needed').toBe(P.art.id);
  await modal(m).locator('textarea').fill('On another project'); const r = await write(m, btn(modal(m), 'Change person'), /reassign/); expect((await assignee(task.id)).assignee_user_id).toBe(P.art2.id); const old = await one('SELECT * FROM task_assignments WHERE task_id = ? AND assignee_user_id = ?', [task.id, P.art.id]); expect(old.status).toBe('RELEASED'); expect(old.release_reason).toBe('On another project'); expect(old.released_by).toBe(P.mgr.id);
  await tracked(r.corr, { who: 'mgr', reason: 'On another project' }); expect(await bell(r.corr, P.art2.id)).toBe(1); const a = await as('art'); await openTask(a, task.public_id); await expect(a.locator('.former-box')).toContainText(P.art2.name); await expect(btn(a, 'Submit work')).toHaveCount(0);
});
test('MGR-12 Linked work (wait for another task)', async ({ as, P }) => {
  const w = await F.accepted(); const A = await F.newTask(w); const B = await F.newTask(w, { to: 'art2' }); const m = await as('mgr'); await openTask(m, B.public_id); const l = m.locator('#links'); if (!(await l.getByRole('button', { name: 'Change' }).isVisible())) await l.locator('.card-head').click(); await l.getByRole('button', { name: 'Change' }).click(); await modal(m).locator('label.wf-row', { hasText: A.task_no }).click(); const r = await write(m, btn(modal(m), 'Save'), /links/); await tracked(r.corr, { who: 'mgr' });
  await F.taskDo(B.id, 'art2', 'artist_accept', { startDate: workday(0) }); const b = await as('art2'); await openTask(b, B.public_id); await expect(b.locator('.wf-wait')).toContainText(A.task_no); const now = await taskRow(B.id); if (now.status === 'ARTIST_ACCEPTED') await refused(w.id, () => api('art2', 'POST', `/tasks/${B.id}/transitions/start`, { rowVersion: now.row_version }), { log: false });
  await F.taskDo(A.id, 'art', 'artist_accept', { startDate: workday(0) }); if ((await taskRow(A.id)).status === 'ARTIST_ACCEPTED') await F.taskDo(A.id, 'art', 'start'); await F.taskDo(A.id, 'art', 'submit', await F.submitBody(A.id, 'art')); await F.taskDo(A.id, 'mgr', 'manager_approve'); await b.reload(); await b.locator('.detail-head h1').waitFor(); await expect(b.locator('.wf-wait')).toHaveCount(0);
  expect((await q('SELECT id FROM notifications WHERE recipient_user_id = ? AND task_id = ? AND event_code = "TASK.UNBLOCKED"', [P.art2.id, B.id])).length, 'a notice that the linked work is done').toBeGreaterThan(0);
});
test('MGR-13 Put on hold, resume, cancel', async ({ as }) => {
  const { task, wr } = await F.taskIn('IN_PROGRESS'); const m = await as('mgr'); const go = async (b, re, reason) => { await openTask(m, task.public_id); await btn(m, b).click(); if (reason) { await modal(m).locator('textarea').fill(reason); return write(m, modal(m).locator('.modal-foot .btn').last(), re); } return null; };
  let r = await go('Put on hold', /hold/, 'Waiting for text'); expect(await taskRow(task.id)).toMatchObject({ status: 'ON_HOLD', status_before_hold: 'IN_PROGRESS' }); await tracked(r.corr, { who: 'mgr', to: 'ON_HOLD', reason: 'Waiting for text' });
  await openTask(m, task.public_id); r = await write(m, btn(m, 'Resume'), /resume/); expect((await taskRow(task.id)).status).toBe('IN_PROGRESS'); await tracked(r.corr, { who: 'mgr', to: 'IN_PROGRESS' }); await go('Put on hold', /hold/, 'Again'); r = await go('Cancel task', /cancel/, 'Not needed'); const t = await taskRow(task.id); expect(t).toMatchObject({ status: 'CANCELLED', cancel_reason: 'Not needed' }); await tracked(r.corr, { who: 'mgr', to: 'CANCELLED', reason: 'Not needed' });
  for (const [who, c] of [['mgr', 'resume'], ['art', 'start'], ['art', 'submit']]) await refused(wr.id, async () => api(who, 'POST', `/tasks/${task.id}/transitions/${c}`, { rowVersion: (await taskRow(task.id)).row_version, comment: 'x', quantity: 1 }));
});
test('MGR-14 Reopen a completed project and add a task', async ({ as, P }) => {
  const { wr } = await F.taskIn('COMPLETED'); const m = await as('mgr'); await openWr(m, wr.public_id); await btn(m, 'Add task').click(); await expect(modal(m)).toContainText(/reopens it/); await btn(modal(m), 'Cancel').click(); let r; const ms = await mailsOf(async () => { r = await addSelf(m, { title: F.uniq('extra'), who: P.art.id }); }); const x = await wrRow(wr.id); expect(x.status).toBe('IN_PROGRESS'); expect(x.completed_at).toBeNull(); await tracked(r.corr, { who: 'mgr' }); expect(ms.some((y) => y.to.includes(P.pmt.email.toLowerCase())), 'mail to the PMT').toBe(true);
});
test('MGR-15 Delete a project', async ({ as, P }) => {
  const { wr, task } = await F.taskIn('ASSIGNED'); const m = await as('mgr'); await openWr(m, wr.public_id); await btn(m, 'Delete project').click(); await btn(modal(m), 'Delete project').click(); await expect(modal(m)).toContainText('Please write a reason'); await modal(m).locator('textarea').fill('Raised twice'); const r = await write(m, btn(modal(m), 'Delete project'), /work-requests/, 'DELETE'); const x = await wrRow(wr.id); expect(x.deleted_at).toBeTruthy(); expect(x.deleted_by).toBe(P.mgr.id); expect((await taskRow(task.id)).deleted_at).toBeTruthy(); const { row } = await tracked(r.corr, { who: 'mgr' }); expect(row.reason).toContain('Raised twice');
  for (const [w, p] of [['pmt', '/work-requests'], ['mgr', '/work-requests'], ['art', '/tasks']]) expect(JSON.stringify((await api(w, 'GET', `${p}?limit=100`)).body), `gone from the list of ${w}`).not.toContain(wr.title); expect((await api('mgr', 'GET', `/work-requests/${wr.id}`)).status).toBe(404);
});
