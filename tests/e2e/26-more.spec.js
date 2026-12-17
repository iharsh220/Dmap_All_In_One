'use strict';
// G. The buttons and write routes that were still untouched after 00 to 25 (see support/coverage.js)
const { test, expect, q, one, api, btn, modal, write, openTask, taskRow, workday, ist } = require('./support/fx');
const F = require('./support/flow'); const fs = require('fs'); const { PNG } = require('./support/png');
const log = async (r, n) => expect.soft((await q('SELECT id FROM audit_logs WHERE correlation_id = ?', [r.corr])).length + (await q('SELECT id FROM auth_events WHERE correlation_id = ?', [r.corr])).length, `${n}: in the log`).toBeGreaterThan(0);
const good = async (r, n) => { expect.soft(r.status, `${n}: ${JSON.stringify(r.body).slice(0, 220)}`).toBeLessThan(300); if (r.status < 300) await log(r, n); return r.body; };
const note = (s) => test.info().annotations.push({ type: 'answer', description: s });
const file = (field, name, text, type, extra = {}) => { const f = new FormData(); f.append(field, new Blob([text], { type }), name); for (const [k, v] of Object.entries(extra)) f.append(k, String(v)); return f; };
const newUser = async (P, role = 'ARTIST') => { const email = `e2e.m${Date.now()}@alembic.co.in`; const r = await good(await api('admin', 'POST', '/admin/users', { name: 'E2E More', email, divisionIds: [P.div.Graphic], divisionId: P.div.Graphic, grants: [{ role, scopeType: 'division', scopeId: P.div.Graphic }] }), 'new user'); void r; return one('SELECT * FROM users WHERE email = ?', [email]); };

test('BTN-20 Raw file on the screens: yes please, send', async ({ as }) => {
  const { task } = await F.taskIn('MANAGER_REVIEW'); const m = await as('mgr'); await openTask(m, task.public_id); await btn(m, 'Check and approve').click(); await modal(m).getByText('We can give the raw file').first().click(); await write(m, modal(m).locator('.modal-foot .btn').last(), /manager_approve/);
  const p = await as('pmt'); await openTask(p, task.public_id); const a = await write(p, p.getByRole('button', { name: /Yes, send it/ }), /raw-file\/answer/); expect(a.status).toBe(200); await log(a, 'PMT answer');
  await openTask(m, task.public_id); await m.locator('#raw-link').fill('https://example.com/raw.psd'); const s = await write(m, m.getByRole('button', { name: /Send raw file/ }), /raw-file\/share/); expect(s.status, JSON.stringify(s.body)).toBe(200); await log(s, 'raw file sent');
  expect((await one('SELECT status s, link l FROM raw_file_requests WHERE task_id = ?', [task.id]))).toEqual({ s: 'SHARED', l: 'https://example.com/raw.psd' });
  await openTask(p, task.public_id); await expect(p.locator('body')).toContainText('Raw file sent');
});
test('BTN-21 Quality questions on the screen, the PMT never sees them', async ({ as }) => {
  const { task } = await F.taskIn('COMPLETED'); const a = await as('art'); await openTask(a, task.public_id); const c = a.locator('#qc'); await c.waitFor();
  for (const g of await c.locator('.qc-stars').all()) await g.locator('button').nth(3).click();
  const r = await write(a, c.getByRole('button', { name: /Send answers/ }), /\/qc$/); expect(r.status).toBe(200); await log(r, 'qc');
  expect((await one("SELECT status s FROM qc_feedback WHERE task_id = ? AND respondent_role = 'cu'", [task.id])).s).toBe('ANSWERED');
  expect((await api('pmt', 'GET', `/tasks/${task.id}/qc`)).status).toBe(404); const p = await as('pmt'); await openTask(p, task.public_id); await expect(p.locator('#qc')).toHaveCount(0);
});
test('BTN-22 Complexity on the screen: old and new value are in the log', async ({ as }) => {
  const { task } = await F.taskIn('IN_PROGRESS'); const m = await as('mgr'); await openTask(m, task.public_id); const ch = m.locator('button', { hasText: /^Change level$/ }).first(); if (!(await ch.isVisible())) await m.getByText('Open all').first().click(); await ch.click();
  await modal(m).locator('label, button', { hasText: /^\s*Ultra/ }).first().click(); const r = await write(m, btn(modal(m), 'Save'), /complexity/); expect(r.status).toBe(200); expect((await taskRow(task.id)).complexity).toBe('ultra');
  const l = JSON.stringify(await q('SELECT * FROM audit_logs WHERE correlation_id = ?', [r.corr])); expect(l).toContain('medium'); expect(l).toContain('ultra');
});
test('BTN-23 Comment on a change; undo a done pin; remove a pin', async () => {
  const { task, wr } = await F.taskIn('PMT_REVIEW'); await F.taskDo(task.id, 'pmt', 'pmt_request_changes', { reason: 'Bigger', deadline: workday(6) }); const c = await one('SELECT id FROM change_requests WHERE task_id = ?', [task.id]); await good(await api('mgr', 'POST', `/changes/${c.id}/comments`, { body: 'About this change' }), 'comment on a change');
  const f = new FormData(); f.append('file', new Blob([fs.readFileSync(PNG)], { type: 'image/png' }), 'x.png'); const u = F.ok(await api('mgr', 'POST', `/tasks/${task.id}/attachments`, f), 'file');
  const pin = F.ok(await api('mgr', 'POST', `/attachments/${u.publicId}/annotations`, { x: 20, y: 20, body: 'pin', comment: 'pin', text: 'pin' }), 'pin'); const id = pin.publicId || pin.public_id || pin.id;
  await good(await api('mgr', 'POST', `/annotations/${id}/resolve`), 'done'); await good(await api('mgr', 'POST', `/annotations/${id}/reopen`), 'open again'); expect((await api('art2', 'DELETE', `/annotations/${id}`)).status, 'not my pin').toBeGreaterThanOrEqual(400); await good(await api('mgr', 'DELETE', `/annotations/${id}`), 'remove pin'); void wr;
});
test('BTN-24 Admin: unlock, reset password, remove from a division, delete a user', async ({ P }) => {
  const u = await newUser(P); await good(await api('admin', 'POST', `/admin/users/${u.id}/divisions`, { divisionId: P.div.Video }), 'add division'); await good(await api('admin', 'DELETE', `/admin/users/${u.id}/divisions/${P.div.Video}`, { reason: 'E2E' }), 'remove division');
  await q('UPDATE users SET status = "active", failed_login_count = 9, locked_until = UTC_TIMESTAMP() + INTERVAL 1 HOUR WHERE id = ?', [u.id]); await good(await api('admin', 'POST', `/admin/users/${u.id}/unlock`, { reason: 'E2E' }), 'unlock');
  const r = await api('admin', 'POST', `/admin/users/${u.id}/reset-password`, { reason: 'E2E' }); await good({ ...r, body: {} }, 'reset password'); const l = JSON.stringify(await q('SELECT * FROM audit_logs WHERE correlation_id = ?', [r.corr])); if (r.body && r.body.temporaryPassword) expect(l.includes(r.body.temporaryPassword), 'the password is not in the log').toBe(false);
  expect((await api('mgr', 'DELETE', `/admin/users/${u.id}`, { reason: 'x' })).status, 'a manager deletes a user').toBe(403); await good(await api('admin', 'DELETE', `/admin/users/${u.id}`, { reason: 'E2E' }), 'delete user'); expect((await one('SELECT deleted_at d FROM users WHERE id = ?', [u.id])).d).toBeTruthy();
});
test('BTN-25 Admin: an artist with open work is deleted or deactivated', async ({ P }) => {
  const u = await newUser(P); await q('UPDATE users SET status = "active" WHERE id = ?', [u.id]); const { task } = await F.taskIn('ASSIGNED'); F.ok(await F.act('task', task.id, 'mgr', 'reassign', { assigneeUserId: u.id, reason: 'E2E' }), 'reassign');
  const r = await api('admin', 'POST', `/admin/users/${u.id}/deactivate`, { reason: 'Left the company' }); note(`deactivate with open work: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  const o = await one("SELECT COUNT(*) n FROM task_assignments WHERE task_id = ? AND assignee_user_id = ? AND status IN ('PENDING','ACCEPTED')", [task.id, u.id]); const told = await q('SELECT id FROM notifications WHERE correlation_id = ? AND recipient_user_id = ?', [r.corr, P.mgr.id]);
  expect(r.status >= 400 || Number(o.n) === 0 || told.length > 0, 'refused, or the task is freed, or the manager is told that the task has nobody').toBe(true);
});
test('BTN-26 Master data API: add, change, switch off and on, request type to divisions', async ({ P }) => {
  const name = F.uniq('type'); const c = await good(await api('admin', 'POST', '/admin/master/change-types', { name }), 'add'); await good(await api('admin', 'PATCH', `/admin/master/change-types/${c.id}`, { name: `${name} 2` }), 'change'); await good(await api('admin', 'POST', `/admin/master/change-types/${c.id}/deactivate`, { reason: 'E2E' }), 'off'); await good(await api('admin', 'POST', `/admin/master/change-types/${c.id}/activate`, { reason: 'E2E' }), 'on'); await api('admin', 'POST', `/admin/master/change-types/${c.id}/deactivate`, { reason: 'E2E' });
  const rt = await one("SELECT d.request_type_id id, GROUP_CONCAT(d.division_id) ds FROM request_type_divisions d JOIN request_types t ON t.id = d.request_type_id AND t.status = 'active' GROUP BY 1 LIMIT 1"); const ids = rt.ds.split(',').map(Number); const extra = ids.includes(P.div.Shoot) ? ids.filter((x) => x !== P.div.Shoot) : [...ids, P.div.Shoot]; if (extra.length) await good(await api('admin', 'PUT', `/admin/master/request-types/${rt.id}/divisions`, { divisionIds: extra, reason: 'E2E' }), 'divisions'); await api('admin', 'PUT', `/admin/master/request-types/${rt.id}/divisions`, { divisionIds: ids, reason: 'E2E back' });
  expect((await api('mgr', 'POST', '/admin/master/change-types', { name: 'no' })).status).toBe(403);
});
test('BTN-27 Dashboard master data: add, change, delete is refused with a reason', async () => {
  const name = F.uniq('dash type'); const c = await good(await api('admin', 'POST', '/datatable/admin/master/change_type', { name, state: 'active' }), 'add'); const x = await one('SELECT * FROM change_types WHERE name = ?', [name]); expect(x, JSON.stringify(c)).toBeTruthy(); await good(await api('admin', 'PUT', `/datatable/admin/master/change_type/${x.id}`, { name: `${name} 2`, state: 'inactive' }), 'change'); expect((await one('SELECT name n, status s FROM change_types WHERE id = ?', [x.id]))).toEqual({ n: `${name} 2`, s: 'inactive' });
  const d = await api('admin', 'DELETE', `/datatable/admin/master/change_type/${x.id}`); expect(d.status).toBe(422); note(d.body.error.message); expect((await api('admin', 'POST', '/datatable/admin/master/requests/alerts/seen', {})).status).toBe(200);
});
test('BTN-28 Handover by draft: make, cancel, complete', async ({ P }) => {
  const b = { fromUserId: P.vMgr.id, toUserId: P.vMgr2 ? P.vMgr2.id : P.vArt.id, scopeType: 'division', scopeId: P.div.Video, reason: 'E2E draft', revokeSourceAccess: false }; const a = await good(await api('admin', 'POST', '/admin/handovers', b), 'draft'); await good(await api('admin', 'POST', `/admin/handovers/${a.id}/cancel`, { reason: 'E2E' }), 'cancel draft');
  expect((await api('admin', 'POST', `/admin/handovers/${a.id}/complete`)).status, 'a cancelled handover cannot run').toBeGreaterThanOrEqual(400); expect((await api('mgr', 'POST', '/admin/handovers', b)).status).toBe(403);
});
test('BTN-29 Mail queue: try a failed mail again', async () => {
  await F.newWr(); const x = await one('SELECT * FROM outbox_jobs ORDER BY id DESC LIMIT 1').catch(() => null); const l = await api('admin', 'GET', '/admin/jobs/outbox?limit=5'); const id = x ? x.id : l.body.items[0].id; if (x) await q("UPDATE outbox_jobs SET status = 'DEAD' WHERE id = ?", [id]); await good(await api('admin', 'POST', `/admin/jobs/outbox/${id}/retry`, { reason: 'E2E' }), 'retry');
});
test('BTN-30 Leave API and leave upload button', async ({ P }) => {
  const c = await good(await api('art3', 'POST', '/leaves', { fromDate: workday(60), toDate: workday(60), dayType: 'Full day', leaveType: 'Planned', leaveReason: 'Personal', remark: 'E2E' }), 'add'); const x = await one('SELECT * FROM leaves WHERE user_id = ? ORDER BY id DESC LIMIT 1', [P.art3.id]); await good(await api('art3', 'PATCH', `/leaves/${x.id}`, { remark: 'E2E 2' }), 'change'); expect((await api('art2', 'PATCH', `/leaves/${x.id}`, { remark: 'no' })).status, 'leave of somebody else').toBeGreaterThanOrEqual(403); await good(await api('art3', 'DELETE', `/leaves/${x.id}`, { reason: 'x' }), 'delete'); void c;
  const bad = []; for (const [f, t] of [[workday(70), workday(60)], ['2026-02-31', '2026-02-31']]) { const r = await api('art3', 'POST', '/leaves', { fromDate: f, toDate: t, dayType: 'Full day', leaveReason: 'Personal' }); if (r.status < 400 || r.status >= 500) bad.push(`${f} to ${t} -> ${r.status}`); } expect.soft(bad, 'wrong leave dates are refused').toEqual([]);
  const u = await api('admin', 'POST', '/datatable/admin/leaves/upload', file('file', 'l.csv', 'a,b\n1,2', 'text/csv')); note(`upload: ${u.status} ${u.body.error && u.body.error.message}`); expect.soft(u.status, 'the Upload button on the Leaves page works').toBeLessThan(300);
});
test('BTN-31 Field users and doctors: import', async ({ P }) => {
  const s = String(Date.now()).slice(-7); const d = P.pmt.division_id; const n0 = (await one('SELECT COUNT(*) n FROM users')).n;
  const u = await api('admin', 'POST', '/field/import/users', file('file', 'u.csv', `emp_code,emp_name,level,hq,region,zone,sap_code,am_sapcode,rm_sapcode,zm_sapcode,mobile_number,email_id\nE${s},E2E Rep,mr,Baroda,,,S${s},,,,9000000${s.slice(-3)},e2e.f${s}@alembic.co.in`, 'text/csv', { divisionId: d })); note(`users: ${u.status} ${JSON.stringify(u.body).slice(0, 220)}`); if (u.status < 300) await log(u, 'import users'); expect.soft(u.status).toBeLessThan(500);
  const c = await api('admin', 'POST', '/field/import/doctors', file('file', 'd.csv', `dr_name,dr_pcode,sap_code,speciality,prescriber_status\nDr E2E,P${s},S${s},GP,new`, 'text/csv', { divisionId: d })); note(`doctors: ${c.status} ${JSON.stringify(c.body).slice(0, 220)}`); if (c.status < 300) await log(c, 'import doctors'); expect.soft(c.status).toBeLessThan(500);
  const l = await api('admin', 'POST', '/field/users/send-links', { divisionId: d }); expect.soft(l.status).toBeLessThan(300); note(`users before ${n0}, after ${(await one('SELECT COUNT(*) n FROM users')).n}`); expect((await api('art', 'POST', '/field/users/send-links', { divisionId: d })).status).toBe(403);
});
test('BTN-32 Dashboard: the Edit button of a task and of a change', async () => {
  const { wr, task } = await F.taskIn('IN_PROGRESS'); const w = await api('admin', 'PUT', `/datatable/admin/edit/project/${wr.id}`, { project_name: `${wr.title} x`, brand: 'Azithral', priority: 'low' }); note(`project: ${w.status} ${w.body.error ? w.body.error.message : 'saved'}`);
  const r = await api('admin', 'PUT', `/datatable/admin/edit/task/${task.id}`, { task_name: 'Changed' }); note(`task: ${r.status} ${r.body.error ? r.body.error.message : 'saved'}`); expect.soft(r.status, 'the "Edit task" button in the Dashboard saves').toBeLessThan(300);
});
test('BTN-33 Work report: change on the Dashboard', async ({ P }) => {
  const b = { work_name: 'E2E edit', work_type: 'Operational', vertical: 'operational', operational_task: 'Meeting', task_type: 'Meeting', start_date: ist(), end_date: ist(), date: ist(), quantity: 1, no_of_work: 1, status: 'Completed', remark: '' }; F.ok(await api('art2', 'POST', '/datatable/admin/work-report/data', b), 'add'); const x = await one("SELECT id FROM work_reports WHERE user_id = ? AND work_name = 'E2E edit' ORDER BY id DESC LIMIT 1", [P.art2.id]); await good(await api('art2', 'PUT', `/datatable/admin/work-report/data/${x.id}`, { ...b, quantity: 4, no_of_work: 4 }), 'change'); expect(Number((await one('SELECT quantity n FROM work_reports WHERE id = ?', [x.id])).n)).toBe(4); expect((await api('art', 'PUT', `/datatable/admin/work-report/data/${x.id}`, b)).status, 'the report of somebody else').toBeGreaterThanOrEqual(400);
});
test('BTN-34 Weekly report: picture upload; rate card: upload and delete', async () => {
  const h = await api('admin', 'POST', '/datatable/admin/reports/highlight/upload', (() => { const f = new FormData(); f.append('files', new Blob([fs.readFileSync(PNG)], { type: 'image/png' }), 'h.png'); return f; })()); note(`picture: ${h.status} ${JSON.stringify(h.body.error || 'ok').slice(0, 160)}`); expect.soft(h.status).toBeLessThan(500); if (h.status < 300) await log(h, 'picture');
  const t = await one("SELECT name FROM task_types WHERE status = 'active' ORDER BY id DESC LIMIT 1"); const r = await api('admin', 'POST', '/datatable/admin/master-card/upload', file('file', 'r.csv', `Vertical,Task Type,Financial Year,Unit Basis,New Work Rate,Changes Work Rate\nGraphic,${t.name},FY 30-31,Per page,10,5`, 'text/csv')); await good(r, 'rate upload'); const x = await one("SELECT id FROM rate_cards WHERE financial_year = 'FY 30-31' LIMIT 1"); if (x) await good(await api('admin', 'DELETE', `/datatable/admin/master-card/${x.id}`), 'delete rate'); expect((await api('mgr', 'DELETE', `/datatable/admin/master-card/1`)).status).toBeGreaterThanOrEqual(400);
});
