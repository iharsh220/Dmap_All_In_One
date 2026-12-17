'use strict';
const base = require('@playwright/test');
const fs = require('fs'); const path = require('path'); const crypto = require('crypto');
const mysql = require('mysql2/promise');
const OUT = path.join(__dirname, '..', '..', '..', 'storage/e2e');
const { expect } = base;
const API = 'http://127.0.0.1:4010/digilabs/dmap/api';
const sha = (x) => crypto.createHash('sha256').update(x).digest('hex');
const ist = (d = 0) => new Date(Date.now() + 330 * 60000 + d * 864e5).toISOString().slice(0, 10);
const workday = (from) => { let d = from; for (;;) { const w = new Date(`${ist(d)}T00:00:00Z`).getUTCDay(); if (w && w !== 6) return ist(d); d += 1; } };

let pool; let people; const tokens = {};
const conn = () => { if (!pool) { const i = JSON.parse(fs.readFileSync(path.join(OUT, 'db.json'), 'utf8')); if (i.host !== '127.0.0.1') throw new Error('local copy only');
  pool = mysql.createPool({ host: i.host, port: i.port, user: i.user, database: i.db, timezone: 'Z', dateStrings: true, connectionLimit: 4 }); } return pool; };
const q = async (sql, p) => (await conn().query(sql, p))[0];
const one = async (sql, p) => (await q(sql, p))[0];

// existing people, chosen by the same rule every time: most tasks / projects first, one role each
async function loadPeople() {
  if (people) return people;
  const of = (role, div) => q(`SELECT u.id, u.name, u.email, g.scope_id division_id,
      (SELECT COUNT(*) FROM task_assignments a WHERE a.assignee_user_id = u.id) + (SELECT COUNT(*) FROM work_requests w WHERE w.requester_user_id = u.id) used
    FROM users u JOIN user_role_scopes g ON g.user_id = u.id AND g.revoked_at IS NULL JOIN roles r ON r.id = g.role_id
    WHERE r.code = ? ${div ? 'AND g.scope_id = ?' : ''} AND u.status = 'active' AND u.deleted_at IS NULL AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP())
      AND (SELECT COUNT(*) FROM user_role_scopes g2 WHERE g2.user_id = u.id AND g2.revoked_at IS NULL) = 1
    ORDER BY used DESC, u.id`, div ? [role, div] : [role]);
  const div = Object.fromEntries((await q("SELECT d.id, d.name FROM divisions d JOIN departments p ON p.id = d.department_id WHERE p.name = 'Digilabs'")).map((d) => [d.name, d.id]));
  const pm = await of('PMT'); const P = { div };
  P.pmt = pm[0]; P.pmtMate = pm.find((x) => x.id !== pm[0].id && x.division_id === pm[0].division_id); P.pmtOther = pm.find((x) => x.division_id !== pm[0].division_id);
  [P.mgr] = await of('MANAGER', div.Graphic); [P.lead] = await of('CREATIVE_LEAD', div.Graphic); [P.art, P.art2, P.art3] = await of('ARTIST', div.Graphic);
  [P.vMgr, P.vMgr2] = await of('MANAGER', div.Video); [P.vArt, P.vArt2] = await of('ARTIST', div.Video);
  [P.wMgr] = await of('MANAGER', div['Web Application']); [P.wArt] = await of('ARTIST', div['Web Application']);
  [P.sMgr] = await of('MANAGER', div.Shoot); [P.sArt] = await of('ARTIST', div.Shoot);
  P.admin = await one(`SELECT u.id, u.name, u.email FROM users u JOIN user_role_scopes g ON g.user_id = u.id AND g.revoked_at IS NULL JOIN roles r ON r.id = g.role_id
    WHERE r.code = 'TENANT_ADMIN' AND u.status = 'active' ORDER BY u.id LIMIT 1`);
  people = P; return P;
}
async function tokenOf(who) {
  const P = await loadPeople(); const u = typeof who === 'string' ? P[who] : who;
  if (!u) throw new Error(`no existing user for "${who}"`);
  if (tokens[u.id] && (await one('SELECT id FROM user_sessions WHERE session_key_hash = ? AND revoked_at IS NULL', [sha(tokens[u.id])]))) {
    await q('UPDATE user_sessions SET last_seen_at = UTC_TIMESTAMP(3) WHERE session_key_hash = ?', [sha(tokens[u.id])]); return tokens[u.id];
  }
  const t = `dms_${crypto.randomBytes(32).toString('base64url')}`;
  await q("INSERT INTO user_sessions (tenant_id, user_id, session_key_hash, device_label, last_seen_at, expires_at) VALUES (1, ?, ?, 'E2E', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3) + INTERVAL 12 HOUR)", [u.id, sha(t)]);
  tokens[u.id] = t;
  await fetch(`${API}/me/whats-new/seen`, { method: 'POST', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' }, body: '{}' });
  return t;
}
// the client feedback form is locked on every PMT screen while a completed project waits for it (item 63): answer what is due first,
// so that a case tests its own screen.
async function clearFeedback(who) {
  const P = await loadPeople(); const u = P[who]; if (!u || !String(who).startsWith('pmt')) return;
  for (let i = 0; i < 10; i++) {
    const due = (await api(who, 'GET', '/me/feedback-due')).body.items || []; if (!due.length) return;
    for (const d of due) { const r = await api(who, 'POST', `/work-requests/${d.id}/feedback`, { ratingQuality: 5, ratingTimeliness: 5, ratingCommunication: 5, recommendation: 9, comments: 'E2E' });
      if (r.status >= 400) throw new Error(`feedback ${d.request_no}: ${r.status} ${JSON.stringify(r.body)}`); }
  }
}
// a Monday (or another day) far enough ahead that this job has not run for it yet: a job runs once per time slot
async function freshMonday(code, day = 1) { const n = (await one('SELECT COUNT(*) n FROM scheduled_job_runs r JOIN scheduled_jobs j ON j.id = r.scheduled_job_id WHERE j.code = ?', [code])).n;
  let d = 14 + Number(n) * 7; while (new Date(`${ist(d)}T00:00:00Z`).getUTCDay() !== day) d += 1; return ist(d); }
// direct API call: only for set-up and for the "cheating user" tests
async function api(who, method, p, body, headers = {}) {
  const t = who ? (String(who).startsWith('dms_') ? who : await tokenOf(who)) : null;
  const r = await fetch(API + p, { method, headers: { ...(t ? { Authorization: `Bearer ${t}` } : {}), ...(body instanceof FormData ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body) });
  let json = null; const txt = await r.text(); try { json = JSON.parse(txt); } catch (_) { json = txt; }
  if (method !== 'GET') fs.appendFileSync(path.join(OUT, 'apiwrites.jsonl'), `${JSON.stringify({ method, path: p.split('?')[0], status: r.status, corr: r.headers.get('x-correlation-id') })}\n`);
  return { status: r.status, body: json, code: json && json.error && json.error.code, corr: r.headers.get('x-correlation-id'), headers: r.headers };
}
const ctrl = async (p) => { const r = await fetch(`http://127.0.0.1:4011${p}`); const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; };
const MAIL = path.join(OUT, 'mail.jsonl'); const size = () => (fs.existsSync(MAIL) ? fs.statSync(MAIL).size : 0);
// the mails written after byte `from` (one mail is about 93 KB, so never the whole file)
const mails = (from = 0) => { const n = size() - from; if (n <= 0) return []; const b = Buffer.alloc(n); const h = fs.openSync(MAIL, 'r'); fs.readSync(h, b, 0, n, from); fs.closeSync(h); return b.toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); };
// the mails produced by fn()
async function mailsOf(fn) { await ctrl('/drain'); const n = size(); await fn(); await ctrl('/drain'); await new Promise((r) => setTimeout(r, 120)); await ctrl('/drain'); return mails(n); }

// fonts and icons come from the internet: every page waits for them. Left out here, so a slow line does not decide a test.
const noFonts = (c) => c.route(/fonts\.(googleapis|gstatic)\.com|cdn\.jsdelivr\.net/, (r) => r.abort());
const test = base.test.extend({
  context: async ({ context }, use) => { await noFonts(context); await use(context); },
  P: async ({}, use) => use(await loadPeople()),
  // as('mgr') -> a page signed in as that existing user; every write made on the screen is recorded
  as: async ({ browser }, use, info) => {
    const open = []; const writes = [];
    await use(async (who, opt = {}) => {
      const t = await tokenOf(who); if (!opt.keepFeedback) await clearFeedback(who);
      for (const x of ((await api(t, 'GET', '/qc/pending')).body || {}).items || []) if (x.role === 'cm' && !x.snoozed) await api(t, 'POST', `/tasks/${x.task_id}/qc/later`); const { keepFeedback, ...ctx } = opt; void keepFeedback;
      const c = await browser.newContext({ baseURL: 'http://127.0.0.1:4010/digilabs/dmap/', viewport: { width: 1366, height: 850 }, locale: 'en-IN', timezoneId: 'Asia/Kolkata', ...ctx });
      await noFonts(c); await c.addInitScript((x) => { if (!sessionStorage.getItem('e2e')) { localStorage.setItem('accessToken', x); sessionStorage.setItem('e2e', '1'); } }, t);
      const p = await c.newPage(); p.setDefaultTimeout(12000);
      // item 105 (C7): the quality questions open as a window for a manager. A real user presses "Later" and goes on
      const qc = p.locator('.modal-backdrop', { hasText: 'A few questions about this work' });
      await p.addLocatorHandler(qc, async () => { await qc.getByRole('button', { name: 'Later', exact: true }).click(); });
      const urgent = p.locator('.modal-backdrop', { hasText: 'Urgent: nobody is doing' });
      await p.addLocatorHandler(urgent, async () => { await urgent.getByRole('button', { name: 'Later', exact: true }).click(); });
      // the dashboard pages read who is signed in from what the app saved at sign-in: open the app first, as a real user does
      const go = p.goto.bind(p); let seeded = false;
      p.goto = async (u, o) => { if (!seeded && /datatable\/admin/.test(u)) { await go('profile'); await p.waitForFunction(() => !!localStorage.getItem('userData')); } seeded = true; return go(u, o); };
      p.errors = []; p.on('pageerror', (e) => p.errors.push(e.message)); p.on('dialog', (d) => d.accept());
      p.on('response', (r) => { const m = r.request().method(); if (m !== 'GET' && m !== 'OPTIONS' && r.url().startsWith(API)) {
        const w = { test: info.title, who: typeof who === 'string' ? who : who.id, method: m, path: r.url().slice(API.length).split('?')[0], status: r.status(), corr: r.headers()['x-correlation-id'] };
        writes.push(w); p.last = w; } });
      open.push({ c, p, who }); return p;
    });
    for (const w of writes) if (w.status < 400) {
      const n = await one('SELECT (SELECT COUNT(*) FROM audit_logs WHERE correlation_id = ?) + (SELECT COUNT(*) FROM auth_events WHERE correlation_id = ?) + (SELECT COUNT(*) FROM data_access_logs WHERE correlation_id = ?) n', [w.corr, w.corr, w.corr]);
      w.logged = Number(n.n);
    }
    fs.appendFileSync(path.join(OUT, 'writes.jsonl'), writes.map((w) => `${JSON.stringify(w)}\n`).join(''));
    const errs = open.flatMap((o) => o.p.errors.map((e) => `${typeof o.who === 'string' ? o.who : o.who.id}: ${e}`));
    if (info.status !== info.expectedStatus) for (const o of open) await info.attach(`screen-${typeof o.who === 'string' ? o.who : o.who.id}`, { body: await o.p.screenshot().catch(() => Buffer.from('')), contentType: 'image/png' });
    await Promise.all(open.map((o) => o.c.close()));
    expect.soft(errs, 'no JavaScript error on the screens').toEqual([]);
  },
});

// ---------------------------------------------------------------- screen helpers
const btn = (p, name, exact = true) => p.getByRole('button', { name, exact });
const modal = (p) => p.locator('.modal').last();
// item 105: the task type is a list with a search box; a person is a row with a radio button (choose the date first: the list is loaded again for it)
async function pickType(root, name) { const i = root.getByRole('combobox', { name: 'Task type' }); await i.click(); if (name) await i.fill(name); await root.getByRole('option').first().click(); }
async function pickWho(root, userId) { const r = root.locator(`.pd label.person:has(input[value="${userId}"])`); await r.waitFor(); await root.page().waitForTimeout(350); await r.click(); }
const LINK = 'https://example.com/e2e-work';
const toast = (p, re) => expect(p.locator('#toasts')).toContainText(re);
const fld = (root, label) => root.getByLabel(label, { exact: false }).first();
async function openWr(p, w) { await p.goto(`work-requests/${w}`); await p.locator('.detail-head h1').waitFor(); }
// the newest version of a task: the buttons are only there (item 105, U15)
async function openLatest(p, t) { await openTask(p, t); const l = p.locator('.latest-box a'); await p.waitForTimeout(400); if (await l.count()) { await l.first().click(); await p.waitForURL(/\/changes\//); await p.locator('.detail-head h1').waitFor(); } }
async function openTask(p, t) { await p.goto(`tasks/${t}`); await p.locator('.detail-head h1').waitFor(); }
// click a button that writes, wait for the server's answer
async function write(p, loc, re = /./, method) {
  const [r] = await Promise.all([p.waitForResponse((x) => !['GET', 'OPTIONS'].includes(x.request().method()) && (!method || x.request().method() === method) && x.url().startsWith(API) && re.test(x.url())), loc.click()]);
  return { status: r.status(), corr: r.headers()['x-correlation-id'], body: await r.json().catch(() => null) };
}

// ---------------------------------------------------------------- database checks
const wrRow = (id) => one('SELECT * FROM work_requests WHERE id = ? OR public_id = ?', [Number(id) || 0, String(id)]);
const taskRow = (id) => one('SELECT * FROM tasks WHERE id = ? OR public_id = ?', [Number(id) || 0, String(id)]);
// who + what + when of one click, joined by its correlation id
async function tracked(corr, { who, code, to, reason }) {
  const P = await loadPeople(); const uid = P[who].id;
  const h = await q('SELECT * FROM status_history WHERE correlation_id = ?', [corr]);
  const a = await q('SELECT *, TIMESTAMPDIFF(SECOND, occurred_at, UTC_TIMESTAMP()) age FROM audit_logs WHERE correlation_id = ?', [corr]);
  const mine = h.filter((x) => Number(x.actor_user_id) === uid);
  if (to) expect(mine.map((x) => x.to_status), `status_history: ${who} -> ${to}`).toContain(to);
  if (reason) expect(mine.map((x) => x.reason).join('|'), 'reason saved in the history').toContain(reason);
  expect(a.length, 'audit_logs row for this click').toBeGreaterThan(0);
  if (code) expect(a.map((x) => x.event_code), 'audit event').toContain(code);
  const row = a.find((x) => !code || x.event_code === code);
  expect(Number(row.actor_user_id), 'audit: who').toBe(uid); expect.soft(row.actor_role_code, `audit log ${row.event_code}: the ROLE of the person is saved`).toBeTruthy();
  expect(Math.abs(row.age), 'audit: time is UTC now').toBeLessThan(120);
  return { h, a, row };
}
// rows that must not change when something is refused
const WORK = ['work_requests', 'tasks', 'task_revisions', 'task_assignments', 'submissions', 'review_decisions', 'change_requests', 'status_history', 'comments', 'attachments', 'notifications'];
async function snapshot(wrId) {
  const o = {}; for (const t of WORK) { const c = t === 'work_requests' ? 'id = ?' : ['task_revisions', 'task_assignments'].includes(t) ? 'task_id IN (SELECT id FROM tasks WHERE work_request_id = ?)' : 'work_request_id = ?';
    o[t] = sha(JSON.stringify(await q(`SELECT * FROM ${t} WHERE ${c} ORDER BY id`, [wrId]))); } return o;
}
// refused = 4xx + nothing changed (+ visible in the security log)
async function refused(wrId, fn, { status, code, log } = {}) {
  const a = await snapshot(wrId); const r = await fn();
  expect(r.status, `must be refused, got ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`).toBeGreaterThanOrEqual(400); expect(r.status).toBeLessThan(500);
  if (status) expect(r.status).toBe(status); if (code) expect(r.code).toBe(code);
  expect(await snapshot(wrId), 'nothing changed in the database').toEqual(a);
  const s = await q('SELECT event_code, user_id FROM security_events WHERE correlation_id = ?', [r.corr]);
  const d = await q("SELECT event_code FROM audit_logs WHERE correlation_id = ? AND outcome <> 'success'", [r.corr]); const seen = s.length + d.length;
  fs.appendFileSync(path.join(OUT, 'refused.jsonl'), `${JSON.stringify({ test: base.test.info().title, status: r.status, code: r.code || null, message: r.body && r.body.error && r.body.error.message, logged: seen })}\n`);
  // no permission = always in the security log. A wrong value / wrong step is only listed in refused.jsonl (seen by the admin or not).
  if (log !== false && r.status === 403) expect.soft(seen, `the refused attempt (${r.status} ${r.code}) is in the security log`).toBeGreaterThan(0);
  return r;
}
module.exports = { openLatest, pickType, pickWho, LINK, freshMonday, test, expect, q, one, api, ctrl, mails, mailsOf, tokenOf, clearFeedback, loadPeople, btn, modal, toast, fld, openWr, openTask, write, wrRow, taskRow, tracked, snapshot, refused, ist, workday, OUT, API, sha };
