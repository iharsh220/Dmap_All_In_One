'use strict';
const { test, expect, q, one, api, mailsOf, btn, modal, toast, write, openWr, openTask, wrRow, tracked, refused, workday, ist } = require('./support/fx');
const F = require('./support/flow');
const fs = require('fs'); const path = require('path'); const os = require('os');
const PDF = path.join(os.tmpdir(), 'e2e-brief.pdf'); fs.writeFileSync(PDF, '%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');

async function fill(p, P, { title, brand = 'Azithral', prio = 'low', div = 'Graphic' } = {}) {
  const t = await F.typeFor(P.div[div]); await p.goto('work-requests/new'); await p.locator('#worktype').waitFor();
  if (title) await p.getByLabel('Give your project a name').fill(title);
  await p.getByLabel(/Tell us about your project/).fill(F.DESC); await p.locator('#brand').fill(brand);
  await p.locator('#worktype').selectOption(String(t.id)); if (t.project_type_id) await p.locator('#projtype').selectOption(String(t.project_type_id));
  if (await p.locator('#team').isVisible()) await p.locator('#team').selectOption(String(P.div[div]));
  for (const g of await p.locator('.check-grid').all()) await g.locator('label').first().click();
  await p.locator(`input[name=prio][value=${prio}]`).locator('..').click(); await useDay(p); return t;
}
// item 144: "When do you want to go live?": a day in the next month
async function useDay(p) { await p.locator('#usedate').click(); await p.getByRole('button', { name: 'Next month' }).click(); await p.locator('.day-pop:not(.hidden) [data-day$="-28"]').click(); }
const send = async (p) => { await p.locator('.form-foot button[type=submit]').click(); return write(p, btn(modal(p), 'Send request'), /\/work-requests$/); };

test('PMT-01 Raise a new request', async ({ as, P }) => {
  const p = await as('pmt'); const title = F.uniq('raise'); let r; const t = await fill(p, P, { title }); const uses = await p.locator('#usedate').getAttribute('data-value');
  await p.locator('input[type=file]').first().setInputFiles(PDF);
  const ms = await mailsOf(async () => { r = await send(p); await expect(p.locator('.done-screen')).toContainText('Your request is sent'); });
  const w = await wrRow(r.body.id);
  expect(w).toMatchObject({ title, description: F.DESC, brand: 'Azithral', priority: 'low', status: 'REQUESTED', requester_user_id: P.pmt.id, request_type_id: t.id, execution_date: uses, handling_division_id: P.div.Graphic });
  expect(w.request_no).toMatch(/^WR-\d{4}-\d{6}$/); await tracked(r.corr, { who: 'pmt', to: 'REQUESTED' });
  expect((await q('SELECT * FROM attachments WHERE work_request_id = ? AND purpose = "request_brief"', [w.id])).length, 'brief file saved').toBe(1);
  expect((await q('SELECT * FROM notifications WHERE work_request_id = ? AND recipient_user_id = ?', [w.id, P.mgr.id])).length, 'bell for the manager').toBe(1);
  expect(ms.some((m) => m.to.includes(P.mgr.email.toLowerCase())), 'mail to the manager').toBe(true);
});
test('PMT-02 Save as draft and send later', async ({ as, P }) => {
  // item 107 (the user, 2026-12-17): "Draft is not required as of now": the button is gone
  const p = await as('pmt'); await fill(p, P, { title: F.uniq('draft') }); await expect(p.getByRole('button', { name: /draft/i }), 'no "Save as draft" button (D-044)').toHaveCount(0);
});
test('PMT-03 Required fields are checked', async ({ as, P }) => {
  const p = await as('pmt'); const n = async () => (await one('SELECT COUNT(*) n FROM work_requests')).n; const a = await n(); await fill(p, P, {});
  await expect(p.locator('.form-foot')).toContainText('Still needed: project name'); await expect(p.locator('.form-foot button[type=submit]')).toBeDisabled(); expect(await n()).toBe(a);
  const r = await api('pmt', 'POST', '/work-requests', { title: '', brand: '' }); expect(r.status).toBe(400); expect(await n(), 'server refuses it too').toBe(a);
});
test('PMT-04 Day of use and tentative date rules', async ({ as, P }) => {
  const p = await as('pmt'); await fill(p, P, { title: F.uniq('dates'), prio: 'low' }); await expect(p.locator('.req-form')).toContainText('This timeline is tentative'); await p.locator('input[name=sendwhen][value=later]').locator('..').click(); await p.locator('#sendon').click();
  for (const [d, why] of [[ist(-1), 'past'], [ist(1), 'too close']]) { const r = await api('pmt', 'POST', '/work-requests', { title: F.uniq('x'), description: F.DESC, brand: 'Azithral', requestTypeId: (await F.typeFor(P.div.Graphic)).id,
    projectTypeId: (await F.typeFor(P.div.Graphic)).project_type_id, priority: 'low', dueDate: d, executionDate: ist(40), requesterDivisionId: P.pmt.division_id, handlingDivisionId: P.div.Graphic, brief: { output_devices: ['Print'], target_audience: ['Doctors'] } }); expect(r.status, `${why} date refused by the server`).toBe(400); }
  let s = 15; while (new Date(`${ist(s)}T00:00:00Z`).getUTCDay() !== 0) s++;
  const day = p.locator(`.day-pop:not(.hidden) [data-day="${ist(s)}"]`); if (!(await day.count())) await p.getByRole('button', { name: 'Next month' }).click(); await expect(day, 'a Sunday cannot be the send day').toHaveAttribute('aria-disabled', 'true');
  const t = await F.typeFor(P.div.Graphic); const r = await api('pmt', 'POST', '/work-requests', { title: F.uniq('sunday'), description: F.DESC, brand: 'Azithral', requestTypeId: t.id, projectTypeId: t.project_type_id, priority: 'low', dueDate: ist(s), executionDate: ist(40), requesterDivisionId: P.pmt.division_id, handlingDivisionId: P.div.Graphic, brief: { output_devices: ['Print'], target_audience: ['Doctors'] } });
  expect(r.status, 'a Sunday as needed-by date is refused by the server').toBe(400);
});
test('PMT-05 Edit a request before the manager accepts', async ({ as }) => {
  const w = await F.newWr(); const p = await as('pmt'); await openWr(p, w.public_id); await p.getByRole('link', { name: 'Edit', exact: true }).click(); const d = `${F.DESC} Please also add one QR code.`;
  await p.getByLabel(/Tell us about your project/).fill(d); await p.locator('input[name=prio][value=medium]').locator('..').click(); await p.locator('.form-foot button[type=submit]').click();
  const r = await write(p, btn(modal(p), 'Save'), /work-requests\/\d+$/, 'PUT'); expect(r.status).toBe(200); const x = await wrRow(w.id); expect(x).toMatchObject({ description: d, priority: 'medium' }); expect(x.row_version).toBeGreaterThan(w.row_version);
  const { row } = await tracked(r.corr, { who: 'pmt' }); expect(JSON.stringify([row.changed_fields, row.before_data, row.after_data])).toContain('description');
  await p.waitForURL(/work-requests\/[0-9a-f-]{36}$/); await p.getByRole('tab', { name: /Updates/ }).click(); await expect(p.locator('.pj-upd'), 'the edit is listed in Updates').toContainText(/edit|updated|changed/i);
  await F.wrDo(w.id, 'mgr', 'accept'); await p.reload(); await p.locator('.detail-head h1').waitFor(); await expect(p.getByRole('link', { name: 'Edit', exact: true })).toHaveCount(0);
  const now = await wrRow(w.id); await refused(w.id, () => api('pmt', 'PUT', `/work-requests/${w.id}`, { title: 'late edit', rowVersion: now.row_version }));
});
test('PMT-06 Request sent back (Deferred) and sent again', async ({ as, P }) => {
  const w = await F.newWr(); const m = await as('mgr'); await openWr(m, w.public_id); await btn(m, 'Send back for details').click(); await modal(m).locator('textarea').first().fill('Please add the pack size.'); let r;
  const ms = await mailsOf(async () => { r = await write(m, btn(modal(m), 'Send back'), /transitions\/defer/); }); expect((await wrRow(w.id)).status).toBe('DEFERRED'); await tracked(r.corr, { who: 'mgr', to: 'DEFERRED', reason: 'Please add the pack size.' });
  expect(ms.some((x) => x.to.includes(P.pmt.email.toLowerCase())), 'mail to the PMT').toBe(true);
  const p = await as('pmt'); await openWr(p, w.public_id); await expect(p.locator('.warn-box').first()).toContainText('Please add the pack size.'); await p.getByRole('link', { name: 'Change and send again' }).click();
  await p.getByLabel(/Tell us about your project/).fill(`${F.DESC} Pack size is ten tablets.`); await p.locator('.form-foot button[type=submit]').click(); r = await write(p, btn(modal(p), 'Save'), /resubmit/);
  expect(await wrRow(w.id)).toMatchObject({ status: 'REQUESTED', description: `${F.DESC} Pack size is ten tablets.` }); await tracked(r.corr, { who: 'pmt', to: 'REQUESTED' });
  expect((await q('SELECT id FROM notifications WHERE correlation_id = ? AND recipient_user_id = ?', [r.corr, P.mgr.id])).length, 'the manager is told').toBeGreaterThan(0);
});
test('PMT-07 Cancel a request', async ({ as, P }) => {
  const w = await F.newWr(); const p = await as('pmt'); await openWr(p, w.public_id); await btn(p, 'Cancel request').click(); await btn(modal(p), 'Cancel request').click(); await expect(modal(p), 'reason is needed').toBeVisible(); expect((await wrRow(w.id)).status).toBe('REQUESTED');
  await modal(p).locator('textarea').fill('Not needed any more'); const r = await write(p, btn(modal(p), 'Cancel request'), /transitions\/cancel/);
  expect(await wrRow(w.id)).toMatchObject({ status: 'CANCELLED', cancel_reason: 'Not needed any more' }); await tracked(r.corr, { who: 'pmt', to: 'CANCELLED', reason: 'Not needed any more' });
  expect((await q('SELECT id FROM notifications WHERE correlation_id = ? AND recipient_user_id = ?', [r.corr, P.mgr.id])).length, 'the manager is told').toBeGreaterThan(0);
  const x = await wrRow(w.id); await refused(w.id, () => api('mgr', 'POST', `/work-requests/${w.id}/transitions/accept`, { rowVersion: x.row_version }));
});
test('PMT-08 Follow the project ("Where is my project")', async ({ as }) => {
  const { wr } = await F.taskIn('IN_PROGRESS'); const p = await as('pmt'); await openWr(p, wr.public_id); const t = p.locator('#tracker'); for (const s of ['Request', 'Accepted', 'In work', 'Review', 'Delivered']) await expect(t).toContainText(s);
  await expect(t.locator('[aria-current=step]')).toContainText('In work');
});
test('PMT-09 PMT never sees artist names', async ({ as, P }) => {
  const { wr, task } = await F.taskIn('PMT_REVIEW'); const p = await as('pmt'); const seen = []; p.on('response', async (r) => { if (r.url().includes('/api/') && !/\/me|users/.test(r.url())) { const x = await r.text().catch(() => ''); if (x.includes(P.art.name) || x.includes(P.art.email)) seen.push(r.url()); } });
  await openWr(p, wr.public_id); for (const x of ['Changes', 'Output', 'Updates', 'Tasks']) { await p.getByRole('tab', { name: new RegExp(x) }).click(); await p.waitForTimeout(400); await expect(p.locator('body')).not.toContainText(P.art.name); }
  await openTask(p, task.public_id); await p.waitForTimeout(800); await expect(p.locator('body')).not.toContainText(P.art.name); expect(seen, 'the artist name is in no server answer').toEqual([]); await openWr(p, wr.public_id); await expect(p.locator('body')).toContainText(P.mgr.name);
});
test('PMT-10 Teammate\'s project is view only', async ({ as }) => {
  const { wr, task } = await F.taskIn('PMT_REVIEW'); const p = await as('pmtMate'); await openWr(p, wr.public_id); await expect(p.locator('.view-only')).toBeVisible(); for (const b of ['Cancel request', 'Approve']) await expect(btn(p, b)).toHaveCount(0);
  await refused(wr.id, () => api('pmtMate', 'POST', `/tasks/${task.id}/transitions/pmt_approve`, { rowVersion: task.row_version })); await refused(wr.id, () => api('pmtMate', 'POST', `/work-requests/${wr.id}/transitions/cancel`, { rowVersion: wr.row_version, reason: 'x' }));
});
test('PMT-11 Repeat a project', async ({ as }) => {
  const { wr } = await F.taskIn('COMPLETED'); const p = await as('pmt'); await api('pmt', 'POST', `/work-requests/${wr.id}/feedback`, { ratingQuality: 5, ratingTimeliness: 5, ratingCommunication: 5, recommendation: 9 });
  await openWr(p, wr.public_id); await p.getByRole('link', { name: 'Repeat' }).click(); await p.locator('#worktype').waitFor(); await expect(p.locator('#brand')).toHaveValue(wr.brand); await expect(p.getByLabel(/Tell us about your project/)).toHaveValue(wr.description);
  await p.locator('input[name=prio][value=low]').locator('..').click(); await useDay(p); const r = await send(p); expect(r.status).toBe(201); const x = await wrRow(r.body.id); expect(x.request_no).not.toBe(wr.request_no); expect(x).toMatchObject({ status: 'REQUESTED', brand: wr.brand, request_type_id: wr.request_type_id });
});
test('PMT-12 My feedback list', async ({ as }) => { const { wr } = await F.taskIn('COMPLETED'); await api('pmt', 'POST', `/work-requests/${wr.id}/feedback`, { ratingQuality: 4, ratingTimeliness: 3, ratingCommunication: 5, recommendation: 8, comments: 'Nice' });
  const p = await as('pmt'); await p.goto('feedback'); await expect(p.locator('.fbv', { hasText: wr.request_no })).toContainText('8/10'); await p.locator('.fbv', { hasText: wr.request_no }).getByRole('link').click(); await expect(p.locator('.detail-head h1')).toHaveText(wr.title); });
void workday;
