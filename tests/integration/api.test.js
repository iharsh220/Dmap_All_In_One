'use strict';
/*
 * API integration test (phase 2).
 * Starts a throwaway MySQL (mysql-memory-server), imports the build file,
 * creates test users + scoped grants, starts the Express app on a random
 * port and drives the full workflow over HTTP:
 *   PMT request -> manager accept -> task -> artist accept/start/submit ->
 *   manager reject -> resubmit -> manager approve -> PMT changes (R2) ->
 *   accept change -> reassign -> R2 submit -> approvals -> COMPLETED,
 * plus auth (lockout, expiry, password change), RBAC denials, stale
 * row_version, idempotency replay and every log table.
 * Run: npm run test:api
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { createDB } = require('mysql-memory-server');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const { runFile } = require('../helpers/sql');

const ROOT = path.join(__dirname, '..', '..');
const DBNAME = 'alembicdigilabs_Digi_dmap_revamp';
const PW = 'Test-Passw0rd-1';
const UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dmap-uploads-'));

let pass = 0, fail = 0;
const ok = (name, cond, info) => { if (cond) { pass++; console.log(`  PASS ${name}`); } else { fail++; console.log(`  FAIL ${name}`, info !== undefined ? JSON.stringify(info).slice(0, 500) : ''); } };

(async () => {
  const db = await createDB({ version: process.env.MYSQL_VERSION || '8.4.x', logLevel: 'ERROR' });
  const root = await mysql.createConnection({ host: '127.0.0.1', port: db.port, user: db.username });
  let server; let sequelize;
  try {
    await runFile(root, path.join(ROOT, 'database/build', `${DBNAME}.sql`), 'build file');
    await root.query(`USE ${DBNAME}`);

    // ---- fixtures: divisions, catalog, users, grants ----------------------
    const [[rtd]] = await root.query(`SELECT rtd.request_type_id, rtd.division_id FROM request_type_divisions rtd
                                        JOIN request_types rt ON rt.id = rtd.request_type_id AND rt.status = 'active' LIMIT 1`);
    const [[reqDiv]] = await root.query('SELECT id FROM divisions WHERE id <> ? ORDER BY id LIMIT 1', [rtd.division_id]);
    const [[tt]] = await root.query("SELECT id FROM task_types WHERE status = 'active' ORDER BY id LIMIT 1");
    const handling = rtd.division_id;
    const hash = await bcrypt.hash(PW, 4);
    const mk = async (key, role, scopeType, scopeId, extra = {}) => {
      const [r] = await root.query(`INSERT INTO users (tenant_id, public_id, name, email, password_hash, status, must_change_password, password_expires_at)
                                    VALUES (1, UUID(), ?, ?, ?, 'active', ?, ?)`, [key, `${key}@alembic.co.in`, hash, extra.mustChange ? 1 : 0, extra.expires || null]);
      if (role) {
        await root.query(`INSERT INTO user_role_scopes (tenant_id, user_id, role_id, scope_type, scope_id)
                          SELECT 1, ?, id, ?, ? FROM roles WHERE tenant_id IS NULL AND code = ?`, [r.insertId, scopeType, scopeId, role]);
      }
      return r.insertId;
    };
    const mkUser = mk; // item 202: makes a person later in the run (inner blocks have their own "mk")
    const U = {
      pmt: await mk('pmt', 'PMT', 'division', reqDiv.id),
      mgr: await mk('mgr', 'MANAGER', 'division', handling),
      art: await mk('art', 'ARTIST', 'division', handling),
      art2: await mk('art2', 'ARTIST', 'division', handling),
      art3: await mk('art3', 'ARTIST', 'division', handling),
      other: await mk('othermgr', 'MANAGER', 'division', reqDiv.id),
      lock: await mk('lockme', 'ARTIST', 'division', handling),
      fresh: await mk('fresh', 'ARTIST', 'division', handling, { mustChange: true }),
      admin: await mk('admin', 'TENANT_ADMIN', 'tenant', 0),
      pmt2: await mk('pmt2', 'PMT', 'division', reqDiv.id),
    };

    // ---- start the app against this DB -----------------------------------
    Object.assign(process.env, { NODE_ENV: 'test', DOTENV_PATH: '/nonexistent/.env', DB_HOST: '127.0.0.1', DB_PORT: String(db.port),
      DB_USER: db.username, DB_PASSWORD: '', DB_NAME: DBNAME, BCRYPT_ROUNDS: '4', LOGIN_RATE_LIMIT_PER_MIN: '1000', API_RATE_LIMIT_PER_MIN: '3000', UPLOAD_DIR,
      MAIL_DELIVERY_ENABLED: 'true', MAIL_FROM: 'D-Map <dmap@alembic.co.in>', MAIL_ALLOWED_RECIPIENTS: '', FRONTEND_URL: 'https://dmap.test/digilabs/dmap' });
    sequelize = require('../../backend/src/config/database');
    await require('../../backend/src/services/audit.service').loadCatalog();
    const app = require('../../backend/src/app').createApp();
    server = await new Promise((res) => { const s = app.listen(0, () => res(s)); });
    const base = `http://127.0.0.1:${server.address().port}/api`;

    let nameNo = 0;
    const call = async (method, p, { token, body, headers = {}, raw = false } = {}) => {
      const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined });
      let json = null; try { json = await r.json(); } catch (_) { /* empty */ }
      // item 215: project names are unique now. Older blocks reuse one name for many projects; they get "<name> #n" instead.
      // The item 215 block sends raw: true to test the rule itself.
      if (!raw && r.status === 409 && json && json.error && json.error.code === 'NAME_TAKEN' && body && body.title) {
        nameNo += 1;
        return call(method, p, { token, body: { ...body, title: `${body.title} #${nameNo}` }, headers, raw: true });
      }
      return { status: r.status, body: json, headers: r.headers };
    };
    const upload = async (p, token, name, bytes, fields = {}) => {
      const fd = new FormData();
      for (const [k, v] of Object.entries(fields)) fd.append(k, v);
      if (bytes) fd.append('file', new Blob([bytes]), name);
      const res = await fetch(base + p, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd });
      let json = null; try { json = await res.json(); } catch (_) { /* empty */ }
      return { status: res.status, body: json };
    };
    const login = async (who, password = PW) => call('POST', '/auth/login', { body: { email: `${who}@alembic.co.in`, password } });
    const q = async (sql, p) => (await root.query(sql, p))[0];

    console.log('\n-- health / auth');
    let r = await call('GET', '/health');
    ok('health ok + db ok', r.status === 200 && r.body.db === 'ok', r.body);
    r = await login('nobody');
    ok('unknown email -> 401 generic message', r.status === 401 && r.body.error.code === 'INVALID_CREDENTIALS', r.body);
    await root.query(`INSERT INTO users (tenant_id, public_id, name, email, password_hash, status) VALUES (1, UUID(), 'outsider', 'outsider@gmail.com', ?, 'active')`, [hash]);
    r = await call('POST', '/auth/login', { body: { email: 'outsider@gmail.com', password: PW } });
    const [od] = await q("SELECT COUNT(*) n FROM auth_events WHERE email_attempted = 'outsider@gmail.com' AND failure_reason = 'other'");
    ok('email outside @alembic.co.in refused even with the right password (+ logged)', r.status === 401 && od.n === 1, r.body);
    r = await login('pmt', 'wrong-password-1');
    ok('wrong password -> 401', r.status === 401, r.body);
    for (let i = 0; i < 5; i++) await login('lockme', 'wrong-password-1');
    r = await login('lockme');
    ok('5 failures lock the account; correct password then refused (ACCOUNT_LOCKED)', r.status === 401 && r.body.error.code === 'ACCOUNT_LOCKED', r.body);
    const [lk] = await q("SELECT COUNT(*) n FROM auth_events WHERE event_code = 'AUTH.ACCOUNT_LOCKED' AND user_id = ?", [U.lock]);
    ok('AUTH.ACCOUNT_LOCKED written to auth_events', lk.n === 1, lk);
    const [fa] = await q("SELECT COUNT(*) n, SUM(failure_reason = 'unknown_user') unknown FROM auth_events WHERE event_code = 'AUTH.LOGIN_FAILED'");
    ok('AUTH.LOGIN_FAILED rows written (incl. unknown_user)', fa.n >= 7 && Number(fa.unknown) === 1, fa);

    const [tz2] = await q("SELECT TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(3), locked_until) AS lockmin FROM users WHERE id = ?", [U.lock]);
    ok('times written by the API are UTC (lock ends in ~30 min, not +5h30)', tz2.lockmin >= 28 && tz2.lockmin <= 30, tz2);
    const T = {};
    for (const k of ['pmt', 'mgr', 'art', 'art2', 'art3', 'other', 'admin', 'pmt2']) {
      r = await login(k === 'other' ? 'othermgr' : k);
      T[k] = r.body && r.body.token;
    }
    ok('8 users signed in', Object.values(T).every(Boolean));
    const [ss] = await q('SELECT TIMESTAMPDIFF(SECOND, last_seen_at, UTC_TIMESTAMP(3)) AS seen_ago, TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(3), expires_at) AS ttl FROM user_sessions ORDER BY id DESC LIMIT 1');
    ok('session last_seen = now (UTC) and expiry = +12 h', Math.abs(ss.seen_ago) < 60 && ss.ttl >= 715 && ss.ttl <= 720, ss);
    const [sess] = await q('SELECT COUNT(*) n, SUM(session_key_hash LIKE "dms_%") plain FROM user_sessions');
    ok('sessions stored as sha256 only (no plain token)', sess.n >= 5 && Number(sess.plain) === 0, sess);
    r = await call('GET', '/auth/me', { token: T.pmt });
    ok('me -> PMT role + work_request.create permission', r.status === 200 && r.body.roles[0].role === 'PMT' && r.body.permissions.includes('work_request.create'), r.body);
    r = await call('GET', '/work-requests');
    ok('no token -> 401', r.status === 401);
    r = await call('GET', '/work-requests', { token: 'dms_forged' });
    ok('forged token -> 401 + AUTH.TOKEN_INVALID', r.status === 401);

    console.log('\n-- forced password change is OFF by default (D-036)');
    const [fpc] = await q("SELECT setting_value v FROM tenant_settings WHERE tenant_id = 1 AND setting_key = 'auth.force_password_change'");
    ok('seeded setting auth.force_password_change = false', fpc && String(fpc.v) === 'false', fpc);
    await root.query("UPDATE users SET password_expires_at = '2020-01-01 00:00:00' WHERE id = ?", [U.fresh]);
    r = await login('fresh');
    ok('temporary + expired password: login NOT forced to change (setting off)', r.status === 200 && r.body.mustChangePassword === false, r.body);
    const tOff = r.body.token;
    r = await call('GET', '/tasks', { token: tOff });
    ok('...and the app works normally (no PASSWORD_CHANGE_REQUIRED)', r.status === 200, r.body);
    r = await call('GET', '/auth/me', { token: tOff });
    ok('/auth/me says mustChangePassword false', r.status === 200 && r.body.mustChangePassword === false, r.body);
    await call('POST', '/auth/logout', { token: tOff });
    await root.query('UPDATE users SET password_expires_at = NULL WHERE id = ?', [U.fresh]);
    await root.query("UPDATE tenant_settings SET setting_value = 'true' WHERE tenant_id = 1 AND setting_key = 'auth.force_password_change'");
    require('../../backend/src/services/settings.service').clear();

    console.log('\n-- must change password (setting turned on)');
    r = await login('fresh');
    ok('temporary password login flags mustChangePassword', r.status === 200 && r.body.mustChangePassword === true, r.body);
    const tf = r.body.token;
    r = await call('GET', '/tasks', { token: tf });
    ok('blocked until password changed (PASSWORD_CHANGE_REQUIRED)', r.status === 403 && r.body.error.code === 'PASSWORD_CHANGE_REQUIRED', r.body);
    r = await call('POST', '/auth/change-password', { token: tf, body: { currentPassword: PW, newPassword: PW } });
    ok('same password refused (history)', r.status === 400, r.body);
    r = await call('POST', '/auth/change-password', { token: tf, body: { currentPassword: PW, newPassword: 'Brand-new-pass-22' } });
    ok('password changed', r.status === 200, r.body);
    r = await call('GET', '/tasks', { token: tf });
    ok('access works after change', r.status === 200, r.body);

    console.log('\n-- work request');
    const FAR = ((d) => { while ([0, 6].includes(d.getUTCDay())) d = new Date(+d + 86400000); return d.toISOString().slice(0, 10); })(new Date(Date.now() + 60 * 86400000)); // Mon-Fri (item 105, U5); // far enough for every "how planned"
    const wrBody = { title: 'Diwali campaign banner', description: 'Need 3 sizes', requestTypeId: rtd.request_type_id,
      requesterDivisionId: reqDiv.id, priority: 'high', dueDate: FAR, executionDate: FAR };
    r = await call('POST', '/work-requests', { token: T.art, body: wrBody });
    ok('artist cannot raise a request (403)', r.status === 403, r.body);
    r = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, requesterDivisionId: handling } });
    ok('PMT cannot raise for a division outside scope (403 SCOPE_VIOLATION)', r.status === 403, r.body);
    r = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: '' } });
    ok('validation error -> 400 with details', r.status === 400 && Array.isArray(r.body.error.details), r.body);
    r = await call('POST', '/work-requests', { token: T.pmt, body: wrBody });
    ok('PMT raises request -> 201 REQUESTED, WR number', r.status === 201 && r.body.status === 'REQUESTED' && /^WR-\d{4}-000001$/.test(r.body.requestNo), r.body);
    const wr = r.body;
    const [n1] = await q("SELECT COUNT(*) n FROM notifications WHERE recipient_user_id = ? AND event_code = 'WORK_REQUEST.CREATED'", [U.mgr]);
    ok('handling division manager notified (notification + outbox)', n1.n === 1, n1);
    {
      // item 186: turnaround times per type of work (Excel), linked to the request types
      const ta = await call('GET', '/reference/turnaround-times', { token: T.pmt });
      const g = Object.fromEntries(((ta.body && ta.body.items) || []).map((x) => [x.requestTypeId, x]));
      ok('186: turnaround times: Design 4, Video 3, Content 2, Web 5, Shoot 4 rows, none for Consulting; Low..Ultra text with line breaks',
        ta.status === 200 && g[1] && g[1].rows.length === 4 && g[2].rows.length === 3 && g[3].rows.length === 2 && g[4].rows.length === 5 && g[5].rows.length === 4 && !g[6]
        && g[1].sheet === 'Artwork' && g[1].rows[0].task === 'Visual Aid, LBL, Booklet' && g[1].rows[0].low === '4 pages per day\nTurnaround: 1 day'
        && g[4].rows[4].ultra === '1 project\nin 60 days' && ta.body.levels.join() === 'Low,Medium,High,Ultra', ta.body);
      const tf = await call('GET', '/reference/turnaround-times', { token: T.art });
      ok('186: any signed-in user can read them, no sign-in = 401', tf.status === 200 && (await call('GET', '/reference/turnaround-times', {})).status === 401, tf.status);
    }
    {
      // "How planned" sets the earliest needed-by date (user 2026-12-08): 7 / 5 / 3 / 2 working days, Mon-Fri
      const lt = await call('GET', '/reference/lead-times', { token: T.pmt });
      const byP = Object.fromEntries(((lt.body && lt.body.items) || []).map((x) => [x.priority, x]));
      const wd = (d) => { const x = new Date(`${d}T00:00:00Z`).getUTCDay(); return x !== 0 && x !== 6; };
      ok('lead times: Visionary 7, Well-timed 5, Rushed 3, Delayed 2, earliest on a weekday, holiday note',
        lt.status === 200 && byP.low.days === 7 && byP.medium.days === 5 && byP.high.days === 3 && byP.critical.days === 2
        && Object.values(byP).every((x) => wd(x.earliest) && x.earliest > lt.body.today) && byP.low.earliest > byP.critical.earliest && /holiday/i.test(lt.body.note), lt.body);
      const dayBefore = (d) => new Date(Date.parse(`${d}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Too soon', priority: 'high', dueDate: dayBefore(byP.high.earliest) } });
      ok('Rushed request with a date before the earliest -> 400 (says the earliest date)', x.status === 400 && JSON.stringify(x.body).includes(byP.high.earliest), x.body);
      x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Auto date', priority: 'low', dueDate: undefined } });
      const [ad] = await q("SELECT DATE_FORMAT(due_date, '%Y-%m-%d') d FROM work_requests WHERE id = ?", [x.body.id]);
      ok('no date given -> needed-by = earliest for Visionary (7 working days)', x.status === 201 && ad && ad.d === byP.low.earliest, { st: x.status, ad });
      x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Exact earliest', priority: 'critical', dueDate: byP.critical.earliest } });
      ok('the earliest date itself is fine (Delayed, 2 working days)', x.status === 201, x.body);
      const ex = x.body;
      x = await call('PUT', `/work-requests/${ex.id}`, { token: T.pmt, body: { priority: 'low' } });
      const [vd] = await q("SELECT DATE_FORMAT(due_date, '%Y-%m-%d') d FROM work_requests WHERE id = ?", [ex.id]);
      ok('144: edit to Visionary without a date -> the tentative date follows the urgency', x.status === 200 && vd.d === byP.low.earliest, { b: x.body, vd });
      x = await call('PUT', `/work-requests/${ex.id}`, { token: T.pmt, body: { priority: 'low', dueDate: byP.low.earliest } });
      ok('edit: Visionary with a later date -> OK', x.status === 200, x.body);
      await root.query("UPDATE work_requests SET deleted_at = UTC_TIMESTAMP(3) WHERE title IN ('Auto date', 'Exact earliest')"); // keep later counts as they were
    }
    r = await call('POST', `/work-requests/${wr.id}/transitions/accept`, { token: T.other, body: { rowVersion: 1 } });
    ok('manager of another division cannot accept (403)', r.status === 403, r.body);
    r = await call('POST', `/work-requests/${wr.id}/transitions/accept`, { token: T.mgr, body: { rowVersion: 7 } });
    ok('stale rowVersion -> 409 STALE_VERSION', r.status === 409 && r.body.error.code === 'STALE_VERSION', r.body);
    r = await call('POST', `/work-requests/${wr.id}/transitions/start`, { token: T.mgr, body: { rowVersion: 1 } });
    ok('system-only transition refused for users', r.status === 422 || r.status === 403, r.body);
    r = await call('POST', `/work-requests/${wr.id}/transitions/accept`, { token: T.mgr, body: { rowVersion: 1 } });
    ok('manager accepts -> MANAGER_ACCEPTED', r.status === 200 && r.body.to === 'MANAGER_ACCEPTED' && r.body.rowVersion === 2, r.body);

    console.log('\n-- tasks');
    r = await call('POST', `/work-requests/${wr.id}/tasks`, { token: T.mgr, body: { title: 'Banner 1080x1080', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: U.art, deadline: FAR } });
    ok('task created + assigned -> ASSIGNED', r.status === 201 && r.body.status === 'ASSIGNED', r.body);
    const task = r.body;
    let [w] = await q('SELECT status FROM work_requests WHERE id = ?', [wr.id]);
    ok('request moved to IN_PROGRESS by system', w.status === 'IN_PROGRESS', w);

    r = await call('POST', `/work-requests/${wr.id}/tasks`, { token: T.mgr, body: { title: 'Spare task', taskTypeId: tt.id, complexity: 'medium' } });
    ok('V03 U1: a task without a person and a deadline -> 400, both named', r.status === 400 && /assigneeUserId/.test(JSON.stringify(r.body)) && /deadline/.test(JSON.stringify(r.body)), r.body);
    r = await call('POST', `/work-requests/${wr.id}/tasks`, { token: T.mgr, body: { title: 'Spare task', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: U.art3, deadline: FAR } });
    const t2 = r.body;
    r = await call('POST', `/tasks/${t2.id}/transitions/hold`, { token: T.mgr, body: { rowVersion: 1 } });
    ok('hold without reason -> 400', r.status === 400, r.body);
    r = await call('POST', `/tasks/${t2.id}/transitions/hold`, { token: T.mgr, body: { rowVersion: 1, reason: 'Waiting for copy' } });
    ok('hold -> ON_HOLD', r.body && r.body.to === 'ON_HOLD', r.body);
    r = await call('POST', `/tasks/${t2.id}/transitions/resume`, { token: T.mgr, body: { rowVersion: 2 } });
    ok('resume -> back to ASSIGNED (status_before_hold)', r.body && r.body.to === 'ASSIGNED', r.body);
    r = await call('POST', `/tasks/${t2.id}/transitions/cancel`, { token: T.mgr, body: { rowVersion: 3, reason: 'Not needed' } });
    ok('cancel -> CANCELLED', r.body && r.body.to === 'CANCELLED', r.body);

    let v = 1;
    const act = async (who, code, body = {}, headers) => {
      const res = await call('POST', `/tasks/${task.id}/transitions/${code}`, { token: T[who], body: { rowVersion: v, ...body }, headers });
      if (res.status === 200) v = res.body.rowVersion;
      return res;
    };
    r = await act('art2', 'artist_accept');
    ok('other artist cannot accept someone else\'s task (403)', r.status === 403, r.body);
    r = await call('GET', `/tasks/${task.id}`, { token: T.art2 });
    ok('other artist cannot open the task (403)', r.status === 403, r.body);
    r = await act('art', 'artist_accept'); ok('artist accepts -> ARTIST_ACCEPTED', r.body.to === 'ARTIST_ACCEPTED', r.body);
    r = await act('art', 'start'); ok('artist starts -> IN_PROGRESS', r.body.to === 'IN_PROGRESS', r.body);
    const idem = { 'Idempotency-Key': 'submit-r1-s1-abc' };
    r = await act('art', 'submit', { comment: 'First cut', link: 'https://example.invalid/v1' }, idem);
    ok('artist submits -> MANAGER_REVIEW, R1.S1', r.body.to === 'MANAGER_REVIEW' && r.body.versionLabel === 'R1.S1', r.body);
    const r2 = await call('POST', `/tasks/${task.id}/transitions/submit`, { token: T.art, body: { rowVersion: v - 1, comment: 'First cut', link: 'https://example.invalid/v1' }, headers: idem });
    ok('double submit with same Idempotency-Key replays first answer', r2.status === 200 && r2.headers.get('idempotent-replay') === 'true' && r2.body.versionLabel === 'R1.S1', r2.body);
    const [subs] = await q('SELECT COUNT(*) n FROM submissions WHERE task_id = ?', [task.id]);
    ok('only one submission row exists', subs.n === 1, subs);

    r = await act('pmt', 'pmt_approve'); ok('PMT cannot approve before manager (422 INVALID_TRANSITION)', r.status === 422, r.body);
    r = await act('mgr', 'manager_reject'); ok('manager reject without reason -> 400', r.status === 400, r.body);
    r = await act('mgr', 'manager_reject', { reason: 'Logo too small' }); ok('manager rejects -> MANAGER_REWORK', r.body.to === 'MANAGER_REWORK', r.body);
    r = await act('art', 'submit', { link: 'https://example.com/work', comment: 'Bigger logo' }); ok('rework submit -> R1.S2', r.body.versionLabel === 'R1.S2', r.body);
    {
      // flow rule (user 2026-12-08): PMT -> manager -> artist -> manager -> PMT
      const pv = await call('GET', `/tasks/${task.id}`, { token: T.pmt });
      ok('flow: before the manager forwards it the PMT sees no submitted work, no rework note',
        pv.status === 200 && pv.body.submissions.length === 0 && !pv.body.decisions.some((d) => d.decision === 'rejected')
        && !pv.body.history.some((x) => x.transition_code === 'manager_reject' && x.reason), { subs: pv.body.submissions, dec: pv.body.decisions });
      const mv = await call('GET', `/tasks/${task.id}`, { token: T.mgr });
      ok('...the manager sees both submissions and the rework note', mv.body.submissions.length === 2
        && mv.body.history.some((x) => x.transition_code === 'manager_reject' && x.reason === 'Logo too small'), mv.body.submissions.length);
      const [n0] = await q("SELECT COUNT(*) n FROM notifications WHERE recipient_user_id = ? AND event_code = 'COMMENT.CREATED'", [U.pmt]);
      const ac = await call('POST', `/tasks/${task.id}/comments`, { token: T.art, body: { body: 'Question about the logo size', visibility: 'all_parties' } });
      ok('flow: an artist comment is always internal (even when all_parties is asked)', ac.status === 201 && ac.body.visibility === 'internal', ac.body);
      const pc2 = await call('GET', `/tasks/${task.id}/comments`, { token: T.pmt });
      const [n1c] = await q("SELECT COUNT(*) n FROM notifications WHERE recipient_user_id = ? AND event_code = 'COMMENT.CREATED'", [U.pmt]);
      ok('...the PMT neither sees it nor is told', pc2.status === 200 && !JSON.stringify(pc2.body).includes('logo size') && n1c.n === n0.n, { n0, n1c });
      const mc = await call('GET', `/tasks/${task.id}/comments`, { token: T.mgr });
      ok('...the manager sees it', JSON.stringify(mc.body).includes('logo size'), mc.body.items && mc.body.items.length);
      const lc = await call('GET', `/tasks/${task.id}/comments`, { token: T.art });
      ok('...and the artist is told it stays in the team (internalOnly)', lc.body.internalOnly === true, lc.body.internalOnly);
    }
    r = await act('mgr', 'manager_approve'); ok('manager approves -> PMT_REVIEW', r.body.to === 'PMT_REVIEW', r.body);
    {
      const pv = await call('GET', `/tasks/${task.id}`, { token: T.pmt });
      ok('flow: after forwarding the PMT sees only the approved version (R1.S2), not the sent-back one',
        pv.body.submissions.length === 1 && pv.body.submissions[0].version_label === 'R1.S2', pv.body.submissions);
    }
    {
      // item 197: the requester's email + phone in the project details, for everyone who may open the project
      const [[rq]] = await root.query('SELECT u.email, u.phone FROM work_requests w JOIN users u ON u.id = w.requester_user_id WHERE w.id = ?', [wr.id]);
      const seen197 = [];
      for (const k of ['pmt', 'mgr', 'art']) {
        const g = await call('GET', `/work-requests/${wr.id}`, { token: T[k] });
        seen197.push([k, g.status, g.body.requester_email === rq.email && (g.body.requester_phone || null) === (rq.phone || null)]);
      }
      ok('197: requester email + phone in the project details for PMT, manager and artist', seen197.every((x) => x[1] === 200 && x[2]), seen197);
    }
    {
      // PMT never sees which artist works on the project (user 2026-12-08): not in the task, the list, the request or the files
      const [[an]] = await root.query('SELECT name FROM users WHERE id = ?', [U.art]);
      const pt = await call('GET', `/tasks/${task.id}`, { token: T.pmt });
      const pl = await call('GET', '/tasks?limit=100', { token: T.pmt });
      const pw = await call('GET', `/work-requests/${wr.id}`, { token: T.pmt });
      const pc = await call('GET', `/tasks/${task.id}/comments`, { token: T.pmt });
      // look at every person field (the name "art" is also part of words like "start", so no plain text search)
      const PEOPLE = ['assignee_name', 'submitted_by_name', 'actor_name', 'uploaded_by_name', 'name', 'assignee_user_id', 'submitted_by', 'actor_user_id', 'uploaded_by', 'id'];
      const seen = [];
      const walk = (o, key) => { if (Array.isArray(o)) o.forEach((x) => walk(x, key)); else if (o && typeof o === 'object') Object.entries(o).forEach(([k, v]) => walk(v, k));
        else if (PEOPLE.includes(key) && (o === an.name || (key !== 'id' && o === U.art))) seen.push(`${key}=${o}`); };
      const leak = [pt, pl, pw, pc].filter((x) => { seen.length = 0; walk(x.body, ''); return seen.length > 0; });
      ok('PMT: no artist name / id in task, task list, request, comments', pt.status === 200 && pl.status === 200 && pw.status === 200 && leak.length === 0,
        leak.map((x) => JSON.stringify(x.body).slice(0, 120)));
      ok('PMT sees "Creative team" instead', pt.body.submissions.every((x) => x.submitted_by_name === 'Creative team')
        && pl.body.items.filter((x) => x.id === task.id).every((x) => x.assignee_name === 'Creative team'), pl.body.items && pl.body.items[0]);
      const mt = await call('GET', `/tasks/${task.id}`, { token: T.mgr });
      ok('manager still sees the artist name', JSON.stringify(mt.body).includes(an.name), mt.body.assignments);
    }
    r = await act('pmt', 'pmt_request_changes'); ok('PMT changes without reason -> 400', r.status === 400, r.body);
    r = await act('pmt', 'pmt_request_changes', { reason: 'Change tagline', deadline: FAR });
    ok('PMT requests changes -> CHANGES_REQUESTED, revision 2 + CR number', r.body.to === 'CHANGES_REQUESTED' && r.body.revisionNo === 2 && /^CR-/.test(r.body.changeNo), r.body);
    {
      // Tasks vs Changes (user 2026-12-08): once changes are asked, the task moves to the "change" list
      const ch = await call('GET', '/tasks?kind=change', { token: T.mgr });
      const tk = await call('GET', '/tasks?kind=task', { token: T.mgr });
      const all = await call('GET', '/tasks', { token: T.mgr });
      ok('kind=change lists it (kind "change"), kind=task does not',
        ch.body.items.some((x) => x.id === task.id && x.kind === 'change') && !tk.body.items.some((x) => x.id === task.id), ch.body);
      ok('every list returns per-kind counts that add up',
        all.body.kinds && all.body.kinds.task + all.body.kinds.change === all.body.total && ch.body.kinds.change === ch.body.total, all.body.kinds);
      const one1 = await call('GET', '/tasks?limit=1', { token: T.mgr });
      ok('item 134: a 1-row call still brings the full tab counts (Projects page: Tasks + Changes)',
        one1.body.items.length === 1 && one1.body.kinds.task === tk.body.total && one1.body.kinds.change === ch.body.total, one1.body.kinds);
      ok('kind lists never mix', ch.body.items.every((x) => x.kind === 'change') && tk.body.items.every((x) => x.kind === 'task'));
      const td = await call('GET', `/tasks/${task.id}`, { token: T.mgr });
      ok('task detail says kind "change"', td.body.kind === 'change', td.body.kind);
      const wrd = await call('GET', `/work-requests/${wr.id}`, { token: T.pmt });
      const wt = (wrd.body.tasks || []).find((x) => x.id === task.id) || {};
      ok('project page: its tasks carry kind (this one "change") + row_version', wt.kind === 'change' && wt.row_version > 0 && 'completed_at' in wt, wt);
      const wc = (wrd.body.changes || []).find((x) => x.task_id === task.id) || {};
      ok('project page: the change round is listed apart (reason, round 2, current, by whom) and the task stays in tasks with changes_count',
        wc.reason === 'Change tagline' && wc.revision_no === 2 && wc.current === true && wc.requested_by_name && /^CR-/.test(wc.change_no)
        && wt.changes_count === 1, { wc, cc: wt.changes_count });
      const cr0 = (td.body.changes || [])[0] || {};
      ok('task detail lists the change: who asked, reason, deadline, current round, files array',
        cr0.current === true && cr0.reason === 'Change tagline' && cr0.requested_by_name && cr0.deadline === null /* V03 C4: no deadline from the PMT */ && /^CR-/.test(cr0.change_no)
        && Array.isArray(cr0.files) && Array.isArray(cr0.types), cr0);
      const turn = await call('GET', '/tasks?kind=change&turn=mine', { token: T.mgr });
      ok('changeTurn counts the change waiting for the manager', turn.body.kinds.changeTurn >= 1 && turn.body.items.some((x) => x.id === task.id), turn.body.kinds);
    }
    r = await act('mgr', 'accept_change'); ok('V03 U1: accept a change without person + deadline -> 400', r.status === 400, r.body);
    r = await act('mgr', 'accept_change', { assigneeUserId: U.art2 }); ok('V03 U1: accept a change without a deadline -> 400, nothing saved', r.status === 400
      && (await q('SELECT status FROM tasks WHERE id = ?', [task.id]))[0].status === 'CHANGES_REQUESTED', r.body);
    {
      // picker (user 2026-12-08): who did this task before comes first, flags for leave / has it now
      const pk = await call('GET', `/work-requests/${wr.id}/assignees?taskId=${task.id}`, { token: T.mgr });
      const first = (pk.body.items || [])[0] || {};
      ok('picker: the artist who did the task comes first ("worked_on"), every row has on_leave / has_it_now',
        pk.status === 200 && first.id === U.art && first.worked_on === true && pk.body.items.every((x) => typeof x.on_leave === 'boolean' && typeof x.has_it_now === 'boolean'), pk.body.items);
      ok('item 92: the artist of the last round is marked is_last (the change picker selects them), only one',
        first.is_last === true && pk.body.items.filter((x) => x.is_last).length === 1, pk.body.items.map((x) => [x.name, x.is_last]));
    }
    r = await act('mgr', 'accept_change', { assigneeUserId: U.art2, deadline: FAR, complexity: 'medium' }); ok('accept + person + deadline in one step -> ASSIGNED', r.body.to === 'ASSIGNED', r.body);
    {
      const [row] = await q("SELECT c.status, DATE_FORMAT(c.deadline, '%Y-%m-%d') AS cd, DATE_FORMAT(r.deadline, '%Y-%m-%d') AS rd, c.accepted_at FROM change_requests c JOIN task_revisions r ON r.id = c.revision_id WHERE c.task_id = ? ORDER BY c.id DESC LIMIT 1", [task.id]);
      const codes = (await q("SELECT transition_code AS c FROM status_history WHERE entity_type = 'task' AND entity_id = ? ORDER BY id DESC LIMIT 2", [task.id])).map((x) => x.c).join();
      ok('V03 U1: the deadline is on the change, both steps are in the log, the PMT hears the delivery date', row.status === 'IN_PROGRESS' && row.cd === FAR && row.rd === FAR && row.accepted_at
        && codes === 'assign_change,accept_change' && (await q("SELECT title FROM notifications WHERE recipient_user_id = ? AND event_code = 'CHANGE_REQUEST.ACCEPTED' ORDER BY id DESC LIMIT 1", [U.pmt]))[0].title.includes('ready on'), { row, codes });
    }
    {
      // user 2026-12-08: changes to another artist; the first artist keeps read access, is told, logs say who
      const old = T.art;
      const od = await call('GET', `/tasks/${task.id}`, { token: old });
      ok('old artist still opens the task: my_part "former", now with the new artist', od.status === 200 && od.body.my_part === 'former' && od.body.now_with === 'art2', { s: od.status, p: od.body.my_part, w: od.body.now_with });
      const oc = await call('GET', `/tasks/${task.id}/comments`, { token: old });
      const of = await call('GET', `/tasks/${task.id}/attachments`, { token: old });
      const owr = await call('GET', `/work-requests/${wr.id}`, { token: old });
      ok('...and its comments, files and the project', oc.status === 200 && of.status === 200 && owr.status === 200, [oc.status, of.status, owr.status]);
      const os = await call('POST', `/tasks/${task.id}/transitions/submit`, { token: old, body: { rowVersion: od.body.row_version, comment: 'x' } });
      ok('...but cannot act on it (submit -> 403 / 422)', os.status === 403 || os.status === 422, os.body);
      const [on] = await q("SELECT title FROM notifications WHERE recipient_user_id = ? AND event_code = 'TASK.REASSIGNED' AND task_id = ? ORDER BY id DESC LIMIT 1", [U.art, task.id]);
      ok('old artist is told where it went', on && /given to art2/.test(on.title), on);
      const md = await call('GET', `/tasks/${task.id}`, { token: T.mgr });
      const hc = (md.body.history || []).filter((x) => x.transition_code === 'assign_change').pop() || {};
      const js = (v) => (typeof v === 'string' ? JSON.parse(v) : v) || {};
      ok('log: changes given to art2, taken from art, first done by art', js(hc.given_to).name === 'art2' && js(hc.taken_from).name === 'art' && js(hc.first_by).name === 'art', hc);
      const pd = await call('GET', `/tasks/${task.id}`, { token: T.pmt });
      ok('PMT history has no artist names in the hand-over', !(pd.body.history || []).some((x) => x.given_to || x.taken_from || x.first_by), (pd.body.history || []).filter((x) => x.given_to));
      const pk2 = await call('GET', `/work-requests/${wr.id}/assignees?taskId=${task.id}`, { token: T.mgr });
      ok('picker now: art2 "has it now", art "worked on" it', pk2.body.items.some((x) => x.id === U.art2 && x.has_it_now) && pk2.body.items.some((x) => x.id === U.art && x.worked_on && !x.has_it_now), pk2.body.items);
      ok('item 92: after the change went to art2, art2 is now the last one (next change selects art2)', pk2.body.items[0].id === U.art2 && pk2.body.items[0].is_last
        && !pk2.body.items.some((x) => x.id === U.art && x.is_last), pk2.body.items.map((x) => [x.name, x.is_last]));
    }
    T.art = T.art2;
    r = await act('art', 'artist_accept'); ok('new artist accepts', r.body.to === 'ARTIST_ACCEPTED', r.body);
    r = await act('art', 'start'); r = await act('art', 'submit', { link: 'https://example.com/work', comment: 'New tagline' });
    ok('R2 first submission -> R2.S1 (same task id)', r.body.versionLabel === 'R2.S1', r.body);
    r = await act('mgr', 'manager_approve'); r = await act('pmt', 'pmt_approve');
    ok('PMT final approval -> COMPLETED', r.body.to === 'COMPLETED', r.body);
    [w] = await q('SELECT status, row_version FROM work_requests WHERE id = ?', [wr.id]);
    ok('request COMPLETED automatically (1 done + 1 cancelled)', w.status === 'COMPLETED', w);
    const [cr] = await q('SELECT status FROM change_requests WHERE task_id = ?', [task.id]);
    ok('change request RESOLVED', cr.status === 'RESOLVED', cr);

    console.log('\n-- read APIs + history');
    r = await call('GET', `/tasks/${task.id}`, { token: T.pmt });
    ok('task detail (PMT): 2 revisions, only the 2 forwarded submissions, 4 decisions (no manager rework)', r.status === 200 && r.body.revisions.length === 2 && r.body.submissions.length === 2 && r.body.decisions.length === 4,
      r.body && { rev: r.body.revisions && r.body.revisions.length, sub: r.body.submissions && r.body.submissions.length, dec: r.body.decisions && r.body.decisions.length });
    { const m = await call('GET', `/tasks/${task.id}`, { token: T.mgr });
      ok('task detail (manager): 3 submissions, 5 decisions', m.body.submissions.length === 3 && m.body.decisions.length === 5, { sub: m.body.submissions.length, dec: m.body.decisions.length }); }
    ok('task history has every step', r.body.history.length >= 13, r.body.history && r.body.history.map((h) => h.transition_code));
    r = await call('GET', '/tasks', { token: T.art2 });
    ok('artist list shows only own tasks', r.status === 200 && r.body.items.length === 1 && r.body.items[0].id === task.id, r.body);
    r = await call('GET', '/work-requests', { token: T.other });
    ok('manager of other division sees 0 requests', r.status === 200 && r.body.items.length === 0, r.body);
    r = await call('GET', '/work-requests', { token: T.pmt });
    ok('PMT sees own division request', r.body.items.length === 1, r.body);
    r = await call('GET', `/work-requests/${wr.id}`, { token: T.mgr });
    ok('request detail with tasks + managers + history', r.status === 200 && r.body.tasks.length === 2 && r.body.managers.length === 1, r.body);
    r = await call('GET', '/notifications', { token: T.pmt });
    ok('PMT has notifications (bell)', r.status === 200 && r.body.items.length > 0, r.body);
    r = await call('POST', `/notifications/${r.body.items[0].id}/read`, { token: T.pmt });
    ok('notification marked read', r.body.ok === true, r.body);
    r = await call('GET', '/workflow', { token: T.pmt });
    ok('workflow definitions for UI', r.status === 200 && r.body.states.length === 27, r.body && r.body.states && r.body.states.length);
    r = await call('GET', '/nope', { token: T.pmt });
    ok('unknown API route -> 404 JSON', r.status === 404 && r.body.error.code === 'NOT_FOUND', r.body);

    console.log('\n-- comments');
    r = await call('POST', `/work-requests/${wr.id}/comments`, { token: T.pmt, body: { body: 'Please use the new logo' } });
    ok('PMT comments on the request', r.status === 201 && r.body.visibility === 'all_parties', r.body);
    const c1 = r.body;
    const [cn] = await q("SELECT COUNT(*) n FROM notifications WHERE event_code = 'COMMENT.CREATED' AND recipient_user_id = ?", [U.mgr]);
    ok('manager notified about the comment (2 = this one + the artist question earlier)', cn.n === 2, cn);
    r = await call('POST', `/work-requests/${wr.id}/comments`, { token: T.pmt, body: { body: 'secret', visibility: 'internal' } });
    ok('PMT cannot post internal comments (403)', r.status === 403, r.body);
    r = await call('POST', `/tasks/${task.id}/comments`, { token: T.art2, body: { body: 'Client logo is low-res', visibility: 'internal' } });
    ok('assigned artist posts an internal task comment', r.status === 201 && r.body.visibility === 'internal', r.body);
    const cInt = r.body;
    const [cp] = await q("SELECT COUNT(*) n FROM notifications WHERE event_code = 'COMMENT.CREATED' AND recipient_user_id = ? AND dedupe_key LIKE ?", [U.pmt, `%comment:${cInt.id}:%`]);
    ok('internal comment never notifies PMT', cp.n === 0, cp);
    r = await call('POST', `/tasks/${task.id}/comments`, { token: T.mgr, body: { body: 'Looks good so far' } });
    const cMgr = r.body;
    r = await call('GET', `/tasks/${task.id}/comments`, { token: T.pmt });
    ok('PMT sees task comments without the internal one', r.status === 200 && r.body.items.length === 1 && !r.body.items.some((c) => c.visibility === 'internal') && r.body.canPostInternal === false, r.body);
    r = await call('GET', `/tasks/${task.id}/comments`, { token: T.mgr });
    ok('manager sees internal comments too (incl. the artist question)', r.status === 200 && r.body.items.length === 3 && r.body.canModerate === true, r.body);
    r = await call('GET', `/tasks/${task.id}/comments`, { token: T.art3 });
    ok('artist not on the task cannot read its comments (403)', r.status === 403, r.body);
    r = await call('GET', `/work-requests/${wr.id}/comments`, { token: T.other });
    ok('manager of another division cannot read (403)', r.status === 403, r.body);
    r = await call('POST', `/work-requests/${wr.id}/comments`, { token: T.pmt, body: { body: 'reply', parentCommentId: cInt.id } });
    ok('PMT cannot reply to an internal comment', r.status === 404 || r.status === 400, r.body);
    r = await call('POST', `/work-requests/${wr.id}/comments`, { token: T.mgr, body: { body: 'Noted', parentCommentId: c1.id } });
    ok('manager replies in a thread', r.status === 201, r.body);
    r = await call('PATCH', `/comments/${c1.publicId}`, { token: T.mgr, body: { body: 'changed by someone else' } });
    ok('only the author can edit (403)', r.status === 403, r.body);
    r = await call('PATCH', `/comments/${c1.publicId}`, { token: T.pmt, body: { body: 'Please use the NEW logo (v2)' } });
    ok('author edits, old text kept', r.status === 200 && r.body.editCount === 1, r.body);
    r = await call('GET', `/comments/${c1.publicId}/history`, { token: T.mgr });
    ok('edit history shows the previous text', r.status === 200 && r.body.versions[0].body === 'Please use the new logo', r.body);
    r = await call('POST', `/comments/${cMgr.publicId}/hide`, { token: T.pmt, body: { reason: 'x' } });
    ok('PMT cannot hide comments (403)', r.status === 403, r.body);
    r = await call('POST', `/comments/${cMgr.publicId}/hide`, { token: T.mgr, body: {} });
    ok('hide needs a reason', r.status === 400, r.body);
    r = await call('POST', `/comments/${cMgr.publicId}/hide`, { token: T.mgr, body: { reason: 'Posted on the wrong task' } });
    ok('moderator hides a comment', r.status === 200, r.body);
    r = await call('GET', `/tasks/${task.id}/comments`, { token: T.pmt });
    const hid = r.body.items.find((c) => c.id === cMgr.id);
    ok('hidden comment: row stays, text hidden for non-moderators', hid && hid.hidden === true && hid.body === null, r.body);
    const ce = (await q("SELECT event_code FROM audit_logs WHERE event_code LIKE 'COMMENT.%'")).map((x) => x.event_code);
    ok('COMMENT.CREATED / EDITED / HIDDEN logged', ['COMMENT.CREATED', 'COMMENT.EDITED', 'COMMENT.HIDDEN'].every((c) => ce.includes(c)), ce);

    console.log('\n-- attachments');
    const PDF = Buffer.from('%PDF-1.4\n% test brief\n%%EOF\n');
    const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(200)]);
    const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
    r = await upload(`/work-requests/${wr.id}/attachments`, T.pmt, 'brief.pdf', PDF, { purpose: 'request_brief' });
    ok('PMT uploads a brief (pdf)', r.status === 201 && r.body.purpose === 'request_brief' && r.body.sharedWithPmt === true, r.body);
    const brief = r.body;
    r = await upload(`/tasks/${task.id}/attachments`, T.art2, 'design v1.png', PNG);
    ok('artist uploads a design to the task (not shared with PMT yet)', r.status === 201 && r.body.sharedWithPmt === false, r.body);
    const png = r.body;
    const [row] = await q('SELECT storage_key, checksum_sha256, uploader_side, mime_type FROM attachments WHERE id = ?', [png.id]);
    ok('stored under a random key with sha256 (no user file name on disk)', row.checksum_sha256 === sha(PNG) && /^t1\/wr\d+\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.png$/.test(row.storage_key)
      && fs.existsSync(path.join(UPLOAD_DIR, row.storage_key)) && row.uploader_side === 'artist', row);
    r = await upload(`/tasks/${task.id}/attachments`, T.art2, 'invoice.pdf', Buffer.concat([Buffer.from('MZ'), crypto.randomBytes(100)]));
    ok('renamed .exe (MZ header) refused', r.status === 422 && r.body.error.code === 'UPLOAD_BLOCKED', r.body);
    r = await upload(`/tasks/${task.id}/attachments`, T.art2, 'tool.exe', PNG);
    ok('extension not in allow-list refused', r.status === 422, r.body);
    r = await upload(`/tasks/${task.id}/attachments`, T.art2, 'fake.png', Buffer.from('just some text'));
    ok('content does not match the extension -> refused', r.status === 422, r.body);
    r = await upload(`/tasks/${task.id}/attachments`, T.art2, 'x.png', null);
    ok('no file -> 400', r.status === 400, r.body);
    await root.query("UPDATE tenant_settings SET setting_value = '0.0001' WHERE tenant_id = 1 AND setting_key = 'upload.max_file_mb'");
    require('../../backend/src/services/settings.service').clear();
    r = await upload(`/tasks/${task.id}/attachments`, T.art2, 'big.png', Buffer.concat([PNG, Buffer.alloc(2000)]));
    ok('file over the size limit -> 413', r.status === 413 && r.body.error.code === 'UPLOAD_BLOCKED', r.body);
    await root.query("UPDATE tenant_settings SET setting_value = '100' WHERE tenant_id = 1 AND setting_key = 'upload.max_file_mb'");
    require('../../backend/src/services/settings.service').clear();
    const [ub] = await q("SELECT COUNT(*) n FROM security_events WHERE event_code = 'SECURITY.UPLOAD_BLOCKED'");
    const [uf] = await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'ATTACHMENT.UPLOAD_FAILED'");
    ok('every refusal logged (SECURITY.UPLOAD_BLOCKED + ATTACHMENT.UPLOAD_FAILED)', ub.n === 4 && uf.n === 4, { ub, uf });
    const tmpLeft = fs.existsSync(path.join(UPLOAD_DIR, '.tmp')) ? fs.readdirSync(path.join(UPLOAD_DIR, '.tmp')).length : 0;
    ok('no temp files left behind', tmpLeft === 0, tmpLeft);
    r = await upload(`/tasks/${task.id}/attachments`, T.art3, 'x.png', PNG);
    ok('artist not on the task cannot upload (403)', r.status === 403, r.body);
    r = await upload(`/work-requests/${wr.id}/attachments`, T.pmt, 'x.pdf', PDF, { purpose: 'submission' });
    ok('PMT cannot upload a "submission" file (400)', r.status === 400, r.body);

    r = await call('GET', `/tasks/${task.id}/attachments`, { token: T.pmt });
    ok('PMT does not see unshared creative files', r.status === 200 && !r.body.items.some((a) => a.id === png.id), r.body);
    r = await call('GET', `/attachments/${png.publicId}/download`, { token: T.pmt });
    ok('PMT cannot download an unshared file (404)', r.status === 404, r.body);
    let dl = await fetch(`${base}/attachments/${png.publicId}/download`, { headers: { Authorization: `Bearer ${T.mgr}` } });
    const got = Buffer.from(await dl.arrayBuffer());
    ok('manager downloads: same bytes, sent as attachment', dl.status === 200 && got.equals(PNG) && /^attachment;/.test(dl.headers.get('content-disposition'))
      && dl.headers.get('x-content-type-options') === 'nosniff', { status: dl.status, cd: dl.headers.get('content-disposition') });
    const [dd] = await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code = 'DATA.ATTACHMENT_DOWNLOADED' AND resource_id = ?", [String(png.id)]);
    ok('download logged (DATA.ATTACHMENT_DOWNLOADED)', dd.n === 1, dd);
    {
      // file preview in place (user 2026-12-08): ?inline=1 for safe types only, logged as a preview
      const pv = await fetch(`${base}/attachments/${png.publicId}/download?inline=1`, { headers: { Authorization: `Bearer ${T.mgr}` } });
      const pb = Buffer.from(await pv.arrayBuffer());
      ok('preview: inline, image/png, same bytes, nosniff', pv.status === 200 && pb.equals(PNG) && /^inline;/.test(pv.headers.get('content-disposition'))
        && pv.headers.get('content-type').startsWith('image/png') && pv.headers.get('x-content-type-options') === 'nosniff', { status: pv.status, cd: pv.headers.get('content-disposition') });
      const [dp] = await q("SELECT access_type FROM data_access_logs WHERE event_code = 'DATA.ATTACHMENT_DOWNLOADED' AND resource_id = ? ORDER BY id DESC LIMIT 1", [String(png.id)]);
      ok('preview logged with access_type "view" (download stays "download")', dp && dp.access_type === 'view', dp);
    }
    r = await call('POST', `/attachments/${png.publicId}/share`, { token: T.art2 });
    ok('artist cannot share with PMT (403)', r.status === 403, r.body);
    r = await call('POST', `/attachments/${png.publicId}/share`, { token: T.mgr });
    ok('manager shares the file with PMT', r.status === 200 && r.body.sharedWithPmt === true, r.body);
    const [sn] = await q("SELECT COUNT(*) n FROM notifications WHERE event_code = 'ATTACHMENT.SHARED_WITH_PMT' AND recipient_user_id = ?", [U.pmt]);
    ok('PMT notified about the shared file', sn.n === 1, sn);
    dl = await fetch(`${base}/attachments/${png.publicId}/download`, { headers: { Authorization: `Bearer ${T.pmt}` } });
    ok('PMT can now download it', dl.status === 200, dl.status);
    r = await call('GET', `/work-requests/${wr.id}/attachments`, { token: T.mgr });
    ok('request file list (brief + task file)', r.status === 200 && r.body.items.length === 2, r.body);

    const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    r = await upload(`/tasks/${task.id}/attachments`, T.art2, 'logo.svg', SVG);
    const svg = r.body;
    dl = await fetch(`${base}/attachments/${svg.publicId}/download`, { headers: { Authorization: `Bearer ${T.mgr}` } });
    ok('svg/html never served as a renderable type', dl.status === 200 && dl.headers.get('content-type') === 'application/octet-stream', dl.headers.get('content-type'));
    r = await call('DELETE', `/attachments/${svg.publicId}`, { token: T.pmt, body: { reason: 'x' } });
    ok('PMT cannot delete a creative file (404/403)', r.status === 404 || r.status === 403, r.body);
    r = await call('DELETE', `/attachments/${svg.publicId}`, { token: T.art2, body: {} });
    ok('delete needs a reason', r.status === 400, r.body);
    r = await call('DELETE', `/attachments/${svg.publicId}`, { token: T.art2, body: { reason: 'Wrong file' } });
    ok('uploader soft-deletes own file', r.status === 200, r.body);
    r = await call('GET', `/attachments/${svg.publicId}/download`, { token: T.mgr });
    ok('deleted file -> 404 (row kept)', r.status === 404, r.body);
    const [[sub]] = await root.query('SELECT id FROM submissions WHERE task_id = ? ORDER BY id DESC LIMIT 1', [task.id]);
    r = await upload(`/tasks/${task.id}/attachments`, T.art2, 'final.png', PNG, { purpose: 'submission', submissionId: String(sub.id) });
    ok('file linked to a submission', r.status === 201 && r.body.purpose === 'submission', r.body);
    r = await call('DELETE', `/attachments/${r.body.publicId}`, { token: T.art2, body: { reason: 'oops' } });
    // item 226 (user 2026-12-31): the artist may now delete a delivered file of their own (with a reason); only the last file of a delivery without a link stays (409)
    ok('226: a delivered file: the artist deletes it now (200), or 409 LAST_FILE when it is the only one', r.status === 200 || (r.status === 409 && JSON.stringify(r.body).includes('LAST_FILE')), r.body);

    const [[att0]] = await root.query('SELECT * FROM attachments WHERE id = ?', [brief.id]);
    const evilId = crypto.randomUUID();
    await root.query(`INSERT INTO attachments (tenant_id, public_id, work_request_id, purpose, original_name, storage_key, upload_status, uploaded_by, uploader_side, shared_with_pmt)
                      VALUES (1, ?, ?, 'other', 'passwd', '../../../../etc/passwd', 'UPLOADED', ?, 'manager', 1)`, [evilId, att0.work_request_id, U.mgr]);
    r = await call('GET', `/attachments/${evilId}/download`, { token: T.mgr });
    const [pt] = await q("SELECT COUNT(*) n FROM security_events WHERE event_code = 'SECURITY.PATH_TRAVERSAL'");
    ok('storage key outside UPLOAD_DIR refused + SECURITY.PATH_TRAVERSAL', r.status === 400 && pt.n === 1, { body: r.body, pt });
    const ae = (await q("SELECT event_code FROM audit_logs WHERE event_code LIKE 'ATTACHMENT.%'")).map((x) => x.event_code);
    ok('ATTACHMENT.UPLOADED / SHARED_WITH_PMT / DELETED logged', ['ATTACHMENT.UPLOADED', 'ATTACHMENT.SHARED_WITH_PMT', 'ATTACHMENT.DELETED'].every((c) => ae.includes(c)), ae);

    console.log('\n-- admin: users');
    r = await call('POST', '/admin/users', { token: T.mgr, body: { name: 'X', email: 'x@alembic.co.in' } });
    ok('manager cannot create users (403)', r.status === 403, r.body);
    r = await call('POST', '/admin/users', { token: T.admin, body: { name: 'Gmail', email: 'someone@gmail.com' } });
    ok('admin: email outside @alembic.co.in refused (400)', r.status === 400, r.body);
    r = await call('POST', '/admin/users', { token: T.admin, body: { name: 'New Artist', email: 'Newbie@Alembic.co.in', divisionIds: [handling],
      grants: [{ role: 'ARTIST', scopeType: 'division', scopeId: handling, reason: 'joined' }] } });
    ok('admin creates user + division + grant, gets a temporary password once', r.status === 201 && r.body.email === 'newbie@alembic.co.in'
      && /^Dm/.test(r.body.temporaryPassword || '') && r.body.mustChangePassword === true, r.body);
    const nb = r.body;
    r = await call('POST', '/admin/users', { token: T.admin, body: { name: 'Dup', email: 'newbie@alembic.co.in' } });
    ok('duplicate email -> 409', r.status === 409, r.body);
    r = await call('POST', '/admin/users', { token: T.admin, body: { name: 'Bad', email: 'bad@alembic.co.in', temporaryPassword: 'short' } });
    ok('weak temporary password -> 400', r.status === 400, r.body);
    r = await login('newbie', nb.temporaryPassword);
    ok('new user signs in with the temporary password and must change it', r.status === 200 && r.body.mustChangePassword === true, r.body);
    const nbTok = r.body.token;
    const [cl] = await q("SELECT COUNT(*) n FROM audit_logs WHERE entity_type = 'user' AND entity_id = ? AND event_code IN ('USER.CREATED','ACCESS.GRANTED','USER.DIVISION_MEMBER_ADDED')", [nb.id]);
    ok('USER.CREATED + ACCESS.GRANTED + USER.DIVISION_MEMBER_ADDED logged', cl.n === 3, cl);
    const [pl] = await q('SELECT COUNT(*) n FROM audit_logs WHERE CAST(after_data AS CHAR) LIKE ? OR CAST(after_data AS CHAR) LIKE ?', [`%${nb.temporaryPassword}%`, '%$2%']);
    ok('temporary password and hash never in audit_logs', pl.n === 0, pl);

    r = await call('PATCH', `/admin/users/${nb.id}`, { token: T.admin, body: { name: 'New Artist Renamed', phone: '9999' } });
    ok('update profile -> changed fields', r.status === 200 && r.body.changed.join() === 'name,phone', r.body);
    r = await call('PATCH', `/admin/users/${nb.id}`, { token: T.admin, body: { email: 'nb@yahoo.com' } });
    ok('email change to another domain refused', r.status === 400, r.body);
    r = await call('GET', `/admin/users/${nb.id}`, { token: T.admin });
    ok('user detail with grants + divisions', r.status === 200 && r.body.grants.length === 1 && r.body.divisions.length === 1, r.body);
    const [uv] = await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code = 'DATA.USER_VIEWED' AND resource_id = ?", [String(nb.id)]);
    ok('DATA.USER_VIEWED logged', uv.n === 1, uv);
    r = await call('GET', '/admin/users?q=newbie', { token: T.admin });
    ok('admin list + search', r.status === 200 && r.body.total === 1 && r.body.items[0].roles[0] === 'ARTIST', r.body);
    r = await call('GET', '/admin/users', { token: T.mgr });
    ok('manager sees only members of own division', r.status === 200 && r.body.items.every((u) => u.divisions && u.divisions.length) && r.body.items.some((u) => u.id === nb.id), r.body);
    r = await call('GET', '/admin/users/abc', { token: T.admin });
    ok('non-numeric id -> 404', r.status === 404, r.body);

    console.log('\n-- admin: grants');
    r = await call('POST', `/admin/users/${nb.id}/grants`, { token: T.admin, body: { role: 'ARTIST', scopeType: 'tenant' } });
    ok('role at a scope it does not allow -> 400', r.status === 400, r.body);
    r = await call('POST', `/admin/users/${nb.id}/grants`, { token: T.admin, body: { role: 'ARTIST', scopeType: 'division', scopeId: handling } });
    ok('duplicate active grant -> 409', r.status === 409, r.body);
    r = await call('POST', `/admin/users/${nb.id}/grants`, { token: T.admin, body: { role: 'PLATFORM_ADMIN', scopeType: 'platform' } });
    ok('tenant admin cannot grant platform access (403)', r.status === 403, r.body);
    r = await call('POST', `/admin/users/${nb.id}/grants`, { token: T.admin, body: { role: 'VIEWER', scopeType: 'division', scopeId: reqDiv.id, validTo: '2030-01-01' } });
    ok('time-limited VIEWER grant -> 201', r.status === 201, r.body);
    const vg = r.body.id;
    r = await call('POST', `/admin/grants/${vg}/revoke`, { token: T.admin, body: {} });
    ok('revoke without reason -> 400', r.status === 400, r.body);
    r = await call('POST', `/admin/grants/${vg}/revoke`, { token: T.admin, body: { reason: 'Project over' } });
    ok('revoke with reason', r.status === 200, r.body);
    r = await call('GET', `/admin/users/${nb.id}/grants?history=true`, { token: T.admin });
    ok('grant history keeps the revoked row', r.status === 200 && r.body.items.length === 2 && r.body.items.some((g) => g.revoked_at), r.body);
    const [[ag]] = await root.query("SELECT g.id FROM user_role_scopes g JOIN roles r ON r.id = g.role_id WHERE g.user_id = ? AND r.code = 'TENANT_ADMIN'", [U.admin]);
    r = await call('POST', `/admin/grants/${ag.id}/revoke`, { token: T.admin, body: { reason: 'oops' } });
    ok('last Admin grant cannot be revoked (LAST_ADMIN)', r.status === 422 && r.body.error.code === 'LAST_ADMIN', r.body);
    r = await call('POST', `/admin/users/${U.admin}/deactivate`, { token: T.admin, body: { reason: 'x' } });
    ok('cannot deactivate yourself', r.status === 422, r.body);
    r = await call('GET', '/admin/roles', { token: T.admin });
    ok('roles with permissions', r.status === 200 && r.body.items.find((x) => x.code === 'MANAGER').permissions.includes('task.assign'), r.body && r.body.items && r.body.items.length);

    console.log('\n-- admin: status, reset, unlock, delete');
    r = await call('POST', `/admin/users/${nb.id}/reset-password`, { token: T.admin, body: { reason: 'forgot' } });
    ok('admin reset -> new temporary password', r.status === 200 && r.body.temporaryPassword && r.body.temporaryPassword !== nb.temporaryPassword, r.body);
    const nbPw = r.body.temporaryPassword;
    r = await call('GET', '/auth/me', { token: nbTok });
    ok('reset signs the user out everywhere', r.status === 401, r.body);
    r = await call('POST', `/admin/users/${nb.id}/deactivate`, { token: T.admin, body: {} });
    ok('deactivate needs a reason', r.status === 400, r.body);
    r = await call('POST', `/admin/users/${nb.id}/deactivate`, { token: T.admin, body: { reason: 'Left the company' } });
    ok('deactivate', r.status === 200 && r.body.status === 'inactive', r.body);
    r = await login('newbie', nbPw);
    ok('inactive user cannot sign in (ACCOUNT_INACTIVE)', r.status === 403 && r.body.error.code === 'ACCOUNT_INACTIVE', r.body);
    r = await call('POST', `/admin/users/${nb.id}/activate`, { token: T.admin, body: {} });
    ok('activate', r.status === 200 && r.body.status === 'active', r.body);
    r = await call('POST', `/admin/users/${U.lock}/unlock`, { token: T.admin });
    ok('unlock', r.status === 200, r.body);
    r = await login('lockme');
    ok('unlocked user signs in', r.status === 200, r.body);
    const [ue] = await q("SELECT COUNT(*) n FROM auth_events WHERE event_code = 'AUTH.ACCOUNT_UNLOCKED' AND user_id = ?", [U.lock]);
    ok('AUTH.ACCOUNT_UNLOCKED logged', ue.n === 1, ue);
    r = await call('DELETE', `/admin/users/${nb.id}`, { token: T.admin, body: { reason: 'Duplicate account' } });
    ok('soft delete revokes grants', r.status === 200 && r.body.grantsRevoked === 1, r.body);
    const [du] = await q('SELECT deleted_at IS NOT NULL d, status FROM users WHERE id = ?', [nb.id]);
    ok('row kept with deleted_at (never hard-deleted)', du.d === 1 && du.status === 'inactive', du);
    r = await call('GET', `/admin/users/${nb.id}`, { token: T.admin });
    ok('deleted user -> 404', r.status === 404, r.body);

    console.log('\n-- admin: master data');
    r = await call('GET', '/admin/master/departments', { token: T.art });
    ok('artist cannot open admin master data (403)', r.status === 403, r.body);
    r = await call('GET', '/admin/master/planets', { token: T.admin });
    ok('unknown master type -> 404', r.status === 404, r.body);
    r = await call('POST', '/admin/master/departments', { token: T.admin, body: { name: 'Test Dept' } });
    ok('create department', r.status === 201, r.body);
    const dep = r.body;
    r = await call('POST', '/admin/master/divisions', { token: T.admin, body: { name: 'Test Div' } });
    ok('division without departmentId -> 400', r.status === 400, r.body);
    r = await call('POST', '/admin/master/divisions', { token: T.admin, body: { name: 'Test Div', departmentId: dep.id, divisionKind: 'creative' } });
    ok('create division', r.status === 201, r.body);
    const dv = r.body;
    r = await call('POST', '/admin/master/divisions', { token: T.admin, body: { name: 'Test Div', departmentId: dep.id } });
    ok('duplicate name -> 409', r.status === 409, r.body);
    r = await call('PATCH', `/admin/master/divisions/${dv.id}`, { token: T.admin, body: { code: 'TD', description: 'for tests' } });
    ok('update division', r.status === 200 && r.body.changed.length === 2, r.body);
    r = await call('PUT', `/admin/master/request-types/${rtd.request_type_id}/divisions`, { token: T.admin, body: { divisionIds: [handling, dv.id] } });
    ok('request type routed to two divisions', r.status === 200 && r.body.changed === true, r.body);
    r = await call('GET', '/reference/request-types', { token: T.pmt2 });
    const rtRef = r.body.items.find((x) => x.id === rtd.request_type_id);
    ok('reference list for dropdowns (any user) incl. routing', r.status === 200 && rtRef && rtRef.divisionIds.includes(dv.id), r.body);
    r = await call('POST', `/admin/master/divisions/${dv.id}/deactivate`, { token: T.admin, body: { reason: 'Merged' } });
    ok('deactivate division', r.status === 200 && r.body.status === 'inactive', r.body);
    r = await call('GET', '/reference/divisions', { token: T.art });
    ok('inactive division hidden from dropdowns', r.status === 200 && !r.body.items.some((x) => x.id === dv.id), r.body);
    r = await call('PUT', `/admin/master/request-types/${rtd.request_type_id}/divisions`, { token: T.admin, body: { divisionIds: [handling] } });
    const oe = await q("SELECT event_code FROM audit_logs WHERE event_code LIKE 'ORG.%' OR event_code = 'CATALOG.MAPPING_CHANGED'");
    const oc = oe.map((x) => x.event_code);
    ok('ORG.* and CATALOG.MAPPING_CHANGED logged', ['ORG.DEPARTMENT_CREATED', 'ORG.DIVISION_CREATED', 'ORG.DIVISION_UPDATED', 'ORG.DIVISION_DEACTIVATED',
      'CATALOG.MAPPING_CHANGED'].every((c) => oc.includes(c)), oc);

    console.log('\n-- admin: manager handover');
    r = await call('POST', '/admin/users', { token: T.admin, body: { name: 'New Manager', email: 'mgr2@alembic.co.in', temporaryPassword: PW,
      divisionIds: [handling], grants: [{ role: 'MANAGER', scopeType: 'division', scopeId: handling }] } });
    const m2 = r.body;
    await root.query('UPDATE users SET must_change_password = 0 WHERE id = ?', [m2.id]);
    r = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Handover test' } });
    const hwr = r.body;
    await call('POST', `/work-requests/${hwr.id}/transitions/accept`, { token: T.mgr, body: { rowVersion: 1 } });
    r = await call('POST', `/work-requests/${hwr.id}/tasks`, { token: T.mgr, body: { title: 'Handover task', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: U.art, deadline: FAR } });
    const htk = r.body;
    r = await call('POST', '/admin/handovers', { token: T.admin, body: { fromUserId: U.mgr, toUserId: U.art, scopeId: handling, reason: 'x' } });
    ok('successor without a manager role -> 422', r.status === 422 && r.body.error.code === 'SUCCESSOR_NO_ACCESS', r.body);
    r = await call('POST', '/admin/handovers', { token: T.admin, body: { fromUserId: U.mgr, toUserId: m2.id, scopeId: handling } });
    ok('handover without reason -> 400', r.status === 400, r.body);
    r = await call('POST', '/admin/handovers', { token: T.admin, body: { fromUserId: U.mgr, toUserId: m2.id, scopeType: 'division', scopeId: handling, reason: 'Manager moved to Video team' } });
    ok('handover draft lists pending items', r.status === 201 && r.body.itemsTotal >= 2, r.body);
    const ho = r.body;
    r = await call('POST', '/admin/handovers', { token: T.admin, body: { fromUserId: U.mgr, toUserId: m2.id, scopeId: handling, reason: 'again' } });
    ok('second draft for same manager + scope -> 409', r.status === 409, r.body);
    r = await call('GET', `/admin/handovers/${ho.id}`, { token: T.admin });
    ok('draft detail with items', r.status === 200 && r.body.items.some((i) => i.item_type === 'task_responsibility' && i.task_id === htk.id), r.body);
    r = await call('POST', `/admin/handovers/${ho.id}/complete`, { token: T.admin });
    ok('handover completed', r.status === 200 && r.body.status === 'COMPLETED' && r.body.itemsTransferred >= 2 && r.body.grantsRevoked === 1, r.body);
    const [tk2] = await q('SELECT responsible_manager_id FROM tasks WHERE id = ?', [htk.id]);
    const [wm] = await q('SELECT COUNT(*) n FROM work_request_managers WHERE work_request_id = ? AND manager_user_id = ? AND released_at IS NULL AND handover_id = ?', [hwr.id, m2.id, ho.id]);
    const [wo] = await q('SELECT COUNT(*) n FROM work_request_managers WHERE work_request_id = ? AND manager_user_id = ? AND released_at IS NULL', [hwr.id, U.mgr]);
    ok('task + request now belong to the successor, old row released', tk2.responsible_manager_id === m2.id && wm.n === 1 && wo.n === 0, { tk2, wm, wo });
    r = await call('GET', '/tasks', { token: T.mgr });
    ok('old manager lost access to the division (grant revoked)', r.status === 403 || (r.status === 200 && r.body.items.length === 0), r.body);
    const m2t = (await login('mgr2')).body.token;
    r = await call('GET', `/tasks/${htk.id}`, { token: m2t });
    ok('successor sees the task, including history', r.status === 200, r.body);
    const [hn] = await q("SELECT COUNT(*) n FROM notifications WHERE event_code = 'ACCESS.HANDOVER_COMPLETED' AND recipient_user_id IN (?, ?)", [m2.id, U.mgr]);
    const [hs] = await q("SELECT COUNT(*) n FROM status_history WHERE entity_type = 'handover' AND entity_id = ?", [ho.id]);
    const he = (await q("SELECT event_code FROM audit_logs WHERE event_code LIKE 'ACCESS.HANDOVER%'")).map((x) => x.event_code);
    ok('handover notified both managers, status_history + ACCESS.HANDOVER_* logged', hn.n === 2 && hs.n >= 2
      && ['ACCESS.HANDOVER_STARTED', 'ACCESS.HANDOVER_ITEM_TRANSFERRED', 'ACCESS.HANDOVER_COMPLETED'].every((c) => he.includes(c)), { hn, hs, he });
    r = await call('POST', `/admin/handovers/${ho.id}/complete`, { token: T.admin });
    ok('completing twice -> 422', r.status === 422, r.body);
    r = await call('POST', '/admin/handovers', { token: T.admin, body: { fromUserId: m2.id, toUserId: U.admin, scopeType: 'division', scopeId: handling, reason: 'trial' } });
    r = await call('POST', `/admin/handovers/${r.body.id}/cancel`, { token: T.admin, body: { reason: 'Not needed' } });
    ok('cancel a draft handover', r.status === 200 && r.body.status === 'CANCELLED', r.body);

    { // ---------------- workers (own scope)
    console.log('\n-- workers: outbox -> email');
    const ctxu = require('../../backend/src/utils/context');
    const dbu = require('../../backend/src/utils/db');
    const envc = require('../../backend/src/config/env');
    const mailer = require('../../backend/src/services/mail.service');
    const notifySvc = require('../../backend/src/services/notify.service');
    const outbox = require('../../backend/src/worker/outbox');
    const scheduler = require('../../backend/src/worker/scheduler');
    const worker = require('../../backend/src/worker');
    const sent = []; let failNext = 0;
    mailer.setTransport({ sendMail: async (m) => {
      if (failNext > 0) { failNext--; const e = new Error('421 Service not available, try later'); e.responseCode = 421; throw e; }
      sent.push(m); return { messageId: `<t${sent.length}@test.invalid>` };
    } });
    const drainAll = async () => { let n = 0; let k; do { k = await outbox.drain(50); n += k; } while (k); return n; };
    let seq = 0;
    const notifyOne = async (uid, eventCode = 'COMMENT.CREATED', title = 'Test notification') => {
      const id = 900000 + (++seq);
      await ctxu.run({ correlationId: ctxu.newId(), tenantId: 1 }, () => dbu.tx((t) => notifySvc.toUsers(t, { tenantId: 1, actorId: null, userIds: [uid],
        eventCode, entityType: 'test', entityId: id, version: 1, title, linkPath: `/tasks/${id}` })));
      const [n] = await q('SELECT * FROM notifications WHERE dedupe_key = ?', [`${eventCode}:test:${id}:v1:u${uid}`]);
      const [o] = await q("SELECT * FROM outbox_jobs WHERE job_type = 'notification.deliver' AND aggregate_id = ?", [n.id]);
      return { n, o };
    };
    const notif = async (id) => (await q('SELECT * FROM notifications WHERE id = ?', [id]))[0];
    const obx = async (id) => (await q('SELECT * FROM outbox_jobs WHERE id = ?', [id]))[0];

    const [pend] = await q("SELECT COUNT(*) n FROM outbox_jobs WHERE status = 'PENDING'");
    const handled = await drainAll();
    const [after] = await q("SELECT SUM(status = 'PENDING') p, SUM(status = 'DONE') d FROM outbox_jobs");
    ok('worker drains the whole backlog (every PENDING row -> DONE)', handled === pend.n && handled > 5 && Number(after.p) === 0, { handled, pend, after });
    const [ns] = await q("SELECT COUNT(*) n, SUM(status = 'SENT') s, SUM(status = 'SKIPPED') k FROM notifications");
    ok('each notification ends SENT or SKIPPED', Number(ns.s) + Number(ns.k) === ns.n && Number(ns.s) > 0, ns);
    ok('one mail per SENT notification, all to @alembic.co.in', sent.length === Number(ns.s) && sent.every((m) => /@alembic\.co\.in$/.test(m.to)), sent.length);
    const [dl] = await q("SELECT COUNT(*) n, SUM(recipient_masked LIKE '%***@alembic.co.in') masked, SUM(recipient_masked LIKE '%pmt@%' OR recipient_masked LIKE '%mgr@%') plain FROM notification_deliveries WHERE status = 'SENT'");
    ok('one delivery row per mail, address masked', dl.n === sent.length && Number(dl.masked) === dl.n && Number(dl.plain) === 0, dl);
    const tmail = sent.find((m) => m.subject && /^Task assigned/i.test(m.subject));
    ok('subject from the template; html has escaped text + "View task" link', tmail && tmail.html.includes('View task') && tmail.html.includes('href="https://dmap.test/digilabs/dmap/tasks/') && !/<script/i.test(tmail.html),
      tmail && { s: tmail.subject });
    ok('item 50: email template = logo + heading + project card + next step, logo/banner sent as inline images', tmail
      && tmail.html.includes('New task for you') && /Project<\/td>/.test(tmail.html) && tmail.html.includes('Next step') && tmail.html.includes('cid:dmap-logo@alembicdigilabs')
      && (tmail.attachments || []).map((a) => a.cid).sort().join() === 'dmap-banner@alembicdigilabs,dmap-logo@alembicdigilabs'
      && /Next step: Open the task/.test(tmail.text), tmail && { a: (tmail.attachments || []).length });
    const [jr] = await q("SELECT COUNT(*) n FROM job_runs WHERE queue_name = 'outbox' AND status = 'SUCCEEDED'");
    const [aus] = await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'NOTIFICATION.SENT'");
    ok('job_runs row per attempt + NOTIFICATION.SENT audit per mail', jr.n === handled && aus.n === sent.length, { jr, aus });
    ok('draining again does nothing', (await drainAll()) === 0);
    // item 62 (user 2026-12-10): the PMT gets email only when the manager accepts or sends approved work; the rest stays in the bell
    {
      const ALLOWED = require('../../backend/src/worker/notifications').PMT_EMAIL_EVENTS; // item 94 widened the list
      const pm = await q(`SELECT n.event_code, n.status, n.skip_reason FROM notifications n JOIN work_requests w ON w.id = n.work_request_id
                           WHERE n.recipient_user_id = w.requester_user_id`);
      const sentPm = pm.filter((r) => r.status === 'SENT');
      ok('item 62: PMT emails only for accept + forwarded work; other steps SKIPPED pmt_in_app_only (bell still has them)',
        sentPm.length > 0 && sentPm.every((r) => ALLOWED.includes(r.event_code)) && sentPm.some((r) => r.event_code === 'WORK_REQUEST.ACCEPTED')
        && pm.some((r) => r.skip_reason === 'pmt_in_app_only'), { sent: [...new Set(sentPm.map((r) => r.event_code))], skipped: [...new Set(pm.filter((r) => r.skip_reason === 'pmt_in_app_only').map((r) => r.event_code))] });
      const [mg] = await q(`SELECT SUM(n.event_code = 'WORK_REQUEST.CREATED' AND n.status = 'SENT') AS created, SUM(n.event_code = 'TASK.SUBMITTED' AND n.status = 'SENT') AS submitted,
                                   SUM(n.event_code = 'TASK.ASSIGNED' AND n.status = 'SENT') AS assigned FROM notifications n`);
      ok('item 62: manager gets mail on new request + submit, artist on assign', Number(mg.created) > 0 && Number(mg.submitted) > 0 && Number(mg.assigned) > 0, mg);
      // item 94 (user 2026-12-14): every step of the flow mails the person who must act next
      const st = await q(`SELECT n.event_code, n.status, n.skip_reason, (n.recipient_user_id = w.requester_user_id) AS to_pmt
                            FROM notifications n JOIN work_requests w ON w.id = n.work_request_id`);
      const sentTo = (code, pmt) => st.some((r) => r.event_code === code && r.status === 'SENT' && Number(r.to_pmt) === (pmt ? 1 : 0));
      const flow = { new_request_to_manager: sentTo('WORK_REQUEST.CREATED', false), task_to_artist: sentTo('TASK.ASSIGNED', false),
        submit_to_manager: sentTo('TASK.SUBMITTED', false), approved_to_pmt: sentTo('REVIEW.MANAGER_APPROVED', true),
        accepted_request_to_pmt: sentTo('WORK_REQUEST.ACCEPTED', true) };
      ok('item 94: mail at each step: new request -> manager, task -> artist, submit -> manager, approved -> PMT, accepted -> PMT',
        Object.values(flow).every(Boolean), flow);
      const acc = st.filter((r) => r.event_code === 'TASK.ACCEPTED');
      ok('item 94: small step "artist accepted" stays in the bell (SKIPPED bell_only), no email', acc.length > 0 && acc.every((r) => r.status === 'SKIPPED'),
        [...new Set(acc.map((r) => r.skip_reason))]);
    }

    console.log('\n-- workers: skip rules');
    await root.query("INSERT INTO notification_preferences (user_id, event_code, channel, is_enabled) VALUES (?, 'COMMENT.CREATED', 'email', 0)", [U.art3]);
    let x = await notifyOne(U.art3); await drainAll();
    ok('user opted out -> SKIPPED opted_out, no mail', (await notif(x.n.id)).skip_reason === 'opted_out' && (await obx(x.o.id)).status === 'DONE', await notif(x.n.id));
    envc.mail.allowList.push('pmt@alembic.co.in');
    x = await notifyOne(U.art2); await drainAll();
    const al = await notif(x.n.id);
    const y = await notifyOne(U.pmt); const before = sent.length; await drainAll();
    ok('UAT allow list: others SKIPPED not_in_allow_list, listed address gets mail', al.skip_reason === 'not_in_allow_list' && (await notif(y.n.id)).status === 'SENT' && sent.length === before + 1, al);
    envc.mail.allowList.length = 0;
    envc.mail.enabled = false;
    x = await notifyOne(U.art2); await drainAll();
    ok('MAIL_DELIVERY_ENABLED=false -> SKIPPED mail_disabled', (await notif(x.n.id)).skip_reason === 'mail_disabled');
    ok('item 133: mail OFF -> no email job is queued at all (nothing can be sent later), bell row kept', !x.o && x.n.status === 'SKIPPED' && x.n.channel === 'in_app', x.o);
    // item 95: mail OFF / allow list / no SMTP host are shown in the terminal, without any .env value
    {
      const st = require('../../backend/src/utils/startupStatus');
      const outW = []; const outL = []; const w0 = console.warn; const l0 = console.log;
      console.warn = (m) => outW.push(String(m)); console.log = (m) => outL.push(String(m));
      let offP; let onP; let alP; let noHostP; const host0 = envc.mail.host;
      try {
        offP = st.mailLines('t');
        envc.mail.enabled = true; envc.mail.host = 'smtp.example.test'; onP = st.mailLines('t');
        envc.mail.allowList.push('x@y.test'); alP = st.mailLines('t'); envc.mail.allowList.length = 0;
        envc.mail.host = ''; noHostP = st.mailLines('t');
      } finally { console.warn = w0; console.log = l0; envc.mail.host = host0; }
      const all = outW.concat(outL).join('\n');
      ok('item 95: terminal says MAIL IS OFF / Mail: ON / allow list / SMTP_HOST empty, never a .env value',
        offP.includes('mail_off') && /MAIL IS OFF/.test(outW.join('\n')) && onP.length === 0 && outL.some((m) => m.includes('Mail: ON'))
        && alP.includes('allow_list') && noHostP.includes('smtp_missing') && !all.includes('smtp.example.test') && !all.includes('x@y.test'),
        { offP, onP, alP, noHostP });
    }
    envc.mail.enabled = true;
    await root.query("UPDATE notification_templates SET is_active = 0 WHERE code = 'task.assigned' AND channel = 'email'");
    x = await notifyOne(U.art2, 'TASK.ASSIGNED'); await drainAll();
    ok('template switched off -> SKIPPED template_inactive', (await notif(x.n.id)).skip_reason === 'template_inactive');
    await root.query("UPDATE notification_templates SET is_active = 1 WHERE code = 'task.assigned' AND channel = 'email'");
    await root.query("UPDATE users SET status = 'inactive' WHERE id = ?", [U.lock]);
    x = await notifyOne(U.lock); await drainAll();
    ok('inactive user -> SKIPPED inactive_user', (await notif(x.n.id)).skip_reason === 'inactive_user');
    const [sk] = await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'NOTIFICATION.SKIPPED' AND JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.reason')) IN ('opted_out','not_in_allow_list','mail_disabled','template_inactive','inactive_user')");
    ok('NOTIFICATION.SKIPPED audit with the reason', sk.n >= 5, sk);

    console.log('\n-- workers: retry, back-off, dead, manual retry');
    failNext = 1;
    x = await notifyOne(U.pmt2); await drainAll();
    let o = await obx(x.o.id);
    const [bo] = await q('SELECT TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(3), available_at) s FROM outbox_jobs WHERE id = ?', [x.o.id]);
    const [fd] = await q("SELECT status, smtp_code, attempt_no FROM notification_deliveries WHERE notification_id = ?", [x.n.id]);
    ok('SMTP error -> outbox FAILED, retry in ~1 min, delivery FAILED 421', o.status === 'FAILED' && o.attempts === 1 && bo.s > 30 && bo.s <= 60
      && fd.status === 'FAILED' && fd.smtp_code === '421' && (await notif(x.n.id)).status === 'FAILED', { o, bo, fd });
    const [rs] = await q("SELECT COUNT(*) n FROM job_runs WHERE outbox_job_id = ? AND status = 'RETRY_SCHEDULED'", [x.o.id]);
    const [jf] = await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code IN ('JOB.FAILED','NOTIFICATION.FAILED') AND entity_id IN (?, ?)", [x.o.id, x.n.id]);
    ok('job_runs RETRY_SCHEDULED + JOB.FAILED + NOTIFICATION.FAILED written', rs.n === 1 && jf.n === 2, { rs, jf });
    ok('not picked again before its time', (await drainAll()) === 0);
    await root.query('UPDATE outbox_jobs SET available_at = UTC_TIMESTAMP(3) WHERE id = ?', [x.o.id]);
    await drainAll();
    const [d2] = await q("SELECT attempt_no, status FROM notification_deliveries WHERE notification_id = ? ORDER BY attempt_no DESC LIMIT 1", [x.n.id]);
    ok('second attempt succeeds -> DONE / SENT, delivery attempt 2', (await obx(x.o.id)).status === 'DONE' && (await notif(x.n.id)).status === 'SENT' && d2.attempt_no === 2 && d2.status === 'SENT', d2);

    failNext = 99;
    x = await notifyOne(U.pmt2, 'COMMENT.CREATED', 'Will die');
    await root.query('UPDATE outbox_jobs SET max_attempts = 2 WHERE id = ?', [x.o.id]);
    await drainAll(); await root.query('UPDATE outbox_jobs SET available_at = UTC_TIMESTAMP(3) WHERE id = ?', [x.o.id]); await drainAll();
    o = await obx(x.o.id);
    const [dd] = await q("SELECT SUM(event_code = 'JOB.DEAD') j, SUM(event_code = 'NOTIFICATION.DEAD') n FROM audit_logs WHERE event_code IN ('JOB.DEAD','NOTIFICATION.DEAD') AND entity_id IN (?, ?)", [x.o.id, x.n.id]);
    const [ew] = await q("SELECT COUNT(*) n FROM error_logs WHERE source = 'worker'");
    ok('after max_attempts -> DEAD + JOB.DEAD + NOTIFICATION.DEAD + error_logs(worker)', o.status === 'DEAD' && o.attempts === 2 && Number(dd.j) === 1 && Number(dd.n) === 1 && ew.n >= 2, { o: o.status, dd, ew });
    failNext = 0;
    const deadId = x.o.id; const deadNotif = x.n.id;

    r = await call('GET', '/admin/jobs/outbox?status=DEAD', { token: T.admin });
    ok('admin lists DEAD outbox rows with counts', r.status === 200 && r.body.items.some((i) => i.id === deadId) && r.body.counts.DEAD >= 1, r.body && r.body.counts);
    r = await call('GET', '/admin/jobs/outbox?status=BOGUS', { token: T.admin });
    ok('bad status filter -> 400', r.status === 400, r.body);
    r = await call('GET', `/admin/jobs/outbox/${deadId}`, { token: T.admin });
    ok('outbox detail: 2 attempts in runs + 2 deliveries', r.status === 200 && r.body.runs.length === 2 && r.body.deliveries.length === 2 && r.body.lastError, r.body && { runs: r.body.runs, d: r.body.deliveries });
    r = await call('GET', '/admin/jobs/outbox', { token: T.pmt2 });
    ok('PMT cannot see jobs (403)', r.status === 403, r.body);
    r = await call('GET', '/admin/jobs/outbox', { token: T.mgr2 || T.other });
    ok('division manager cannot see jobs (403, tenant scope needed)', r.status === 403, r.body);
    r = await call('POST', `/admin/jobs/outbox/${deadId}/retry`, { token: T.admin, body: { reason: 'SMTP fixed' } });
    ok('admin retries a DEAD job -> PENDING, attempts reset', r.status === 200 && r.body.status === 'PENDING' && (await obx(deadId)).attempts === 0 && (await notif(deadNotif)).status === 'QUEUED', r.body);
    const [rm] = await q("SELECT reason, actor_user_id, JSON_UNQUOTE(JSON_EXTRACT(before_data, '$.status')) b FROM audit_logs WHERE event_code = 'JOB.RETRIED_MANUALLY' AND entity_id = ?", [deadId]);
    ok('JOB.RETRIED_MANUALLY with reason, actor, before status', rm && rm.reason === 'SMTP fixed' && rm.actor_user_id === U.admin && rm.b === 'DEAD', rm);
    await drainAll();
    ok('retried job is delivered', (await obx(deadId)).status === 'DONE' && (await notif(deadNotif)).status === 'SENT');
    r = await call('POST', `/admin/jobs/outbox/${deadId}/retry`, { token: T.admin, body: {} });
    ok('retrying a DONE job -> 409 NOT_RETRYABLE', r.status === 409 && r.body.error.code === 'NOT_RETRYABLE', r.body);
    r = await call('POST', '/admin/jobs/outbox/abc/retry', { token: T.admin, body: {} });
    ok('non-numeric id -> 404', r.status === 404, r.body);
    r = await call('GET', '/admin/jobs/deliveries?status=FAILED', { token: T.admin });
    ok('deliveries list: FAILED attempts, masked', r.status === 200 && r.body.items.length >= 3 && r.body.items.every((d) => d.recipient_masked.includes('***')), r.body && r.body.total);

    console.log('\n-- item 158: email log for the admin');
    {
      const G = (p, tok = T.admin) => call('GET', p, { token: tok });
      r = await G('/admin/email-log?limit=200');
      ok('158: admin lists every email with name + full address (not masked) and a status label', r.status === 200 && r.body.items.length > 5
        && r.body.items.every((i) => i.to_email && !i.to_email.includes('***') && i.status_label) && r.body.total >= r.body.items.length, r.body && r.body.total);
      ok('158: not-sent ones are listed too (mail off, bell only ...)', r.body.items.some((i) => i.status === 'SKIPPED' && /^Not sent|^Bell only|^In CC/.test(i.status_label)), r.body.items.map((i) => i.status_label).slice(0, 10));
      r = await G('/admin/email-log', T.pmt2); const r2 = await G('/admin/email-log', T.mgr2 || T.other);
      ok('158: requester and manager cannot open it (403)', r.status === 403 && r2.status === 403, { a: r.status, b: r2.status });
      r = await G('/admin/email-log?status=bogus');
      ok('158: bad status filter -> 400', r.status === 400, r.status);
      const [pn] = await q("SELECT wr.request_no FROM notifications n JOIN work_requests wr ON wr.id = n.work_request_id ORDER BY n.id LIMIT 1");
      r = await G(`/admin/email-log?project=${encodeURIComponent(pn.request_no)}&limit=200`);
      ok('158: filter by project', r.status === 200 && r.body.items.length >= 1 && r.body.items.every((i) => i.request_no === pn.request_no), r.body.items && r.body.items.length);
      r = await G('/admin/email-log?person=pmt2&status=sent&limit=200');
      ok('158: filter by person + status sent', r.status === 200 && r.body.items.length >= 1 && r.body.items.every((i) => i.status === 'SENT' && /pmt2/.test(i.to_email)), r.body.items && r.body.items.length);
      r = await G('/admin/email-log?sort=to&dir=asc&limit=200');
      const names = r.body.items.map((i) => String(i.to_name || '').toLowerCase());
      ok('158: sort by "To" A-Z', r.status === 200 && names.every((nm, i) => i === 0 || names[i - 1] <= nm), names.slice(0, 5));
      // a failed email: still retried by D-Map -> "Send again" waits; after the last try -> sent again (logged)
      const fx = await notifyOne(U.pmt2, 'COMMENT.CREATED', 'Email log failure'); failNext = 1; await drainAll();
      r = await G(`/admin/email-log/${fx.n.id}`);
      ok('158: one email: status Failed, its tries, content (subject + html), can send again', r.status === 200 && r.body.status === 'FAILED' && r.body.attempts.length === 1
        && r.body.attempts[0].smtp_code === '421' && r.body.content && r.body.content.subject && /<html|<table/i.test(r.body.content.html) && r.body.can_resend === true, r.body && { s: r.body.status, a: r.body.attempts });
      ok('183: email preview shows the logo + banner (data: images, no cid: left); the real mail keeps cid:', r.body.content && /src="data:image\/jpeg;base64,/.test(r.body.content.html)
        && !/cid:dmap-/.test(r.body.content.html) && require('../../backend/src/email-templates').attachmentsFor('<img src="cid:dmap-logo@alembicdigilabs">').length === 1,
        r.body.content && (r.body.content.html.match(/src="[^"]{0,40}/g) || []).slice(0, 4));
      r = await call('POST', `/admin/email-log/${fx.n.id}/resend`, { token: T.admin, body: {} });
      ok('158: send again without a reason -> 400', r.status === 400, r.status);
      r = await call('POST', `/admin/email-log/${fx.n.id}/resend`, { token: T.pmt2, body: { reason: 'x' } });
      ok('158: a requester cannot send again (403)', r.status === 403, r.status);
      await root.query("UPDATE outbox_jobs SET status = 'PROCESSING' WHERE id = ?", [fx.o.id]);
      r = await call('POST', `/admin/email-log/${fx.n.id}/resend`, { token: T.admin, body: { reason: 'SMTP is back' } });
      ok('158: while the worker is on it -> 409 STILL_TRYING', r.status === 409 && r.body.error.code === 'STILL_TRYING', r.body);
      await root.query("UPDATE outbox_jobs SET status = 'DEAD' WHERE id = ?", [fx.o.id]);
      r = await call('POST', `/admin/email-log/${fx.n.id}/resend`, { token: T.admin, body: { reason: 'SMTP is back' } });
      const [rl] = await q("SELECT reason FROM audit_logs WHERE event_code = 'JOB.RETRIED_MANUALLY' AND entity_id = ? ORDER BY id DESC LIMIT 1", [fx.o.id]);
      await drainAll();
      ok('158: send again -> queued, logged with the reason, delivered', r.status === 200 && rl && /SMTP is back/.test(rl.reason) && (await notif(fx.n.id)).status === 'SENT', { b: r.body, rl });
      r = await call('POST', `/admin/email-log/${fx.n.id}/resend`, { token: T.admin, body: { reason: 'again' } });
      ok('158: a sent email cannot be sent again (422 NOT_FAILED)', r.status === 422 && r.body.error.code === 'NOT_FAILED', r.status);
      const xr = await fetch(`${base}/admin/email-log/export?status=sent`, { headers: { Authorization: `Bearer ${T.admin}` } });
      const xb = Buffer.from(await xr.arrayBuffer());
      ok('158: Excel download (xlsx file)', xr.status === 200 && /spreadsheetml/.test(xr.headers.get('content-type')) && xb.slice(0, 2).toString() === 'PK' && Number(xr.headers.get('x-export-rows')) >= 1, xr.status);
      const [lg] = await q("SELECT SUM(access_type = 'search') s, SUM(access_type = 'view') v, SUM(access_type = 'export') e FROM data_access_logs WHERE resource_type = 'email_log'");
      ok('158: searching, opening and exporting the email log are logged', Number(lg.s) >= 4 && Number(lg.v) >= 1 && Number(lg.e) === 1, lg);
    }

    const mj = await q("INSERT INTO outbox_jobs (tenant_id, job_type, payload, dedupe_key) VALUES (1, 'mystery.job', JSON_OBJECT(), 'test:mystery')");
    await drainAll();
    ok('unknown job type -> DEAD at once (no endless retry)', (await obx(mj.insertId)).status === 'DEAD' && (await obx(mj.insertId)).attempts === 1);

    console.log('\n-- workers: two workers at once, crashed worker');
    const many = []; for (let i = 0; i < 10; i++) many.push(await notifyOne(U.pmt2, 'COMMENT.CREATED', `Bulk ${i}`));
    const sentBefore = sent.length;
    const [c1, c2] = await Promise.all([outbox.drain(10), outbox.drain(10)]);
    const [dup] = await q(`SELECT COUNT(*) n, COUNT(DISTINCT outbox_job_id) d FROM job_runs WHERE outbox_job_id IN (${many.map(() => '?').join(',')})`, many.map((m) => m.o.id));
    ok('two parallel drains share the work, nothing sent twice (SKIP LOCKED)', c1 + c2 === 10 && sent.length === sentBefore + 10 && dup.n === 10 && dup.d === 10, { c1, c2, dup });
    x = await notifyOne(U.pmt2, 'COMMENT.CREATED', 'Crashed');
    await root.query("UPDATE outbox_jobs SET status = 'PROCESSING', locked_by = 'dead-host:1', locked_at = UTC_TIMESTAMP(3) - INTERVAL 20 MINUTE, attempts = 1 WHERE id = ?", [x.o.id]);
    const rel = await outbox.releaseStale();
    ok('row held by a crashed worker is released after 10 min', rel === 1 && (await obx(x.o.id)).status === 'FAILED', rel);

    console.log('\n-- workers: scheduled jobs');
    const now0 = new Date();
    let ran = await scheduler.tick(now0);
    const [nn] = await q('SELECT COUNT(*) n, SUM(next_run_at > UTC_TIMESTAMP(3)) fut FROM scheduled_jobs WHERE is_enabled = 1');
    ok('first tick only schedules (next_run_at set in the future), runs nothing', ran.length === 0 && nn.n >= 6 && Number(nn.fut) === nn.n, { ran, nn });
    const [ta] = await q("SELECT next_run_at FROM scheduled_jobs WHERE code = 'task_auto_start'");
    ok('task_auto_start next run = 00:01 IST = 18:31 UTC', /18:31:00/.test(String(ta.next_run_at)), ta);

    // a task accepted by the artist with a start date in the past
    r = await login('mgr2'); const tM2 = r.body.token;
    r = await call('POST', '/work-requests', { token: T.pmt2, body: { ...wrBody, title: 'Auto start test' } });
    const awr = r.body;
    await call('POST', `/work-requests/${awr.id}/transitions/accept`, { token: tM2, body: { rowVersion: 1 } });
    r = await call('POST', `/work-requests/${awr.id}/tasks`, { token: tM2, body: { title: 'Starts by itself', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: U.art3, deadline: FAR, startDate: '2026-01-05' } });
    ok('B-13: a start date in the past is refused (400)', r.status === 400 && /past/.test(JSON.stringify(r.body)), r.body);
    r = await call('POST', `/work-requests/${awr.id}/tasks`, { token: tM2, body: { title: 'Starts by itself', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: U.art3, deadline: FAR } });
    const atk = r.body;
    await root.query("UPDATE tasks SET start_date = '2026-01-05' WHERE id = ?", [atk.id]); // a planned day that has passed
    await root.query("UPDATE task_revisions SET start_date = '2026-01-05' WHERE task_id = ?", [atk.id]);
    r = await call('POST', `/tasks/${atk.id}/transitions/artist_accept`, { token: T.art3, body: { rowVersion: 1 } });
    ok('setup: task ARTIST_ACCEPTED with start date in the past', r.status === 200 && r.body.to === 'ARTIST_ACCEPTED', r.body);
    await root.query("UPDATE scheduled_jobs SET next_run_at = UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE WHERE code = 'task_auto_start'");
    ran = await scheduler.tick(new Date());
    const [atr] = await q('SELECT status FROM tasks WHERE id = ?', [atk.id]);
    const [ash] = await q("SELECT actor_user_id, actor_type, transition_code FROM status_history WHERE entity_type = 'task' AND entity_id = ? ORDER BY id DESC LIMIT 1", [atk.id]);
    ok('item 212: due tick runs task_auto_start but it starts nothing (auto start off): task stays ARTIST_ACCEPTED', ran.some((j) => j.code === 'task_auto_start' && j.processed === 0) && atr.status === 'ARTIST_ACCEPTED'
      && ash.transition_code === 'artist_accept', { ran, atr, ash });
    const [sr] = await q(`SELECT r.status, r.items_processed, r.run_key, r.duration_ms, r.summary FROM scheduled_job_runs r JOIN scheduled_jobs j ON j.id = r.scheduled_job_id
                           WHERE j.code = 'task_auto_start' ORDER BY r.id DESC LIMIT 1`);
    ok('scheduled_job_runs: SUCCEEDED, 0 items, "auto start is off" logged, run key = code + slot', sr.status === 'SUCCEEDED' && sr.items_processed === 0 && /auto start is off/.test(JSON.stringify(sr.summary)) && /^task_auto_start:0:/.test(sr.run_key), sr);
    r = await call('POST', `/tasks/${atk.id}/transitions/start`, { token: T.art3, body: { rowVersion: (await q('SELECT row_version FROM tasks WHERE id = ?', [atk.id]))[0].row_version } });
    const [asd] = await q("SELECT status, DATE_FORMAT(start_date, '%Y-%m-%d') AS s FROM tasks WHERE id = ?", [atk.id]);
    ok('item 212: the artist starts it by hand after the planned date; start = today (item 68)', r.status === 200 && asd.status === 'IN_PROGRESS' && asd.s === new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10), { b: r.body, asd });
    ran = await scheduler.tick(new Date());
    ok('next tick does not run it again (next slot is in the future)', !ran.some((j) => j.code === 'task_auto_start'), ran);
    const [jobRow] = await q("SELECT * FROM scheduled_jobs WHERE code = 'task_auto_start'");
    const slot = new Date(String(sr.run_key.split(':0:')[1]).replace(' ', 'T') + 'Z');
    const again = await scheduler.runJob(jobRow, { slot });
    ok('same slot from a second process is skipped (unique run_key)', again.skipped === 'already_running_elsewhere', again);

    await root.query(`INSERT INTO user_role_scopes (tenant_id, user_id, role_id, scope_type, scope_id, valid_from, valid_to)
                      SELECT 1, ?, id, 'division', ?, UTC_TIMESTAMP(3) - INTERVAL 2 DAY, UTC_TIMESTAMP(3) - INTERVAL 1 HOUR FROM roles WHERE tenant_id IS NULL AND code = 'PMT'`, [U.art3, reqDiv.id]);
    const [gx] = await q('SELECT id FROM user_role_scopes WHERE user_id = ? AND valid_to IS NOT NULL ORDER BY id DESC LIMIT 1', [U.art3]);
    await scheduler.runNow('role_grant_expiry');
    const [gy] = await q('SELECT revoked_at = valid_to AS closed, revoke_reason FROM user_role_scopes WHERE id = ?', [gx.id]);
    const [ge] = await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'ACCESS.GRANT_EXPIRED' AND entity_id = ? AND actor_type = 'scheduler'", [U.art3]);
    ok('role_grant_expiry closes grants past valid_to + ACCESS.GRANT_EXPIRED', Number(gy.closed) === 1 && ge.n === 1, { gy, ge });

    await root.query("UPDATE user_sessions SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE WHERE user_id = ? AND revoked_at IS NULL", [U.fresh]);
    const sc1 = await scheduler.runNow('session_cleanup');
    const [se] = await q("SELECT COUNT(*) n FROM user_sessions WHERE user_id = ? AND revoke_reason = 'expired'", [U.fresh]);
    ok('session_cleanup marks expired sessions', sc1.processed >= 1 && se.n >= 1, { sc1, se });

    const before2 = (await q("SELECT COUNT(*) n FROM notifications WHERE event_code = 'PMT.REVIEW_PENDING_REMINDER'"))[0].n;
    const pr1 = await scheduler.runNow('pmt_review_reminder'); const pr2 = await scheduler.runNow('pmt_review_reminder');
    const after2 = (await q("SELECT COUNT(*) n FROM notifications WHERE event_code = 'PMT.REVIEW_PENDING_REMINDER'"))[0].n;
    ok('PMT reminder: at most one per PMT per day (second run adds nothing)', !pr1.error && !pr2.error && after2 - before2 === pr1.processed - 0 && after2 === before2 + pr1.processed, { before2, after2, pr1, pr2 });

    const orig = scheduler.JOBS.idempotency_cleanup;
    scheduler.JOBS.idempotency_cleanup = async () => { throw new Error('boom in job'); };
    const fj = await scheduler.runNow('idempotency_cleanup');
    scheduler.JOBS.idempotency_cleanup = orig;
    const [fr] = await q('SELECT status, error_message FROM scheduled_job_runs WHERE id = ?', [fj.runId]);
    const [fe] = await q("SELECT COUNT(*) n FROM error_logs WHERE source = 'scheduler' AND message LIKE '%boom in job%'");
    ok('a failing job: run FAILED with the error, JOB.FAILED, error_logs(scheduler)', fr.status === 'FAILED' && /boom/.test(fr.error_message) && fe.n === 1, { fr, fe });
    ok('idempotency_cleanup runs', !(await scheduler.runNow('idempotency_cleanup')).error);

    console.log('\n-- workers: admin jobs API');
    r = await call('GET', '/admin/jobs/scheduled', { token: T.admin });
    const sj = r.body && r.body.items;
    ok('admin lists scheduled jobs with last run', r.status === 200 && sj.length >= 7 && sj.find((j) => j.code === 'task_auto_start').last_status, sj && sj.map((j) => [j.code, j.last_status]));
    const purgeJob = sj.find((j) => j.code === 'log_retention_purge');
    const sessJob = sj.find((j) => j.code === 'session_cleanup');
    r = await call('POST', `/admin/jobs/scheduled/${purgeJob.id}/run`, { token: T.admin, body: { reason: 'check purge' } });
    const [pc] = await q('SELECT COUNT(*) n FROM log_retention_policies WHERE tenant_id = 1');
    ok('admin "run now" log_retention_purge (sp_purge_logs per policy, own tenant)', r.status === 200 && r.body.processed === pc.n && r.body.failed === 0 && !r.body.error, r.body);
    const [rn] = await q("SELECT JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.action')) a, actor_user_id FROM audit_logs WHERE event_code = 'JOB.RETRIED_MANUALLY' AND entity_type = 'scheduled_job' ORDER BY id DESC LIMIT 1");
    ok('run now logged as JOB.RETRIED_MANUALLY (action run_now)', rn.a === 'run_now' && rn.actor_user_id === U.admin, rn);
    r = await call('POST', `/admin/jobs/scheduled/${sessJob.id}/run`, { token: T.admin, body: {} });
    ok('tenant admin cannot run a platform-wide job (403)', r.status === 403, r.body);
    r = await call('POST', `/admin/jobs/scheduled/${purgeJob.id}/run`, { token: T.pmt2, body: {} });
    ok('PMT cannot run jobs (403)', r.status === 403, r.body);
    r = await call('GET', `/admin/jobs/scheduled/${purgeJob.id}/runs`, { token: T.admin });
    ok('run history of a job (manual flag in summary)', r.status === 200 && r.body.items[0].status === 'SUCCEEDED' && r.body.items[0].summary.manual === true, r.body && r.body.items[0]);
    r = await call('GET', '/admin/jobs/scheduled/99999/runs', { token: T.admin });
    ok('unknown job -> 404', r.status === 404, r.body);

    ok('worker.pass() (one full loop: tick + drain) runs clean', await worker.pass().then(() => true, () => false));
    const [leak2] = await q("SELECT COUNT(*) n FROM notification_deliveries WHERE recipient_masked REGEXP '^[a-z0-9]{3,}@'");
    ok('no full email address in delivery log', leak2.n === 0, leak2);
    }

    { // ---------------- admin log viewer (own scope)
    console.log('\n-- log viewer: audit');
    const [ins] = await root.query(`INSERT INTO users (tenant_id, public_id, name, email, password_hash, status) VALUES (1, UUID(), 'auditor', 'auditor@alembic.co.in', ?, 'active')`, [hash]);
    await root.query(`INSERT INTO user_role_scopes (tenant_id, user_id, role_id, scope_type, scope_id) SELECT 1, ?, id, 'tenant', 0 FROM roles WHERE tenant_id IS NULL AND code = 'AUDITOR'`, [ins.insertId]);
    const tAud = (await login('auditor')).body.token;
    const sensitive = (await q('SELECT code FROM audit_event_types WHERE is_sensitive = 1')).map((x) => x.code);
    const views = async (code, uid) => (await q('SELECT COUNT(*) n FROM data_access_logs WHERE event_code = ? AND user_id = ?', [code, uid]))[0].n;

    let v0 = await views('DATA.AUDIT_LOG_VIEWED', U.admin);
    r = await call('GET', '/admin/logs/audit?limit=20', { token: T.admin });
    ok('admin lists the audit log (newest first, total, window)', r.status === 200 && r.body.total > 50 && r.body.items.length === 20
      && r.body.items[0].occurred_at >= r.body.items[19].occurred_at && r.body.from && r.body.to, r.body && { total: r.body.total });
    const [vw] = await q("SELECT record_count, access_type, resource_type, JSON_EXTRACT(filters, '$.limit') lim, user_role_code FROM data_access_logs WHERE event_code = 'DATA.AUDIT_LOG_VIEWED' AND user_id = ? ORDER BY id DESC LIMIT 1", [U.admin]);
    ok('viewing is itself logged: DATA.AUDIT_LOG_VIEWED with filters + row count', (await views('DATA.AUDIT_LOG_VIEWED', U.admin)) === v0 + 1
      && vw.record_count === 20 && vw.access_type === 'search' && vw.resource_type === 'audit_log' && vw.user_role_code === 'TENANT_ADMIN', vw);
    r = await call('GET', '/admin/logs/audit?eventCode=TASK.ASSIGNED,TASK.ACCEPTED', { token: T.admin });
    ok('filter: eventCode (comma list)', r.status === 200 && r.body.total >= 2 && r.body.items.every((i) => ['TASK.ASSIGNED', 'TASK.ACCEPTED'].includes(i.event_code)), r.body && r.body.total);
    r = await call('GET', `/admin/logs/audit?workRequestId=${wr.id}&limit=200`, { token: T.admin });
    ok('filter: workRequestId', r.status === 200 && r.body.total >= 10 && r.body.items.every((i) => i.work_request_id === wr.id), r.body && r.body.total);
    r = await call('GET', '/admin/logs/audit?q=Banner', { token: T.admin });
    ok('search q (entity label / reason / actor)', r.status === 200 && r.body.total >= 1, r.body && r.body.total);
    r = await call('GET', '/admin/logs/audit?q=%25', { token: T.admin });
    ok('q "%" is a literal, not a wildcard', r.status === 200 && r.body.total === 0, r.body && r.body.total);
    r = await call('GET', '/admin/logs/audit?from=2020-01-01&to=2020-01-31', { token: T.admin });
    ok('time window in the past -> nothing', r.status === 200 && r.body.total === 0, r.body);
    r = await call('GET', '/admin/logs/audit?taskId=abc', { token: T.admin });
    ok('bad number filter -> 400', r.status === 400, r.body);
    r = await call('GET', '/admin/logs/audit?from=2026-12-10&to=2026-12-01', { token: T.admin });
    ok('from after to -> 400', r.status === 400, r.body);
    r = await call('GET', '/admin/logs/audit?from=2024-01-01&to=2026-01-01', { token: T.admin });
    ok('window over 366 days -> 400', r.status === 400, r.body);
    r = await call('GET', '/admin/logs/audit?from=yesterday', { token: T.admin });
    ok('bad date -> 400', r.status === 400, r.body);

    await root.query(`INSERT INTO audit_logs (tenant_id, event_code, category, action, division_id, entity_label) VALUES
                      (1, 'WORK_REQUEST.UPDATED', 'WORK_REQUEST', 'updated', ?, 'MGR-VISIBLE'), (1, 'ACCESS.GRANTED', 'ACCESS', 'granted', ?, 'MGR-SENSITIVE')`, [reqDiv.id, reqDiv.id]);
    r = await call('GET', '/admin/logs/audit?limit=200', { token: T.other });
    const otherItems = r.body && r.body.items;
    ok('division manager: only own division, no sensitive events', r.status === 200 && otherItems.some((i) => i.entity_label === 'MGR-VISIBLE')
      && !otherItems.some((i) => i.entity_label === 'MGR-SENSITIVE')
      && otherItems.every((i) => i.division_id === reqDiv.id && !sensitive.includes(i.event_code)), otherItems && otherItems.slice(0, 3));
    r = await call('GET', '/admin/logs/audit', { token: T.pmt2 });
    ok('PMT cannot read the audit log (403)', r.status === 403, r.body);
    r = await call('GET', '/admin/logs/auth', { token: T.other });
    ok('manager cannot read login / security logs (403)', r.status === 403, r.body);
    r = await call('GET', '/admin/logs/bogus', { token: T.admin });
    ok('unknown log type -> 404', r.status === 404, r.body);

    const [pa] = await q("SELECT id FROM audit_logs WHERE event_code = 'REVIEW.PMT_APPROVED' LIMIT 1");
    r = await call('GET', `/admin/logs/audit/${pa.id}`, { token: T.admin });
    ok('audit detail: before/after/metadata as objects + related rows of the same request', r.status === 200 && r.body.event_code === 'REVIEW.PMT_APPROVED'
      && Array.isArray(r.body.related) && r.body.related.length >= 1 && (r.body.metadata === null || typeof r.body.metadata === 'object'), r.body && { rel: r.body.related });
    const [dv] = await q("SELECT access_type, resource_id FROM data_access_logs WHERE event_code = 'DATA.AUDIT_LOG_VIEWED' AND user_id = ? ORDER BY id DESC LIMIT 1", [U.admin]);
    ok('detail view logged (view + id)', dv.access_type === 'view' && Number(dv.resource_id) === pa.id, dv);
    r = await call('GET', `/admin/logs/audit/${pa.id}`, { token: T.other });
    ok('manager: entry of another division -> 404', r.status === 404, r.body);
    r = await call('GET', '/admin/logs/audit/abc', { token: T.admin });
    ok('non-numeric id -> 404', r.status === 404, r.body);

    // another tenant's rows never show up
    await root.query("INSERT INTO tenants (public_id, code, name) VALUES (UUID(), 'other-co', 'Other Co')");
    const [t2] = await q("SELECT id FROM tenants WHERE code = 'other-co'");
    await root.query("INSERT INTO audit_logs (tenant_id, event_code, category, action, entity_label) VALUES (?, 'USER.CREATED', 'USER', 'created', 'OTHER-TENANT-ROW')", [t2.id]);
    r = await call('GET', '/admin/logs/audit?q=OTHER-TENANT-ROW', { token: T.admin });
    ok('tenant isolation: other tenant rows are invisible', r.status === 200 && r.body.total === 0, r.body && r.body.total);

    console.log('\n-- log viewer: auth / security / api / errors / data access');
    v0 = await views('DATA.SECURITY_LOG_VIEWED', U.admin);
    r = await call('GET', '/admin/logs/auth?eventCode=AUTH.LOGIN_FAILED&failureReason=unknown_user', { token: T.admin });
    ok('auth log: failed logins of unknown users', r.status === 200 && r.body.total >= 1 && r.body.items.every((i) => i.failure_reason === 'unknown_user'), r.body && r.body.total);
    ok('reading it writes DATA.SECURITY_LOG_VIEWED', (await views('DATA.SECURITY_LOG_VIEWED', U.admin)) === v0 + 1);
    r = await call('GET', `/admin/logs/auth?userId=${U.lock}`, { token: T.admin });
    ok('auth log by user (+ user name)', r.status === 200 && r.body.items.some((i) => i.event_code === 'AUTH.ACCOUNT_LOCKED') && r.body.items[0].user_name === 'lockme', r.body && r.body.items[0]);
    r = await call('GET', '/admin/logs/auth?q=outsider', { token: T.admin });
    ok('auth log search by typed email', r.status === 200 && r.body.total >= 1, r.body && r.body.total);
    r = await call('GET', '/admin/logs/security?eventCode=SECURITY.PERMISSION_DENIED', { token: T.admin });
    ok('security log: permission denials with permission code', r.status === 200 && r.body.total >= 1 && r.body.items.some((i) => i.permission_code), r.body && r.body.total);
    r = await call('GET', '/admin/logs/api?statusClass=4xx&limit=200', { token: T.admin });
    ok('api log: 4xx only', r.status === 200 && r.body.total > 0 && r.body.items.every((i) => i.status_code >= 400 && i.status_code < 500), r.body && r.body.total);
    r = await call('GET', '/admin/logs/api?statusClass=9xx', { token: T.admin });
    ok('api log: bad statusClass -> 400', r.status === 400, r.body);
    r = await call('GET', '/admin/logs/api?route=/api/tasks/:id/transitions/:code&method=POST&minMs=0', { token: T.admin });
    ok('api log: route template + method filter', r.status === 200 && r.body.total > 5 && r.body.items.every((i) => i.http_route === '/api/tasks/:id/transitions/:code'), r.body && r.body.total);
    r = await call('GET', '/admin/logs/errors?source=worker,scheduler', { token: T.admin });
    const errItem = r.body && r.body.items[0];
    ok('error log: worker + scheduler errors, no stack in the list', r.status === 200 && r.body.total >= 3 && !('stack' in errItem), r.body && r.body.total);
    r = await call('GET', `/admin/logs/errors/${errItem.id}`, { token: T.admin });
    ok('error detail includes the (redacted) stack', r.status === 200 && typeof r.body.stack === 'string', r.body && r.body.error_class);
    r = await call('GET', `/admin/logs/data-access?eventCode=DATA.AUDIT_LOG_VIEWED&userId=${U.admin}`, { token: T.admin });
    ok('data-access log shows who viewed the logs', r.status === 200 && r.body.total >= 5 && r.body.items[0].filters && typeof r.body.items[0].filters === 'object', r.body && r.body.total);
    r = await call('GET', '/admin/logs/client', { token: T.admin });
    ok('client events list (empty for now)', r.status === 200 && Array.isArray(r.body.items), r.body);
    r = await call('GET', '/admin/logs/security', { token: tAud });
    ok('auditor reads security logs', r.status === 200, r.body);

    console.log('\n-- log viewer: summary, catalog, export');
    r = await call('GET', '/admin/logs/summary?hours=24', { token: T.admin });
    const sm = r.body;
    ok('summary: logins, security, api, errors, jobs', r.status === 200 && sm.logins.failed >= 7 && sm.logins.locked >= 1 && sm.logins.topFailed.length >= 1
      && sm.security.length >= 3 && sm.api.total > 50 && sm.api.c4xx > 0 && sm.errors.length >= 1 && sm.jobs.outbox.DEAD >= 1 && sm.jobs.scheduledRuns >= 3, sm && { l: sm.logins, j: sm.jobs });
    r = await call('GET', '/admin/logs/summary', { token: T.other });
    ok('summary needs tenant scope (manager 403)', r.status === 403, r.body);
    r = await call('GET', '/admin/logs/event-types', { token: T.admin });
    const allTypes = r.body.items;
    r = await call('GET', '/admin/logs/event-types', { token: T.other });
    ok('event catalog: admin sees all, manager no sensitive codes', allTypes.length >= 180 && allTypes.some((e) => e.is_sensitive)
      && r.status === 200 && r.body.items.length < allTypes.length && r.body.items.every((e) => !e.is_sensitive), { all: allTypes.length, mgr: r.body.items && r.body.items.length });

    await root.query("INSERT INTO audit_logs (tenant_id, event_code, category, action, entity_label, reason) VALUES (1, 'USER.UPDATED', 'USER', 'updated', '=HYPERLINK(\"http://evil\")', 'line1\nline2, \"quoted\"')");
    const ex = await fetch(`${base}/admin/logs/audit/export?eventCode=USER.UPDATED&format=csv`, { headers: { Authorization: `Bearer ${T.admin}` } });
    const csv = await ex.text();
    const csvLines = csv.replace(/^﻿/, '').split('\r\n').filter(Boolean);
    ok('CSV export: attachment, header row, one line per row', ex.status === 200 && /text\/csv/.test(ex.headers.get('content-type')) && /attachment; filename="audit-log-/.test(ex.headers.get('content-disposition'))
      && csvLines[0].startsWith('id,occurred_at,event_code') && Number(ex.headers.get('x-export-rows')) >= 1, { st: ex.status, head: csvLines[0] });
    ok('CSV: formula neutralised + quotes / new lines escaped', csv.includes(`"'=HYPERLINK(""http://evil"")"`) && csv.includes('"line1\nline2, ""quoted"""'), csv.slice(0, 600));
    const [xe] = await q("SELECT record_count, export_format, access_type FROM data_access_logs WHERE event_code = 'DATA.AUDIT_LOG_EXPORTED' ORDER BY id DESC LIMIT 1");
    ok('export logged: DATA.AUDIT_LOG_EXPORTED with format + count', xe && xe.export_format === 'csv' && xe.access_type === 'export' && xe.record_count === Number(ex.headers.get('x-export-rows')), xe);
    const ej = await fetch(`${base}/admin/logs/audit/export?format=json&eventCode=TASK.ASSIGNED`, { headers: { Authorization: `Bearer ${tAud}` } });
    const ejb = await ej.json();
    ok('JSON export by the auditor', ej.status === 200 && ejb.items.length >= 1 && ejb.truncated === false, ejb && ejb.items && ejb.items.length);
    r = await call('GET', '/admin/logs/audit/export?format=xml', { token: T.admin });
    ok('export: bad format -> 400', r.status === 400, r.body);
    r = await call('GET', '/admin/logs/audit/export', { token: T.other });
    ok('export needs audit.export (manager 403)', r.status === 403, r.body);

    console.log('\n-- log viewer: retention');
    r = await call('GET', '/admin/logs/retention', { token: T.admin });
    ok('retention policies listed with last purge', r.status === 200 && r.body.items.length === 10 && r.body.items.some((i) => i.last_status === 'SUCCEEDED'), r.body && r.body.items.slice(0, 2));
    r = await call('PATCH', '/admin/logs/retention/api_request_logs', { token: T.admin, body: { retainDays: 10, reason: 'x' } });
    ok('retain less than 30 days -> 400', r.status === 400, r.body);
    r = await call('PATCH', '/admin/logs/retention/api_request_logs', { token: T.admin, body: { retainDays: 120 } });
    ok('retention change without reason -> 400', r.status === 400, r.body);
    r = await call('PATCH', '/admin/logs/retention/api_request_logs', { token: tAud, body: { retainDays: 120, reason: 'Policy' } });
    ok('auditor cannot change retention (403)', r.status === 403, r.body);
    r = await call('PATCH', '/admin/logs/retention/api_request_logs', { token: T.admin, body: { retainDays: 120, reason: 'Keep API logs 4 months' } });
    ok('admin changes retention', r.status === 200 && r.body.retainDays === 120, r.body);
    const [rc] = await q("SELECT reason, JSON_EXTRACT(before_data, '$.retain_days') b, JSON_EXTRACT(after_data, '$.retain_days') a FROM audit_logs WHERE event_code = 'AUDIT.RETENTION_CHANGED' ORDER BY id DESC LIMIT 1");
    ok('AUDIT.RETENTION_CHANGED with before / after + reason', rc && Number(rc.b) === 90 && Number(rc.a) === 120 && rc.reason === 'Keep API logs 4 months', rc);
    r = await call('PATCH', '/admin/logs/retention/api_request_logs', { token: T.admin, body: { legalHold: true, reason: 'Investigation' } });
    const [lh] = await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'AUDIT.LEGAL_HOLD_CHANGED'");
    ok('legal hold on + AUDIT.LEGAL_HOLD_CHANGED', r.status === 200 && r.body.legalHold === true && lh.n === 1, r.body);
    r = await call('PATCH', '/admin/logs/retention/api_request_logs', { token: T.admin, body: { legalHold: true, reason: 'again' } });
    ok('same value again -> 409 NO_CHANGE', r.status === 409 && r.body.error.code === 'NO_CHANGE', r.body);
    r = await call('PATCH', '/admin/logs/retention/not_a_table', { token: T.admin, body: { retainDays: 60, reason: 'x' } });
    ok('unknown log table -> 404', r.status === 404, r.body);
    await require('../../backend/src/worker/scheduler').runNow('log_retention_purge');
    r = await call('GET', '/admin/logs/purge-runs?table=api_request_logs', { token: T.admin });
    ok('purge respects the legal hold (SKIPPED_LEGAL_HOLD) and is listed', r.status === 200 && r.body.items[0].status === 'SKIPPED_LEGAL_HOLD', r.body && r.body.items[0]);
    }

    { // ---------------- leaves (own scope)
    console.log('\n-- leaves');
    const outboxL = require('../../backend/src/worker/outbox');
    const mailL = require('../../backend/src/services/mail.service');
    const envL = require('../../backend/src/config/env');
    const mails = [];
    mailL.setTransport({ sendMail: async (m) => { mails.push(m); return { messageId: `<leave${mails.length}@test.invalid>` }; } });
    const drainL = async () => { let k; do { k = await outboxL.drain(50); } while (k); };
    envL.mail.leaveCc = ['hr-leaves@alembic.co.in'];
    // team: art + art2 are members of the handling division (mgr manages it); othermgr manages reqDiv
    // own users: the earlier handover revoked mgr's grant and TL.a points at art2
    const UL = { a: await mk('lvart', 'ARTIST', 'division', handling), b: await mk('lvart2', 'ARTIST', 'division', handling),
      m: await mk('lvmgr', 'MANAGER', 'division', handling) };
    const TL = {};
    for (const k of ['a', 'b', 'm']) TL[k] = (await login({ a: 'lvart', b: 'lvart2', m: 'lvmgr' }[k])).body.token;
    for (const uid of Object.values(UL)) {
      await root.query('INSERT INTO division_members (tenant_id, user_id, division_id, is_primary) VALUES (1, ?, ?, 1)', [uid, handling]);
    }
    await root.query('INSERT INTO division_members (tenant_id, user_id, division_id, is_primary) VALUES (1, ?, ?, 1)', [U.other, reqDiv.id]);
    const leaveEvents = async (code) => (await q('SELECT COUNT(*) n FROM audit_logs WHERE event_code = ?', [code]))[0].n;

    r = await call('GET', '/leaves/options', { token: TL.a });
    ok('options: day types incl. Optional Leave, reasons', r.status === 200 && r.body.dayTypes.includes('Optional Leave') && r.body.reasons.length === 15, r.body);

    // Mon 2026-12-14 .. Mon 2026-12-21 = 6 working days (weekend not counted)
    r = await call('POST', '/leaves', { token: TL.a, body: { fromDate: '2026-12-14', toDate: '2026-12-21', dayType: 'Full day', leaveType: 'Planned', leaveReason: 'Personal', remark: 'Family trip', backupUserId: UL.b } });
    const l1 = r.body;
    ok('artist records own leave: 6 working days (Sat/Sun not counted), vertical = own division', r.status === 201 && l1.days_count === 6 && l1.user_id === UL.a && l1.vertical, r.body);
    const [c1] = await q("SELECT actor_user_id, entity_type, JSON_EXTRACT(after_data, '$.days_count') d, division_id FROM audit_logs WHERE event_code = 'LEAVE.CREATED' AND entity_id = ?", [l1.id]);
    ok('LEAVE.CREATED with after data + division', c1 && c1.actor_user_id === UL.a && Number(c1.d) === 6 && c1.division_id === handling, c1);

    const before = mails.length;
    await drainL();
    const m1 = mails.slice(before).find((m) => /Leave applied: lvart -/.test(m.subject));
    ok('email: to the employee (even when they recorded it), CC manager + LEAVE_CC_EMAIL', m1 && m1.to === 'lvart@alembic.co.in'
      && m1.cc.includes('lvmgr@alembic.co.in') && m1.cc.includes('hr-leaves@alembic.co.in') && !m1.cc.includes('othermgr@alembic.co.in')
      && /D-Map Leave$/.test(m1.subject) && /Family trip/.test(m1.text), m1 && { to: m1.to, cc: m1.cc, s: m1.subject });
    const [ns] = await q("SELECT n.status, JSON_LENGTH(a.metadata, '$.cc') ccn FROM notifications n JOIN audit_logs a ON a.entity_type = 'notification' AND a.entity_id = n.id AND a.event_code = 'NOTIFICATION.SENT' WHERE n.dedupe_key LIKE ?", [`LEAVE.CREATED:leave:${l1.id}:%`]);
    ok('notification SENT, NOTIFICATION.SENT logs the masked CC list', ns && ns.status === 'SENT' && ns.ccn >= 2, ns);

    r = await call('POST', '/leaves', { token: TL.b, body: { fromDate: '2026-12-16', toDate: '2026-12-18', dayType: 'Half day', leaveReason: 'Medical', backupUserId: UL.m } });
    ok('Half day: one day only (to = from), 0.5 days', r.status === 201 && r.body.to_date === '2026-12-16' && r.body.days_count === 0.5, r.body);
    r = await call('POST', '/leaves', { token: TL.b, body: { fromDate: '2026-12-17', toDate: '2026-12-19', dayType: 'WFH', leaveReason: 'WFH' } });
    ok('WFH longer than 2 days -> 400', r.status === 400, r.body);
    r = await call('POST', '/leaves', { token: TL.b, body: { fromDate: '2026-12-19', dayType: 'Optional Leave', leaveReason: 'Optional', backupUserId: UL.m } });
    ok('item 168: Optional Leave on a Saturday -> 400 (weekend, not an optional holiday)', r.status === 400 && /weekend/.test(JSON.stringify(r.body)), r.body);
    await call('POST', '/holidays', { token: T.admin, body: { date: '2026-12-18', name: 'Test optional day', kind: 'optional' } });
    r = await call('POST', '/leaves', { token: TL.b, body: { fromDate: '2026-12-18', dayType: 'Optional Leave', leaveReason: 'Personal', backupUserId: UL.m } });
    ok('item 168: Optional Leave on an optional holiday -> 1 day, reason Optional', r.status === 201 && r.body.days_count === 1 && r.body.leave_reason === 'Optional', r.body);
    r = await call('POST', '/leaves', { token: TL.b, body: { fromDate: '2026-12-20', toDate: '2026-12-10', dayType: 'Full day' } });
    ok('to before from -> 400', r.status === 400, r.body);
    r = await call('POST', '/leaves', { token: TL.b, body: { fromDate: '2026-02-30', dayType: 'Full day' } });
    ok('impossible date -> 400', r.status === 400, r.body);
    r = await call('POST', '/leaves', { token: TL.b, body: { fromDate: '2026-12-22', dayType: 'Sabbatical' } });
    ok('unknown day type -> 400', r.status === 400, r.body);
    r = await call('POST', '/leaves', { token: TL.b, body: { userId: UL.a, fromDate: '2026-12-22' } });
    ok('artist cannot record a leave for someone else (403)', r.status === 403, r.body);
    r = await call('POST', '/leaves', { token: TL.b, body: { fromDate: '2026-12-22', checkerRemark: 'ok' } });
    ok('checker remark only by a leave admin (400)', r.status === 400, r.body);

    r = await call('POST', '/leaves', { token: TL.m, body: { userId: UL.b, fromDate: '2026-12-23', dayType: 'Short Hours', leaveReason: 'Going Early', informStatus: 'Not Inform' } });
    const l2 = r.body;
    ok('manager records a leave for a team member', r.status === 201 && l2.user_id === UL.b, r.body);
    const [ob2] = await q("SELECT JSON_EXTRACT(metadata, '$.on_behalf') ob, actor_role_code FROM audit_logs WHERE event_code = 'LEAVE.CREATED' AND entity_id = ?", [l2.id]);
    ok('on_behalf + role recorded', [true, 1, 'true'].includes(ob2.ob) && ob2.actor_role_code === 'MANAGER', ob2);
    r = await call('POST', '/leaves', { token: T.other, body: { userId: UL.a, fromDate: '2026-12-23' } });
    ok('manager of another division cannot (403 + SCOPE_VIOLATION)', r.status === 403, r.body);
    r = await call('POST', '/leaves', { token: TL.m, body: { fromDate: '2026-12-03', backupUserId: UL.b } }); // a past day: a leave of today would make lvmgr "away" in the item 146 tests
    const l3 = r.body;
    await drainL();
    const m3 = mails.find((m) => m.to === 'lvmgr@alembic.co.in' && /Leave applied: lvmgr -/.test(m.subject));
    ok('manager own leave: CC only LEAVE_CC_EMAIL', r.status === 201 && m3 && m3.cc.length === 1 && m3.cc[0] === 'hr-leaves@alembic.co.in', m3 && m3.cc);
    r = await call('POST', '/leaves', { token: T.pmt, body: { fromDate: '2026-12-24' } });
    ok('PMT has no leave permission (403)', r.status === 403, r.body);

    r = await call('GET', '/leaves', { token: TL.a });
    ok('own list: only own leaves', r.status === 200 && r.body.total === 1 && r.body.items[0].id === l1.id, r.body && r.body.total);
    r = await call('GET', '/leaves?view=team', { token: TL.a });
    ok('artist team view -> 403', r.status === 403, r.body);
    let dv0 = (await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code = 'DATA.REPORT_VIEWED' AND resource_type = 'leave'"))[0].n;
    r = await call('GET', '/leaves?view=team&limit=50', { token: TL.m });
    const hm = (await q('SELECT user_id FROM division_members WHERE division_id = ? AND valid_to IS NULL', [handling])).map((x) => x.user_id);
    ok('manager team view: own division members + self', r.status === 200 && r.body.items.filter((i) => Object.values(UL).includes(i.user_id)).length === 5
      && r.body.items.every((i) => hm.includes(i.user_id)), r.body && r.body.items.map((i) => i.user_name));
    ok('team view logged (DATA.REPORT_VIEWED, resource leave)', (await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code = 'DATA.REPORT_VIEWED' AND resource_type = 'leave'"))[0].n === dv0 + 1);
    r = await call('GET', '/leaves?view=team', { token: T.other });
    ok('other division manager sees none of them', r.status === 200 && r.body.total === 0, r.body && r.body.total);
    r = await call('GET', `/leaves?view=team&from=2026-12-20&to=2026-12-20&dayType=Full day,WFH`, { token: T.admin });
    ok('admin: window overlap + dayType filter', r.status === 200 && r.body.total === 1 && r.body.items[0].id === l1.id, r.body && r.body.total);
    r = await call('GET', '/leaves?view=team&dayType=Holiday', { token: T.admin });
    ok('bad filter -> 400', r.status === 400, r.body);
    r = await call('GET', '/leaves/users', { token: TL.m });
    ok('people the manager can record leaves for', r.status === 200 && Object.values(UL).every((id) => r.body.items.some((i) => i.id === id)) && !r.body.items.some((i) => i.id === U.pmt), r.body && r.body.items.map((i) => i.name));

    r = await call('GET', `/leaves/${l1.id}`, { token: TL.m });
    ok('detail with history + email status', r.status === 200 && r.body.history.length === 1 && r.body.history[0].event_code === 'LEAVE.CREATED' && r.body.emails[0].status === 'SENT', r.body && r.body.history);
    r = await call('GET', `/leaves/${l1.id}`, { token: T.other });
    ok('another division manager: 404', r.status === 404, r.body);
    r = await call('GET', `/leaves/${l1.id}`, { token: TL.b });
    ok('a colleague (artist): 404', r.status === 404, r.body);

    r = await call('PATCH', `/leaves/${l1.id}`, { token: TL.a, body: { toDate: '2026-12-15', reason: 'Trip shortened' } });
    ok('own leave edited: days recalculated', r.status === 200 && r.body.days_count === 2 && r.body.changed.includes('to_date'), r.body);
    const [u1] = await q("SELECT changed_fields, JSON_EXTRACT(before_data, '$.days_count') b, JSON_EXTRACT(after_data, '$.days_count') a, reason FROM audit_logs WHERE event_code = 'LEAVE.UPDATED' AND entity_id = ?", [l1.id]);
    ok('LEAVE.UPDATED: changed fields only, before / after + reason', u1 && Number(u1.b) === 6 && Number(u1.a) === 2 && u1.reason === 'Trip shortened', u1);
    r = await call('PATCH', `/leaves/${l1.id}`, { token: TL.a, body: { toDate: '2026-12-15' } });
    ok('same values again -> 409 NO_CHANGE', r.status === 409 && r.body.error.code === 'NO_CHANGE', r.body);
    r = await call('PATCH', `/leaves/${l1.id}`, { token: TL.a, body: { userId: UL.b } });
    ok('employee of a leave cannot change (400)', r.status === 400, r.body);
    r = await call('PATCH', `/leaves/${l1.id}`, { token: T.admin, body: { checkerRemark: 'Checked with HR' } });
    ok('admin sets the checker remark', r.status === 200 && r.body.checker_remark === 'Checked with HR', r.body);
    r = await call('PATCH', `/leaves/${l1.id}`, { token: TL.b, body: { remark: 'x' } });
    ok('colleague cannot edit (404)', r.status === 404, r.body);
    const mailsBefore = mails.length; await drainL();
    ok('edits send no new leave email', mails.length === mailsBefore);

    r = await call('DELETE', `/leaves/${l2.id}`, { token: TL.m, body: { reason: 'Entered twice' } });
    ok('manager deletes a team leave', r.status === 200 && r.body.deleted === true, r.body);
    const [d1] = await q("SELECT reason, JSON_EXTRACT(before_data, '$.day_type') dt FROM audit_logs WHERE event_code = 'LEAVE.DELETED' AND entity_id = ?", [l2.id]);
    const [d2] = await q('SELECT deleted_at FROM leaves WHERE id = ?', [l2.id]);
    ok('soft delete + LEAVE.DELETED with before data', d1 && d1.reason === 'Entered twice' && String(d1.dt).replace(/"/g, '') === 'Short Hours' && d2.deleted_at, d1);
    r = await call('GET', `/leaves/${l2.id}`, { token: TL.m });
    ok('deleted leave -> 404', r.status === 404, r.body);
    r = await call('DELETE', `/leaves/${l3.id}`, { token: TL.a });
    ok('artist cannot delete the manager\'s leave (404)', r.status === 404, r.body);

    r = await call('GET', '/leaves/kpis?from=2026-12-01&to=2026-12-31', { token: TL.m });
    ok('KPIs (team scope): totals + breakdowns', r.status === 200 && r.body.total.leaves === 4 && r.body.total.people === 3
      && r.body.byDayType.length >= 3 && r.body.topPeople[0].days >= 1, r.body && r.body.total);
    ok('KPIs logged', (await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code = 'DATA.REPORT_VIEWED' AND resource_type = 'leave_kpis'"))[0].n === 1);
    r = await call('GET', '/leaves/kpis', { token: TL.a });
    ok('artist KPIs -> 403', r.status === 403, r.body);

    await root.query("UPDATE leaves SET remark = '=cmd()' WHERE id = ?", [l1.id]);
    const lx = await fetch(`${base}/leaves/export?format=csv&from=2026-12-01&to=2026-12-31`, { headers: { Authorization: `Bearer ${T.admin}` } });
    const lcsv = await lx.text();
    ok('CSV export: header, rows, formula neutralised', lx.status === 200 && /attachment; filename="leaves-/.test(lx.headers.get('content-disposition'))
      && lcsv.includes('id,user_name,user_email,backup_name,from_date') && lcsv.includes("'=cmd()") && Number(lx.headers.get('x-export-rows')) === 4, lcsv.slice(0, 300));
    const [lxe] = await q("SELECT record_count, export_format FROM data_access_logs WHERE event_code = 'DATA.REPORT_EXPORTED' AND resource_type = 'leave' ORDER BY id DESC LIMIT 1");
    ok('export logged: DATA.REPORT_EXPORTED with count + format', lxe && lxe.record_count === 4 && lxe.export_format === 'csv', lxe);
    r = await call('GET', '/leaves/export?format=xlsx', { token: T.admin });
    ok('export: bad format -> 400', r.status === 400, r.body);
    envL.mail.leaveCc = [];

    console.log('\n-- work reports');
    r = await call('GET', '/work-reports/options', { token: TL.a });
    ok('options: work types, operational tasks, own division, task types', r.status === 200 && r.body.workTypes.length === 3 && r.body.operationalTasks.includes('R&D')
      && r.body.divisions.some((d) => d.id === handling) && r.body.taskTypes.length > 0 && r.body.canUseOperationalVertical === false, r.body && r.body.divisions);
    r = await call('POST', '/work-reports', { token: TL.a, body: { workName: 'Banner set', workType: 'Task', taskTypeId: tt.id, startDate: '2026-12-07', quantity: 5, status: 'Completed' } });
    const w1 = r.body;
    ok('artist logs own work: division + vertical from membership, end = start', r.status === 201 && w1.division_id === handling && w1.vertical && w1.end_date === '2026-12-07', r.body);
    const [wc] = await q("SELECT actor_user_id, division_id, JSON_EXTRACT(after_data, '$.quantity') qn FROM audit_logs WHERE event_code = 'WORK_REPORT.CREATED' AND entity_id = ?", [w1.id]);
    ok('WORK_REPORT.CREATED with after data', wc && wc.actor_user_id === UL.a && Number(wc.qn) === 5 && wc.division_id === handling, wc);
    r = await call('POST', '/work-reports', { token: TL.a, body: { workName: 'Weekly sync', workType: 'Operational', operationalTask: 'Meeting', startDate: '2026-12-07', quantity: 1, status: 'Completed' } });
    ok('Operational work: operational_task, no task type', r.status === 201 && r.body.operational_task === 'Meeting' && r.body.task_type_id === null, r.body);
    r = await call('POST', '/work-reports', { token: TL.a, body: { workName: 'x', workType: 'Operational', operationalTask: 'Lunch', startDate: '2026-12-07', quantity: 1, status: 'Completed' } });
    ok('unknown operational task -> 400', r.status === 400, r.body);
    r = await call('POST', '/work-reports', { token: TL.a, body: { workName: 'x', workType: 'Task', startDate: '2026-12-07', quantity: 0, status: 'Done' } });
    ok('missing task type / bad quantity / bad status -> 400 with every problem', r.status === 400 && r.body.error.details.length >= 3, r.body);
    r = await call('POST', '/work-reports', { token: TL.a, body: { workName: 'x', workType: 'Task', taskTypeId: tt.id, startDate: '2026-12-07', quantity: 1, status: 'Completed', divisionId: null } });
    ok('Operational vertical (no division) only for admins -> 400', r.status === 400, r.body);
    r = await call('POST', '/work-reports', { token: TL.a, body: { userId: UL.b, workName: 'x', workType: 'Task', taskTypeId: tt.id, startDate: '2026-12-07', quantity: 1, status: 'Completed' } });
    ok('artist cannot log for a colleague (403)', r.status === 403, r.body);
    r = await call('POST', '/work-reports', { token: TL.m, body: { userId: UL.b, workName: 'Logo', workType: 'Changes', taskTypeId: tt.id, startDate: '2026-12-05', endDate: '2026-12-07', quantity: 2, status: 'Ongoing' } });
    const w2 = r.body;
    ok('manager logs for a team member', r.status === 201 && w2.user_id === UL.b, r.body);
    r = await call('POST', '/work-reports', { token: T.other, body: { userId: UL.a, workName: 'x', workType: 'Task', taskTypeId: tt.id, startDate: '2026-12-07', quantity: 1, status: 'Completed' } });
    ok('manager of another division cannot (403)', r.status === 403, r.body);
    r = await call('POST', '/work-reports', { token: T.admin, body: { userId: UL.a, divisionId: null, workName: 'Audit prep', workType: 'Operational', operationalTask: 'Coordination', startDate: '2026-12-07', quantity: 1, status: 'Completed' } });
    ok('admin: Operational vertical (no division)', r.status === 201 && r.body.division_id === null && r.body.vertical === 'Operational', r.body);
    r = await call('POST', '/work-reports', { token: T.pmt, body: { workName: 'x', workType: 'Task', taskTypeId: tt.id, startDate: '2026-12-07', quantity: 1, status: 'Completed' } });
    ok('PMT cannot log work (403)', r.status === 403, r.body);

    r = await call('GET', '/work-reports', { token: TL.a });
    ok('own list: only own entries (+ task type name)', r.status === 200 && r.body.total === 3 && r.body.items.every((i) => i.user_id === UL.a) && r.body.items.some((i) => i.task_type === 'Meeting'), r.body && r.body.total);
    r = await call('GET', '/work-reports?view=team', { token: TL.a });
    ok('artist team view -> 403', r.status === 403, r.body);
    r = await call('GET', '/work-reports?view=team&status=Ongoing', { token: TL.m });
    ok('manager team view + status filter (logged)', r.status === 200 && r.body.total === 1 && r.body.items[0].id === w2.id
      && (await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code = 'DATA.REPORT_VIEWED' AND resource_type = 'work_report'"))[0].n === 1, r.body && r.body.total);
    r = await call('GET', `/work-reports/${w1.id}`, { token: TL.b });
    ok('colleague cannot open my entry (404)', r.status === 404, r.body);
    r = await call('PATCH', `/work-reports/${w1.id}`, { token: TL.a, body: { quantity: 7, reason: 'Two more sizes' } });
    const [wu] = await q("SELECT JSON_EXTRACT(before_data, '$.quantity') b, JSON_EXTRACT(after_data, '$.quantity') a FROM audit_logs WHERE event_code = 'WORK_REPORT.UPDATED' AND entity_id = ?", [w1.id]);
    ok('edit own entry: WORK_REPORT.UPDATED before / after', r.status === 200 && r.body.changed.join() === 'quantity' && Number(wu.b) === 5 && Number(wu.a) === 7, r.body);
    r = await call('PATCH', `/work-reports/${w1.id}`, { token: TL.a, body: { divisionId: reqDiv.id } });
    ok('vertical cannot change (400)', r.status === 400, r.body);
    r = await call('PATCH', `/work-reports/${w1.id}`, { token: TL.a, body: { quantity: 7 } });
    ok('no change -> 409', r.status === 409, r.body);
    r = await call('GET', `/work-reports/${w1.id}`, { token: TL.m });
    ok('manager opens a team entry with history', r.status === 200 && r.body.history.length === 2, r.body && r.body.history);
    r = await call('DELETE', `/work-reports/${w2.id}`, { token: TL.b, body: { reason: 'Duplicate' } });
    ok('member deletes own entry (logged by manager earlier)', r.status === 200, r.body);
    ok('WORK_REPORT.DELETED written', (await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'WORK_REPORT.DELETED' AND entity_id = ? AND reason = 'Duplicate'", [w2.id]))[0].n === 1);
    const wx = await fetch(`${base}/work-reports/export?view=team&format=csv`, { headers: { Authorization: `Bearer ${TL.m}` } });
    const wcsv = await wx.text();
    ok('team CSV export (deleted rows excluded) + DATA.REPORT_EXPORTED', wx.status === 200 && wcsv.includes('Banner set') && !wcsv.includes('Logo')
      && (await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code = 'DATA.REPORT_EXPORTED' AND resource_type = 'work_report'"))[0].n === 1, wcsv.slice(0, 200));

    console.log('\n-- dashboard');
    r = await call('GET', '/dashboard', { token: T.admin });
    const dA = r.body;
    ok('admin dashboard: requests, tasks, changes, monthly, breakdowns, people', r.status === 200 && dA.workRequests.created >= 2 && dA.tasks.created >= 3
      && dA.tasks.completed >= 1 && dA.changes.raised >= 1 && dA.monthly.length >= 3 && dA.byTaskType.length >= 1 && dA.byDivision.length >= 1 && dA.people.length >= 1,
    dA && { wr: dA.workRequests, tk: dA.tasks, ch: dA.changes });
    ok('dashboard view logged (DATA.REPORT_VIEWED, resource dashboard)', (await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code = 'DATA.REPORT_VIEWED' AND resource_type = 'dashboard'"))[0].n === 1);
    r = await call('GET', '/dashboard', { token: T.art });
    ok('artist dashboard: only own tasks, only themselves in people', r.status === 200 && r.body.tasks.created < dA.tasks.created
      && r.body.people.every((p) => p.userId === U.art2), r.body && { tk: r.body.tasks.created, people: r.body.people });
    r = await call('GET', '/dashboard', { token: T.other });
    ok('manager of another division: none of the handling division tasks', r.status === 200 && r.body.byDivision.every((d) => d.id !== handling), r.body && r.body.byDivision);
    r = await call('GET', '/dashboard', { token: T.pmt2 });
    ok('PMT dashboard: requests of own division', r.status === 200 && r.body.workRequests.created >= 1, r.body && r.body.workRequests);
    r = await call('GET', '/dashboard?from=2020-01-01&to=2020-01-31', { token: T.admin });
    ok('old window: nothing created, open counts still current', r.status === 200 && r.body.tasks.created === 0 && r.body.tasks.open === dA.tasks.open, r.body && r.body.tasks);
    r = await call('GET', '/dashboard?from=2024-01-01&to=2026-01-01', { token: T.admin });
    ok('window over 366 days -> 400', r.status === 400, r.body);
    r = await call('GET', `/dashboard?divisionId=${reqDiv.id}`, { token: T.admin });
    ok('division filter', r.status === 200 && r.body.byDivision.every((d) => d.id === reqDiv.id), r.body && r.body.byDivision);

    console.log('\n-- field force');
    const UF = { mr: await mk('fmr', 'FIELD_USER', 'division', handling), am: await mk('fam', 'FIELD_USER', 'division', handling),
      nsm: await mk('fnsm', 'FIELD_USER', 'division', handling) };
    for (const [k, lvl, sap, am] of [['mr', 'MR', 'S-MR1', 'S-AM1'], ['am', 'AM', 'S-AM1', null], ['nsm', 'NSM', 'S-NSM1', null]]) {
      await root.query('INSERT INTO field_profiles (user_id, tenant_id, emp_code, sap_code, field_level, division_id, am_sap_code) VALUES (?, 1, ?, ?, ?, ?, ?)',
        [UF[k], `E-${sap}`, sap, lvl, handling, am]);
    }
    const TF = {};
    for (const k of ['mr', 'am', 'nsm']) TF[k] = (await login(`f${k}`)).body.token;
    for (const [name, sap] of [['Dr. One', 'S-MR1'], ['Dr. Two', 'S-MR1'], ['Dr. Boss', 'S-AM1'], ['Dr. Far', 'S-ZZZ']]) {
      await root.query('INSERT INTO doctors (tenant_id, division_id, name, sap_code, speciality) VALUES (1, ?, ?, ?, ?)', [handling, name, sap, 'GP']);
    }
    r = await call('GET', '/field/me', { token: TF.mr });
    ok('field user profile (level, sap code, division)', r.status === 200 && r.body.level === 'MR' && r.body.sapCode === 'S-MR1' && r.body.divisionId === handling, r.body);

    r = await call('POST', '/field/activities', { token: T.admin, body: { divisionId: handling, name: 'Quiz contest', visibleTo: ['MR', 'AM'], startDate: '2026-12-01', endDate: '2026-12-31', activityLink: 'https://quiz.example.com/a' } });
    const fa1 = r.body;
    ok('HO (admin) creates an activity', r.status === 201 && fa1.visible_to.join() === 'MR,AM', r.body);
    ok('FIELD.ACTIVITY_CREATED logged', (await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'FIELD.ACTIVITY_CREATED' AND entity_id = ?", [fa1.id]))[0].n === 1);
    r = await call('POST', '/field/activities', { token: T.admin, body: { divisionId: handling, name: 'Managers only', visibleTo: ['AM'] } });
    const fa2 = r.body;
    r = await call('POST', '/field/activities', { token: T.admin, body: { divisionId: handling, name: 'Everyone (legacy ALL)', visibleTo: 'ALL', status: 'inactive' } });
    ok('"ALL" = every level', r.status === 201 && r.body.visible_to.length === 6, r.body);
    const fa3 = r.body;
    r = await call('POST', '/field/activities', { token: T.admin, body: { divisionId: handling, name: 'x', visibleTo: ['CEO'], activityLink: 'javascript:alert(1)' } });
    ok('bad level / non-http link -> 400', r.status === 400 && r.body.error.details.length === 2, r.body);
    r = await call('POST', '/field/activities', { token: T.other, body: { divisionId: handling, name: 'x', visibleTo: ['MR'] } });
    ok('manager without field_activity.manage -> 403', r.status === 403, r.body);

    r = await call('GET', '/field/activities', { token: TF.mr });
    ok('MR sees active activities of their division for MR only', r.status === 200 && r.body.items.map((i) => i.id).join() === String(fa1.id), r.body && r.body.items.map((i) => i.name));
    r = await call('GET', '/field/activities', { token: TF.am });
    ok('AM sees both AM activities', r.status === 200 && r.body.total === 2, r.body && r.body.items.map((i) => i.name));
    r = await call('GET', `/field/activities/${fa2.id}`, { token: TF.mr });
    ok('MR cannot open an AM-only activity (404)', r.status === 404, r.body);
    r = await call('GET', `/field/activities/${fa3.id}`, { token: TF.am });
    ok('inactive activity hidden from field users (404)', r.status === 404, r.body);
    r = await call('POST', '/field/activities', { token: TF.mr, body: { divisionId: handling, name: 'x', visibleTo: ['MR'] } });
    ok('field user cannot create activities (403)', r.status === 403, r.body);
    r = await call('GET', '/field/activities?status=inactive', { token: T.admin });
    ok('HO list with status filter', r.status === 200 && r.body.items.every((i) => i.status === 'inactive') && r.body.total === 1, r.body && r.body.total);

    r = await call('PATCH', `/field/activities/${fa1.id}`, { token: T.admin, body: { visibleTo: ['AM'], reason: 'Only AMs now' } });
    const [fu] = await q("SELECT changed_fields, before_data, after_data FROM audit_logs WHERE event_code = 'FIELD.ACTIVITY_UPDATED' AND entity_id = ?", [fa1.id]);
    ok('edit: FIELD.ACTIVITY_UPDATED with before / after', r.status === 200 && r.body.changed.join() === 'visible_to' && JSON.stringify(fu.before_data).includes('MR,AM'), fu);
    r = await call('GET', '/field/activities', { token: TF.mr });
    ok('MR no longer sees it', r.status === 200 && r.body.total === 0, r.body && r.body.total);
    r = await call('DELETE', `/field/activities/${fa2.id}`, { token: T.admin, body: { reason: 'Ended' } });
    ok('delete: FIELD.ACTIVITY_DELETED', r.status === 200 && (await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'FIELD.ACTIVITY_DELETED' AND entity_id = ?", [fa2.id]))[0].n === 1, r.body);

    r = await call('GET', '/field/doctors', { token: TF.mr });
    ok('MR sees only their own doctors', r.status === 200 && r.body.total === 2 && r.body.items.every((d) => d.sap_code === 'S-MR1'), r.body && r.body.items.map((d) => d.name));
    r = await call('GET', '/field/doctors', { token: TF.am });
    ok('AM sees own + their MRs doctors', r.status === 200 && r.body.total === 3, r.body && r.body.items.map((d) => d.name));
    r = await call('GET', '/field/doctors', { token: TF.nsm });
    ok('NSM sees the whole division', r.status === 200 && r.body.total === 4, r.body && r.body.total);
    r = await call('GET', '/field/doctors?q=Two', { token: T.admin });
    ok('HO doctor search + DATA.REPORT_VIEWED', r.status === 200 && r.body.total === 1
      && (await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code = 'DATA.REPORT_VIEWED' AND resource_type = 'doctor'"))[0].n === 4, r.body && r.body.total);
    r = await call('GET', '/field/doctors', { token: TL.a });
    ok('artist has no doctor access (403)', r.status === 403, r.body);
    r = await call('GET', '/field/users?level=MR', { token: T.admin });
    ok('HO lists field users by level', r.status === 200 && r.body.total === 1 && r.body.items[0].sap_code === 'S-MR1', r.body && r.body.items);
    r = await call('GET', '/field/users', { token: TF.mr });
    ok('field user cannot list field users (403)', r.status === 403, r.body);

    console.log('\n-- field force: login by SAP / employee code + imports (item 54)');
    {
      const csv = (lines) => Buffer.from(lines.join('\r\n'), 'utf8');
      const UH = 'emp_code,emp_name,level,hq,region,zone,sap_code,am_sapcode,rm_sapcode,zm_sapcode,mobile_number,email_id';
      const keep = ['E-S-MR1,F MR Renamed,MR,Surat,West,W1,S-MR1,S-AM1,0,0,9000000001,fmr@alembic.co.in',
        'E-S-AM1,fam,AM,,,,S-AM1,0,0,0,,fam@alembic.co.in', 'E-S-NSM1,fnsm,NSM,,,,S-NSM1,0,0,0,,fnsm@alembic.co.in'];
      const usersBefore = (await q('SELECT COUNT(*) n FROM users'))[0].n;
      let r2 = await upload('/field/import/users', T.admin, 'field.csv', csv([UH, ...keep, 'E-N1,New Rep,mr,Baroda,,,S-N1,S-AM1,,,9000000002,fnew1@alembic.co.in',
        'E-BAD,No Mail,MR,,,,S-BAD,,,,,', 'E-N1,Twice,MR,,,,S-N2,,,,,fnew2@alembic.co.in', 'E-X,Staff Mail,MR,,,,S-X,,,,,art@alembic.co.in']), { divisionId: handling, dryRun: 'true' });
      ok('field import preview: counts, nothing written', r2.status === 200 && r2.body.dryRun && r2.body.added === 1 && r2.body.updated === 1 && r2.body.unchanged === 2
        && r2.body.skipped.length === 3 && r2.body.deactivated === 0 && (await q('SELECT COUNT(*) n FROM users'))[0].n === usersBefore, r2.body);
      ok('field import: why rows were skipped', r2.body.skipped.some((x) => /email_id is missing/.test(x.reason)) && r2.body.skipped.some((x) => /twice/.test(x.reason))
        && r2.body.skipped.some((x) => /staff user/.test(x.reason)), r2.body.skipped);
      const mb54 = mails.length;
      r2 = await upload('/field/import/users', T.admin, 'field.csv', csv([UH, ...keep, 'E-N1,New Rep,mr,Baroda,,,S-N1,S-AM1,,,9000000002,fnew1@alembic.co.in']), { divisionId: handling });
      const [nu] = await q("SELECT u.id, u.user_type, u.status, u.password_hash, fp.sap_code, fp.field_level FROM users u JOIN field_profiles fp ON fp.user_id = u.id WHERE u.email = 'fnew1@alembic.co.in'");
      ok('field import: new field user (no password) + FIELD_USER on the division', r2.status === 200 && r2.body.added === 1 && r2.body.updated === 1 && nu && nu.user_type === 'field'
        && !nu.password_hash && nu.field_level === 'MR' && (await q("SELECT COUNT(*) n FROM user_role_scopes g JOIN roles ro ON ro.id = g.role_id WHERE g.user_id = ? AND ro.code = 'FIELD_USER' AND g.scope_id = ? AND g.revoked_at IS NULL", [nu && nu.id, handling]))[0].n === 1, r2.body);
      ok('field import: data_imports row + FIELD.USERS_IMPORTED + FIELD.USER_CHANGED (before / after)', (await q("SELECT COUNT(*) n FROM data_imports WHERE id = ? AND import_type = 'field_users' AND status = 'SUCCESS'", [r2.body.importId]))[0].n === 1
        && (await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'FIELD.USERS_IMPORTED' AND entity_id = ?", [r2.body.importId]))[0].n === 1
        && (await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'FIELD.USER_CHANGED' AND entity_id = ? AND JSON_EXTRACT(after_data, '$.name') = 'F MR Renamed'", [UF.mr]))[0].n === 1, r2.body.importId);
      const lm = mails.slice(mb54).find((m) => m.to === 'fnew1@alembic.co.in');
      ok('field import: the new user gets a set-password link (no default password)', r2.body.links && r2.body.links.sent === 1 && lm, r2.body.links);
      const tk = lm ? decodeURIComponent((lm.text.match(/token=([A-Za-z0-9_%-]+)/) || [])[1] || '') : '';
      r2 = await call('POST', '/auth/password-link/use', { body: { token: tk, newPassword: 'Field-Pass-2026' } });
      // the Field Force app: same request / response as legacy
      r2 = await call('POST', '/salesusers/sales_login', { body: { identifier: 'S-N1', password: 'Field-Pass-2026', loginType: 'sapcode' } });
      const st = r2.body && r2.body.token;
      ok('sales_login by SAP code: legacy shape, real session token', r2.status === 200 && r2.body.success === true && /^dms_/.test(st || '') && r2.body.data[0].sap_code === 'S-N1'
        && r2.body.data[0].emp_name === 'New Rep' && r2.body.data[0].division_id === handling && !('password' in r2.body.data[0]), r2.body);
      r2 = await call('POST', '/salesusers/sales_login', { body: { identifier: 'E-N1', password: 'Field-Pass-2026', loginType: 'empcode' } });
      ok('sales_login by employee code', r2.status === 200 && r2.body.success === true, r2.body);
      r2 = await call('POST', '/salesusers/sales_login', { body: { identifier: 'S-N1', password: 'wrong-one', loginType: 'sapcode' } });
      ok('sales_login wrong password: 401 legacy error + AUTH.LOGIN_FAILED', r2.status === 401 && r2.body.success === false && r2.body.error === 'Invalid login details.'
        && (await q("SELECT COUNT(*) n FROM auth_events WHERE event_code = 'AUTH.LOGIN_FAILED' AND user_id = ?", [nu.id]))[0].n >= 1, r2.body);
      r2 = await call('POST', '/salesusers/sales_login', { body: { identifier: 'S-N1', password: 'x' } });
      ok('sales_login without loginType: 400 like legacy', r2.status === 400 && r2.body.error === 'Identifier, password, and loginType are required', r2.body);
      r2 = await call('POST', '/salesusers/sales_login', { body: { identifier: 'admin@alembic.co.in', password: PW, loginType: 'email' } });
      ok('sales_login: staff (no field profile) cannot sign in here', r2.status === 401 && r2.body.success === false, r2.body);
      let ar = await fetch(base + '/salesusers/sales_activities', { headers: { Authorization: `Bearer ${st}` } });
      let aj = await ar.json();
      ok('sales_activities: legacy keys, only active ones of the division', ar.status === 200 && aj.success === true && Array.isArray(aj.data)
        && aj.data.every((a) => 'activity_name' in a && a.activity_status === 1 && a.division_id === handling), aj);
      ar = await fetch(base + '/salesusers/sales_activities', { headers: { Authorization: `Bearer ${Buffer.from(JSON.stringify({ id: 'S-N1' })).toString('base64url')}` } });
      ok('sales_activities: the legacy forged token (base64 SAP code) is refused', ar.status === 401, ar.status);
      // re-upload without the new user: set inactive, signed out
      r2 = await upload('/field/import/users', T.admin, 'field2.csv', csv([UH, ...keep]), { divisionId: handling });
      ok('field re-import: missing user set inactive (not deleted)', r2.status === 200 && r2.body.deactivated === 1
        && (await q("SELECT status FROM users WHERE id = ?", [nu.id]))[0].status === 'inactive', r2.body);
      ar = await fetch(base + '/salesusers/sales_activities', { headers: { Authorization: `Bearer ${st}` } });
      ok('inactive field user: old token refused', ar.status === 401, ar.status);
      r2 = await upload('/field/import/users', T.admin, 'field3.csv', csv([UH, ...keep, 'E-N1,New Rep,MR,Baroda,,,S-N1,S-AM1,,,9000000002,fnew1@alembic.co.in']), { divisionId: handling });
      ok('field re-import: the user comes back active', r2.status === 200 && r2.body.reactivated === 1 && (await q("SELECT status FROM users WHERE id = ?", [nu.id]))[0].status === 'active', r2.body);
      r2 = await upload('/field/import/users', TL.a, 'field.csv', csv([UH, ...keep]), { divisionId: handling });
      ok('artist cannot import field users (403)', r2.status === 403, r2.body);
      r2 = await upload('/field/import/users', T.admin, 'field.txt', Buffer.from('x'), { divisionId: handling });
      ok('only .csv / .xlsx accepted', r2.status === 400, r2.body);
      r2 = await upload('/field/import/users', T.admin, 'field.csv', csv(['emp_code,emp_name', 'E1,A']), { divisionId: handling });
      ok('missing columns are named', r2.status === 400 && JSON.stringify(r2.body).includes('sap_code'), r2.body);
      // doctors
      const DH = 'dr_name,dr_pcode,sap_code,speciality,prescriber_status';
      r2 = await upload('/field/import/doctors', T.admin, 'drs.csv', csv([DH, 'Dr. P One,P1,S-MR1,GP,Yes', 'Dr. P Two,P2,S-MR1,Cardio,No', 'No Code,,S-MR1,GP,No']), { divisionId: handling });
      ok('doctor import: added, no-code row skipped, old rows without a code set inactive', r2.status === 200 && r2.body.added === 2 && r2.body.skipped.length === 1 && r2.body.deactivated === 4, r2.body);
      r2 = await upload('/field/import/doctors', T.admin, 'drs.csv', csv([DH, 'Dr. P One,P1,S-MR1,Cardio,Yes']), { divisionId: handling });
      ok('doctor re-import: changed + missing set inactive + FIELD.DOCTOR_CHANGED', r2.status === 200 && r2.body.updated === 1 && r2.body.deactivated === 1
        && (await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'FIELD.DOCTOR_CHANGED' AND JSON_EXTRACT(after_data, '$.speciality') = 'Cardio'"))[0].n >= 1, r2.body);
      r2 = await call('GET', '/field/doctors', { token: T.admin });
      ok('inactive doctors are hidden from the lists', r2.status === 200 && r2.body.total === 1 && r2.body.items[0].pcode === 'P1', r2.body && r2.body.items.map((d) => d.pcode));
      // legacy HO paths
      const fd = new FormData(); fd.append('division_id', String(handling)); fd.append('csv_file', new Blob([csv([DH, 'Dr. P One,P1,S-MR1,Cardio,Yes'])]), 'old.csv');
      ar = await fetch(base + '/salesusers/upload_doctors', { method: 'POST', headers: { Authorization: `Bearer ${T.admin}` }, body: fd });
      aj = await ar.json();
      ok('legacy upload_doctors (csv_file + division_id) runs the same import', ar.status === 200 && aj.success === true && aj.unchanged === 1, aj);
      ar = await fetch(base + '/salesusers/my_sales_users', { headers: { Authorization: `Bearer ${T.admin}` } });
      aj = await ar.json();
      ok('legacy my_sales_users: legacy keys', ar.status === 200 && aj.success && aj.data.some((x) => x.sap_code === 'S-N1' && x.emp_name === 'New Rep' && 'am_sapcode' in x), aj.data && aj.data.length);
      ar = await fetch(base + '/salesusers/my_doctors?sap_code=S-MR1', { headers: { Authorization: `Bearer ${T.admin}` } });
      aj = await ar.json();
      ok('legacy my_doctors by sap_code', ar.status === 200 && aj.success && aj.data.length === 1 && aj.data[0].dr_pcode === 'P1', aj);
      ar = await fetch(base + '/field/import/template/users', { headers: { Authorization: `Bearer ${T.admin}` } });
      ok('CSV template with the legacy column names', ar.status === 200 && (await ar.text()).startsWith('emp_code,emp_name,level'), ar.status);
      const mb2 = mails.length;
      await root.query('UPDATE users SET password_hash = NULL WHERE id = ?', [nu.id]);
      r2 = await call('POST', '/field/users/send-links', { token: T.admin, body: { divisionId: handling } });
      ok('send set-password links to field users without a password', r2.status === 200 && r2.body.users === 1 && r2.body.sent === 1 && mails.slice(mb2).some((m) => m.to === 'fnew1@alembic.co.in'), r2.body);
    }

    console.log('\n-- universal search (item 55)');
    {
      // a fresh manager of the handling division (mgr lost MANAGER in the handover test)
      await mk('srchmgr', 'MANAGER', 'division', handling);
      T.sm = (await login('srchmgr')).body.token;
      const S = (token, query) => call('GET', `/search?${new URLSearchParams(query)}`, { token });
      const [sw] = await q(`SELECT wr.id, wr.request_no, wr.title FROM work_requests wr JOIN users u ON u.id = wr.requester_user_id
                             WHERE u.email = 'pmt@alembic.co.in' AND wr.deleted_at IS NULL AND wr.handling_division_id = ? ORDER BY wr.id LIMIT 1`, [handling]);
      const [st] = await q('SELECT id, task_no, title FROM tasks WHERE work_request_id = ? AND deleted_at IS NULL ORDER BY id LIMIT 1', [sw.id]);
      const uid = async (k) => (await q('SELECT id FROM users WHERE email = ?', [`${k}@alembic.co.in`]))[0].id;
      const [pmtId, art2Id] = [await uid('pmt'), await uid('art2')];
      let r2 = await S(T.pmt, { q: 'a' });
      ok('search: 1 letter -> 400', r2.status === 400, r2.body);
      const logs0 = (await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code = 'DATA.SEARCH_PERFORMED'"))[0].n;
      r2 = await S(T.pmt, { q: sw.request_no });
      ok('search: PMT finds own project by request no', r2.status === 200 && r2.body.projects.some((x) => x.id === sw.id), r2.body);
      ok('search: logged (DATA.SEARCH_PERFORMED)', (await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code = 'DATA.SEARCH_PERFORMED'"))[0].n > logs0);
      r2 = await S(T.sm, { q: sw.title.slice(0, 12) });
      ok('search: manager finds the project by title', r2.status === 200 && r2.body.projects.some((x) => x.id === sw.id), r2.body.projects);
      r2 = await S(T.other, { q: sw.request_no });
      ok('search: manager of another division does not see it', r2.status === 200 && !r2.body.projects.some((x) => x.id === sw.id), r2.body.projects);
      if (st) {
        r2 = await S(T.sm, { q: st.task_no });
        ok('search: manager finds the task by task no', r2.status === 200 && r2.body.tasks.some((x) => x.id === Number(st.id)), r2.body.tasks);
        r2 = await S(T.other, { q: st.task_no });
        ok('search: other division does not see the task', r2.status === 200 && !r2.body.tasks.some((x) => x.id === Number(st.id)), r2.body.tasks);
      }
      r2 = await S(T.sm, { q: 'pmt' });
      ok('search: manager finds the PMT (people)', r2.status === 200 && r2.body.people.some((x) => x.id === Number(pmtId)), r2.body.people);
      r2 = await S(T.sm, { q: 'art2' });
      ok('search: manager finds the artist', r2.status === 200 && r2.body.people.some((x) => x.id === Number(art2Id) && x.canOpen), r2.body.people);
      r2 = await S(T.pmt, { q: 'srchmgr' });
      ok('search: PMT finds the manager of the division handling the project', r2.status === 200 && r2.body.people.some((x) => x.name === 'srchmgr'), r2.body.people);
      r2 = await S(T.pmt, { q: 'art2' });
      ok('search: PMT never sees artist names', r2.status === 200 && !r2.body.people.some((x) => x.id === Number(art2Id)), r2.body.people);
      // files: one not shared with PMT, one shared
      for (const [nm, shared] of [['zz-srch-internal.psd', 0], ['zz-srch-shared.psd', 1]]) {
        await root.query(`INSERT INTO attachments (tenant_id, public_id, work_request_id, task_id, purpose, original_name, storage_key, mime_type, size_bytes,
                            upload_status, uploaded_by, uploader_side, shared_with_pmt) VALUES (1, UUID(), ?, ?, 'submission', ?, 'test/none', 'image/png', 10, 'UPLOADED', ?, 'artist', ?)`,
        [sw.id, st ? st.id : null, nm, art2Id, shared]);
      }
      r2 = await S(T.sm, { q: 'zz-srch' });
      ok('search: manager finds both files by name', r2.status === 200 && r2.body.files.length === 2 && r2.body.files.every((f) => f.request_id === sw.id && f.public_id), r2.body.files);
      r2 = await S(T.pmt, { q: 'zz-srch' });
      ok('search: PMT finds only the file shared with PMT', r2.status === 200 && r2.body.files.length === 1 && r2.body.files[0].original_name === 'zz-srch-shared.psd', r2.body.files);
      r2 = await S(T.other, { q: 'zz-srch' });
      ok('search: other division finds no files', r2.status === 200 && r2.body.files.length === 0, r2.body.files);
      r2 = await S(T.sm, { q: 'zz-srch', type: 'files', limit: '1' });
      ok('search: type + limit (show more)', r2.status === 200 && r2.body.files.length === 1 && r2.body.projects.length === 0 && r2.body.people.length === 0, r2.body);
      r2 = await S(T.admin, { q: '%_' });
      ok('search: % and _ are plain letters (no match-all)', r2.status === 200 && r2.body.projects.length === 0 && r2.body.people.length === 0, r2.body);
      await root.query("UPDATE attachments SET deleted_at = UTC_TIMESTAMP(3), delete_reason = 'test' WHERE original_name LIKE 'zz-srch-%'");
      // item 56: comments in search + the comments list
      // item 58: unread counters start now (first use = nothing old is unread)
      const sum = async (tk) => (await call('GET', '/me/summary', { token: tk })).body.unreadComments;
      ok('unread comments start at 0 (old comments never count)', (await sum(T.pmt)) === 0 && (await sum(T.sm)) === 0);
      await call('POST', `/work-requests/${sw.id}/comments`, { token: T.pmt, body: { body: 'zz-cmt question from pmt' } });
      await call('POST', `/work-requests/${sw.id}/comments`, { token: T.sm, body: { body: 'zz-cmt public answer' } });
      r2 = await call('POST', `/work-requests/${sw.id}/comments`, { token: T.sm, body: { body: 'zz-cmt internal note', visibility: 'internal' } });
      ok('comments for the list created', r2.status === 201, r2.body);
      r2 = await S(T.sm, { q: 'zz-cmt' });
      ok('search: manager finds all 3 comments (incl. internal)', r2.status === 200 && r2.body.comments.length === 3 && r2.body.comments.every((c) => c.requestId === sw.id), r2.body.comments);
      r2 = await S(T.pmt, { q: 'zz-cmt' });
      ok('search: PMT never finds internal comments', r2.status === 200 && r2.body.comments.length === 2 && !r2.body.comments.some((c) => c.visibility === 'internal'), r2.body.comments);
      r2 = await S(T.other, { q: 'zz-cmt' });
      ok('search: other division finds no comments', r2.status === 200 && r2.body.comments.length === 0, r2.body.comments);
      ok('unread: PMT has 1 (the manager reply; not own, not internal)', (await sum(T.pmt)) === 1);
      ok('unread: manager has 1 (the PMT question in a thread they wrote in)', (await sum(T.sm)) === 1);
      const rv0 = (await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code = 'DATA.REPORT_VIEWED'"))[0].n;
      r2 = await call('GET', '/me/comments?view=to_me', { token: T.pmt });
      ok('comments list "on my work" (PMT): the manager reply, not own, not internal', r2.status === 200 && r2.body.items.some((c) => c.body === 'zz-cmt public answer' && c.requestNo)
        && !r2.body.items.some((c) => c.mine || c.visibility === 'internal'), r2.body.items && r2.body.items.slice(0, 3));
      ok('comments list marks the unread one as New', r2.body.unread === 1 && r2.body.items.some((c) => c.body === 'zz-cmt public answer' && c.unread), r2.body.unread);
      ok('comments list is logged (DATA.REPORT_VIEWED)', (await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code = 'DATA.REPORT_VIEWED'"))[0].n > rv0);
      r2 = await call('GET', '/me/comments?view=mine', { token: T.pmt });
      ok('comments list "written by me"', r2.status === 200 && r2.body.items.length >= 1 && r2.body.items.every((c) => c.mine) && r2.body.items[0].body === 'zz-cmt question from pmt', r2.body.items && r2.body.items[0]);
      r2 = await call('GET', '/me/comments?view=all&limit=2', { token: T.sm });
      ok('comments list "all" (manager): newest first, internal too, paging', r2.status === 200 && r2.body.items.length === 2 && r2.body.items[0].body === 'zz-cmt internal note' && r2.body.more === true, r2.body);
      // item 100: a closed Comments box peeks: count + new, nothing marked as read
      r2 = await call('GET', `/work-requests/${sw.id}/comments?peek=1`, { token: T.pmt });
      ok('item 100: peek -> the thread with unread = 1, still unread after', r2.status === 200 && r2.body.unread === 1 && (await sum(T.pmt)) === 1, { u: r2.body.unread, n: r2.body.items && r2.body.items.length });
      const rd0 = (await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'COMMENT.READ'"))[0].n;
      await call('GET', `/work-requests/${sw.id}/comments`, { token: T.pmt });
      ok('item 100: after reading, the thread says 0 new', (await call('GET', `/work-requests/${sw.id}/comments?peek=1`, { token: T.pmt })).body.unread === 0);
      ok('reading the project thread clears its unread comments + COMMENT.READ', (await sum(T.pmt)) === 0
        && (await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'COMMENT.READ'"))[0].n > rd0);
      r2 = await call('POST', '/me/comments/read', { token: T.sm });
      ok('mark all as read: manager back to 0', r2.status === 200 && r2.body.unread === 0 && (await sum(T.sm)) === 0, r2.body);
      await call('POST', `/work-requests/${sw.id}/comments`, { token: T.pmt, body: { body: 'zz-cmt one more question' } });
      ok('a new comment counts again', (await sum(T.sm)) === 1);
      r2 = await call('GET', '/me/comments?view=all', { token: T.other });
      ok('comments list: other division sees none of them', r2.status === 200 && !r2.body.items.some((c) => c.body.startsWith('zz-cmt')), r2.body.items && r2.body.items.length);
    }

    console.log('\n-- artist assigned to a task of another division (item 57, legacy assignments)');
    {
      const [lt] = await q(`SELECT t.id, t.current_revision_id, t.work_request_id FROM tasks t WHERE t.handling_division_id = ? AND t.deleted_at IS NULL ORDER BY t.id LIMIT 1`, [handling]);
      const [lt2] = await q(`SELECT t.id FROM tasks t WHERE t.handling_division_id = ? AND t.deleted_at IS NULL AND t.id <> ? ORDER BY t.id LIMIT 1`, [handling, lt.id]);
      const xa = await mk('xdivart', 'ARTIST', 'division', reqDiv.id); // artist of ANOTHER division
      await root.query(`INSERT INTO task_assignments (tenant_id, task_id, revision_id, assignee_user_id, assignment_role, status, assigned_by)
                        VALUES (1, ?, ?, ?, 'artist', 'COMPLETED', NULL)`, [lt.id, lt.current_revision_id, xa]);
      const tx = (await login('xdivart')).body.token;
      let r3 = await call('GET', '/tasks?limit=200', { token: tx });
      ok('cross-division artist: the task is in their list', r3.status === 200 && r3.body.items.some((x) => x.id === Number(lt.id)), r3.body.total);
      r3 = await call('GET', `/tasks/${lt.id}`, { token: tx });
      ok('cross-division artist: the assigned task opens (was 403 task.view)', r3.status === 200, r3.body);
      r3 = await call('GET', `/tasks/${lt.id}/comments`, { token: tx });
      ok('cross-division artist: comments of that task open', r3.status === 200, r3.body);
      if (lt2) {
        r3 = await call('GET', `/tasks/${lt2.id}`, { token: tx });
        ok('cross-division artist: another task of that division stays closed', r3.status === 403, r3.status);
      }
      r3 = await call('GET', `/tasks/${lt.id}`, { token: T.other });
      // item 202 (user 2026-12-28): the manager of that artist's team now SEES it (view only); before, 403
      ok('the manager of the artist\'s team sees it, view only (item 202)', r3.status === 200 && r3.body.view_only === true && r3.body.team_view === true, [r3.status, r3.body.view_only]);

      // user 2026-12-15: artists see the projects of their tasks (any division); every task shows, only their own opens
      r3 = await call('GET', '/work-requests?limit=200', { token: tx });
      ok('artist projects list = only projects with a task of theirs (here: the other division\'s project)',
        r3.status === 200 && r3.body.items.length >= 1 && r3.body.items.every((x) => Number(x.id) === Number(lt.work_request_id)), r3.body.items.map((x) => x.id));
      r3 = await call('GET', `/work-requests/${lt.work_request_id}`, { token: tx });
      const others = (r3.body.tasks || []).filter((x) => Number(x.id) !== Number(lt.id));
      ok('artist opens that project: every task listed, own task can_open, others not; changes follow their task',
        r3.status === 200 && r3.body.artist_view === true && r3.body.tasks.find((x) => Number(x.id) === Number(lt.id)).can_open === true
        && others.every((x) => x.can_open === false) && r3.body.changes.every((c) => c.can_open === (Number(c.task_id) === Number(lt.id))),
        { s: r3.status, t: (r3.body.tasks || []).map((x) => [x.id, x.can_open]) });
      if (others.length) {
        r3 = await call('GET', `/tasks/${others[0].id}`, { token: tx });
        ok('...and another person\'s task of that project still does not open (403)', r3.status === 403, r3.status);
      }
      r3 = await call('GET', `/work-requests/${lt.work_request_id}/attachments`, { token: tx });
      ok('artist on the project: files = project files + own task only', r3.status === 200
        && r3.body.items.every((f) => f.task_id === null || Number(f.task_id) === Number(lt.id)), { s: r3.status, b: r3.body.error || (r3.body.items || []).map((f) => f.task_id) });
      r3 = await call('GET', `/work-requests/${lt.work_request_id}/activity`, { token: tx });
      ok('artist on the project: project updates open', r3.status === 200, r3.status);
      const [otherWr] = await q('SELECT id FROM work_requests WHERE id <> ? AND deleted_at IS NULL ORDER BY id LIMIT 1', [lt.work_request_id]);
      if (otherWr) {
        r3 = await call('GET', `/work-requests/${otherWr.id}`, { token: tx });
        ok('artist: a project without a task of theirs -> 403', r3.status === 403, r3.status);
      }
      await mk('notaskart', 'ARTIST', 'division', handling);
      const tn = (await login('notaskart')).body.token;
      r3 = await call('GET', '/work-requests?limit=200', { token: tn });
      ok('artist with no task: no projects (no longer every project of the division)', r3.status === 200 && r3.body.total === 0, r3.body.total);
      r3 = await call('GET', `/work-requests/${lt.work_request_id}`, { token: tn });
      // item 207 (user 2026-12-29): a project of their team opens read only (from My Team), the tasks stay closed
      ok('artist with no task: a project of their division opens read only (207: team_peek, view only, no task opens)', r3.status === 200 && r3.body.team_peek === true
        && r3.body.view_only === true && r3.body.tasks.every((x) => x.can_open === false), { s: r3.status, p: r3.body.team_peek });
      r3 = await call('GET', `/work-requests/${lt.work_request_id}`, { token: T.admin });
      ok('admin (other roles): no artist_view, every task opens', r3.status === 200 && r3.body.artist_view === false && r3.body.tasks.every((x) => x.can_open === true), { s: r3.status, v: r3.body.artist_view, e: r3.body.error });
    }

    console.log('\n-- invite / set-password links (D-029)');
    const tokenOf = (m) => decodeURIComponent((m.text.match(/token=([A-Za-z0-9_%-]+)/) || [])[1] || '');
    let mb = mails.length;
    r = await call('POST', '/admin/users', { token: T.admin, body: { name: 'Invited Person', email: 'invitee@alembic.co.in', sendInvite: true,
      grants: [{ role: 'ARTIST', scopeType: 'division', scopeId: handling }] } });
    const inv = r.body;
    const im = mails.slice(mb).find((m) => m.to === 'invitee@alembic.co.in');
    const tok1 = im ? tokenOf(im) : '';
    ok('create with sendInvite: no password in the answer, invite emailed with a one-time link', r.status === 201 && !('temporaryPassword' in inv)
      && inv.invite.sent === true && inv.invite.purpose === 'invite' && tok1.length >= 40 && /\/digilabs\/dmap\/set-password\?token=/.test(im.text) /* host = the URL the admin used (item 51) */, r.body);
    const [ut] = await q("SELECT token_hash, purpose, TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(3), expires_at) m FROM user_tokens WHERE user_id = ? ORDER BY id DESC LIMIT 1", [inv.id]);
    ok('only the sha256 of the token is stored, link valid 30 minutes (user 2026-12-09)', ut.token_hash === require('crypto').createHash('sha256').update(tok1).digest('hex') && ut.token_hash !== tok1 && ut.m >= 28 && ut.m <= 30, ut);
    const [leakT] = await q('SELECT (SELECT COUNT(*) FROM audit_logs WHERE CAST(metadata AS CHAR) LIKE ? OR CAST(after_data AS CHAR) LIKE ?) + (SELECT COUNT(*) FROM notifications WHERE link_path LIKE ? OR CAST(payload AS CHAR) LIKE ?) + (SELECT COUNT(*) FROM outbox_jobs WHERE CAST(payload AS CHAR) LIKE ?) n', Array(5).fill(`%${tok1}%`));
    ok('the plain token is nowhere in the DB (logs, notifications, outbox)', leakT.n === 0, leakT);
    const [is] = await q("SELECT outcome, JSON_EXTRACT(metadata, '$.sent') s, JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.to')) t FROM audit_logs WHERE event_code = 'USER.INVITE_SENT' AND entity_id = ?", [inv.id]);
    ok('USER.INVITE_SENT logged with a masked address', is && is.outcome === 'success' && [true, 1, 'true'].includes(is.s) && /\*\*\*@alembic\.co\.in$/.test(is.t), is);
    r = await call('POST', '/admin/users', { token: T.admin, body: { name: 'x', email: 'both@alembic.co.in', sendInvite: true, temporaryPassword: 'Abcdef123456!x' } });
    ok('sendInvite + temporaryPassword together -> 400', r.status === 400, r.body);

    r = await call('POST', '/auth/password-link/check', { body: { token: tok1 } });
    ok('link check (no login): valid, purpose, masked email', r.status === 200 && r.body.valid === true && r.body.purpose === 'invite' && !r.body.email.includes('invitee@'), r.body);
    r = await call('POST', '/auth/password-link/use', { body: { token: tok1, newPassword: 'short' } });
    ok('weak password refused (400), link still usable', r.status === 400, r.body);
    r = await call('POST', '/auth/password-link/use', { body: { token: tok1, newPassword: 'Invited-Pass-2026' } });
    ok('password set with the link', r.status === 200 && r.body.ok === true, r.body);
    r = await call('POST', '/auth/login', { body: { email: 'invitee@alembic.co.in', password: 'Invited-Pass-2026' } });
    const tInv = r.body && r.body.token;
    ok('invitee signs in, no forced change', r.status === 200 && r.body.mustChangePassword === false, r.body && r.body.mustChangePassword);
    ok('AUTH.PASSWORD_RESET_COMPLETED logged', (await q("SELECT COUNT(*) n FROM auth_events WHERE event_code = 'AUTH.PASSWORD_RESET_COMPLETED' AND user_id = ?", [inv.id]))[0].n === 1);
    r = await call('POST', '/auth/password-link/use', { body: { token: tok1, newPassword: 'Another-Pass-2026' } });
    ok('link works only once (400 + AUTH.TOKEN_INVALID)', r.status === 400
      && (await q("SELECT COUNT(*) n FROM auth_events WHERE event_code = 'AUTH.TOKEN_INVALID' AND user_id = ?", [inv.id]))[0].n >= 1, r.body);
    r = await call('POST', '/auth/password-link/check', { body: { token: 'abc' } });
    ok('malformed token -> 400', r.status === 400, r.body);

    mb = mails.length;
    r = await call('POST', `/admin/users/${inv.id}/send-password-link`, { token: T.admin, body: { reason: 'Forgot password' } });
    const tokA = tokenOf(mails[mails.length - 1]);
    ok('send link to a user who signed in before -> password_reset (24 h)', r.status === 200 && r.body.sent === true && r.body.purpose === 'password_reset', r.body);
    r = await call('POST', `/admin/users/${inv.id}/send-password-link`, { token: T.admin, body: {} });
    const tokB = tokenOf(mails[mails.length - 1]);
    r = await call('POST', '/auth/password-link/check', { body: { token: tokA } });
    ok('a newer link closes the older one', r.status === 400, r.body);
    r = await call('POST', '/auth/login', { body: { email: 'invitee@alembic.co.in', password: 'Invited-Pass-2026' } });
    ok('old password keeps working until the link is used', r.status === 200, r.body);
    r = await call('POST', '/auth/password-link/use', { body: { token: tokB, newPassword: 'Invited-Pass-2026' } });
    ok('link cannot set a recent password again (history)', r.status === 400, r.body);
    r = await call('POST', '/auth/password-link/use', { body: { token: tokB, newPassword: 'Brand-New-Pass-77' } });
    ok('reset done', r.status === 200, r.body);
    r = await call('GET', '/auth/me', { token: tInv });
    ok('sessions closed after the reset', r.status === 401, r.body);

    r = await call('POST', `/admin/users/${inv.id}/send-password-link`, { token: T.pmt2, body: {} });
    ok('PMT cannot send links (403)', r.status === 403, r.body);
    r = await call('POST', `/admin/users/${U.admin}/send-password-link`, { token: T.admin, body: {} });
    ok('not to yourself (422)', r.status === 422, r.body);
    envL.mail.enabled = false;
    r = await call('POST', `/admin/users/${inv.id}/send-password-link`, { token: T.admin, body: {} });
    envL.mail.enabled = true;
    const [md] = await q("SELECT outcome FROM audit_logs WHERE event_code = 'USER.INVITE_SENT' AND entity_id = ? ORDER BY id DESC LIMIT 1", [inv.id]);
    ok('mail disabled: answered sent=false + reason, logged as failure', r.status === 200 && r.body.sent === false && r.body.reason === 'mail_disabled' && md.outcome === 'failure', r.body);
    mb = mails.length;
    r = await call('POST', '/admin/users', { token: T.admin, body: { name: 'Classic', email: 'classic@alembic.co.in' } });
    ok('without sendInvite: temporary password as before (D-023 still works)', r.status === 201 && typeof r.body.temporaryPassword === 'string' && mails.length === mb, r.body && Object.keys(r.body));
    }

    {
    console.log('\n-- sessions: max 5 devices (D-030)');
    const SU = await mk('sessuser', 'ARTIST', 'division', handling);
    const UA_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1';
    const UA_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36';
    const sLogin = (extra = {}, ua = UA_WIN) => call('POST', '/auth/login', { body: { email: 'sessuser@alembic.co.in', password: PW, ...extra }, headers: { 'User-Agent': ua } });
    const sTok = [];
    for (let i = 0; i < 5; i++) { r = await sLogin({}, i === 0 ? UA_IPHONE : UA_WIN); sTok.push(r.status === 200 && r.body.token); }
    ok('5 devices can be signed in at once', sTok.every(Boolean));
    r = await sLogin();
    const blocked = r.body && r.body.error && r.body.error.details;
    ok('6th login blocked: 409 SESSION_LIMIT + the 5 devices (no tokens in the answer)', r.status === 409 && r.body.error.code === 'SESSION_LIMIT'
      && blocked.maxSessions === 5 && blocked.sessions.length === 5 && !JSON.stringify(r.body).includes('dms_'), r.body);
    ok('device names are readable ("Safari on iPhone", "Chrome on Windows")', blocked && blocked.sessions.some((s) => s.device === 'Safari on iPhone')
      && blocked.sessions.some((s) => s.device === 'Chrome on Windows'), blocked && blocked.sessions.map((s) => s.device));
    const [slr] = await q("SELECT COUNT(*) n FROM auth_events WHERE event_code = 'AUTH.SESSION_LIMIT_REACHED' AND user_id = ? AND outcome = 'denied'", [SU]);
    ok('AUTH.SESSION_LIMIT_REACHED logged', slr.n === 1, slr);
    r = await call('POST', '/auth/login', { body: { email: 'sessuser@alembic.co.in', password: 'wrong-password-1' } });
    ok('wrong password: plain 401, the device list is never shown without the password', r.status === 401 && !r.body.error.details, r.body);
    const iphone = blocked.sessions.find((s) => s.device === 'Safari on iPhone');
    const [otherSess] = await q('SELECT id FROM user_sessions WHERE user_id = ? AND revoked_at IS NULL LIMIT 1', [U.mgr]);
    r = await sLogin({ logoutSessionId: otherSess.id });
    ok('logoutSessionId of another user is ignored (still blocked, their session alive)', r.status === 409, r.body);
    const [still] = await q('SELECT revoked_at FROM user_sessions WHERE id = ?', [otherSess.id]);
    ok('the other user\'s session was not touched', still.revoked_at === null, still);
    r = await sLogin({ logoutSessionId: iphone.id });
    const sNew = r.body && r.body.token;
    ok('login with logoutSessionId signs that device out and signs in', r.status === 200 && Boolean(sNew), r.body);
    r = await call('GET', '/auth/me', { token: sTok[0] });
    ok('the signed-out device (iPhone) is logged out', r.status === 401, r.body);
    const [rv] = await q("SELECT COUNT(*) n FROM auth_events WHERE event_code = 'AUTH.SESSION_REVOKED' AND user_id = ?", [SU]);
    ok('AUTH.SESSION_REVOKED logged', rv.n === 1, rv);
    r = await call('GET', '/auth/sessions', { token: sNew });
    ok('GET /auth/sessions: 5 devices, this one marked current', r.status === 200 && r.body.maxSessions === 5 && r.body.items.length === 5
      && r.body.items.filter((s) => s.current).length === 1, r.body);
    const one2 = r.body.items.find((s) => !s.current);
    r = await call('DELETE', `/auth/sessions/${one2.id}`, { token: sNew });
    ok('sign out one other device', r.status === 200 && r.body.signedOut === 1 && r.body.current === false, r.body);
    r = await call('DELETE', `/auth/sessions/${otherSess.id}`, { token: sNew });
    ok('another user\'s session -> 404', r.status === 404, r.body);
    r = await call('DELETE', '/auth/sessions/others', { token: sNew });
    ok('sign out every other device', r.status === 200 && r.body.signedOut === 3, r.body);
    r = await call('GET', '/auth/sessions', { token: sNew });
    ok('only this device is left', r.body.items.length === 1 && r.body.items[0].current, r.body);
    for (let i = 0; i < 3; i++) await sLogin();
    const both = await Promise.all([sLogin(), sLogin()]);
    ok('two logins at the same moment with 1 place left: exactly one gets in', both.filter((x) => x.status === 200).length === 1
      && both.filter((x) => x.status === 409).length === 1, both.map((x) => x.status));
    await root.query('UPDATE user_sessions SET last_seen_at = UTC_TIMESTAMP(3) - INTERVAL 3 HOUR WHERE user_id = ? AND revoked_at IS NULL ORDER BY id DESC LIMIT 1', [SU]);
    r = await sLogin();
    ok('timed-out (idle) sessions do not count: login allowed again', r.status === 200, r.body);

    console.log('\n-- pins + "waiting for me" order (D-031, D-032)');
    const PA = await mk('pinartist', 'ARTIST', 'division', handling);
    T.pa = (await login('pinartist')).body.token;
    await mk('pinmgr', 'MANAGER', 'division', handling);   // the first manager was handed over above
    T.pm = (await login('pinmgr')).body.token;
    r = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Pin test request' } });
    const pw = r.body;
    const find = (res, id) => (res.body.items || []).find((i) => i.id === id) || {};
    r = await call('GET', '/work-requests', { token: T.pm });
    ok('manager list: the new request waiting for them is on top (my_turn)', r.status === 200 && r.body.items[0].id === pw.id && r.body.items[0].my_turn === true
      && r.body.items[0].pinned === false && r.body.items[0].status_label === 'Waiting for manager' && r.body.total >= 2, r.body.items && r.body.items[0]);
    r = await call('GET', '/work-requests?turn=mine', { token: T.pm });
    ok('turn=mine: only items waiting for me', r.body.items.length >= 1 && r.body.items.every((i) => i.my_turn) && r.body.total === r.body.items.length, r.body);
    r = await call('GET', '/work-requests', { token: T.pmt });
    ok('for the PMT the same request is not their turn', find(r, pw.id).my_turn === false, find(r, pw.id));
    r = await call('GET', '/work-requests?turn=mine', { token: T.admin });
    ok('admin grants do not make everything "my turn"', r.status === 200 && r.body.total === 0, r.body);
    r = await call('PUT', `/pins/work-requests/${wr.id}`, { token: T.pmt });
    ok('PMT pins a completed request', r.status === 200 && r.body.pinned === true, r.body);
    r = await call('PUT', `/pins/work-requests/${wr.public_id || wr.publicId}`, { token: T.pmt });
    const [pc] = await q("SELECT COUNT(*) n FROM user_pins WHERE user_id = ? AND entity_type = 'work_request'", [U.pmt]);
    ok('pin again (by public id) = still one pin', r.status === 200 && pc.n === 1, { s: r.status, pc });
    r = await call('GET', '/work-requests', { token: T.pmt });
    ok('pinned item is first in the list even when completed', r.body.items[0].id === wr.id && r.body.items[0].pinned === true, r.body.items[0]);
    r = await call('GET', '/work-requests?pinned=true', { token: T.pmt });
    ok('pinned=true filter', r.body.total === 1 && r.body.items[0].id === wr.id, r.body);
    r = await call('GET', '/work-requests', { token: T.pm });
    ok('pins are personal (the manager does not see the PMT pin)', find(r, wr.id).pinned === false, find(r, wr.id));
    // item 202: othermgr now sees this project (an artist of their team works on it), so a person with no link to it tries
    await mkUser('pinnobody', 'ARTIST', 'division', handling);
    r = await call('PUT', `/pins/work-requests/${wr.id}`, { token: (await login('pinnobody')).body.token });
    ok('cannot pin what you cannot see -> 404', r.status === 404, r.body);
    r = await call('PUT', '/pins/projects/1', { token: T.pmt });
    ok('unknown pin type -> 400', r.status === 400, r.body);
    r = await call('POST', `/work-requests/${pw.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
    r = await call('GET', '/work-requests', { token: T.pm });
    ok('accepted request (tasks still to make) stays "my turn" for the manager', find(r, pw.id).my_turn === true, find(r, pw.id));
    r = await call('POST', `/work-requests/${pw.id}/tasks`, { token: T.pm, body: { title: 'Pin task', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } });
    const pt = r.body;
    r = await call('GET', '/tasks', { token: T.pa });
    ok('artist list: newly assigned task on top and waiting for them', r.status === 200 && r.body.items[0].id === pt.id && r.body.items[0].my_turn === true, r.body.items && r.body.items[0]);
    r = await call('GET', '/tasks', { token: T.pm });
    ok('manager: a task waiting for the artist is not the manager\'s turn', find(r, pt.id).my_turn === false, find(r, pt.id));
    r = await call('GET', '/me/summary', { token: T.pa });
    ok('summary: 1 task waiting for me, 0 pins, unread notifications counted', r.status === 200 && r.body.myTurn.tasks === 1 && r.body.pinned === 0
      && r.body.unreadNotifications >= 1, r.body);
    r = await call('PUT', `/pins/tasks/${pt.id}`, { token: T.pa });
    ok('artist pins their task', r.status === 200 && r.body.pinned, r.body);
    r = await call('GET', '/pins', { token: T.pa });
    ok('GET /pins lists it', r.status === 200 && r.body.tasks.length === 1 && r.body.tasks[0].id === pt.id && r.body.workRequests.length === 0, r.body);
    r = await call('DELETE', `/pins/tasks/${pt.id}`, { token: T.pa });
    r = await call('GET', '/me/summary', { token: T.pa });
    ok('unpin -> 0 pins', r.body.pinned === 0, r.body);
    // item 149: every pinned count is the same (menu summary, GET /pins, the Pinned tabs of My work and Projects), after pin and unpin
    const pinCounts = async (tk) => {
      const [s, p, pt2, pw2] = await Promise.all([call('GET', '/me/summary', { token: tk }), call('GET', '/pins', { token: tk }),
        call('GET', '/tasks?pinned=true&limit=1', { token: tk }), call('GET', '/work-requests?pinned=true&limit=1', { token: tk })]);
      return { summary: s.body.pinned, pins: p.body.tasks.length + p.body.workRequests.length, tab: pt2.body.total + pw2.body.total, tasks: pt2.body.total, projects: pw2.body.total };
    };
    await call('PUT', `/pins/tasks/${pt.id}`, { token: T.pm }); await call('PUT', `/pins/work-requests/${pw.id}`, { token: T.pm });
    let pcs = await pinCounts(T.pm);
    ok('149: after pin the counts match (2 = 1 project + 1 task)', pcs.summary === 2 && pcs.pins === 2 && pcs.tab === 2 && pcs.tasks === 1 && pcs.projects === 1, pcs);
    await call('DELETE', `/pins/tasks/${pt.id}`, { token: T.pm });
    pcs = await pinCounts(T.pm);
    ok('149: after unpin the counts match (1)', pcs.summary === 1 && pcs.pins === 1 && pcs.tab === 1 && pcs.tasks === 0 && pcs.projects === 1, pcs);
    await call('DELETE', `/pins/work-requests/${pw.id}`, { token: T.pm });
    pcs = await pinCounts(T.pm);
    ok('149: all unpinned -> 0 everywhere', pcs.summary === 0 && pcs.pins === 0 && pcs.tab === 0, pcs);
    const [pe] = await q("SELECT SUM(event_code = 'USER.PIN_ADDED') a, SUM(event_code = 'USER.PIN_REMOVED') d FROM audit_logs WHERE event_code LIKE 'USER.PIN_%'");
    ok('USER.PIN_ADDED / USER.PIN_REMOVED logged (pin again is not logged twice)', Number(pe.a) === 4 && Number(pe.d) === 3, pe); // + item 149: 2 pins, 2 unpins
    r = await call('GET', '/tasks?sort=newest', { token: T.pm });
    ok('sort=newest = plain newest first', r.body.items.every((x, i, a) => i === 0 || a[i - 1].id > x.id), r.body.items.map((x) => x.id));

    console.log('\n-- frontend helpers: assignees, detail names, reference');
    r = await call('GET', `/work-requests/${pw.id}/assignees`, { token: T.pm });
    const pa = r.body && r.body.items && r.body.items.find((x) => x.id === PA);
    ok('assignees: artists of the handling division with open task count (admins left out)', r.status === 200 && pa && pa.open_tasks === 1
      && !r.body.items.some((x) => x.id === U.admin), r.body);
    r = await call('GET', `/work-requests/${pw.id}/assignees`, { token: T.pa });
    ok('assignees: an artist may not list them (403)', r.status === 403, r.body);
    r = await call('GET', `/work-requests/${pw.id}`, { token: T.pmt });
    ok('request detail has names (requester, type, divisions) + pinned flag', r.status === 200 && r.body.requester_name === 'pmt' && r.body.request_type
      && r.body.handling_division && r.body.pinned === false && r.body.tasks[0].assignee_name === 'Creative team' && r.body.history[0].actor_name === 'pmt', r.body); // PMT: no artist names
    r = await call('GET', `/tasks/${pt.id}`, { token: T.pa });
    ok('task detail has names (task type, artist, request title)', r.status === 200 && r.body.task_type && r.body.request_title === 'Pin test request'
      && r.body.assignments[0].assignee_name === 'pinartist' && r.body.request_id === pw.id, r.body);
    r = await call('GET', '/reference/request-types', { token: T.pmt });
    ok('request types carry divisionIds + projectTypeIds', r.status === 200 && r.body.items.every((x) => Array.isArray(x.divisionIds) && Array.isArray(x.projectTypeIds)), r.body.items && r.body.items[0]);

    console.log('\n-- request form like legacy: brief options, edit before accept, edit + send again');
    r = await call('GET', '/reference/brief-options', { token: T.pmt });
    const bo = r.body;
    ok('brief options (legacy about_project): output devices + target audience', r.status === 200 && bo.output_devices.length > 0 && bo.target_audience.length > 0, r.body);
    r = await call('GET', '/reference/request-types', { token: T.pmt });
    ok('request / project types carry their description (shown under the dropdown)', r.status === 200 && r.body.items.every((x) => 'description' in x), r.body.items && r.body.items[0]);
    const briefIn = { output_devices: [bo.output_devices[0], bo.output_devices[0]], target_audience: [bo.target_audience[0]] };
    r = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Legacy form request', brand: 'Brandix', priority: 'low', brief: { output_devices: 'iPad' } } });
    ok('bad brief -> 400', r.status === 400 && r.body.error.details.some((x) => x.includes('brief.output_devices')), r.body);
    r = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Legacy form request', brand: 'Brandix', priority: 'low', brief: briefIn } });
    const lf = r.body;
    ok('create returns the team for the "Request submitted" screen (division, managers, ongoing works)', r.status === 201 && lf.team && lf.team.division
      && lf.team.managers.some((m) => m.email === 'pinmgr@alembic.co.in') && lf.team.ongoingWorks >= 1, r.body);
    r = await call('GET', `/work-requests/${lf.id}`, { token: T.pmt });
    ok('detail: brief saved as object (duplicates removed), can_edit for the requester', r.status === 200 && r.body.brief.output_devices.length === 1
      && r.body.brief.target_audience[0] === bo.target_audience[0] && r.body.can_edit === true, r.body.brief);
    r = await call('GET', `/work-requests/${lf.id}`, { token: T.pm });
    ok('manager sees it but cannot edit it', r.status === 200 && r.body.can_edit === false, r.body.can_edit);
    r = await call('PUT', `/work-requests/${lf.id}`, { token: T.pm, body: { title: 'Hijack' } });
    ok('only the requester may edit (403)', r.status === 403, r.body);
    r = await call('PUT', `/work-requests/${lf.id}`, { token: T.pmt, body: { title: 'Legacy form request v2', priority: 'nope' } });
    ok('bad priority on edit -> 400', r.status === 400, r.body);
    r = await call('PUT', `/work-requests/${lf.id}`, { token: T.pmt, body: { title: 'Legacy form request v2', brief: { output_devices: bo.output_devices.slice(0, 2), target_audience: [bo.target_audience[0]] }, rowVersion: 1 } });
    ok('requester edits a REQUESTED request -> new row version + changed fields', r.status === 200 && r.body.rowVersion === 2
      && r.body.changed.includes('title') && r.body.changed.includes('brief'), r.body);
    r = await call('PUT', `/work-requests/${lf.id}`, { token: T.pmt, body: { title: 'Old copy', rowVersion: 1 } });
    ok('edit with an old row version -> 409', r.status === 409, r.body);
    r = await call('PUT', `/work-requests/${lf.id}`, { token: T.pmt, body: { title: 'Legacy form request v2' } });
    ok('saving the same values changes nothing', r.status === 200 && r.body.changed.length === 0 && r.body.rowVersion === 2, r.body);
    const [up] = await q("SELECT COUNT(*) n, MAX(JSON_LENGTH(changed_fields)) f FROM audit_logs WHERE event_code = 'WORK_REQUEST.UPDATED' AND work_request_id = ?", [lf.id]);
    ok('WORK_REQUEST.UPDATED logged once with the changed fields', up.n === 1 && up.f === 2, up);
    r = await call('POST', `/work-requests/${lf.id}/transitions/defer`, { token: T.pm, body: { rowVersion: 2, deferReason: 'insufficient_details', reason: 'Which sizes?' } });
    ok('manager defers it', r.status === 200 && r.body.to === 'DEFERRED', r.body);
    r = await call('GET', `/work-requests/${lf.id}`, { token: T.pmt });
    ok('detail shows the open deferral (reason, note, who) to the PMT', r.body.deferral && r.body.deferral.reason === 'insufficient_details'
      && r.body.deferral.message === 'Which sizes?' && r.body.deferral.deferred_by_name === 'pinmgr' && r.body.can_edit === true, r.body.deferral);
    r = await call('PUT', `/work-requests/${lf.id}`, { token: T.pmt, body: { description: 'Need 3 sizes: 1080x1080, 1200x628 and 1080x1920 for the launch week', rowVersion: 3 } });
    ok('PMT edits the deferred request', r.status === 200 && r.body.rowVersion === 4, r.body);
    r = await call('POST', `/work-requests/${lf.id}/transitions/resubmit`, { token: T.pmt, body: { rowVersion: 4 } });
    ok('...and sends it again -> REQUESTED', r.status === 200 && r.body.to === 'REQUESTED', r.body);
    const [dfr] = await q('SELECT resubmitted_at, resubmission_count FROM work_request_deferrals WHERE work_request_id = ?', [lf.id]);
    ok('deferral marked as resubmitted', dfr.resubmitted_at && dfr.resubmission_count === 1, dfr);
    r = await call('POST', `/work-requests/${lf.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 5 } });
    r = await call('PUT', `/work-requests/${lf.id}`, { token: T.pmt, body: { title: 'Too late' } });
    ok('after the manager accepts, the request cannot be edited (422 NOT_EDITABLE)', r.status === 422 && r.body.error.code === 'NOT_EDITABLE', r.body);

    console.log('\n-- live updates (popups) + mark all read');
    r = await call('GET', '/me/updates', { token: T.pa });
    const first = r.body;
    ok('first /me/updates (no afterId): summary + latestId, no items (old news never pops up)', r.status === 200 && first.summary && first.summary.myTurn
      && first.latestId > 0 && Array.isArray(first.items) && first.items.length === 0, first);
    await root.query('UPDATE user_sessions SET last_seen_at = UTC_TIMESTAMP(3) - INTERVAL 10 MINUTE WHERE user_id = ? AND revoked_at IS NULL', [PA]);
    r = await call('POST', `/work-requests/${pw.id}/tasks`, { token: T.pm, body: { title: 'Live popup task', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } });
    ok('manager gives the artist a second task', r.status === 201 || r.status === 200, r.body);
    r = await call('GET', `/me/updates?afterId=${first.latestId}`, { token: T.pa });
    ok('/me/updates?afterId -> only the new in-app notification (newest first) + fresh counts', r.status === 200 && r.body.items.length >= 1
      && r.body.items.every((x) => x.id > first.latestId) && r.body.items[0].event_code.startsWith('TASK.') && r.body.items[0].link_path
      && r.body.items[0].title.startsWith('New task for you: ') && r.body.items[0].title.includes('Live popup task') && !r.body.items[0].title.includes('->')
      && r.body.latestId === r.body.items[0].id && r.body.summary.myTurn.tasks === 2, r.body);
    r = await call('GET', `/me/updates?afterId=${r.body.latestId}`, { token: T.pa });
    ok('asking again with the newest id -> nothing new', r.status === 200 && r.body.items.length === 0, r.body);
    const [idle] = await q('SELECT MIN(TIMESTAMPDIFF(SECOND, last_seen_at, UTC_TIMESTAMP(3))) s FROM user_sessions WHERE user_id = ? AND revoked_at IS NULL', [PA]);
    ok('the 30-second check does not keep an idle session alive (last_seen_at untouched)', idle.s >= 590, idle);
    await call('GET', '/me/summary', { token: T.pa });
    const [busy2] = await q('SELECT MIN(TIMESTAMPDIFF(SECOND, last_seen_at, UTC_TIMESTAMP(3))) s FROM user_sessions WHERE user_id = ? AND revoked_at IS NULL', [PA]);
    ok('a normal call still marks the session as active', busy2.s < 60, busy2);
    r = await call('GET', '/me/updates?afterId=abc', { token: T.pa });
    ok('bad afterId -> treated like the first call (no items, no error)', r.status === 200 && r.body.items.length === 0, r.body);
    r = await call('GET', '/me/updates');
    ok('/me/updates needs a sign-in', r.status === 401, r.body);
    r = await call('GET', '/notifications?limit=50', { token: T.pa });
    ok('bell list shows in-app notifications only', r.status === 200 && r.body.items.length >= 1 && r.body.items.every((x) => !x.channel || x.channel === 'in_app'), r.body.items && r.body.items[0]);
    const unreadBefore = r.body.items.filter((x) => !x.read_at).length;
    r = await call('POST', '/notifications/read-all', { token: T.pa });
    ok('mark all read -> count marked', r.status === 200 && r.body.marked === unreadBefore && unreadBefore >= 1, { body: r.body, unreadBefore });
    r = await call('GET', '/me/summary', { token: T.pa });
    ok('after mark all read: 0 unread', r.body.unreadNotifications === 0, r.body);
    const [other] = await q("SELECT COUNT(*) n FROM notifications WHERE recipient_user_id <> ? AND channel = 'in_app' AND read_at IS NULL", [PA]);
    ok('mark all read touches only my own notifications', other.n >= 1, other);
    await new Promise((res) => setTimeout(res, 300));
    const [ul] = await q("SELECT COUNT(*) n FROM api_request_logs WHERE http_path LIKE '%/me/updates' AND status_code < 400");
    const [ul4] = await q("SELECT COUNT(*) n FROM api_request_logs WHERE http_path LIKE '%/me/updates' AND status_code >= 400");
    ok('successful /me/updates calls are not written to api_request_logs (failures are)', ul.n === 0 && ul4.n >= 1, { ul, ul4 });

    console.log('\n-- item 78: task templates');
    {
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Launch kit A' } });
      const pa = x.body;
      await call('POST', `/work-requests/${pa.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      const items = [{ title: 'Visual Aid', taskTypeId: tt.id, complexity: 'high', quantity: 3, deadlineDays: 5 },
        { title: 'Cover Page', taskTypeId: tt.id, complexity: 'low', quantity: 1, deadlineDays: 2 }, { title: 'LBL', taskTypeId: tt.id, complexity: 'medium' }];
      x = await call('POST', `/work-requests/${pa.id}/task-templates`, { token: T.pm, body: { name: 'Launch kit', description: 'VA + cover + LBL', items } });
      const tp = x.body;
      ok('item 78: manager saves a template (3 tasks), logged TASK_TEMPLATE.SAVED', x.status === 201 && tp.tasks === 3 && tp.publicId
        && (await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'TASK_TEMPLATE.SAVED' AND entity_id = ?", [tp.id]))[0].n === 1, x.body);
      // user 2026-12-14 (403 on Save as template): the page says if THIS user may add tasks on THIS project
      const flag = async (tok) => { const r = await call('GET', `/work-requests/${pa.id}`, { token: tok }); return r.status === 200 ? r.body.can_add_task : `status ${r.status}`; };
      const fo = await flag(T.other);
      ok('item 78: can_add_task on the project page: its team manager yes, the PMT no, another team\'s manager no (or no access)',
        (await flag(T.pm)) === true && (await flag(T.pmt)) === false && fo !== true, { pm: await flag(T.pm), pmt: await flag(T.pmt), other: fo });
      // item 146 (user 2026-12-21): the Creative Lead adds tasks / templates only while acting for an away manager
      {
        const LDT = await mk('tpllead', 'CREATIVE_LEAD', 'division', handling);
        const lt = (await login('tpllead')).body.token;
        let lp = (await call('GET', `/work-requests/${pa.id}`, { token: lt })).body;
        x = await call('POST', `/work-requests/${pa.id}/task-templates`, { token: lt, body: { name: 'Lead kit', items: [items[0]] } });
        ok('item 146: manager at work: the Creative Lead may not add tasks or save a template', lp.can_add_task === false && x.status === 403, { c: lp.can_add_task, s: x.status });
        const aw = await call('POST', '/me/away', { token: T.pm, body: { leadUserIds: [LDT], hours: 1 } });
        lp = (await call('GET', `/work-requests/${pa.id}`, { token: lt })).body;
        x = await call('POST', `/work-requests/${pa.id}/task-templates`, { token: lt, body: { name: 'Lead kit', items: [items[0]] } });
        ok('item 146: manager away (chose this lead): the lead adds tasks and saves a template', aw.status === 200 && lp.can_add_task === true && x.status === 201, { a: aw.body, c: lp.can_add_task, s: x.status, b: x.body });
        await call('POST', '/me/away/end', { token: T.pm });
        if (x.body.publicId) await root.query('UPDATE task_templates SET deleted_at = UTC_TIMESTAMP(3) WHERE public_id = ?', [x.body.publicId]);
        const [miss] = await q(`SELECT COUNT(*) AS n FROM role_permissions rp JOIN roles m ON m.id = rp.role_id AND m.tenant_id IS NULL AND m.code = 'MANAGER'
          WHERE NOT EXISTS (SELECT 1 FROM role_permissions x JOIN roles l ON l.id = x.role_id AND l.tenant_id IS NULL AND l.code = 'CREATIVE_LEAD' WHERE x.permission_id = rp.permission_id)`);
        ok('roles: the Creative Lead role still lists every manager right (used in a vertical without a manager)', miss.n === 0 && LDT > 0, miss);
      }
      x = await call('POST', `/work-requests/${pa.id}/task-templates`, { token: T.pm, body: { name: 'Launch kit', items } });
      ok('item 78: same name twice for a team -> 409', x.status === 409, x.body);
      x = await call('POST', `/work-requests/${pa.id}/task-templates`, { token: T.pm, body: { name: 'Bad', items: [{ title: '', taskTypeId: 0 }] } });
      ok('item 78: a task without title / type -> 400 with details', x.status === 400 && x.body.error.details.length >= 2, x.body);
      x = await call('POST', `/work-requests/${pa.id}/task-templates`, { token: T.art, body: { name: 'Artist kit', items } });
      ok('item 78: an artist cannot save templates (403)', x.status === 403, x.status);
      x = await call('GET', `/work-requests/${pa.id}/task-templates`, { token: T.pm });
      const got = (x.body.items || []).find((t) => t.public_id === tp.publicId) || {};
      ok('item 78: list: the team\'s templates with their tasks in order and a suggested deadline (working days)', x.status === 200 && got.tasks.length === 3
        && got.tasks.map((t) => t.title).join() === 'Visual Aid,Cover Page,LBL' && got.tasks[0].suggested_deadline > got.tasks[1].suggested_deadline
        && got.tasks[2].suggested_deadline === null, got.tasks);
      x = await call('GET', `/work-requests/${pa.id}/task-templates`, { token: T.pmt });
      ok('item 78: the PMT cannot see templates (403)', x.status === 403, x.status);
      // use it on a second project: the manager leaves one out and picks an artist for another
      x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Launch kit B' } });
      const pb = x.body;
      x = await call('POST', `/work-requests/${pb.id}/tasks/from-template`, { token: T.pm, body: { templateId: tp.publicId, tasks: [{ title: 'Visual Aid', taskTypeId: tt.id, complexity: 'high', assigneeUserId: PA, deadline: FAR }] } });
      ok('item 78: before the project is accepted -> 400, no task made', x.status === 400 && (await q('SELECT COUNT(*) AS n FROM tasks WHERE work_request_id = ?', [pb.id]))[0].n === 0, x.body);
      await call('POST', `/work-requests/${pb.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      x = await call('POST', `/work-requests/${pb.id}/tasks/from-template`, { token: T.pm, body: { templateId: tp.publicId, tasks: [
        { title: 'Visual Aid (12 pages)', taskTypeId: tt.id, complexity: 'high', quantity: 12, deadline: got.tasks[0].suggested_deadline, assigneeUserId: PA },
        { title: 'LBL', taskTypeId: tt.id, complexity: '', deadline: FAR, assigneeUserId: PA }] } });
      ok('item 78: a task without complexity -> 400 and nothing is made (all checked first)', x.status === 400 && (await q('SELECT COUNT(*) AS n FROM tasks WHERE work_request_id = ?', [pb.id]))[0].n === 0, x.body);
      x = await call('POST', `/work-requests/${pb.id}/tasks/from-template`, { token: T.pm, body: { templateId: tp.publicId, tasks: [
        { title: 'Visual Aid (12 pages)', taskTypeId: tt.id, complexity: 'high', quantity: 12, deadline: got.tasks[0].suggested_deadline, assigneeUserId: PA },
        { title: 'LBL', taskTypeId: tt.id, complexity: 'medium', deadline: FAR, assigneeUserId: PA }] } });
      const made = await q('SELECT title, quantity, complexity, status, DATE_FORMAT(deadline, \'%Y-%m-%d\') AS dl FROM tasks WHERE work_request_id = ? ORDER BY id', [pb.id]);
      const [used] = await q('SELECT used_count FROM task_templates WHERE public_id = ?', [tp.publicId]);
      ok('item 78: from a template -> 2 tasks (one left out), edited title / qty / deadline, artist assigned, used once, logged TASK_TEMPLATE.USED',
        x.status === 201 && x.body.created === 2 && made.length === 2 && made[0].title === 'Visual Aid (12 pages)' && made[0].quantity === 12 && made[0].dl === got.tasks[0].suggested_deadline
        && made.every((m) => m.status === 'ASSIGNED') && used.used_count === 1
        && (await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'TASK_TEMPLATE.USED' AND work_request_id = ?", [pb.id]))[0].n === 1, { b: x.body, made });
      x = await call('DELETE', `/task-templates/${tp.publicId}`, { token: T.art });
      ok('item 78: an artist cannot remove a template (403)', x.status === 403, x.status);
      x = await call('DELETE', `/task-templates/${tp.publicId}`, { token: T.pm });
      const gone = ((await call('GET', `/work-requests/${pa.id}/task-templates`, { token: T.pm })).body.items || []).some((t) => t.public_id === tp.publicId);
      ok('item 78: manager removes it -> not offered any more, the tasks made from it stay, logged', x.status === 200 && !gone
        && (await q('SELECT COUNT(*) AS n FROM tasks WHERE work_request_id = ?', [pb.id]))[0].n === 2
        && (await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'TASK_TEMPLATE.REMOVED'"))[0].n === 1, x.body);
      // item 98: the Task templates page (templates kept without a project)
      {
        x = await call('GET', '/task-templates', { token: T.pm });
        ok('item 98: the manager lists the templates of their team (+ the teams for the form)', x.status === 200 && x.body.teams.some((d) => d.id === handling)
          && x.body.items.every((t) => x.body.teams.some((d) => d.id === t.division_id)), x.body);
        const kit = [{ title: 'Banner', taskTypeId: tt.id, complexity: 'medium', quantity: 2, deadlineDays: 3 }, { title: 'Mailer', taskTypeId: tt.id }];
        x = await call('POST', '/task-templates', { token: T.pm, body: { divisionId: handling, name: 'Page kit', description: 'Made on the page', items: kit } });
        const pk = x.body;
        ok('item 98: a template made without a project -> 201, logged TASK_TEMPLATE.SAVED (no project)', x.status === 201 && pk.tasks === 2
          && (await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'TASK_TEMPLATE.SAVED' AND entity_id = ? AND work_request_id IS NULL", [pk.id]))[0].n === 1, x.body);
        x = await call('POST', '/task-templates', { token: T.pm, body: { divisionId: handling, name: 'Bad kit', items: [{ title: 'X', taskTypeId: 999999 }] } });
        ok('item 98: a task type that is not the team\'s -> 400', x.status === 400, x.body);
        const a = await call('GET', '/task-templates?q=page', { token: T.pm });
        const b = await call('GET', '/task-templates?q=zzz-none', { token: T.pm });
        ok('item 98: search by name', a.body.items.some((t) => t.public_id === pk.publicId) && !b.body.items.length, { a: a.body.items.length, b: b.body.items.length });
        x = await call('GET', `/task-templates/${pk.publicId}`, { token: T.pm });
        ok('item 98: one template with its tasks in order', x.status === 200 && x.body.tasks.map((t) => t.title).join() === 'Banner,Mailer' && x.body.division_id === handling, x.body);
        x = await call('PUT', `/task-templates/${pk.publicId}`, { token: T.pm, body: { name: 'Page kit v2', description: '', items: [kit[1], kit[0], { title: 'Poster', taskTypeId: tt.id, complexity: 'high' }] } });
        const ed = (await call('GET', `/task-templates/${pk.publicId}`, { token: T.pm })).body;
        ok('item 98: edit: new name, tasks re-ordered + one added, logged as updated', x.status === 200 && ed.name === 'Page kit v2' && ed.description === null
          && ed.tasks.map((t) => t.title).join() === 'Mailer,Banner,Poster'
          && (await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'TASK_TEMPLATE.SAVED' AND entity_id = ? AND JSON_EXTRACT(after_data, '$.updated') = true", [pk.id]))[0].n === 1, { x: x.body, ed });
        const k2 = (await call('POST', '/task-templates', { token: T.pm, body: { divisionId: handling, name: 'Kit two', items: [kit[0]] } })).body;
        x = await call('PUT', `/task-templates/${pk.publicId}`, { token: T.pm, body: { name: 'Kit two', items: kit } });
        ok('item 98: edit to a name the team already has -> 409', x.status === 409 && x.body.error.code === 'TEMPLATE_NAME_TAKEN', x.body);
        x = await call('GET', `/work-requests/${pa.id}/task-templates`, { token: T.pm });
        ok('item 98: a template made on the page is offered on the project (From a template)', x.body.items.some((t) => t.public_id === pk.publicId), x.body.items.map((t) => t.name));
        x = await call('GET', `/task-templates/task-types?divisionId=${handling}`, { token: T.pm });
        ok('item 98: the team\'s task types for the form', x.status === 200 && x.body.items.some((t) => t.id === tt.id), x.body);
        // another team's manager: not their template
        const oth = (await call('GET', '/task-templates', { token: T.other })).body;
        const od = (oth.teams || []).map((d) => d.id).find((d) => d !== handling);
        const r1 = await call('GET', `/task-templates/${pk.publicId}`, { token: T.other });
        const r2 = await call('PUT', `/task-templates/${pk.publicId}`, { token: T.other, body: { name: 'Hijack', items: kit } });
        const r3 = await call('DELETE', `/task-templates/${pk.publicId}`, { token: T.other });
        ok('item 98: another team\'s manager does not see, edit or delete it (403)', !(oth.items || []).some((t) => t.public_id === pk.publicId)
          && r1.status === 403 && r2.status === 403 && r3.status === 403, { s: [r1.status, r2.status, r3.status] });
        const r4 = od ? await call('POST', '/task-templates', { token: T.pm, body: { divisionId: od, name: 'Not my team', items: kit } }) : { status: 403 };
        const r5 = od ? await call('GET', `/task-templates/task-types?divisionId=${od}`, { token: T.pm }) : { status: 403 };
        ok('item 98: a manager cannot make a template for another team (403)', r4.status === 403 && r5.status === 403, { od, s: [r4.status, r5.status] });
        const p1 = await call('GET', '/task-templates', { token: T.pmt });
        const p2 = await call('GET', '/task-templates', { token: T.art });
        const p3 = await call('POST', '/task-templates', { token: T.art, body: { divisionId: handling, name: 'Artist kit', items: kit } });
        ok('item 98: the PMT and the artist have no Task templates page (403)', p1.status === 403 && p2.status === 403 && p3.status === 403, [p1.status, p2.status, p3.status]);
        await root.query('UPDATE task_templates SET deleted_at = UTC_TIMESTAMP(3) WHERE public_id IN (?, ?)', [pk.publicId, k2.publicId || '']);
      }
      // tidy up: the two test projects are cancelled so later counts stay as they were
      for (const w of [pa, pb]) await root.query("UPDATE work_requests SET deleted_at = UTC_TIMESTAMP(3) WHERE id = ?", [w.id]);
      await root.query('UPDATE tasks SET deleted_at = UTC_TIMESTAMP(3) WHERE work_request_id IN (?, ?)', [pa.id, pb.id]);
    }

    console.log('\n-- item 73: linked work (a task waits for other tasks)');
    {
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Video framer' } });
      const lw = x.body;
      await call('POST', `/work-requests/${lw.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      const mk = async (title, extra = {}) => (await call('POST', `/work-requests/${lw.id}/tasks`, { token: T.pm, body: { title, taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR, ...extra } })).body;
      const fr = await mk('Frames'); const vd = await mk('Video');
      x = await call('POST', `/work-requests/${lw.id}/tasks`, { token: T.pm, body: { title: 'Framer', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR, waitsFor: [fr.id, vd.id] } });
      const wb = x.body;
      let d = await call('GET', `/tasks/${wb.id}`, { token: T.pm });
      ok('item 73: Add task with "waits for" -> the task shows 2 links, waiting, logged TASK.LINKED', x.status === 201 && d.body.waits_for.length === 2 && d.body.waiting === true
        && (await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'TASK.LINKED' AND task_id = ?", [wb.id]))[0].n === 1, d.body.waits_for);
      const tv = {}; const ta = async (tk, tok, code, b = {}) => { const res = await call('POST', `/tasks/${tk.id}/transitions/${code}`, { token: tok, body: { rowVersion: tv[tk.id] || 1, ...b } }); if (res.status === 200) tv[tk.id] = res.body.rowVersion; return res; };
      x = await ta(wb, T.pa, 'artist_accept');
      const st = await ta(wb, T.pa, 'start');
      ok('item 73: the waiting task can be accepted but not started (422 TASK_WAITING, names the linked work)', x.status === 200 && st.status === 422
        && st.body.error.code === 'TASK_WAITING' && /Frames/.test(st.body.error.message), st.body);
      x = await call('PUT', `/tasks/${fr.id}/links`, { token: T.pm, body: { waitsFor: [wb.id] } });
      ok('item 73: a loop (Frames waits for Framer, which waits for Frames) -> 422 LINK_LOOP', x.status === 422 && x.body.error.code === 'LINK_LOOP', x.body);
      x = await call('PUT', `/tasks/${fr.id}/links`, { token: T.pa, body: { waitsFor: [] } });
      ok('item 73: an artist cannot change links (403)', x.status === 403, x.status);
      const pg = await call('GET', `/work-requests/${lw.id}`, { token: T.pm });
      const row = pg.body.tasks.find((t) => t.id === wb.id);
      ok('item 73: project list shows "2 open of 2 links"', row.links_total === 2 && row.links_open === 2, row);
      for (const tk of [fr, vd]) { await ta(tk, T.pa, 'artist_accept'); await ta(tk, T.pa, 'start'); await ta(tk, T.pa, 'submit', { link: 'https://example.com/work', comment: 'done' }); }
      await ta(fr, T.pm, 'manager_approve');
      const [n1] = await q("SELECT COUNT(*) AS n FROM notifications WHERE event_code = 'TASK.UNBLOCKED' AND task_id = ?", [wb.id]);
      d = await call('GET', `/tasks/${wb.id}`, { token: T.pm });
      ok('item 73: one of two approved -> still waiting, nobody told yet', n1.n === 0 && d.body.waiting === true && d.body.waits_for.filter((l) => l.done).length === 1, { n1, wf: d.body.waits_for });
      x = await ta(vd, T.pm, 'manager_approve');
      const un = await q("SELECT recipient_user_id, title FROM notifications WHERE event_code = 'TASK.UNBLOCKED' AND task_id = ?", [wb.id]);
      ok('item 73: the last one approved -> the team (artist; managers other than the approver) told "you can start now" (bell + mail), logged TASK.UNBLOCKED',
        x.status === 200 && (x.body.unblocked || []).length === 1 && un.some((r) => r.recipient_user_id === PA) && /start/.test(un[0].title) /* the approving manager is not told about their own step */
        && (await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'TASK.UNBLOCKED' AND task_id = ?", [wb.id]))[0].n === 1, { un, b: x.body.unblocked });
      x = await ta(wb, T.pa, 'start');
      ok('item 73: now the task starts', x.status === 200 && x.body.to === 'IN_PROGRESS', x.body);
    }

    console.log('\n-- item 97: manager / lead reopens a completed project, or adds a task to it');
    {
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Reopen me' } });
      const rw = x.body;
      await call('POST', `/work-requests/${rw.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      const doneTask = async (title) => {
        const tk = (await call('POST', `/work-requests/${rw.id}/tasks`, { token: T.pm, body: { title, taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } })).body;
        let tv = 1;
        const ta = async (tok, code, b = {}) => { const res = await call('POST', `/tasks/${tk.id}/transitions/${code}`, { token: tok, body: { rowVersion: tv, ...b } }); if (res.status === 200) tv = res.body.rowVersion; return res; };
        await ta(T.pa, 'artist_accept'); await ta(T.pa, 'start'); await ta(T.pa, 'submit', { link: 'https://example.com/work', comment: 'done' });
        await ta(T.pm, 'manager_approve'); return ta(T.pmt, 'pmt_approve');
      };
      await doneTask('Leaflet');
      const wget = async (tok = T.pmt) => (await call('GET', `/work-requests/${rw.id}`, { token: tok })).body;
      let w = await wget();
      ok('item 97 setup: project completed, feedback asked', w.status === 'COMPLETED' && w.feedback_needed === true, { s: w.status, f: w.feedback_needed });
      await call('POST', `/work-requests/${rw.id}/feedback`, { token: T.pmt, body: { ratingQuality: 5, ratingTimeliness: 4, ratingCommunication: 5, recommendation: 9 } });
      x = await call('POST', `/work-requests/${rw.id}/transitions/manager_reopen`, { token: T.pmt, body: { rowVersion: w.row_version, reason: 'x' } });
      ok('item 97: the PMT cannot use the manager reopen (403)', x.status === 403, x.status);
      x = await call('POST', `/work-requests/${rw.id}/transitions/manager_reopen`, { token: T.pm, body: { rowVersion: w.row_version } });
      ok('item 97: reopen needs a reason (400)', x.status === 400, x.body);
      const n0 = (await q("SELECT COUNT(*) AS n FROM notifications WHERE event_code = 'WORK_REQUEST.REOPENED' AND work_request_id = ? AND recipient_user_id = ?", [rw.id, U.pmt]))[0].n;
      x = await call('POST', `/work-requests/${rw.id}/transitions/manager_reopen`, { token: T.pm, body: { rowVersion: w.row_version, reason: 'Client wants one more size' } });
      const [hr] = await q("SELECT actor_role_code, reason, completed_at FROM status_history sh JOIN work_requests w ON w.id = sh.entity_id WHERE sh.entity_type = 'work_request' AND sh.entity_id = ? AND sh.transition_code = 'manager_reopen'", [rw.id]);
      const n1 = (await q("SELECT COUNT(*) AS n FROM notifications WHERE event_code = 'WORK_REQUEST.REOPENED' AND work_request_id = ? AND recipient_user_id = ?", [rw.id, U.pmt]))[0].n;
      ok('item 97: the manager reopens with a reason -> In progress, logged with the reason, the PMT gets a mail', x.status === 200 && x.body.to === 'IN_PROGRESS'
        && hr && hr.reason === 'Client wants one more size' && hr.completed_at === null && n1 === n0 + 1, { b: x.body, hr, n0, n1 });
      await doneTask('Leaflet A5');
      w = await wget();
      ok('item 97: the new task approved -> completed again by itself; feedback NOT asked again', w.status === 'COMPLETED' && w.feedback_needed === false, { s: w.status, f: w.feedback_needed });
      // add a task straight on the completed project: it reopens first
      x = await call('POST', `/work-requests/${rw.id}/tasks`, { token: T.pm, body: { title: 'Leaflet A6', taskTypeId: tt.id, complexity: 'low', assigneeUserId: PA, deadline: FAR } });
      w = await wget();
      const [hr2] = await q("SELECT COUNT(*) AS n FROM status_history WHERE entity_type = 'work_request' AND entity_id = ? AND transition_code = 'manager_reopen'", [rw.id]);
      const n2 = (await q("SELECT COUNT(*) AS n FROM notifications WHERE event_code = 'WORK_REQUEST.REOPENED' AND work_request_id = ? AND recipient_user_id = ?", [rw.id, U.pmt]))[0].n;
      ok('item 97: "Add task" on a completed project -> task made, project In progress again, PMT told, logged', x.status === 201 && w.status === 'IN_PROGRESS'
        && hr2.n === 2 && n2 === n1 + 1 && (await wget(T.pm)).can_add_task === true, { s: x.status, b: x.body, st: w.status, hr2, n2 });
      x = await call('POST', `/work-requests/${rw.id}/tasks`, { token: T.pa, body: { title: 'Artist task', taskTypeId: tt.id, complexity: 'low', assigneeUserId: PA, deadline: FAR } });
      ok('item 97: an artist cannot add a task (403)', x.status === 403, x.status);
    }

    console.log('\n-- cancel + take back a change (user 2026-12-08)');
    {
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Cancel me' } });
      const cw = x.body;
      x = await call('POST', `/work-requests/${cw.id}/transitions/cancel`, { token: T.pm, body: { rowVersion: 1 } });
      ok('manager cancels a project without reason -> 400', x.status === 400, x.body);
      x = await call('POST', `/work-requests/${cw.id}/transitions/cancel`, { token: T.pm, body: { rowVersion: 1, reason: 'Brand on hold' } });
      ok('manager may cancel a project (reason required) -> CANCELLED', x.status === 200 && x.body.to === 'CANCELLED', x.body);
      x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Take back test' } });
      const tw = x.body;
      x = await call('POST', `/work-requests/${tw.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      ok('setup: manager accepts', x.status === 200, x.body);
      x = await call('POST', `/work-requests/${tw.id}/tasks`, { token: T.pm, body: { title: 'Poster', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } });
      const tk = x.body; let tv = 1;
      ok('setup: task created', x.status === 201 && tk.id, x.body);
      const ta = async (tok, code, b = {}) => { const res = await call('POST', `/tasks/${tk.id}/transitions/${code}`, { token: tok, body: { rowVersion: tv, ...b } }); if (res.status === 200) tv = res.body.rowVersion; return res; };
      await ta(T.pa, 'artist_accept'); await ta(T.pa, 'start'); await ta(T.pa, 'submit', { link: 'https://example.com/work', comment: 'done' });
      await ta(T.pm, 'manager_approve'); x = await ta(T.pmt, 'pmt_approve');
      ok('setup: task completed', x.body.to === 'COMPLETED', x.body);
      const wst = async () => (await q('SELECT status FROM work_requests WHERE id = ?', [tw.id]))[0].status;
      const [mn] = await q("SELECT COUNT(*) AS n FROM notifications n JOIN users u ON u.id = n.recipient_user_id WHERE n.event_code = 'WORK_REQUEST.COMPLETED' AND n.work_request_id = ? AND u.email LIKE 'pinmgr%'", [tw.id]);
      const [pn] = await q("SELECT COUNT(*) AS n FROM notifications WHERE event_code = 'WORK_REQUEST.COMPLETED' AND work_request_id = ? AND recipient_user_id = ?", [tw.id, U.pmt]);
      const [hl] = await q("SELECT COUNT(*) AS n FROM status_history WHERE entity_type = 'work_request' AND entity_id = ? AND transition_code = 'complete'", [tw.id]);
      // the PMT approved it, so is not told about their own step; the manager is told; the step is logged
      ok('item 24: last task approved -> project COMPLETED by itself, logged, manager told (PMT did it, so no self-alert)', (await wst()) === 'COMPLETED' && mn.n === 1 && pn.n === 0 && hl.n === 1, { s: await wst(), mn, pn, hl });
      // item 63: client feedback is compulsory on a completed project (the requester gives it once per completion)
      {
        let y = await call('GET', `/work-requests/${tw.id}`, { token: T.pmt });
        const sm = await call('GET', '/me/summary', { token: T.pmt });
        ok('item 63: completed project asks the PMT for feedback (page flag + My work count)', y.body.feedback_needed === true && sm.body.feedbackDue >= 1, { f: y.body.feedback_needed, s: sm.body.feedbackDue });
        y = await call('GET', `/work-requests/${tw.id}`, { token: T.pm });
        ok('item 63: the manager is not asked', y.body.feedback_needed === false, y.body.feedback_needed);
        y = await call('POST', `/work-requests/${tw.id}/feedback`, { token: T.pm, body: { ratingQuality: 5, ratingTimeliness: 5, ratingCommunication: 5, recommendation: 10 } });
        ok('item 63: the manager cannot give the client feedback (403)', y.status === 403, y.status);
        y = await call('POST', `/work-requests/${tw.id}/feedback`, { token: T.pmt, body: { ratingQuality: 6, ratingTimeliness: 5, ratingCommunication: 5 } });
        ok('item 63: ratings out of range / missing -> 400', y.status === 400 && y.body.error.details.length === 1, y.body);
        // item 145: "Later" on the project form: 3 times, then the feedback must be given
        {
          const lt = async (tok = T.pmt) => call('POST', `/work-requests/${tw.id}/feedback/later`, { token: tok });
          const mineOf = async () => (await call('GET', '/me/feedback-due', { token: T.pmt })).body.items.find((i) => i.kind === 'project' && i.id === tw.id);
          const d0 = await mineOf();
          ok('item 145: project feedback opens by itself, 3 x Later left', d0 && d0.prompt === true && d0.later_left === 3, d0);
          const pf0 = (await call('GET', '/me/summary', { token: T.pmt })).body;
          const l1 = await lt(); const d1 = await mineOf(); const pf1 = (await call('GET', '/me/summary', { token: T.pmt })).body;
          ok('item 145: Later -> 2 left, still due, does not open by itself today', l1.status === 200 && l1.body.later_left === 2 && d1 && d1.prompt === false && d1.later_left === 2
            && pf1.feedbackDue === pf0.feedbackDue && pf1.feedbackPrompt === pf0.feedbackPrompt - 1, { l1: l1.body, d1, pf0, pf1 });
          const [nx] = await q("SELECT later_until > UTC_TIMESTAMP() AS future, TIME(later_until) AS t, TIMESTAMPDIFF(HOUR, UTC_TIMESTAMP(), later_until) AS h FROM feedback_asks WHERE ask_key = ?", [`project:${tw.id}`]);
          ok('item 145: it comes back at the start of the next day in India', nx.future === 1 && String(nx.t).startsWith('18:30:00') && nx.h < 24, nx);
          await q('UPDATE feedback_asks SET later_until = UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE WHERE ask_key = ?', [`project:${tw.id}`]);
          ok('item 145: the next day it opens again', (await mineOf()).prompt === true);
          await lt(); const l3 = await lt(); const l4 = await lt();
          ok('item 145: 3rd Later -> 0 left, a 4th one is refused (422)', l3.body.later_left === 0 && l4.status === 422 && l4.body.error.code === 'NO_LATER_LEFT', { l3: l3.body, l4: l4.body });
          const [pl] = await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'FEEDBACK.POSTPONED' AND work_request_id = ?", [tw.id]);
          ok('item 145: every Later is logged; the manager cannot press it (403)', pl.n === 3 && (await lt(T.pm)).status === 403, pl);
        }
        y = await call('POST', `/work-requests/${tw.id}/feedback`, { token: T.pmt, body: { ratingQuality: 4, ratingTimeliness: 5, ratingCommunication: 2, communicationComment: 'Slow replies', comments: 'Good work' } });
        const [fb] = await q('SELECT task_id, rating_functionality, recommendation_score, comments FROM task_feedback WHERE work_request_id = ?', [tw.id]);
        const [fl] = await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'FEEDBACK.SUBMITTED' AND work_request_id = ?", [tw.id]);
        ok('item 63: PMT gives feedback -> saved on the approved task, logged', y.status === 200 && fb && fb.task_id === tk.id && fb.rating_functionality === 4
          && fb.recommendation_score === null && fb.comments === 'Good work' && fl.n === 1, { b: y.body, fb, fl });
        y = await call('GET', `/work-requests/${tw.id}`, { token: T.pmt });
        const again = await call('POST', `/work-requests/${tw.id}/feedback`, { token: T.pmt, body: { ratingQuality: 4, ratingTimeliness: 5, ratingCommunication: 3, recommendation: 9 } });
        ok('item 63: after it is given the project no longer asks; a second one -> 409', y.body.feedback_needed === false && again.status === 409, { f: y.body.feedback_needed, s: again.status });
        const dash = await call('GET', '/datatable/admin/feedback/data?page=1&limit=-1', { token: T.admin });
        ok('item 63: the feedback shows on the Dashboard Feedback page', dash.status === 200 && JSON.stringify(dash.body).includes('Good work'), dash.status);
        // item 90: the feedback given is shown again (read-only): project page for the PMT side + managers, not artists; "My feedback"
        const pp = await call('GET', `/work-requests/${tw.id}`, { token: T.pmt });
        const pm = await call('GET', `/work-requests/${tw.id}`, { token: T.pm });
        const pa = await call('GET', `/work-requests/${tw.id}`, { token: T.art });
        ok('item 90: project page shows the feedback to the PMT and the manager, not to the artist',
          (pp.body.feedback || []).some((f) => f.comments === 'Good work' && f.quality === 4 && !('recommendation' in f) && f.communication_comment === 'Slow replies' && f.given_by)
          && (pm.body.feedback || []).length === 1 && (pa.status !== 200 || (pa.body.feedback || []).length === 0),
          { pmt: (pp.body.feedback || []).length, mgr: (pm.body.feedback || []).length, art: pa.status === 200 ? (pa.body.feedback || []).length : pa.status });
        const mf = await call('GET', '/me/feedback', { token: T.pmt });
        ok('item 90: "My feedback" lists what the PMT gave (with the project) + averages + what is still due',
          mf.status === 200 && mf.body.given.some((f) => f.request_no && f.comments === 'Good work') && mf.body.summary.total >= 1
          && mf.body.summary.quality >= 1 && Array.isArray(mf.body.due), mf.body && mf.body.summary);
        const dproj = (dash.body.data || []).find((r) => r.comments === 'Good work');
        ok('item 90: Dashboard feedback rows carry the project no., project, division and month', dproj && dproj.project_no && dproj.project_name && dproj.division && dproj.month, dproj);
        // item 145: one question per approved task / change
        {
          const dueOut = async (tok) => (await call('GET', '/me/feedback-due', { token: tok })).body.items.find((i) => i.kind === 'output' && i.id === tw.id);
          const o = await dueOut(T.pmt);
          ok('item 145: the approved task asks "how happy are you with the output"', o && o.task_title === 'Poster' && /^TK-/.test(o.task_no) && o.change_no === null && o.later_left === 3 && o.prompt === true, o);
          ok('item 145: the manager and the artist are not asked', !(await dueOut(T.pm)) && !(await dueOut(T.pa)));
          let z = await call('POST', `/feedback-asks/${o.ask_id}`, { token: T.pm, body: { rating: 5 } });
          ok('item 145: the manager cannot answer it (403)', z.status === 403, z.status);
          z = await call('POST', `/feedback-asks/${o.ask_id}`, { token: T.pmt, body: { rating: 0 } });
          ok('item 145: stars must be 1 to 5 (400)', z.status === 400, z.status);
          z = await call('POST', `/feedback-asks/${o.ask_id}/later`, { token: T.pmt });
          ok('item 145: Later works for an output too', z.status === 200 && z.body.later_left === 2, z.body);
          z = await call('POST', `/feedback-asks/${o.ask_id}`, { token: T.pmt, body: { rating: 2, comments: '   ' } });
          ok('item 146: below 3 stars the comment is required (400)', z.status === 400 && /comments is required/.test(JSON.stringify(z.body)), z.body);
          z = await call('POST', `/feedback-asks/${o.ask_id}`, { token: T.pmt, body: { rating: 2, comments: 'Colours are off' } });
          const z2 = await call('POST', `/feedback-asks/${o.ask_id}`, { token: T.pmt, body: { rating: 5 } });
          ok('item 145: given once; a second one -> 409; a Later after it -> 409', z.status === 200 && z2.status === 409 && (await call('POST', `/feedback-asks/${o.ask_id}/later`, { token: T.pmt })).status === 409, { z: z.body, z2: z2.body });
          ok('item 145: it no longer waits', !(await dueOut(T.pmt)));
          const seen = async (tok) => { const g = await call('GET', `/work-requests/${tw.id}`, { token: tok }); return ((g.body && g.body.feedback) || []).filter((f) => f.kind === 'output'); };
          const [s1, s2, s3] = [await seen(T.pmt), await seen(T.pm), await seen(T.pa)];
          ok('item 145: the project page shows it to the requester and the manager, not to the artist', s1.length === 1 && s1[0].output === 2 && s1[0].comments === 'Colours are off' && s2.length === 1 && s3.length === 0, { s1, s2, s3 });
          const mg = (await call('GET', '/me/feedback', { token: T.pmt })).body;
          ok('item 145: My feedback has the output and its average', mg.given.some((f) => f.kind === 'output' && f.output === 2) && mg.summary.output >= 1, mg.summary);
          const ad = (await call('GET', '/datatable/admin/feedback/data?page=1&limit=-1', { token: T.admin })).body;
          const row = ad.data.find((f) => f.comments === 'Colours are off'); const prow = ad.data.find((f) => f.comments === 'Good work');
          ok('item 145: Dashboard feedback list has the task feedback and says what each row is for', row && row.feedback_for === 'Task' && row.rating_output === 2 && row.rating_functionality === null
            && prow.feedback_for === 'Project' && prow.rating_output === null && ad.summary.avg_output >= 1, { row, s: ad.summary });
          ok('item 146: NPS hidden: no score, no 0-10 column in the Dashboard list', !('nps' in ad.summary) && !('detractors' in ad.summary) && ad.data.every((f) => !('recommendation_score' in f)), ad.summary);
          const ov = await call('GET', '/datatable/admin/overview/data', { token: T.admin });
          ok('item 146: NPS hidden on the overview too', ov.status === 200 && ov.body.data && ov.body.data.feedback && !('nps' in ov.body.data.feedback), ov.status);
          const [gn] = await q("SELECT COUNT(*) AS n FROM notifications WHERE event_code = 'FEEDBACK.SUBMITTED' AND work_request_id = ?", [tw.id]);
          ok('item 145: the manager is told (project + output)', gn.n >= 2, gn);
        }
        // item 146: old D-Map project (finished before the new app, never asked): admin / manager asks the requester by hand
        {
          let y = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Old D-Map ask' } });
          const ow = y.body;
          await call('POST', `/work-requests/${ow.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
          y = await call('POST', `/work-requests/${ow.id}/tasks`, { token: T.pm, body: { title: 'Old leaflet', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } });
          const otk = y.body;
          // finished the way the migration writes it: no app step, a legacy mapping
          await root.query("UPDATE tasks SET status = 'COMPLETED', completed_at = UTC_TIMESTAMP(3) WHERE id = ?", [otk.id]);
          await root.query("UPDATE task_revisions SET status = 'completed', closed_at = UTC_TIMESTAMP(3) WHERE task_id = ?", [otk.id]);
          await root.query("UPDATE work_requests SET status = 'COMPLETED', completed_at = UTC_TIMESTAMP(3) WHERE id = ?", [ow.id]);
          await root.query(`INSERT INTO migration_runs (tenant_id, run_uuid, mode, source_label, tool_version, status, operator, started_at)
                            VALUES (1, UUID(), 'apply', 'test 146', 'test', 'SUCCEEDED', 'test', UTC_TIMESTAMP(3))`).catch(() => null);
          const [[run]] = await root.query('SELECT id FROM migration_runs ORDER BY id DESC LIMIT 1');
          await root.query("INSERT INTO legacy_id_mappings (tenant_id, legacy_table, legacy_id, target_table, target_id, run_id) VALUES (1, 'work_requests', 990146, 'work_requests', ?, ?)", [ow.id, run.id]);
          const dueP = async () => (await call('GET', '/me/feedback-due', { token: T.pmt })).body.items.filter((i) => i.id === ow.id);
          ok('item 146: an old D-Map project is not asked by itself', (await dueP()).length === 0);
          const pg = async (tok) => (await call('GET', `/work-requests/${ow.id}`, { token: tok })).body.can_ask_feedback;
          ok('item 146: "Ask for feedback" for the manager and the admin, not for the requester or the artist', (await pg(T.pm)) === true && (await pg(T.admin)) === true
            && (await pg(T.pmt)) === false && (await pg(T.pa)) !== true, { pm: await pg(T.pm), pmt: await pg(T.pmt) });
          y = await call('GET', `/work-requests/${ow.id}/feedback/ask`, { token: T.pm });
          const orev = y.body.outputs && y.body.outputs[0];
          ok('item 146: ask options: the project and its approved task can be asked', y.status === 200 && y.body.project.state === 'can' && y.body.outputs.length === 1 && orev.state === 'can' && y.body.requester.active === true, y.body);
          ok('item 146: the artist and the requester may not ask (403)', (await call('GET', `/work-requests/${ow.id}/feedback/ask`, { token: T.pa })).status === 403
            && (await call('POST', `/work-requests/${ow.id}/feedback/ask`, { token: T.pmt, body: { project: true } })).status === 403);
          const lst = await call('GET', '/feedback/to-ask', { token: T.admin });
          ok('item 146: Dashboard list of old projects to ask has it', lst.status === 200 && lst.body.items.some((i) => i.id === ow.id && i.old_dmap === true), lst.status);
          y = await call('POST', `/work-requests/${ow.id}/feedback/ask`, { token: T.pm, body: {} });
          ok('item 146: nothing chosen -> 400', y.status === 400, y.body);
          y = await call('POST', `/work-requests/${ow.id}/feedback/ask`, { token: T.pm, body: { project: true, revisionIds: [orev.revision_id], note: 'Please rate the old work' } });
          const [ak] = await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'FEEDBACK.ASKED' AND work_request_id = ?", [ow.id]);
          const [an] = await q("SELECT COUNT(*) AS n FROM notifications WHERE event_code = 'FEEDBACK.ASKED' AND work_request_id = ? AND recipient_user_id = ?", [ow.id, U.pmt]);
          ok('item 146: manager asks the project + the task: logged, the requester is told', y.status === 200 && y.body.project === true && y.body.outputs === 1 && ak.n === 1 && an.n === 1, { b: y.body, ak, an });
          const due = await dueP();
          ok('item 146: now it waits for the requester (project + output) and opens by itself', due.length === 2 && due.every((d) => d.prompt === true) && due.some((d) => d.kind === 'project') && due.some((d) => d.kind === 'output'), due);
          y = await call('POST', `/work-requests/${ow.id}/feedback/ask`, { token: T.admin, body: { project: true } });
          ok('item 146: asked twice -> 409', y.status === 409, y.body);
          ok('item 146: no longer in the list of old projects to ask', !(await call('GET', '/feedback/to-ask', { token: T.admin })).body.items.some((i) => i.id === ow.id));
          const oo = due.find((d) => d.kind === 'output');
          y = await call('POST', `/feedback-asks/${oo.ask_id}`, { token: T.pmt, body: { rating: 1 } });
          ok('item 146: 1 star without a comment -> 400', y.status === 400, y.body);
          y = await call('POST', `/feedback-asks/${oo.ask_id}`, { token: T.pmt, body: { rating: 1, comments: 'Text was wrong' } });
          ok('item 146: 1 star with a comment -> saved', y.status === 200, y.body);
          y = await call('POST', `/work-requests/${ow.id}/feedback`, { token: T.pmt, body: { ratingQuality: 2, ratingTimeliness: 3, ratingCommunication: 4 } });
          ok('item 146: project: 2 stars on quality without its comment -> 400 (3 and 4 need none)', y.status === 400 && y.body.error.details.length === 1 && /qualityComment/.test(y.body.error.details[0]), y.body);
          y = await call('POST', `/work-requests/${ow.id}/feedback`, { token: T.pmt, body: { ratingQuality: 2, qualityComment: 'Some errors', ratingTimeliness: 3, ratingCommunication: 4 } });
          ok('item 146: with the comment -> saved; nothing waits any more', y.status === 200 && (await dueP()).length === 0, y.body);
        }
      }
      // item 60: files expire N (60) days after the project ended; warning 7 days before; "Request file" asks the manager
      {
        const fx = require('../../backend/src/services/fileExpiry.service');
        const DAYMS = 86400000;
        const img = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(150)]);
        const up = await upload(`/tasks/${tk.id}/attachments`, T.pm, 'final artwork.png', img);
        const keep = await upload(`/work-requests/${tw.id}/attachments`, T.pmt, 'brief.png', img, { purpose: 'request_brief' });
        let y = await call('GET', `/work-requests/${tw.id}`, { token: T.pmt });
        const e0 = y.body.files_expiry || {};
        const l0 = await call('GET', `/tasks/${tk.id}/attachments`, { token: T.pm });
        const f0 = (l0.body.items || []).find((f) => f.original_name === 'final artwork.png') || {};
        ok('item 60: completed project shows when its files expire (60 days), each file has its date',
          up.status === 201 && keep.status === 201 && e0.days === 60 && e0.days_left >= 59 && e0.days_left <= 60 && e0.files_live >= 2 && e0.active === false
          && f0.expired === false && Boolean(f0.expires_at), { e0, f0 });
        const [st0] = await q('SELECT storage_key FROM attachments WHERE public_id = ?', [up.body.publicId]);
        const onDisk = () => fs.existsSync(path.join(UPLOAD_DIR, st0.storage_key));
        let r0 = await fx.run({ workRequestId: tw.id, now: new Date(Date.now() + 61 * DAYMS) });
        const t0 = r0.summary.tenants[0];
        ok('item 60: default mode is dry run: lists the files, deletes nothing', t0.mode === 'dry_run' && t0.files_due >= 2 && t0.expired === 0 && onDisk(), t0);
        r0 = await fx.run({ workRequestId: tw.id, now: new Date(Date.now() + 54 * DAYMS), mode: 'on' });
        const [wn] = await q("SELECT COUNT(*) AS n FROM notifications WHERE event_code = 'WORK_REQUEST.FILES_EXPIRING' AND work_request_id = ?", [tw.id]);
        const [wp] = await q("SELECT COUNT(*) AS n FROM notifications WHERE event_code = 'WORK_REQUEST.FILES_EXPIRING' AND work_request_id = ? AND recipient_user_id = ?", [tw.id, U.pmt]);
        const [wl] = await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'WORK_REQUEST.FILES_EXPIRING' AND work_request_id = ?", [tw.id]);
        ok('item 60: 7 days before -> PMT + manager warned once, logged, nothing deleted yet',
          r0.summary.tenants[0].warned === 1 && r0.summary.tenants[0].expired === 0 && wn.n >= 2 && wp.n === 1 && wl.n === 1 && onDisk(), { t: r0.summary.tenants[0], wn, wp, wl });
        r0 = await fx.run({ workRequestId: tw.id, now: new Date(Date.now() + 55 * DAYMS), mode: 'on' });
        ok('item 60: the warning is not sent twice', r0.summary.tenants[0].warned === 0 && r0.summary.tenants[0].projects_to_warn === 0, r0.summary.tenants[0]);
        r0 = await fx.run({ workRequestId: tw.id, now: new Date(Date.now() + 61 * DAYMS), mode: 'on' });
        const [ex] = await q('SELECT expired_at, original_name, size_bytes FROM attachments WHERE public_id = ?', [up.body.publicId]);
        const [el] = await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'ATTACHMENT.EXPIRED' AND work_request_id = ?", [tw.id]);
        ok('item 60: after 60 days -> bytes deleted, row kept (name + size), one log row per file',
          r0.failed === 0 && r0.summary.tenants[0].expired >= 2 && ex.expired_at && ex.original_name === 'final artwork.png' && Number(ex.size_bytes) > 0 && !onDisk() && el.n >= 2,
          { r: r0.summary, ex, el, disk: onDisk() });
        const dl = await call('GET', `/attachments/${up.body.publicId}/download`, { token: T.pm });
        const pv = await call('GET', `/attachments/${up.body.publicId}/download?inline=1`, { token: T.pm });
        const l1 = await call('GET', `/tasks/${tk.id}/attachments`, { token: T.pm });
        const f1 = (l1.body.items || []).find((f) => f.original_name === 'final artwork.png') || {};
        y = await call('GET', `/work-requests/${tw.id}`, { token: T.pmt });
        ok('item 60: expired file: download + preview -> 410 FILE_EXPIRED; list marks it expired; project counts it',
          dl.status === 410 && dl.body.error.code === 'FILE_EXPIRED' && pv.status === 410 && f1.expired === true && f1.expires_at === null
          && y.body.files_expiry.files_expired >= 2, { dl: dl.status, pv: pv.status, f1, fx: y.body.files_expiry });
        const rq = await call('POST', `/attachments/${keep.body.publicId}/request-file`, { token: T.pmt, body: { note: 'Need it for print' } });
        const [rn] = await q("SELECT COUNT(*) AS n FROM notifications n JOIN users u ON u.id = n.recipient_user_id WHERE n.event_code = 'ATTACHMENT.FILE_REQUESTED' AND n.work_request_id = ? AND u.email LIKE 'pinmgr%'", [tw.id]);
        const [rl] = await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'ATTACHMENT.FILE_REQUESTED' AND work_request_id = ?", [tw.id]);
        ok('item 60: "Request file" on an expired file -> the manager is told, logged', rq.status === 200 && rq.body.requested === true && rn.n === 1 && rl.n === 1, { b: rq.body, rn, rl });
        const re = await upload(`/tasks/${tk.id}/attachments`, T.pm, 'final artwork.png', img);
        const l2 = await call('GET', `/tasks/${tk.id}/attachments`, { token: T.pm });
        const f2 = (l2.body.items || []).find((f) => f.public_id === re.body.publicId) || {};
        const nr = await call('POST', `/attachments/${re.body.publicId}/request-file`, { token: T.pm, body: {} });
        ok('item 60: the manager uploads it again -> a new file with its own 60 days; asking for a live file -> 422',
          re.status === 201 && f2.expired === false && f2.expires_at && Date.parse(f2.expires_at) > Date.now() + 59 * DAYMS && nr.status === 422, { nr: nr.status, code: nr.body && nr.body.error && nr.body.error.code, exp: f2.expires_at });
        await call('DELETE', `/attachments/${re.body.publicId}`, { token: T.pm, body: { reason: 'test file only' } });
      }
      x = await ta(T.pmt, 'post_completion_change', { reason: 'One more size please' });
      ok('PMT asks for changes after completion -> CHANGES_REQUESTED (reopened)', x.body.to === 'CHANGES_REQUESTED', x.body);
      ok('...project back to IN_PROGRESS (reopened)', (await wst()) === 'IN_PROGRESS', await wst());
      { const rw = await call('GET', `/work-requests/${tw.id}`, { token: T.pmt }); const rd = await require('../../backend/src/services/fileExpiry.service').run({ workRequestId: tw.id, now: new Date(Date.now() + 200 * 86400000), mode: 'on' });
        ok('item 60: reopened project -> no expiry date, the job leaves its files alone', rw.body.files_expiry === null && rd.summary.tenants[0].files_due === 0, { fx: rw.body.files_expiry, t: rd.summary.tenants[0] }); }
      // items 66 + 71: the change gets the PMT's reference file; the task page has the project deadline for the dialog
      {
        const crId = x.body.changeRequestId;
        const img = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(120)]);
        const up = await upload(`/tasks/${tk.id}/attachments`, T.pmt, 'reference.png', img, { purpose: 'change_reference', changeRequestId: String(crId) });
        const tp = await call('GET', `/tasks/${tk.id}`, { token: T.pmt });
        const c0 = (tp.body.changes || [])[0] || {};
        ok('items 66 + 71: PMT reopens with a reference file -> file on the change; task page carries the project deadline',
          crId && up.status === 201 && (c0.files || []).length === 1 && c0.files[0].original_name === 'reference.png'
          && tp.body.request_due_date === String((await q("SELECT DATE_FORMAT(due_date, '%Y-%m-%d') AS d FROM work_requests WHERE id = ?", [tw.id]))[0].d), { crId, up: up.status, c0, due: tp.body.request_due_date });
      }
      x = await ta(T.pmt, 'withdraw_change');
      ok('take back without reason -> 400', x.status === 400, x.body);
      x = await ta(T.pmt, 'withdraw_change', { reason: 'Not needed after all' });
      const [tb] = await q('SELECT status, current_revision_no FROM tasks WHERE id = ?', [tk.id]);
      const [tcr] = await q('SELECT status, cancel_reason FROM change_requests WHERE task_id = ? ORDER BY id DESC LIMIT 1', [tk.id]);
      ok('PMT takes the change back -> task COMPLETED again on round 1, change CANCELLED with the reason', x.status === 200 && tb.status === 'COMPLETED'
        && tb.current_revision_no === 1 && tcr.status === 'CANCELLED' && tcr.cancel_reason === 'Not needed after all', { body: x.body, tb, tcr });
      ok('...project COMPLETED again', (await wst()) === 'COMPLETED', await wst());
      x = await ta(T.pmt, 'post_completion_change', { reason: 'Again' });
      x = await ta(T.pm, 'cancel', { reason: 'Stopped' });
      const [tcr2] = await q('SELECT status FROM change_requests WHERE task_id = ? ORDER BY id DESC LIMIT 1', [tk.id]);
      ok('manager cancels a task with an open change -> change CANCELLED too', x.status === 200 && tcr2.status === 'CANCELLED', { body: x.body, tcr2 });
      ok('...only task cancelled, nothing approved -> project stays IN_PROGRESS (not completed)', (await wst()) === 'IN_PROGRESS', await wst());

      // soft delete (user 2026-12-08): only project / task manager + admin, reason required, never a real DELETE
      x = await call('DELETE', `/tasks/${tk.id}`, { token: T.pmt, body: { reason: 'x' } });
      ok('PMT cannot delete a task (403)', x.status === 403, x.body);
      x = await call('DELETE', `/tasks/${tk.id}`, { token: T.pa, body: { reason: 'x' } });
      ok('artist cannot delete a task (403)', x.status === 403, x.body);
      x = await call('DELETE', `/tasks/${tk.id}`, { token: T.pm });
      ok('delete without reason -> 400', x.status === 400, x.body);
      x = await call('DELETE', `/tasks/${tk.id}`, { token: T.pm, body: { reason: 'Duplicate task' } });
      const [dt] = await q('SELECT deleted_at, deleted_by FROM tasks WHERE id = ?', [tk.id]);
      const [dtl] = await q("SELECT reason FROM audit_logs WHERE event_code = 'TASK.DELETED' AND entity_id = ?", [tk.id]);
      ok('manager soft-deletes the task: row kept with deleted_at / deleted_by, logged with the reason', x.status === 200 && dt && dt.deleted_at && dt.deleted_by && dtl && dtl.reason === 'Duplicate task', { body: x.body, dt, dtl });
      x = await call('GET', `/tasks/${tk.id}`, { token: T.pm });
      ok('a deleted task is gone from the app (404)', x.status === 404, x.body);
      x = await call('DELETE', `/work-requests/${tw.id}`, { token: T.pmt, body: { reason: 'x' } });
      ok('PMT cannot delete a project (403); PMT cancels instead', x.status === 403, x.body);
      x = await call('DELETE', `/work-requests/${tw.id}`, { token: T.admin, body: { reason: 'Test data' } });
      const [dw] = await q('SELECT deleted_at FROM work_requests WHERE id = ?', [tw.id]);
      ok('admin soft-deletes the project (row kept, deleted_at set)', x.status === 200 && dw && dw.deleted_at, { body: x.body, dw });
      x = await call('GET', '/work-requests?limit=200', { token: T.pm });
      ok('deleted project is not in the lists', x.status === 200 && !x.body.items.some((i) => i.id === tw.id), x.body.total);
    }

    console.log('\n-- move a task to another artist (item 23): reason, both told, logged');
    {
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Move test' } });
      const mw = x.body;
      await call('POST', `/work-requests/${mw.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      x = await call('POST', `/work-requests/${mw.id}/tasks`, { token: T.pm, body: { title: 'Leaflet', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } });
      const mt = x.body; let mv = 1;
      ok('setup: task for the move test', x.status === 201 && mt.id, x.body);
      const ma = async (tok, code, b = {}) => { const res = await call('POST', `/tasks/${mt.id}/transitions/${code}`, { token: tok, body: { rowVersion: mv, ...b } }); if (res.status === 200) mv = res.body.rowVersion; return res; };
      await ma(T.pa, 'artist_accept'); await ma(T.pa, 'start');
      x = await ma(T.pm, 'reassign', { assigneeUserId: U.art3 });
      ok('move without a reason -> refused', x.status === 400 || x.status === 422, x.body);
      x = await ma(T.pm, 'reassign', { assigneeUserId: U.art3, reason: 'Pin artist is on a rush job' });
      ok('move IN_PROGRESS task to another artist with a reason -> ASSIGNED', x.status === 200 && x.body.to === 'ASSIGNED', x.body);
      const [o] = await q("SELECT title FROM notifications WHERE recipient_user_id = ? AND event_code = 'TASK.REASSIGNED' AND task_id = ? ORDER BY id DESC LIMIT 1", [PA, mt.id]);
      const [n] = await q('SELECT COUNT(*) AS n FROM notifications WHERE recipient_user_id = ? AND task_id = ?', [U.art3, mt.id]);
      ok('old artist told with the reason, new artist told', o && /given to art3\. Reason: Pin artist is on a rush job/.test(o.title) && n.n >= 1, { o, n });
      const md = await call('GET', `/tasks/${mt.id}`, { token: T.pm });
      const h = (md.body.history || []).filter((y) => y.transition_code === 'reassign').pop() || {};
      const js = (v) => (typeof v === 'string' ? JSON.parse(v) : v) || {};
      ok('log: reason + given to art3, taken from the first artist', h.reason === 'Pin artist is on a rush job' && js(h.given_to).name === 'art3' && js(h.taken_from).name === 'pinartist', h);
      x = await call('GET', `/tasks/${mt.id}`, { token: T.pa });
      ok('old artist still opens it ("former")', x.status === 200 && x.body.my_part === 'former', x.body.my_part);
      x = await ma(T.pa, 'artist_accept');
      ok('old artist cannot accept it again (403)', x.status === 403, x.body);
      await call('DELETE', `/tasks/${mt.id}`, { token: T.pm, body: { reason: 'Test data' } });
      await call('DELETE', `/work-requests/${mw.id}`, { token: T.admin, body: { reason: 'Test data' } });
    }

    console.log('\n-- manager picks what the PMT gets (item 25)');
    {
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Output pick test' } });
      const ow = x.body;
      await call('POST', `/work-requests/${ow.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      x = await call('POST', `/work-requests/${ow.id}/tasks`, { token: T.pm, body: { title: 'Web page', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } });
      const ot = x.body; let ov = 1;
      const oa = async (tok, code, b = {}) => { const res = await call('POST', `/tasks/${ot.id}/transitions/${code}`, { token: tok, body: { rowVersion: ov, ...b } }); if (res.status === 200) ov = res.body.rowVersion; return res; };
      await oa(T.pa, 'artist_accept'); await oa(T.pa, 'start');
      x = await oa(T.pa, 'submit', { comment: 'Backend notes: internal only', link: 'https://example.com/site' });
      const subId = x.body.submissionId;
      const f1 = await upload(`/tasks/${ot.id}/attachments`, T.pa, 'home.png', PNG, { purpose: 'submission', submissionId: subId });
      const f2 = await upload(`/tasks/${ot.id}/attachments`, T.pa, 'db-dump.png', PNG, { purpose: 'submission', submissionId: subId });
      ok('setup: submission with a link, a note and 2 files', subId && f1.status === 201 && f2.status === 201, [f1.body, f2.body]);
      const early = await call('GET', `/tasks/${ot.id}/attachments`, { token: T.pmt }); // item 139
      ok('item 139: before the manager forwards it, the PMT gets no link', early.status === 200 && early.body.links.length === 0, early.body);
      x = await oa(T.pm, 'manager_approve', { share: { fileIds: [], link: false, note: false } });
      ok('forward with nothing chosen -> 400', x.status === 400, x.body);
      x = await oa(T.pm, 'manager_approve', { share: { fileIds: [999999], link: true } });
      ok('forward with a file of another submission -> 400', x.status === 400, x.body);
      x = await oa(T.pm, 'manager_approve', { share: { fileIds: [f1.body.id], link: true, note: false } });
      ok('forward with only home.png + the link -> PMT_REVIEW, answer says what was shared',
        x.status === 200 && x.body.to === 'PMT_REVIEW' && x.body.shared && x.body.shared.files.join() === 'home.png' && x.body.shared.kept_back.join() === 'db-dump.png' && x.body.shared.link === true && x.body.shared.note === false, x.body);
      const pf = await call('GET', `/tasks/${ot.id}/attachments`, { token: T.pmt });
      const mf = await call('GET', `/tasks/${ot.id}/attachments`, { token: T.pm });
      ok('PMT gets only home.png; the manager still sees both', pf.body.items.map((i) => i.original_name).join() === 'home.png' && mf.body.items.length === 2, { pmt: pf.body.items.map((i) => i.original_name), mgr: mf.body.items.length });
      const pwl = await call('GET', `/work-requests/${ow.id}/attachments`, { token: T.pmt }); // item 139
      ok('item 139: the submitted link comes with the files (task + project); the PMT sees no artist name',
        [pf, mf, pwl].every((y) => y.body.links.length === 1 && y.body.links[0].link === 'https://example.com/site') && pf.body.links[0].submitted_by === null
        && pf.body.links[0].submitted_by_name === 'Creative team' && Number(mf.body.links[0].submitted_by) === Number(PA), { pmt: pf.body.links, mgr: mf.body.links });
      const pd = await call('GET', `/tasks/${ot.id}`, { token: T.pmt });
      const ps = (pd.body.submissions || [])[0] || {};
      ok('PMT sees the link but not the note', ps.link === 'https://example.com/site' && ps.comments === null, ps);
      const pr = await call('GET', `/attachments/${f2.body.publicId}/download`, { token: T.pmt });
      ok('PMT cannot download the file kept back (404)', pr.status === 404, pr.status);
      const md = await call('GET', `/tasks/${ot.id}`, { token: T.pm });
      const ms = (md.body.submissions || [])[0] || {};
      const hf = (md.body.history || []).filter((y) => y.transition_code === 'manager_approve').pop() || {};
      const [al] = await q("SELECT metadata FROM status_history WHERE entity_type = 'task' AND entity_id = ? AND transition_code = 'manager_approve'", [ot.id]);
      const meta = typeof al.metadata === 'string' ? JSON.parse(al.metadata) : al.metadata;
      ok('manager still sees the note; log says what was shared and what was kept back',
        ms.comments === 'Backend notes: internal only' && hf.transition_code === 'manager_approve' && meta.shared_with_pmt.kept_back.join() === 'db-dump.png', { ms, meta });
      // item 140: a delivery migrated before item 139 has no link of its own: the old D-Map kept it on the task
      await q('UPDATE tasks SET link = ? WHERE id = ?', ['https://example.com/old-output', ot.id]);
      await q(`INSERT INTO submissions (tenant_id, public_id, task_id, revision_id, work_request_id, submission_no, version_label, submitted_by, submitted_at, idempotency_key)
               SELECT tenant_id, UUID(), task_id, revision_id, work_request_id, submission_no + x.n, CONCAT('R1.S', submission_no + x.n), submitted_by, UTC_TIMESTAMP(3), CONCAT('legacy-test-', x.n)
                 FROM submissions JOIN (SELECT 1 AS n UNION SELECT 2) x WHERE id = ?`, [subId]);
      const lt = await call('GET', `/tasks/${ot.id}`, { token: T.pm }); const la = await call('GET', `/tasks/${ot.id}/attachments`, { token: T.pm });
      const lp = await call('GET', `/tasks/${ot.id}/attachments`, { token: T.pmt });
      ok('item 140: only the newest migrated delivery shows the old output link; a delivery of the new app keeps its own; not forwarded = hidden from the PMT',
        lt.body.submissions.map((y) => y.link).join() === 'https://example.com/site,,https://example.com/old-output' && la.body.links.length === 2 && lp.body.links.length === 1, { l: lt.body.submissions, la: la.body.links });
      await call('DELETE', `/tasks/${ot.id}`, { token: T.pm, body: { reason: 'Test data' } });
      await call('DELETE', `/work-requests/${ow.id}`, { token: T.admin, body: { reason: 'Test data' } });
    }

    console.log('\n-- forward several at once (item 25b)');
    {
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Bulk forward test' } });
      const bw = x.body;
      await call('POST', `/work-requests/${bw.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      const mkDone = async (title, link) => { // a task waiting for the manager, with a link and a note
        const r0 = await call('POST', `/work-requests/${bw.id}/tasks`, { token: T.pm, body: { title, taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } });
        let v = 1; const go = async (code, b = {}) => { const r = await call('POST', `/tasks/${r0.body.id}/transitions/${code}`, { token: T.pa, body: { rowVersion: v, ...b } }); if (r.status === 200) v = r.body.rowVersion; return r; };
        await go('artist_accept'); await go('start'); if (link) await go('submit', { comment: `${title} note`, link });
        return { id: r0.body.id, v };
      };
      const a1 = await mkDone('Banner A', 'https://example.com/a');
      const a2 = await mkDone('Banner B', 'https://example.com/b');
      const a3 = await mkDone('Banner C', null); // still IN_PROGRESS: cannot be approved
      ok('setup: 2 tasks waiting for the manager, 1 still with the artist', a1.id && a2.id && a3.id, [a1, a2, a3]);
      x = await call('POST', `/work-requests/${bw.id}/forward`, { token: T.pm, body: { items: [] } });
      ok('forward with no items -> 400', x.status === 400, x.body);
      x = await call('POST', `/work-requests/${bw.id}/forward`, { token: T.pmt, body: { items: [{ taskId: a1.id, rowVersion: a1.v }] } });
      ok('PMT cannot forward: item refused (403), task unchanged', x.status === 200 && x.body.done.length === 0 && x.body.failed[0].code === 'FORBIDDEN', x.body);
      x = await call('POST', `/work-requests/${bw.id}/forward`, { token: T.pm, body: { items: [
        { taskId: a1.id, rowVersion: a1.v, share: { fileIds: [], link: true, note: false } },
        { taskId: a2.id, rowVersion: a2.v },
        { taskId: a3.id, rowVersion: a3.v },
        { taskId: task.id, rowVersion: 1 },
      ] } });
      const fc = (x.body.failed || []).map((f) => f.code).sort().join();
      ok('manager forwards 2 at once; the one not ready and the one from another project are refused, the rest still go',
        x.status === 200 && x.body.done.length === 2 && x.body.done.every((d) => d.to === 'PMT_REVIEW') && x.body.failed.length === 2 && /VALIDATION_FAILED/.test(fc), x.body);
      const p1 = await call('GET', `/tasks/${a1.id}`, { token: T.pmt });
      const p2 = await call('GET', `/tasks/${a2.id}`, { token: T.pmt });
      const s1 = (p1.body.submissions || [])[0] || {}; const s2 = (p2.body.submissions || [])[0] || {};
      ok('each task got its own choice: A link only, B everything', s1.link === 'https://example.com/a' && s1.comments === null && s2.link === 'https://example.com/b' && s2.comments === 'Banner B note', { s1, s2 });
      const [lg] = await q("SELECT COUNT(*) AS n FROM status_history WHERE entity_type = 'task' AND entity_id IN (?, ?) AND transition_code = 'manager_approve'", [a1.id, a2.id]);
      ok('each forwarded task has its own log row', lg.n === 2, lg);
      for (const id of [a1.id, a2.id, a3.id]) await call('DELETE', `/tasks/${id}`, { token: T.pm, body: { reason: 'Test data' } });
      await call('DELETE', `/work-requests/${bw.id}`, { token: T.admin, body: { reason: 'Test data' } });
    }

    console.log('\n-- legacy step fields: accept start date, submit numbers per team (item 29)');
    {
      const ymd = (d) => d.toISOString().slice(0, 10);
      const ist = () => new Date(Date.now() + 330 * 60000);
      const nextDay = (dow) => { const d = ist(); d.setUTCDate(d.getUTCDate() + 1); while (d.getUTCDay() !== dow) d.setUTCDate(d.getUTCDate() + 1); return ymd(d); };
      const dl = (() => { const d = ist(); d.setUTCDate(d.getUTCDate() + 21); return ymd(d); })();
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Fields test' } });
      const fw = x.body;
      await call('POST', `/work-requests/${fw.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      x = await call('POST', `/work-requests/${fw.id}/tasks`, { token: T.pm, body: { title: 'Leaflet A5', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: dl } });
      const ft = x.body; let fv = 1;
      const fa = async (code, b = {}) => { const res = await call('POST', `/tasks/${ft.id}/transitions/${code}`, { token: T.pa, body: { rowVersion: fv, ...b } }); if (res.status === 200) fv = res.body.rowVersion; return res; };
      x = await fa('artist_accept', { startDate: '2020-01-06' });
      ok('accept with a start date in the past -> 400', x.status === 400, x.body);
      x = await fa('artist_accept', { startDate: nextDay(6) });
      ok('accept with a Saturday start -> 400 (working days only)', x.status === 400, x.body);
      x = await fa('artist_accept', { startDate: '2099-01-05' });
      ok('accept with a start after the deadline -> 400', x.status === 400 && /deadline/.test(x.body.error.message), x.body);
      {
        // item 88: company holidays: not a working day for lead times and start dates; Super Admin manages them
        const hd = nextDay(2);
        const ltBefore = (await call('GET', '/reference/lead-times', { token: T.pmt })).body.items.find((i) => i.priority === 'low').earliest;
        let hx = await call('POST', '/holidays', { token: T.pm, body: { date: hd, name: 'Test holiday' } });
        ok('item 88: only the Super Admin adds holidays (manager 403)', hx.status === 403, hx.status);
        hx = await call('POST', '/holidays', { token: T.admin, body: { date: hd, name: 'Test holiday' } });
        const hid = hx.body.id;
        const dup = await call('POST', '/holidays', { token: T.admin, body: { date: hd, name: 'Again' } });
        const ls = await call('GET', `/holidays?year=${hd.slice(0, 4)}`, { token: T.pa });
        ok('item 88: holiday added (logged), same date again -> 409, everyone can read the list', hx.status === 201 && dup.status === 409
          && ls.status === 200 && ls.body.items.some((i) => i.date === hd)
          && (await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'HOLIDAY.ADDED'"))[0].n >= 1, { s: hx.status, d: dup.status });
        const ltAfter = (await call('GET', '/reference/lead-times', { token: T.pmt })).body.items.find((i) => i.priority === 'low').earliest;
        ok('item 88: lead time skips the holiday (earliest date one working day later)', ltAfter > ltBefore, { ltBefore, ltAfter });
        hx = await fa('artist_accept', { startDate: hd });
        ok('item 88: start date on a holiday -> 400', hx.status === 400 && /holiday/.test(hx.body.error.message), hx.body);
        hx = await call('DELETE', `/holidays/${hid}`, { token: T.admin });
        ok('item 88: holiday removed (logged)', hx.status === 200 && (await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'HOLIDAY.REMOVED'"))[0].n >= 1, hx.status);
      }
      const sd = nextDay(1);
      x = await fa('artist_accept', { startDate: sd });
      const [fs] = await q("SELECT DATE_FORMAT(start_date, '%Y-%m-%d') AS start_date FROM tasks WHERE id = ?", [ft.id]);
      ok('accept with a working day -> start date saved', x.status === 200 && fs.start_date === sd, { b: x.body, fs });
      x = await call('GET', `/tasks/${ft.id}/submit-form`, { token: T.pa });
      const form = x.body;
      ok('submit form: the team\'s fields (quantity label + numbers + ticks)', x.status === 200 && form.quantity && form.quantity.label && Array.isArray(form.fields) && Array.isArray(form.checks) && form.checks.length >= 1, form);
      await fa('start');
      x = await fa('submit', { link: 'https://example.com/work', comment: 'done', metrics: { not_a_metric: 3 } });
      ok('submit with a number not asked for this team -> 400', x.status === 400, x.body);
      const ck = form.checks.find((c) => c.count && c.code) || form.checks[0];
      const metrics = {}; for (const f of form.fields) metrics[f.code] = 2;
      if (ck.code && ck.count) {
        // item 76: a ticked box needs its number, more than 0
        const z = await fa('submit', { link: 'https://example.com/work', comment: 'done', quantity: 3, metrics: { ...metrics, [ck.code]: true, [ck.count.code]: 0 } });
        const e = await fa('submit', { link: 'https://example.com/work', comment: 'done', quantity: 3, metrics: { ...metrics, [ck.code]: true } });
        ok('item 76: ticked box with 0 or without its number -> 400 (names the field)', z.status === 400 && e.status === 400
          && JSON.stringify(z.body).includes(ck.count.label), { z: z.body, e: e.status });
      }
      if (ck.code) metrics[ck.code] = true; if (ck.count) metrics[ck.count.code] = 4;
      x = await fa('submit', { link: 'https://example.com/work', comment: 'done', quantity: 3, metrics });
      const [fq] = await q('SELECT quantity FROM tasks WHERE id = ?', [ft.id]);
      const [fm] = await q('SELECT COUNT(*) AS n FROM submission_metrics WHERE submission_id = ?', [x.body.submissionId]);
      ok('submit with quantity + the team\'s numbers: quantity on the task, numbers saved', x.status === 200 && fq.quantity === 3 && fm.n === Object.keys(metrics).length, { b: x.body, fq, fm, metrics });
      const md = await call('GET', `/tasks/${ft.id}`, { token: T.pm });
      ok('manager sees the numbers on the submission', ((md.body.submissions || [])[0] || {}).metrics.length === Object.keys(metrics).length, md.body.submissions);
      const pre = await call('GET', `/tasks/${ft.id}`, { token: T.pmt });
      ok('item 30: before the manager forwards it, the PMT sees no delivery date (flow rule)', pre.body.dates && pre.body.dates.actual.first_delivered_at === null, pre.body.dates);
      // item 32: every update of the project in one list
      let ac = await call('GET', `/work-requests/${fw.id}/activity`, { token: T.pm });
      const codes = ac.body.items.map((i) => i.transition_code);
      ok('item 32: updates list = project + task steps, newest first, with the task number', ac.status === 200 && codes.includes('accept') && codes.includes('submit')
        && codes.includes('artist_accept') && ac.body.items[0].transition_code === 'submit' && ac.body.items.find((i) => i.entity_type === 'task').task_no, codes);
      ac = await call('GET', `/work-requests/${fw.id}/activity`, { token: T.pmt });
      ok('item 32: PMT updates: no unforwarded work, no artist names', ac.status === 200 && !ac.body.items.some((i) => i.transition_code === 'submit')
        && !ac.body.items.some((i) => i.actor_name === 'pinartist'), ac.body.items.map((i) => [i.transition_code, i.actor_name]));
      await call('POST', `/tasks/${ft.id}/transitions/manager_approve`, { token: T.pm, body: { rowVersion: fv } });
      const pd = await call('GET', `/tasks/${ft.id}`, { token: T.pmt });
      ok('PMT does not get the internal numbers', ((pd.body.submissions || [])[0] || {}).metrics.length === 0, pd.body.submissions);
      // item 30: planned vs actual
      const dd = pd.body.dates || {};
      ok('item 30: planned start + deadline kept as planned; actual accept / start / first delivery from the log; not late',
        dd.planned && dd.planned.start === sd && dd.planned.deadline === dl && dd.actual.accepted_at && dd.actual.started_at && dd.actual.first_delivered_at
        && dd.overdue_days === 0 && dd.days_late === 0 && dd.on_time === null, dd);
      await root.query("UPDATE tasks SET deadline = '2020-01-01' WHERE id = ?", [ft.id]);
      const od = await call('GET', `/tasks/${ft.id}`, { token: T.pm });
      ok('item 30: open after the deadline -> overdue days counted', od.body.dates.overdue_days > 300, od.body.dates);
      await root.query("UPDATE tasks SET deadline = ? WHERE id = ?", [dl, ft.id]);
      // item 68 + 69 (user 2026-12-10): real dates. start = the day Start was pressed (planned was later), end = the day it was submitted
      {
        const today = ymd(ist());
        const dts = async (sql) => (await q(sql, [ft.id]))[0] || {};
        const rd = await dts("SELECT DATE_FORMAT(start_date, '%Y-%m-%d') AS s, DATE_FORMAT(end_date, '%Y-%m-%d') AS e FROM tasks WHERE id = ?");
        const r1 = await dts("SELECT DATE_FORMAT(start_date, '%Y-%m-%d') AS s, DATE_FORMAT(end_date, '%Y-%m-%d') AS e FROM task_revisions WHERE task_id = ? AND revision_no = 1");
        ok('item 68: task start = day Start was pressed (planned later), end = submission day, before approval; round 1 the same',
          sd > today && rd.s === today && rd.e === today && r1.s === today && r1.e === today, { rd, r1, sd, today });
        ok('item 68: task page shows planned start + real start / end', dd.planned.start === sd && dd.actual.start_date === today && dd.actual.end_date === today, dd);
        const rv = async () => (await dts('SELECT row_version AS v FROM tasks WHERE id = ?')).v;
        const go = async (tok, code, b = {}) => call('POST', `/tasks/${ft.id}/transitions/${code}`, { token: tok, body: { rowVersion: await rv(), ...b } });
        x = await go(T.pmt, 'pmt_request_changes', { reason: 'Bigger logo', deadline: dl });
        ok('setup: PMT asks changes', x.status === 200, x.body);
        let cr = await dts("SELECT start_date AS s, end_date AS e FROM task_revisions WHERE task_id = ? AND revision_no = 2");
        ok('item 68: a new change has no dates yet', cr.s === null && cr.e === null, cr);
        await go(T.pm, 'accept_change', { assigneeUserId: PA, deadline: FAR, complexity: 'medium' });
        await go(T.pa, 'artist_accept', { startDate: sd });
        let tk = await dts("SELECT DATE_FORMAT(start_date, '%Y-%m-%d') AS s, DATE_FORMAT(end_date, '%Y-%m-%d') AS e FROM tasks WHERE id = ?");
        cr = await dts("SELECT DATE_FORMAT(start_date, '%Y-%m-%d') AS s FROM task_revisions WHERE task_id = ? AND revision_no = 2");
        ok('item 68: planned start of the change goes on the change round, the task dates stay', tk.s === today && tk.e === today && cr.s === sd, { tk, cr });
        x = await go(T.pa, 'start');
        cr = await dts("SELECT DATE_FORMAT(start_date, '%Y-%m-%d') AS s, end_date AS e FROM task_revisions WHERE task_id = ? AND revision_no = 2");
        ok('item 68: change start = day Start was pressed, no end yet', x.status === 200 && cr.s === today && cr.e === null, { b: x.body, cr });
        x = await go(T.pa, 'submit', { link: 'https://example.com/work', comment: 'changed', quantity: 1, metrics });
        cr = await dts("SELECT DATE_FORMAT(start_date, '%Y-%m-%d') AS s, DATE_FORMAT(end_date, '%Y-%m-%d') AS e FROM task_revisions WHERE task_id = ? AND revision_no = 2");
        tk = await dts("SELECT DATE_FORMAT(start_date, '%Y-%m-%d') AS s, DATE_FORMAT(end_date, '%Y-%m-%d') AS e FROM tasks WHERE id = ?");
        ok('item 68: change end = its submission day; the task keeps its own dates', x.status === 200 && cr.s === today && cr.e === today && tk.s === today && tk.e === today, { b: x.body, cr, tk });
        const cd = await call('GET', `/tasks/${ft.id}`, { token: T.pm });
        const c2 = (cd.body.changes || [])[0] || {};
        ok('item 68: task page change box carries the change dates', c2.start_date === today && c2.end_date === today, c2);
        // the end is never before the start (a broken old row is put right on submit)
        await root.query("UPDATE task_revisions SET start_date = '2099-01-01' WHERE task_id = ? AND revision_no = 2", [ft.id]);
        await go(T.pm, 'manager_reject', { reason: 'again' });
        await go(T.pa, 'submit', { link: 'https://example.com/work', comment: 'again', quantity: 1, metrics });
        cr = await dts("SELECT DATE_FORMAT(start_date, '%Y-%m-%d') AS s, DATE_FORMAT(end_date, '%Y-%m-%d') AS e FROM task_revisions WHERE task_id = ? AND revision_no = 2");
        ok('item 68: end never before start (start after the end is pulled back to the end)', cr.s === today && cr.e === today, cr);
        // user 2026-12-10: every manager approval is kept with its date and can be read back
        x = await go(T.pm, 'manager_approve');
        const ma = { manager_approvals: (await call('GET', `/tasks/${ft.id}`, { token: T.pm })).body.revisions.flatMap((r) => r.dates.actual.manager_approvals) }; // V03 U4: each round has its own
        const ap = ma.manager_approvals || [];
        const [an] = await q("SELECT COUNT(*) AS n FROM review_decisions WHERE task_id = ? AND stage = 'manager' AND decision = 'approved'", [ft.id]);
        ok('manager approvals: one per approved version with its date (R1 + R2.S2), same as the DB',
          x.status === 200 && ap.length === 2 && an.n === 2 && ap.every((a) => a.approved_at && a.submitted_at) && ap[1].version === 'R2.S2', { ap, an });
        const pa = { manager_approvals: (await call('GET', `/tasks/${ft.id}`, { token: T.pmt })).body.revisions.flatMap((r) => r.dates.actual.manager_approvals) }; // V03 U4: each round has its own
        ok('manager approvals: the PMT also sees the approval dates', (pa.manager_approvals || []).length === 2, pa.manager_approvals);
        // item 72: the project page shows the change's approvals (accepted by the manager, manager approved)
        const pj = await call('GET', `/work-requests/${fw.id}`, { token: T.pmt });
        const pc = (pj.body.changes || [])[0] || {};
        ok('item 72: project changes carry accepted-by + manager approved date', pc.accepted_at && pc.accepted_by_name && pc.manager_approved_at && pc.pmt_approved_at === null, pc);
        // item 96 (user 2026-12-14): one page per change, its own comment thread, links to /tasks/<uuid>/v<n>/changes/<uuid>
        {
          const [crow] = await q('SELECT c.id, c.public_id, t.public_id AS tp FROM change_requests c JOIN tasks t ON t.id = c.task_id WHERE c.task_id = ? ORDER BY c.id DESC LIMIT 1', [ft.id]);
          const full = `/tasks/${crow.tp}/v2/changes/${crow.public_id}`;
          let g = await call('GET', `/changes/${crow.public_id}`, { token: T.pm });
          const gb = g.body || {};
          ok('item 96: GET /changes/<uuid> -> Change 1, version v2, full path, chain Task -> Change 1 (this one marked), current',
            g.status === 200 && gb.change.number === 1 && gb.change.version === 'v2' && gb.change.path === full && gb.is_current === true
            && gb.chain.length === 2 && gb.chain[0].kind === 'task' && gb.chain[1].selected === true && gb.chain[1].path === full, { s: g.status, c: gb.change, chain: gb.chain });
          ok('item 96: only this round: 2 deliveries of R2 (S1, S2), its decisions and steps', gb.submissions.length === 2 && gb.submissions.every((x) => x.version_label.startsWith('R2'))
            && gb.decisions.length >= 2 && gb.history.length > 0 && gb.history.some((h1) => h1.transition_code === 'manager_approve'), gb.submissions && gb.submissions.map((x) => x.version_label));
          g = await call('GET', `/changes/${crow.id}`, { token: T.pm });
          ok('item 96: a numeric id works too (same full path)', g.status === 200 && g.body.change.path === full, g.status);
          g = await call('GET', '/changes/999999', { token: T.pm });
          ok('item 96: unknown change -> 404', g.status === 404, g.status);
          g = await call('GET', `/changes/${crow.public_id}`, { token: T.pmt });
          ok('item 96: PMT sees the change without artist names', g.status === 200 && !JSON.stringify(g.body.submissions).includes('pinartist')
            && !JSON.stringify(g.body.assignments).includes('pinartist') && g.body.artist !== 'pinartist', g.body.artist);
          // comments: the change's own thread vs the task's thread
          x = await call('POST', `/changes/${crow.public_id}/comments`, { token: T.pm, body: { body: 'On the change only' } });
          const y = await call('POST', `/tasks/${ft.id}/comments`, { token: T.pm, body: { body: 'On the task only' } });
          const lc = await call('GET', `/changes/${crow.public_id}/comments`, { token: T.pm });
          const lt = await call('GET', `/tasks/${ft.id}/comments`, { token: T.pm });
          const bodies = (r) => (r.body.items || []).map((c) => c.body);
          ok('item 96: a comment on the change stays in the change thread; a comment on the task stays in the task thread',
            x.status === 201 && y.status === 201 && bodies(lc).includes('On the change only') && !bodies(lc).includes('On the task only')
            && bodies(lt).includes('On the task only') && !bodies(lt).includes('On the change only'), { lc: bodies(lc), lt: bodies(lt) });
          const [cm] = await q('SELECT change_request_id, revision_id FROM comments WHERE id = ?', [x.body.id]);
          const [r2] = await q('SELECT id FROM task_revisions WHERE task_id = ? AND revision_no = 2', [ft.id]);
          ok('item 96: the change comment is saved with its change + round', Number(cm.change_request_id) === Number(crow.id) && Number(cm.revision_id) === Number(r2.id), cm);
          const [nl] = await q("SELECT link_path FROM notifications WHERE event_code = 'COMMENT.CREATED' AND change_request_id = ? ORDER BY id DESC LIMIT 1", [crow.id]);
          ok('item 96: the bell / email link of a change comment opens the change page', nl && nl.link_path === `${full}#comment-${x.body.id}`, nl);
          const [na] = await q("SELECT link_path FROM notifications WHERE task_id = ? AND link_path LIKE '/tasks/%' AND link_path NOT LIKE '%#%' ORDER BY id DESC LIMIT 1", [ft.id]);
          ok('item 96: step links of a task in a change round open the change page', na && na.link_path === full, na);
          const lst = await call('GET', `/tasks?kind=change&q=${encodeURIComponent(ft.task_no || '')}`, { token: T.pm });
          const lr = (lst.body.items || []).find((t1) => Number(t1.id) === Number(ft.id));
          ok('item 96: the tasks list gives the current change id (list rows open the change page)', lr && lr.change_public_id === crow.public_id, lr);
        }
        // the patch for old rows (2026-12-10_fill_task_dates.sql) gives the same dates back from the log
        await root.query('UPDATE tasks SET start_date = NULL, end_date = NULL WHERE id = ?', [ft.id]);
        await root.query('UPDATE task_revisions SET start_date = NULL, end_date = NULL WHERE task_id = ?', [ft.id]);
        let chk = null;
        for (const s of require('../helpers/sql').split(require('fs').readFileSync(path.join(__dirname, '../../database/patches/2026-12-10_fill_task_dates.sql'), 'utf8'))) {
          const [res] = await root.query(s); if (Array.isArray(res)) chk = res[0];
        }
        tk = await dts("SELECT DATE_FORMAT(start_date, '%Y-%m-%d') AS s, DATE_FORMAT(end_date, '%Y-%m-%d') AS e FROM tasks WHERE id = ?");
        cr = await dts("SELECT DATE_FORMAT(start_date, '%Y-%m-%d') AS s, DATE_FORMAT(end_date, '%Y-%m-%d') AS e FROM task_revisions WHERE task_id = ? AND revision_no = 2");
        ok('item 68: fill patch for old rows: task + change dates back from the log, check row = 0 / 0',
          tk.s === today && tk.e === today && cr.s === today && cr.e === today && chk && chk.tasks_end_before_start_0 === 0 && chk.changes_end_before_start_0 === 0, { tk, cr, chk });
      }
      // item 31: end date never before start date, deadline never in the past
      const mk2 = (b) => call('POST', `/work-requests/${fw.id}/tasks`, { token: T.pm, body: { title: 'Date rule', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, ...b } });
      x = await mk2({ deadline: '2020-01-01' });
      ok('item 31: task deadline in the past -> 400', x.status === 400 && /past/.test(JSON.stringify(x.body)), x.body);
      x = await mk2({ deadline: dl, startDate: dl, endDate: sd < dl ? sd : '2020-01-01' });
      ok('item 31: end date before start date -> 400', x.status === 400 && /before the start/.test(JSON.stringify(x.body)), x.body);
      x = await mk2({ deadline: sd, startDate: dl });
      ok('item 31: start date after the deadline -> 400', x.status === 400, x.body);
      await call('DELETE', `/tasks/${ft.id}`, { token: T.pm, body: { reason: 'Test data' } });
      await call('DELETE', `/work-requests/${fw.id}`, { token: T.admin, body: { reason: 'Test data' } });
    }

    console.log('\n-- task to another division\'s manager (items 26-28)');
    {
      const [[webDiv]] = await root.query(`SELECT id, name FROM divisions WHERE id NOT IN (?, ?)
                                            AND department_id <=> (SELECT department_id FROM divisions WHERE id = ?) ORDER BY id LIMIT 1`, [handling, reqDiv.id, handling]);
      const WM = await mk('webmgr', 'MANAGER', 'division', webDiv.id);
      const WA = await mk('webart', 'ARTIST', 'division', webDiv.id);
      T.wm = (await login('webmgr')).body.token; T.wa = (await login('webart')).body.token;
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Delegation test' } });
      const dw = x.body;
      await call('POST', `/work-requests/${dw.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      x = await call('POST', `/work-requests/${dw.id}/tasks`, { token: T.pm, body: { title: 'Web banner', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } });
      const dt = x.body; let dv = 1;
      const da = async (tok, code, b = {}) => { const res = await call('POST', `/tasks/${dt.id}/transitions/${code}`, { token: tok, body: { rowVersion: dv, ...b } }); if (res.status === 200) dv = res.body.rowVersion; return res; };
      x = await call('GET', `/work-requests/${dw.id}/task-managers`, { token: T.pm });
      ok('task managers list: managers of other divisions with their division, not my own team', x.status === 200
        && x.body.items.some((m) => m.id === WM && m.division === webDiv.name) && !x.body.items.some((m) => m.id === U.mgr), x.body.items);
      // item 65: wrong kind of work -> the manager moves a NEW request to the right team's manager
      {
        const nw = (await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Transfer test' } })).body;
        let y = await call('POST', `/work-requests/${nw.id}/transfer`, { token: T.pmt, body: { rowVersion: 1, managerUserId: WM, divisionId: webDiv.id } });
        ok('item 65: the PMT cannot move a request (403)', y.status === 403, y.body);
        y = await call('POST', `/work-requests/${nw.id}/transfer`, { token: T.pm, body: { rowVersion: 1, managerUserId: PA, divisionId: webDiv.id } });
        ok('item 65: move to someone who is not another team\'s manager -> 400', y.status === 400, y.body);
        y = await call('POST', `/work-requests/${nw.id}/transfer`, { token: T.pm, body: { rowVersion: 1, managerUserId: WM, divisionId: webDiv.id, reason: 'This is web work' } });
        const [nr] = await q('SELECT handling_division_id, status, row_version FROM work_requests WHERE id = ?', [nw.id]);
        const nn2 = await q("SELECT recipient_user_id FROM notifications WHERE event_code = 'WORK_REQUEST.TRANSFERRED' AND work_request_id = ?", [nw.id]);
        const [sh2] = await q("SELECT COUNT(*) AS n FROM status_history WHERE entity_type = 'work_request' AND entity_id = ? AND transition_code = 'transfer'", [nw.id]);
        const [al2] = await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'WORK_REQUEST.TRANSFERRED' AND work_request_id = ?", [nw.id]);
        ok('item 65: request moved to the other division, still REQUESTED; PMT + new manager told; logged',
          y.status === 200 && nr.handling_division_id === webDiv.id && nr.status === 'REQUESTED' && nr.row_version === 2
          && nn2.map((r) => r.recipient_user_id).sort().join() === [U.pmt, WM].sort().join() && sh2.n === 1 && al2.n === 1, { b: y.body, nr, nn2, sh2, al2 });
        // item 114: the new manager must set the type of work + project type of their team
        ok('114: the page asks for the types', (await call('GET', `/work-requests/${nw.id}`, { token: T.wm })).body.needs_types === true);
        y = await call('POST', `/work-requests/${nw.id}/transitions/accept`, { token: T.wm, body: { rowVersion: 2 } });
        ok('114: accept without the type of work -> 400', y.status === 400, y.body);
        const [notWeb] = await q(`SELECT rt.id FROM request_types rt WHERE rt.status = 'active' AND NOT EXISTS (SELECT 1 FROM request_type_divisions d WHERE d.request_type_id = rt.id AND d.division_id = ?) LIMIT 1`, [webDiv.id]);
        if (notWeb) { y = await call('POST', `/work-requests/${nw.id}/transitions/accept`, { token: T.wm, body: { rowVersion: 2, requestTypeId: notWeb.id } }); ok('114: another team\'s type of work -> 400', y.status === 400, y.body); }
        const [webRt] = await q(`SELECT d.request_type_id AS id, (SELECT x.project_type_id FROM request_type_project_types x JOIN project_types p ON p.id = x.project_type_id AND p.status = 'active' WHERE x.request_type_id = d.request_type_id LIMIT 1) AS pt
                                   FROM request_type_divisions d JOIN request_types rt ON rt.id = d.request_type_id AND rt.status = 'active' WHERE d.division_id = ? LIMIT 1`, [webDiv.id]);
        y = await call('POST', `/work-requests/${nw.id}/transitions/accept`, { token: T.wm, body: { rowVersion: 2, requestTypeId: webRt.id, projectTypeId: webRt.pt } });
        ok('item 65: the new manager can accept it', y.status === 200 && y.body.to === 'MANAGER_ACCEPTED', y.body);
        const [nt] = await q('SELECT request_type_id AS rt, project_type_id AS pt FROM work_requests WHERE id = ?', [nw.id]);
        const pm2 = await q('SELECT manager_user_id AS m FROM work_request_managers WHERE work_request_id = ? AND released_at IS NULL', [nw.id]);
        const [lg] = await q("SELECT JSON_EXTRACT(metadata, '$.types_set_after_transfer.request_type_id') AS rt FROM status_history WHERE entity_type = 'work_request' AND entity_id = ? AND transition_code = 'accept'", [nw.id]);
        ok('114: saved type of work + project type, the new manager is the project manager, logged', Number(nt.rt) === Number(webRt.id) && Number(nt.pt || 0) === Number(webRt.pt || 0)
          && pm2.length === 1 && pm2[0].m === WM && Number(lg.rt) === Number(webRt.id), { nt, webRt, pm2, lg });
        y = await call('POST', `/work-requests/${nw.id}/transfer`, { token: T.wm, body: { rowVersion: y.body.rowVersion, managerUserId: U.mgr, divisionId: handling } });
        ok('item 65: an accepted request cannot be moved (422)', y.status === 422, y.body);
        await call('DELETE', `/work-requests/${nw.id}`, { token: T.admin, body: { reason: 'Test data' } });
      }
      // item 61: Add task -> Self (own team's types) or Others (only another team's manager; they pick type + artist)
      {
        let y = await call('GET', `/work-requests/${dw.id}/task-types`, { token: T.pm });
        ok('item 61: Self: the manager gets the task types of the own team', y.status === 200 && Array.isArray(y.body.items) && y.body.items.length > 0, y.body);
        // user 2026-12-11: only the own division's task types (its rate card, legacy master_card), not all of them
        {
          const [dv] = await q('SELECT handling_division_id AS d FROM work_requests WHERE id = ?', [dw.id]);
          const card = (await q('SELECT DISTINCT tt.id FROM rate_cards rc JOIN task_types tt ON tt.id = rc.task_type_id AND tt.status = \'active\' WHERE rc.division_id = ?', [dv.d])).map((r) => r.id).sort((a, b) => a - b);
          const [all] = await q("SELECT COUNT(*) AS n FROM task_types WHERE status = 'active'");
          const got = y.body.items.map((r) => r.id).sort((a, b) => a - b);
          ok('task types: the manager sees only the own division\'s types (rate card), fewer than all',
            card.length > 0 && JSON.stringify(got) === JSON.stringify(card) && got.length < all.n && y.body.linked === true, { got: got.length, card: card.length, all: all.n });
          const [foreign] = await q('SELECT tt.id FROM task_types tt WHERE tt.status = \'active\' AND tt.id NOT IN (SELECT task_type_id FROM rate_cards WHERE division_id = ?) LIMIT 1', [dv.d]);
          const bad = await call('POST', `/work-requests/${dw.id}/tasks`, { token: T.pm, body: { title: 'Wrong team type', taskTypeId: foreign.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } });
          ok('task types: a type of another division -> 400 (not a task type of this team)', bad.status === 400 && JSON.stringify(bad.body).includes('not a task type of this team'), bad.body);
        }
        y = await call('GET', `/work-requests/${dw.id}/task-types`, { token: T.pmt });
        ok('item 61: the PMT cannot list task types to pick (403)', y.status === 403, y.status);
        y = await call('POST', `/work-requests/${dw.id}/tasks`, { token: T.pm, body: { title: 'Landing page', delegateManagerId: PA, delegateDivisionId: webDiv.id } });
        ok('item 61: Others with someone who is not another team\'s manager -> 400', y.status === 400, y.body);
        y = await call('POST', `/work-requests/${dw.id}/tasks`, { token: T.pm, body: { title: 'Landing page', delegateManagerId: WM, delegateDivisionId: webDiv.id, assigneeUserId: PA } });
        ok('item 61: Others + an artist -> 400 (their manager picks the artist)', y.status === 400, y.body);
        { // item 169: the wished date for a sister vertical is a working day too
          let sat = FAR; while (new Date(`${sat}T00:00:00Z`).getUTCDay() !== 6) sat = new Date(Date.parse(`${sat}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);
          y = await call('POST', `/work-requests/${dw.id}/tasks`, { token: T.pm, body: { title: 'Landing page', delegateManagerId: WM, delegateDivisionId: webDiv.id, deadline: sat } });
          ok('169: sister vertical on a Saturday -> 400', y.status === 400 && /Saturday/.test(y.body.error.message), y.body);
        }
        y = await call('POST', `/work-requests/${dw.id}/tasks`, { token: T.pm, body: { title: 'Landing page', delegateManagerId: WM, delegateDivisionId: webDiv.id, deadline: FAR } });
        const ot = y.body;
        const [o1] = await q('SELECT task_type_id, complexity, handling_division_id, responsible_manager_id, status FROM tasks WHERE id = ?', [ot.id]);
        ok('item 61: Others: task made without type, given to the other team\'s manager', y.status === 201 && o1.task_type_id === null && o1.complexity === null
          && o1.handling_division_id === webDiv.id && o1.responsible_manager_id === WM && o1.status === 'UNASSIGNED', { b: y.body, o1 });
        const rv = async () => (await q('SELECT row_version AS v FROM tasks WHERE id = ?', [ot.id]))[0].v;
        y = await call('POST', `/tasks/${ot.id}/transitions/assign`, { token: T.wm, body: { rowVersion: await rv(), assigneeUserId: WA } });
        ok('item 61: their manager must pick the type before the artist -> 400', y.status === 400 && /task type/i.test(y.body.error.message), y.body);
        const wt = await call('GET', `/work-requests/${dw.id}/task-types`, { token: T.wm, query: undefined });
        const wtt = (await call('GET', `/work-requests/${dw.id}/task-types?taskId=${ot.id}`, { token: T.wm })).body.items || [];
        y = await call('POST', `/tasks/${ot.id}/transitions/assign`, { token: T.wm, body: { rowVersion: await rv(), assigneeUserId: WA, deadline: FAR, taskTypeId: wtt[0] && wtt[0].id, complexity: 'high' } });
        const [o2] = await q('SELECT task_type_id, complexity, status FROM tasks WHERE id = ?', [ot.id]);
        ok('item 61: their manager picks type + complexity + artist in one step', wt.status !== 500 && y.status === 200 && o2.task_type_id === wtt[0].id && o2.complexity === 'high' && o2.status === 'ASSIGNED', { b: y.body, o2 });
        await call('DELETE', `/tasks/${ot.id}`, { token: T.pm, body: { reason: 'Test data' } });
      }
      // user 2026-12-11: the manager gives a task to anyone of the own team (artist, lead, manager) or to themself
      {
        const LD = await mk('pinlead', 'CREATIVE_LEAD', 'division', handling);
        const me = (await call('GET', '/auth/me', { token: T.pm })).body;
        const myId = me.id || (me.user && me.user.id);
        let y = await call('GET', `/work-requests/${dw.id}/assignees`, { token: T.pm });
        const its = y.body.items || [];
        const self = its.find((p) => p.id === myId); const lead = its.find((p) => p.id === LD); const art = its.find((p) => p.id === PA);
        ok('team assign: the list has the manager themself ("is_me", Manager), the lead and the artists; no PMT',
          y.status === 200 && self && self.is_me === true && self.role_code === 'MANAGER' && lead && lead.role_code === 'CREATIVE_LEAD' && art && art.role_code === 'ARTIST'
          && !its.some((p) => p.id === U.pmt), its.map((p) => [p.name, p.role_code, p.is_me]));
        const tt2 = (await call('GET', `/work-requests/${dw.id}/task-types`, { token: T.pm })).body.items[0].id;
        y = await call('POST', `/work-requests/${dw.id}/tasks`, { token: T.pm, body: { title: 'I do it myself', taskTypeId: tt2, complexity: 'low', assigneeUserId: myId, deadline: FAR } });
        const st = y.body; let sv = st.rowVersion || 1;
        const sa = async (tok, code, b = {}) => { const res = await call('POST', `/tasks/${st.id}/transitions/${code}`, { token: tok, body: { rowVersion: sv, ...b } }); if (res.status === 200) sv = res.body.rowVersion; return res; };
        sv = (await call('GET', `/tasks/${st.id}`, { token: T.pm })).body.row_version;
        const notMine = await sa(T.pa, 'artist_accept');
        const a1 = await sa(T.pm, 'artist_accept'); const a2 = await sa(T.pm, 'start'); const a3 = await sa(T.pm, 'submit', { comment: 'done by the manager', link: 'https://example.com/m' });
        ok('team assign: the manager assigns the task to themself and does accept -> start -> submit; an artist cannot accept it (403)',
          y.status === 201 && notMine.status === 403 && a1.body.to === 'ARTIST_ACCEPTED' && a2.body.to === 'IN_PROGRESS' && a3.body.to === 'MANAGER_REVIEW',
          { c: y.status, n: notMine.status, a: [a1.body.to || a1.body, a2.body.to || a2.body, a3.body.to || a3.body] });
        y = await call('POST', `/work-requests/${dw.id}/tasks`, { token: T.pm, body: { title: 'For the lead', taskTypeId: tt2, complexity: 'low', assigneeUserId: LD, deadline: FAR } });
        const [la] = await q("SELECT COUNT(*) AS n FROM task_assignments WHERE task_id = ? AND assignee_user_id = ? AND status = 'PENDING'", [y.body.id, LD]);
        ok('team assign: the manager can give a task to the Creative Lead', y.status === 201 && la.n === 1, { s: y.status, b: y.body, la });
        y = await call('POST', `/work-requests/${dw.id}/tasks`, { token: T.pm, body: { title: 'For the PMT', taskTypeId: tt2, complexity: 'low', assigneeUserId: U.pmt, deadline: FAR } });
        ok('team assign: someone outside the team (the PMT) -> 400', y.status === 400, y.body);
      }
      x = await call('GET', `/work-requests/${dw.id}`, { token: T.wm });
      ok('before: the other manager cannot open the project (403)', x.status === 403, x.status);
      x = await call('GET', `/work-requests/${dw.id}/activity`, { token: T.wm });
      ok('item 32: someone outside the project cannot read its updates (403)', x.status === 403, x.status);
      x = await da(T.pm, 'delegate', { managerUserId: PA });
      ok('delegate to an artist -> 400', x.status === 400, x.body);
      x = await da(T.pm, 'delegate', { managerUserId: WM });
      const [tk1] = await q('SELECT handling_division_id, responsible_manager_id, status FROM tasks WHERE id = ?', [dt.id]);
      ok('project manager gives the task to the other division\'s manager: task now handled there', x.status === 200
        && tk1.handling_division_id === webDiv.id && tk1.responsible_manager_id === WM && tk1.status === 'UNASSIGNED', { body: x.body, tk1 });
      const [nn] = await q("SELECT COUNT(*) AS n FROM notifications WHERE recipient_user_id = ? AND event_code = 'TASK.DELEGATED' AND task_id = ?", [WM, dt.id]);
      ok('the task manager is told', nn.n === 1, nn);
      x = await call('GET', `/tasks?limit=200`, { token: T.wm });
      const tw = (x.body.items || []).find((i) => i.id === dt.id);
      ok('it is in the task manager\'s Tasks list, as their turn', tw && tw.my_turn === true, tw);
      x = await call('GET', `/work-requests/${dw.id}`, { token: T.wm });
      ok('task manager opens the project; managers list shows project + task manager with divisions', x.status === 200
        && x.body.managers.some((m) => m.manager_user_id === WM && m.role === 'task' && m.division === webDiv.name)
        && x.body.managers.some((m) => m.role === 'project'), x.body.managers);
      ok('project page marks the task as given to the other team', (x.body.tasks.find((i) => i.id === dt.id) || {}).delegated === true, x.body.tasks);
      // user 2026-12-14: a manager saves templates only from the tasks of their own team (here: the task given to them)
      {
        const pg = x.body;
        const [dtt] = await q('SELECT task_type_id FROM tasks WHERE id = ?', [dt.id]);
        ok('templates: the other team\'s manager: no Add task on this project; may save only for the own team (if the task has a type)',
          pg.can_add_task === false && JSON.stringify(pg.template_divisions) === JSON.stringify(dtt.task_type_id ? [webDiv.id] : []), { c: pg.can_add_task, d: pg.template_divisions, dtt });
        const wtt = ((await call('GET', `/work-requests/${dw.id}/task-types?taskId=${dt.id}`, { token: T.wm })).body.items || [])[0];
        let y = await call('POST', `/work-requests/${dw.id}/task-templates`, { token: T.wm, body: { name: 'Web kit', items: [{ title: 'Landing page', taskTypeId: wtt.id, complexity: 'medium' }] } });
        ok('templates: the other team\'s manager cannot save for the project\'s team (403)', y.status === 403, y.body);
        y = await call('POST', `/work-requests/${dw.id}/task-templates`, { token: T.wm, body: { name: 'Web kit', divisionId: webDiv.id, items: [{ title: 'Landing page', taskTypeId: wtt.id, complexity: 'medium' }] } });
        const [wk] = await q('SELECT division_id FROM task_templates WHERE public_id = ?', [y.body.publicId || '']);
        ok('templates: ... but saves for the own team (template kept for the web team)', y.status === 201 && wk && wk.division_id === webDiv.id, y.body);
        y = await call('POST', `/work-requests/${dw.id}/task-templates`, { token: T.pm, body: { name: 'Not mine', divisionId: webDiv.id, items: [{ title: 'Landing page', taskTypeId: wtt.id, complexity: 'medium' }] } });
        ok('templates: the project manager cannot save for the web team (403)', y.status === 403, y.body);
        await root.query('UPDATE task_templates SET deleted_at = UTC_TIMESTAMP(3) WHERE public_id = ?', [wk ? (await q('SELECT public_id FROM task_templates WHERE division_id = ? AND name = ?', [webDiv.id, 'Web kit']))[0].public_id : '']);
      }
      x = await call('GET', `/work-requests/${dw.id}/activity`, { token: T.wm });
      ok('item 32: the task manager reads the project updates, incl. the hand-over', x.status === 200 && x.body.items.some((i) => i.transition_code === 'delegate'), x.body);
      x = await da(T.pm, 'assign', { assigneeUserId: PA });
      ok('project manager can no longer assign it (task manager\'s job) -> 403', x.status === 403, x.body);
      x = await da(T.wm, 'assign', { assigneeUserId: PA });
      ok('task manager cannot give it to an artist of another team -> 400', x.status === 400, x.body);
      x = await da(T.wm, 'give_back', { reason: 'No capacity this week' });
      const [tk2] = await q('SELECT handling_division_id, responsible_manager_id FROM tasks WHERE id = ?', [dt.id]);
      const [wmRow] = await q('SELECT COUNT(*) AS n FROM work_request_managers WHERE work_request_id = ? AND manager_user_id = ? AND released_at IS NULL', [dw.id, WM]);
      ok('task manager gives it back: back with the project team, off the managers list', x.status === 200 && tk2.handling_division_id === handling && wmRow.n === 0, { b: x.body, tk2, wmRow });
      x = await da(T.pm, 'delegate', { managerUserId: WM });
      x = await da(T.wm, 'assign', { assigneeUserId: WA });
      ok('V03 U11: the sister vertical has to set its own deadline -> 400 without one', x.status === 400 && /deadline/i.test(JSON.stringify(x.body)), x.body);
      x = await da(T.wm, 'assign', { assigneeUserId: WA, deadline: FAR });
      ok('delegated again; task manager assigns their own artist -> ASSIGNED', x.status === 200 && x.body.to === 'ASSIGNED', x.body);
      await da(T.wa, 'artist_accept'); await da(T.wa, 'start'); x = await da(T.wa, 'submit', { link: 'https://example.com/work', comment: 'web banner v1' });
      ok('their artist works on it -> MANAGER_REVIEW', x.body.to === 'MANAGER_REVIEW', x.body);
      x = await call('GET', `/tasks/${dt.id}`, { token: T.wa });
      ok('artist of the other division opens the task', x.status === 200, x.status);
      x = await call('POST', `/tasks/${dt.id}/comments`, { token: T.wm, body: { body: 'Looks good, sending on' } });
      ok('task manager can comment on it', x.status === 201, x.body);
      x = await da(T.pm, 'manager_approve');
      ok('item 18: ONE approval is enough: the project manager approves -> PMT_REVIEW', x.status === 200 && x.body.to === 'PMT_REVIEW', x.body);
      x = await da(T.wm, 'manager_approve');
      ok('...the task manager cannot approve it a 2nd time (already with the PMT)', x.status !== 200, x.status);
      const md = await call('GET', `/tasks/${dt.id}`, { token: T.pm });
      const js = (v) => (typeof v === 'string' ? JSON.parse(v) : v) || {};
      const hs = (md.body.history || []).filter((y) => y.transition_code === 'delegate');
      const gb = (md.body.history || []).find((y) => y.transition_code === 'give_back') || {};
      ok('log: delegated to webmgr (Web division), given back with the reason', hs.length === 2 && js(hs[0].delegated_to).name === 'webmgr'
        && js(hs[0].delegated_to).division === webDiv.name && gb.reason === 'No capacity this week' && md.body.delegated === true && md.body.task_manager_name === 'webmgr', { hs, gb });
      const [al] = await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code IN ('TASK.DELEGATED','TASK.GIVEN_BACK') AND task_id = ?", [dt.id]);
      ok('audit has the delegate + give back rows', al.n === 3, al);
      await call('DELETE', `/tasks/${dt.id}`, { token: T.pm, body: { reason: 'Test data' } });
      await call('DELETE', `/work-requests/${dw.id}`, { token: T.admin, body: { reason: 'Test data' } });
    }

    console.log('\n-- item 105 (D-Map V03) step 1: person + deadline, move a deadline, cancel a change, requester hold, output needed, days for linked work');
    {
      const lead = require('../../backend/src/utils/leadTime');
      const today = lead.todayIndia();
      // item 169: a future day that falls on a weekend moves to the Monday (deadlines must be working days)
      const plus = (n) => { let d = new Date(Date.parse(`${today}T00:00:00Z`) + n * 864e5); while (n >= 0 && [0, 6].includes(d.getUTCDay())) d = new Date(+d + 864e5); return d.toISOString().slice(0, 10); };
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'V03 flow' } });
      const vw = x.body;
      await call('POST', `/work-requests/${vw.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      const mkT = async (title, extra = {}) => (await call('POST', `/work-requests/${vw.id}/tasks`, { token: T.pm, body: { title, taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR, ...extra } }));
      const ver = async (id) => (await q('SELECT row_version AS v FROM tasks WHERE id = ?', [id]))[0].v;
      const go = async (id, token, code, b = {}) => call('POST', `/tasks/${id}/transitions/${code}`, { token, body: { rowVersion: await ver(id), ...b } });
      const st = async (id) => (await q("SELECT status, current_revision_no AS rev, current_submission_id AS sub, DATE_FORMAT(deadline, '%Y-%m-%d') AS dl, completed_at FROM tasks WHERE id = ?", [id]))[0];
      const link = 'https://example.com/v03';
      const LINK = { link, comment: 'ready' };
      const deliver = async (id) => { await go(id, T.pa, 'artist_accept'); await go(id, T.pa, 'start'); await go(id, T.pa, 'submit', LINK); return go(id, T.pm, 'manager_approve'); };

      x = await mkT('Bad day', { deadline: '2026-02-31' });
      ok('V03: a date that does not exist (31 Feb) -> 400', x.status === 400, x.body);
      const a = (await mkT('Poster A')).body;

      // --- U2: move a deadline
      const put = async (tok, b) => call('PUT', `/tasks/${a.id}/deadline`, { token: tok, body: { rowVersion: await ver(a.id), ...b } });
      x = await put(T.pm, { deadline: plus(70) });
      ok('U2: a new deadline without a reason -> 400', x.status === 400 && /reason/.test(JSON.stringify(x.body)), x.body);
      x = await put(T.pm, { deadline: plus(-1), reason: 'x' });
      ok('U3: a past deadline -> 400 and a better date is named', x.status === 400 && /Choose .* or later/.test(x.body.error.message), x.body);
      x = await put(T.pa, { deadline: plus(70), reason: 'I want more time' });
      ok('U2: an artist cannot move it (403)', x.status === 403, x.body);
      x = await put(T.pmt, { deadline: plus(70), reason: 'Later please' });
      ok('U2: the PMT cannot move it (403)', x.status === 403, x.body);
      x = await call('PUT', `/tasks/${a.id}/deadline`, { token: T.pm, body: { rowVersion: 99, deadline: plus(70), reason: 'old page' } });
      ok('U2: an old page -> 409', x.status === 409, x.body);
      const sat = (() => { let d = plus(70); while (new Date(`${d}T00:00:00Z`).getUTCDay() !== 6) d = new Date(Date.parse(`${d}T00:00:00Z`) + 864e5).toISOString().slice(0, 10); return d; })();
      x = await put(T.pm, { deadline: sat, reason: 'Client sends the text late' });
      ok('169: the manager cannot move it to a Saturday (400, the next working day named)', x.status === 400 && /Saturday/.test(x.body.error.message) && /for example/.test(x.body.error.message), x.body);
      x = await put(T.pm, { deadline: plus(72), reason: 'Client sends the text late' });
      const codes = (x.body.warnings || []).map((w) => w.code);
      ok('U2: the manager moves it later -> saved, with a warning (later than needed)', x.status === 200 && codes.includes('LATER_THAN_NEEDED') && x.body.previous === FAR, x.body);
      x = await put(T.pm, { deadline: plus(90), reason: 'One more time' });
      const [rv] = await q("SELECT DATE_FORMAT(deadline, '%Y-%m-%d') AS d, DATE_FORMAT(first_deadline, '%Y-%m-%d') AS f, deadline_moves AS m FROM task_revisions WHERE task_id = ?", [a.id]);
      ok('C3: newest deadline counts; the first one and the number of moves are kept', rv.d === plus(90) && rv.f === FAR && rv.m === 2 && (await st(a.id)).dl === plus(90), rv);
      const [lg] = await q("SELECT COUNT(*) AS n, SUM(reason IS NOT NULL) AS r FROM audit_logs WHERE event_code = 'TASK.DEADLINE_CHANGED' AND task_id = ?", [a.id]);
      const [h1] = await q("SELECT COUNT(*) AS n FROM status_history WHERE entity_type = 'task' AND entity_id = ? AND transition_code = 'change_deadline'", [a.id]);
      ok('U2: both moves are in the log and in the history with the reason', lg.n === 2 && Number(lg.r) === 2 && h1.n === 2, { lg, h1 });
      const told = await q("SELECT recipient_user_id AS u, title FROM notifications WHERE event_code = 'TASK.DEADLINE_CHANGED' AND task_id = ? ORDER BY id", [a.id]);
      ok('U2: the artist is told with the reason, the PMT only the new delivery date', told.some((n) => n.u === PA && /Reason/.test(n.title)) && told.some((n) => n.u === U.pmt && /New delivery date/.test(n.title))
        && !told.some((n) => n.u === U.pmt && /Reason|late/.test(n.title)), told);
      const pv = (await call('GET', `/tasks/${a.id}`, { token: T.pmt })).body; const mv = (await call('GET', `/tasks/${a.id}`, { token: T.pm })).body;
      ok('C3: the manager sees first date + moves + reasons, the PMT only the date', mv.dates.planned.first_deadline === FAR && mv.dates.planned.deadline_moves === 2
        && pv.dates.planned.first_deadline === null && pv.dates.planned.deadline_moves === 0 && pv.deadline === plus(90)
        && pv.history.filter((i) => i.transition_code === 'change_deadline').every((i) => i.reason === null) && mv.history.filter((i) => i.transition_code === 'change_deadline').every((i) => i.reason), { p: pv.dates.planned, m: mv.dates.planned });
      const act1 = (await call('GET', `/work-requests/${vw.id}/activity`, { token: T.pmt })).body.items.filter((i) => i.transition_code === 'change_deadline');
      ok('C3: project updates: the PMT sees the new date without the reason', act1.length === 2 && act1.every((i) => i.reason === null && i.new_deadline), act1);

      // --- U3: suggestions
      await root.query("INSERT INTO leaves (tenant_id, user_id, from_date, to_date, day_type) VALUES (1, ?, ?, ?, 'Full day')", [PA, plus(10), plus(12)]);
      x = await call('GET', `/work-requests/${vw.id}/assignees?deadline=${plus(20)}`, { token: T.pm });
      const me1 = x.body.items.find((p) => p.id === PA);
      ok('U3: leave before the deadline is shown and that person is not suggested; others are', x.status === 200 && me1.leave_from === plus(10) && me1.leave_to === plus(12) && !me1.suggested && x.body.suggested.length >= 1 && !x.body.suggested.includes(PA), x.body);
      x = await call('GET', `/work-requests/${vw.id}/assignees?deadline=${plus(5)}`, { token: T.pm });
      ok('U3: no leave up to an earlier deadline', x.body.items.find((p) => p.id === PA).leave_from === null, x.body.items.find((p) => p.id === PA));
      x = await call('GET', `/work-requests/${vw.id}/assignees?deadline=${plus(-3)}`, { token: T.pm });
      ok('U3: past date -> the next working day is suggested', x.body.date.past === true && x.body.date.suggest === x.body.date.earliest && x.body.date.suggest >= today, x.body.date);

      // --- U12: output needed
      await go(a.id, T.pa, 'artist_accept'); await go(a.id, T.pa, 'start');
      x = await go(a.id, T.pa, 'submit', { comment: 'only a note' });
      ok('U12: a note alone -> 422 OUTPUT_NEEDED, no submission', x.status === 422 && x.body.error.code === 'OUTPUT_NEEDED' && (await st(a.id)).status === 'IN_PROGRESS', x.body);
      x = await go(a.id, T.pa, 'submit', { link: 'javascript:alert(1)' }); const x2 = await go(a.id, T.pa, 'submit', { link: 'on the drive' });
      ok('U12: a link that is not a web address -> 400', x.status === 400 && x2.status === 400, [x.body, x2.body]);
      const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(80)]);
      const up = await upload(`/tasks/${a.id}/attachments`, T.pa, 'poster.png', png, { purpose: 'submission' });
      const seenBy = async (tok) => ((await call('GET', `/tasks/${a.id}/attachments`, { token: tok })).body.items || []).some((f) => f.public_id === up.body.publicId);
      ok('U12: a file added before the submit is seen only by the artist', up.status === 201 && (await seenBy(T.pa)) && !(await seenBy(T.pm)) && !(await seenBy(T.pmt)), up.body);
      const other = await upload(`/tasks/${a.id}/attachments`, T.pm, 'mine.png', png, { purpose: 'submission' });
      x = await go(a.id, T.pa, 'submit', { fileIds: [other.body.publicId] });
      ok('U12: someone else\'s file does not count -> 400', x.status === 400, x.body);
      x = await go(a.id, T.pa, 'submit', { fileIds: [up.body.publicId] });
      const [af] = await q('SELECT submission_id AS s FROM attachments WHERE public_id = ?', [up.body.publicId]);
      ok('U12: submit with the file -> the file is on the submission, the manager sees it', x.status === 200 && af.s === x.body.submissionId && (await seenBy(T.pm)), { b: x.body, af });
      let bad = null; try { await root.query('UPDATE attachments SET submission_id = NULL WHERE public_id = ?', [up.body.publicId]); } catch (e) { bad = e.message; }
      ok('U12: once set, the submission of a file is locked in the database', /immutable/.test(String(bad)), bad);

      // --- U14: change asked in the review, cancelled, decided again
      await go(a.id, T.pm, 'manager_approve');
      const sub1 = (await st(a.id)).sub;
      await go(a.id, T.pmt, 'pmt_request_changes', { reason: 'Other colour', deadline: plus(40) });
      ok('C4: a deadline sent by the PMT for a change is not used', (await q('SELECT deadline FROM change_requests WHERE task_id = ?', [a.id]))[0].deadline === null);
      const g1 = (await call('GET', `/tasks/${a.id}`, { token: T.pmt })).body;
      const pr = (await call('GET', `/work-requests/${vw.id}`, { token: T.pmt })).body;
      ok('U13: the PMT sees that a new delivery date is coming; the change can be cancelled', g1.can_cancel_change === true && g1.deadline === null && pr.tracker.date_coming === true, { c: g1.can_cancel_change, d: g1.deadline, t: pr.tracker });
      x = await go(a.id, T.pmt2, 'withdraw_change', { reason: 'not mine' });
      ok('U14: a colleague cannot cancel it (403)', x.status === 403, x.body);
      x = await go(a.id, T.pmt, 'withdraw_change', { reason: 'Colour is fine' });
      let s = await st(a.id);
      ok('U14: change from the review cancelled -> back in the review with the same work', x.status === 200 && s.status === 'PMT_REVIEW' && s.rev === 1 && s.sub === sub1, { b: x.body, s });
      x = await go(a.id, T.pmt, 'pmt_request_changes', { reason: 'Bigger logo after all' });
      ok('U14: the PMT can ask again on the same work', x.status === 200 && x.body.revisionNo === 3, x.body);
      x = await go(a.id, T.pm, 'accept_change', { assigneeUserId: PA, deadline: plus(30), complexity: 'medium' });
      ok('U1: change accepted + given in one step', x.body.to === 'ASSIGNED', x.body);
      // item 112: the task on hold -> its change shows "On hold" (task page + change page); back after resume
      x = await go(a.id, T.pm, 'hold', { reason: 'Waiting for the brand team' });
      let tv = (await call('GET', `/tasks/${a.id}`, { token: T.pmt })).body;
      const chv = tv.latest_change && (await call('GET', `/changes/${tv.latest_change.public_id}`, { token: T.pm })).body;
      ok('112: task on hold -> latest change "On hold" (task page + change page)', x.status === 200 && tv.latest_change && tv.latest_change.phase === 'on_hold'
        && tv.latest_change.phase_label === 'On hold' && chv && chv.change.phase === 'on_hold', { b: x.body, l: tv.latest_change, c: chv && chv.change && chv.change.phase });
      x = await go(a.id, T.pm, 'resume');
      tv = (await call('GET', `/tasks/${a.id}`, { token: T.pmt })).body;
      ok('112: resumed -> the change follows the task again', x.status === 200 && tv.latest_change.phase === tv.phase && tv.latest_change.phase !== 'on_hold', [tv.phase, tv.latest_change]);
      const before = (await call('GET', `/tasks/${a.id}`, { token: T.pm })).body;
      const r1 = before.revisions.find((r) => r.revision_no === 1); const r3 = before.revisions.find((r) => r.revision_no === 3);
      ok('U4: each round has its own acceptance + deadline (the change is not accepted yet, the task is)', r1.dates.actual.accepted_at && r3.dates.actual.accepted_at === null
        && r3.dates.planned.deadline === plus(30) && r1.dates.planned.deadline === plus(90) && before.deadline === plus(30), { r1: r1.dates, r3: r3.dates });
      await go(a.id, T.pa, 'artist_accept');
      x = await go(a.id, T.pmt, 'withdraw_change', { reason: 'Stop, not needed' });
      s = await st(a.id);
      const [n2] = await q("SELECT COUNT(*) AS n FROM notifications WHERE recipient_user_id = ? AND event_code = 'CHANGE_REQUEST.CANCELLED' AND task_id = ?", [PA, a.id]);
      ok('U14: cancelled even after the artist accepted (not started); the artist is told', x.status === 200 && s.status === 'PMT_REVIEW' && s.rev === 1 && n2.n === 1, { b: x.body, s, n2 });
      tv = (await call('GET', `/tasks/${a.id}`, { token: T.pmt })).body;
      ok('112: cancelled change -> the task page says "Latest change: Cancelled" (+ reason); the list row too', tv.latest_change && tv.latest_change.phase === 'cancelled'
        && tv.latest_change.cancel_reason === 'Stop, not needed' && tv.changes.find((c) => c.public_id === tv.latest_change.public_id).phase_label === 'Cancelled', tv.latest_change);
      x = await go(a.id, T.pmt, 'pmt_hold', { reason: 'Budget check' });
      ok('C6: the PMT puts it on hold', x.status === 200 && x.body.to === 'ON_HOLD' && (await call('GET', `/tasks/${a.id}`, { token: T.pmt })).body.held_by_requester === true, x.body);
      {
        // item 117 (task 4099): change asked + cancelled, then the requester holds the task -> the project shows "On hold" too
        // (project page, project list, Dashboard) when it has no other open task
        const hv = (await call('GET', `/tasks/${a.id}`, { token: T.pmt })).body;
        const [[oth]] = await root.query("SELECT COUNT(*) AS n FROM tasks WHERE work_request_id = ? AND deleted_at IS NULL AND status NOT IN ('COMPLETED','CANCELLED','ON_HOLD')", [hv.request_id]);
        const pg = (await call('GET', `/work-requests/${hv.request_id}`, { token: T.pmt })).body;
        const ls = (await call('GET', '/work-requests?phase=on_hold&limit=200', { token: T.pm })).body;
        const want = Number(oth.n) === 0;
        ok('117: requester holds the only open task -> project "On hold" (page + list), not overdue', hv.phase === 'on_hold'
          && (pg.phase === 'on_hold') === want && ls.items.some((i) => i.id === hv.request_id) === want && (!want || pg.overdue === false), { want, p: pg.phase, oth });
      }
      x = await go(a.id, T.pmt, 'pmt_resume');
      ok('C6: ... and resumes it: back in the review', x.status === 200 && x.body.to === 'PMT_REVIEW', x.body);
      x = await go(a.id, T.pmt, 'pmt_approve');
      const dn = await q('SELECT decision, decision_no AS n FROM review_decisions WHERE submission_id = ? AND stage = \'pmt\' ORDER BY id', [sub1]);
      ok('U14: ... then approves: every decision on the same work is kept (1, 2, 3)', x.status === 200 && dn.map((d) => `${d.decision}${d.n}`).join() === 'changes_requested1,changes_requested2,approved3', dn);

      // --- U14: change after completion
      const doneAt = (await st(a.id)).completed_at;
      await go(a.id, T.pmt, 'post_completion_change', { reason: 'New date on it' });
      await go(a.id, T.pm, 'accept_change', { assigneeUserId: PA, deadline: plus(30), complexity: 'medium' });
      x = await go(a.id, T.pmt, 'withdraw_change', { reason: 'No need' });
      s = await st(a.id);
      ok('U14: cancelled after the manager gave it out -> completed again with the real completion time', x.status === 200 && s.status === 'COMPLETED' && Math.abs(new Date(s.completed_at) - new Date(doneAt)) < 2000, { s, doneAt });
      x = await go(a.id, T.pmt, 'pmt_hold', { reason: 'Wait for legal' });
      const p1 = (await q('SELECT status FROM work_requests WHERE id = ?', [vw.id]))[0].status;
      x = await go(a.id, T.pm, 'resume');
      ok('C6: a finished task on hold opens the project again; the manager may resume it too', p1 === 'IN_PROGRESS' && x.status === 200 && x.body.to === 'COMPLETED', { p1, b: x.body });
      await go(a.id, T.pmt, 'post_completion_change', { reason: 'Final text' });
      await go(a.id, T.pm, 'accept_change', { assigneeUserId: PA, deadline: plus(30), complexity: 'medium' });
      await go(a.id, T.pa, 'artist_accept'); await go(a.id, T.pa, 'start');
      x = await go(a.id, T.pmt, 'withdraw_change', { reason: 'Too late?' });
      ok('C5: once the artist started, it cannot be cancelled -> 422 WORK_STARTED, button off', x.status === 422 && x.body.error.code === 'WORK_STARTED' && (await call('GET', `/tasks/${a.id}`, { token: T.pmt })).body.can_cancel_change === false, x.body);

      // hold of the creative team: the PMT cannot lift it
      const b = (await mkT('Poster B')).body; await deliver(b.id);
      await go(b.id, T.pm, 'hold', { reason: 'Printer is down' });
      x = await go(b.id, T.pmt, 'pmt_resume');
      ok('C6: the PMT cannot lift a hold of the creative team -> 422', x.status === 422 && x.body.error.code === 'NOT_YOUR_HOLD', x.body);

      // --- U9: declined
      const c = (await mkT('Poster C')).body;
      await go(c.id, T.pa, 'artist_decline', { reason: 'On another job' });
      const [dn1] = await q("SELECT title, body FROM notifications WHERE event_code = 'TASK.DECLINED' AND task_id = ? ORDER BY id LIMIT 1", [c.id]);
      const row = (await call('GET', `/tasks?workRequestId=${vw.id}&limit=50`, { token: T.pm })).body.items.find((i) => i.id === c.id);
      ok('U9: declined -> URGENT notice with the reason and people to ask; the list says who said no', /^URGENT/.test(dn1.title) && /On another job/.test(dn1.body) && /You can ask/.test(dn1.body) && row.declined && row.declined.reason === 'On another job', { dn1, row: row && row.declined });
      x = await call('GET', `/work-requests/${vw.id}/assignees?taskId=${c.id}`, { token: T.pm });
      ok('U9: who said no is marked and not suggested', x.body.items.find((p) => p.id === PA).said_no === true && !x.body.suggested.includes(PA), x.body.suggested);
      ok('U9: the PMT does not see who declined', (await call('GET', `/tasks?workRequestId=${vw.id}&limit=50`, { token: T.pmt })).body.items.every((i) => !i.declined));

      // --- T3: days for linked work
      const d1 = (await mkT('Frames')).body;
      x = await mkT('Framer alone', { deadline: undefined, tatDays: 3 });
      ok('T3: days without linked work -> 400', x.status === 400, x.body);
      x = await mkT('Framer', { deadline: undefined, tatDays: 3, waitsFor: [d1.id] }); const d2 = x.body;
      const [t0] = await q('SELECT deadline, tat_days FROM task_revisions WHERE task_id = ?', [d2.id]);
      ok('T3: linked work gets 3 working days, no date yet', x.status === 201 && t0.deadline === null && t0.tat_days === 3, { b: x.body, t0 });
      await deliver(d1.id);
      const want = lead.addWorkingDays(today, 3, await require('../../backend/src/services/holiday.service').set(1));
      ok('T3: the work before it is approved -> the deadline is set (3 working days)', (await st(d2.id)).dl === want, { got: (await st(d2.id)).dl, want });

      // --- B-03: deadline passed, the artist can still accept
      const e = (await mkT('Old deadline')).body;
      await root.query('UPDATE tasks SET deadline = ? WHERE id = ?', [plus(-5), e.id]);
      const soon = lead.isWorkingDay(today, null) ? today : lead.addWorkingDays(today, 1, null);
      x = await go(e.id, T.pa, 'artist_accept', { startDate: soon });
      ok('U3: a task whose deadline is over can still be accepted', x.status === 200, x.body);
      x = await go(e.id, T.pm, 'reassign', { assigneeUserId: U.art3, reason: 'Other person' });
      ok('U3: giving it to someone else needs a new deadline when the old one is over -> 400', x.status === 400 && /past/.test(x.body.error.message), x.body);
      x = await go(e.id, T.pm, 'reassign', { assigneeUserId: U.art3, reason: 'Other person', deadline: plus(9) });
      ok('U3: ... with a new deadline it works', x.status === 200 && (await st(e.id)).dl === plus(9), x.body);
      // --- C15: self-approval is marked
      const meId = (await call('GET', '/auth/me', { token: T.pm })).body; const pmId = meId.id || meId.user.id;
      const f = (await mkT('I do it', { assigneeUserId: pmId })).body;
      await go(f.id, T.pm, 'artist_accept'); await go(f.id, T.pm, 'start'); await go(f.id, T.pm, 'submit', LINK); x = await go(f.id, T.pm, 'manager_approve');
      const [sa] = await q("SELECT JSON_EXTRACT(metadata, '$.self_approved') AS s FROM audit_logs WHERE event_code = 'REVIEW.MANAGER_APPROVED' AND task_id = ?", [f.id]);
      ok('C15: approving the own work is allowed and marked in the log', x.status === 200 && (sa.s === true || sa.s === 'true' || sa.s === 1), sa);
      await root.query('UPDATE leaves SET deleted_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND from_date = ?', [PA, plus(10)]);
      await call('DELETE', `/work-requests/${vw.id}`, { token: T.admin, body: { reason: 'Test data' } });
    }

    console.log('\n-- item 105 (D-Map V03) step 2: no weekend dates, names, corrected numbers, QC pop-up, raw file box, fast preview');
    {
      const DB2 = '/datatable/admin/';
      const iso = (d) => d.toISOString().slice(0, 10);
      const next = (dow) => { let d = new Date(`${FAR}T00:00:00Z`); while (d.getUTCDay() !== dow) d = new Date(+d + 864e5); return iso(d); };
      // --- U5: the requester's date is a working day
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Weekend', dueDate: next(6) } });
      const x1 = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Weekend', dueDate: next(0) } });
      ok('U5: the PMT cannot ask for a Saturday or a Sunday (400)', x.status === 400 && x1.status === 400 && /weekend|Saturday|Sunday/i.test(JSON.stringify(x.body)), [x.body, x1.body]);
      const wed = next(3);
      const hol = (await call('POST', '/holidays', { token: T.admin, body: { date: wed, name: 'V03 holiday' } })).body;
      x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Holiday', dueDate: wed } });
      const lt = await call('GET', '/reference/lead-times', { token: T.pmt });
      ok('U5 + C13: nor a company holiday (400); the form gets the list of holidays', x.status === 400 && /holiday/i.test(JSON.stringify(x.body)) && lt.body.holidays.some((i) => i.date === wed && i.name === 'V03 holiday'), { b: x.body, h: lt.body.holidays });
      await call('DELETE', `/holidays/${hol.id}`, { token: T.admin });

      const vw = (await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'V03 screens' } })).body;
      await call('POST', `/work-requests/${vw.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      const me0 = (await call('GET', '/auth/me', { token: T.pm })).body; const PMID = me0.id || me0.user.id; const pmName = me0.name || me0.user.name;
      const mkT = async (title, extra = {}) => (await call('POST', `/work-requests/${vw.id}/tasks`, { token: T.pm, body: { title, taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR, ...extra } })).body;
      const ver = async (id) => (await q('SELECT row_version AS v FROM tasks WHERE id = ?', [id]))[0].v;
      const go = async (id, token, code, b = {}) => call('POST', `/tasks/${id}/transitions/${code}`, { token, body: { rowVersion: await ver(id), ...b } });
      const LINK = { link: 'https://example.com/v03', comment: 'ready' };

      // --- U16 + C16: names
      const own = await mkT('Own work', { assigneeUserId: PMID }); const a = await mkT('Banner pages');
      const names = async (tok) => { const l = (await call('GET', `/tasks?workRequestId=${vw.id}&limit=50`, { token: tok })).body.items; const w = (await call('GET', `/work-requests/${vw.id}`, { token: tok })).body.tasks;
        return [own.id, a.id].flatMap((id) => [l.find((i) => i.id === id).assignee_name, w.find((i) => i.id === id).assignee_name]); };
      const nm = await names(T.pm); const np = await names(T.pmt);
      ok('U16: the project page shows the person, also when the manager does it', nm[0] === pmName && nm[1] === pmName && /pinartist/.test(nm[2]) && /pinartist/.test(nm[3]), nm);
      ok('C16: the PMT sees the manager\'s name, for everyone else "Creative team"', np[0] === pmName && np[1] === pmName && np[2] === 'Creative team' && np[3] === 'Creative team', np);

      // --- U22: the approver corrects the numbers
      await go(a.id, T.pa, 'artist_accept'); await go(a.id, T.pa, 'start');
      const form = (await call('GET', `/tasks/${a.id}/submit-form`, { token: T.pa })).body;
      const metrics = Object.fromEntries(form.fields.map((f) => [f.code, 2])); const m1 = form.fields[0] && form.fields[0].code;
      x = await go(a.id, T.pa, 'submit', { ...LINK, quantity: 30, metrics });
      ok('U22: sent with 30 pages', x.status === 200, x.body);
      x = await go(a.id, T.pm, 'manager_approve', { corrections: { quantity: -3 } }); const y = await go(a.id, T.pm, 'manager_approve', { corrections: { wrong_code: 3 } });
      ok('U22: a negative number or an unknown field -> 400, nothing approved', x.status === 400 && y.status === 400 && (await q('SELECT status FROM tasks WHERE id = ?', [a.id]))[0].status !== 'PMT_REVIEW'
        && (await q('SELECT COUNT(*) AS n FROM submission_corrections WHERE task_id = ?', [a.id]))[0].n === 0, [x.body, y.body]);
      x = await go(a.id, T.pa, 'manager_approve', { corrections: { quantity: 99 } });
      ok('U22: the artist cannot correct their own numbers this way (403)', x.status === 403, x.body);
      x = await go(a.id, T.pm, 'manager_approve', { corrections: { quantity: 12, ...(m1 ? { [m1]: 5 } : {}) }, correctionReason: 'Counted again' });
      const cor = await q('SELECT field_code AS c, old_value AS o, new_value AS n, reason, corrected_by AS who FROM submission_corrections WHERE task_id = ? ORDER BY id', [a.id]);
      ok('U22: approved with corrected numbers: old, new, reason and who are kept', x.status === 200 && cor.length === (m1 ? 2 : 1) && Number(cor[0].o) === 30 && Number(cor[0].n) === 12 && cor[0].reason === 'Counted again' && cor[0].who === PMID, { b: x.body, cor });
      const [ce] = await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'SUBMISSION.CORRECTED' AND task_id = ?", [a.id]);
      const cn = await q("SELECT recipient_user_id AS u, title FROM notifications WHERE event_code = 'SUBMISSION.CORRECTED' AND task_id = ?", [a.id]);
      ok('U22: in the log; only the artist who sent it is told', ce.n === 1 && cn.length === 1 && cn[0].u === PA && /30 → 12/.test(cn[0].title), { ce, cn });
      const row = ((await call('GET', `${DB2}taskdetails/data?page=1&limit=-1`, { token: T.admin })).body.data || []).find((i) => JSON.stringify(i).includes('Banner pages'));
      ok('U22: the task and the Dashboard use the corrected number', (await q('SELECT quantity FROM tasks WHERE id = ?', [a.id]))[0].quantity === 12 && row && Object.values(row).map(Number).includes(12) && !Object.values(row).map(Number).includes(30), row);
      const sm = (await call('GET', `/tasks/${a.id}`, { token: T.pa })).body.submissions[0]; const sp = (await call('GET', `/tasks/${a.id}`, { token: T.pmt })).body.submissions[0];
      ok('U22: the artist sees both numbers, the PMT sees no correction', Array.isArray(sm.corrections) && sm.corrections.length >= 1 && !(sp.corrections && sp.corrections.length), { sm, sp });

      // --- U18 + C7: the QC pop-up
      const due = async (tok) => (await call('GET', '/me/summary', { token: tok })).body.qcDue;
      const d0 = await due(T.pm); const c0 = await due(T.pa);
      x = await go(a.id, T.pmt, 'pmt_approve');
      ok('U18: the client approved -> the pop-up is due for the manager, not for the artist', x.status === 200 && (await due(T.pm)) === d0 + 1 && (await due(T.pa)) === c0, { d0, now: await due(T.pm) });
      let l3 = null; for (let i = 0; i < 3; i++) l3 = await call('POST', `/tasks/${a.id}/qc/later`, { token: T.pm });
      const pq = (await call('GET', '/qc/pending', { token: T.pm })).body.items.find((i) => i.task_id === a.id);
      ok('C7: "Later" is counted and logged, the pop-up rests for an hour', l3.status === 200 && l3.body.laterCount === 3 && pq.later_count === 3 && pq.snoozed === true && (await due(T.pm)) === d0
        && (await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'QC.LATER' AND task_id = ?", [a.id]))[0].n === 3, { b: l3.body, pq });
      await root.query('UPDATE qc_feedback SET later_at = later_at - INTERVAL 61 MINUTE WHERE task_id = ?', [a.id]);
      ok('C7: after an hour it is due again', (await due(T.pm)) === d0 + 1);
      x = await call('POST', `/tasks/${a.id}/qc/later`, { token: T.pmt });
      ok('U18: the PMT never learns about the questions (404)', x.status === 404, x.body);

      // --- U19: the raw file comes to the requester's page
      const b = await mkT('Raw poster');
      await go(b.id, T.pa, 'artist_accept'); await go(b.id, T.pa, 'start'); await go(b.id, T.pa, 'submit', LINK);
      await go(b.id, T.pm, 'manager_approve', { rawAvailable: true });
      const box = async (tok) => (await call('GET', '/me/raw-files', { token: tok })).body.items.filter((i) => i.id === b.id).length;
      await call('POST', `/tasks/${b.id}/raw-file/answer`, { token: T.pmt, body: { want: true } });
      const before = await box(T.pmt);
      x = await call('POST', `/tasks/${b.id}/raw-file/share`, { token: T.pa, body: { link: 'https://example.com/raw-v03' } });
      ok('U19: a sent raw file waits on the page of the requester only', before === 0 && x.status === 200 && (await box(T.pmt)) === 1 && (await box(T.pm)) === 0 && (await box(T.pa)) === 0 && (await call('GET', '/me/summary', { token: T.pmt })).body.rawFiles >= 1, x.body);
      x = await call('POST', `/tasks/${b.id}/raw-file/opened`, { token: T.pa });
      ok('U19: the artist cannot mark it as received (403)', x.status === 403 && (await box(T.pmt)) === 1, x.body);
      x = await call('POST', `/tasks/${b.id}/raw-file/opened`, { token: T.pmt }); await call('POST', `/tasks/${b.id}/raw-file/opened`, { token: T.pmt });
      ok('U19: opened -> gone from the page, logged once', x.status === 200 && (await box(T.pmt)) === 0 && (await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'RAW_FILE.OPENED' AND task_id = ?", [b.id]))[0].n === 1, x.body);

      // --- U6: fast preview
      const c = await mkT('Preview poster'); await go(c.id, T.pa, 'artist_accept'); await go(c.id, T.pa, 'start');
      const bytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(500)]);
      const fl = (await upload(`/tasks/${c.id}/attachments`, T.pa, 'poster v03.png', bytes, { purpose: 'submission' })).body;
      const [{ pid }] = await q('SELECT public_id AS pid FROM attachments WHERE id = ?', [fl.id]);
      x = await call('POST', `/attachments/${pid}/view`, { token: T.pmt });
      ok('U6: no ticket for a file the PMT may not see yet', x.status === 403 || x.status === 404, x.body);
      const s4 = (await login('pinartist')).body.token;
      const tk = (await call('POST', `/attachments/${pid}/view`, { token: s4 })).body;
      const get = async (p, headers = {}) => { const res = await fetch(base + p, { headers }); return { status: res.status, h: res.headers, n: Buffer.from(await res.arrayBuffer()) }; };
      let g = await get(tk.path);
      ok('U6: the ticket opens the file without the sign-in token; private, no type guessing', g.status === 200 && g.n.equals(bytes) && g.h.get('content-type') === 'image/png' && /^private/.test(g.h.get('cache-control')) && g.h.get('x-content-type-options') === 'nosniff'
        && !/dms_/.test(tk.path), { s: g.status, tk });
      g = await get(tk.path, { Range: 'bytes=0-99' });
      ok('U6: parts of a file (video, long PDF) -> 206', g.status === 206 && g.n.length === 100, g.status);
      const [tp, mac] = tk.path.split('t=')[1].split('.');
      const other = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(tp, 'base64url')), f: 1 })).toString('base64url');
      const bad = [await get('/file-view'), await get(`/file-view?t=${tp}`), await get(`/file-view?t=${other}.${mac}`), await get(`/file-view?t=${tp}.${mac.slice(0, -2)}AA`)];
      ok('U6: no ticket, or a changed one -> 404', bad.every((i) => i.status === 404), bad.map((i) => i.status));
      const realNow = Date.now; let late;
      try { Date.now = () => realNow() + 11 * 60000; late = await get(tk.path); } finally { Date.now = realNow; }
      ok('U6: after 10 minutes the ticket has ended (410)', late.status === 410, late.status);
      await call('POST', '/auth/logout', { token: s4 });
      ok('U6: signed out -> the ticket is dead at once', (await get(tk.path)).status === 404);
      ok('U6: each view is in the access log', (await q("SELECT COUNT(*) AS n FROM data_access_logs WHERE resource_type = 'attachment' AND resource_id = ? AND access_type = 'view'", [String(fl.id)]))[0].n >= 1);
      await call('DELETE', `/work-requests/${vw.id}`, { token: T.admin, body: { reason: 'Test data' } });
    }

    console.log('\n-- item 105 (D-Map V03) step 4: a manager starts a project for a requester, the Creative Head, bell for every action');
    {
      const post = (token, b) => call('POST', '/work-requests/for-requester', { token, body: b });
      const { requesterDivisionId: _rd, ...forBody } = wrBody;
      const cnt = async (sql, p = []) => Number((await q(sql, p))[0].n);
      const bell = (wrId, code) => q('SELECT recipient_user_id AS u, title, link_path FROM notifications WHERE work_request_id = ? AND event_code = ? ORDER BY id', [wrId, code]);
      const me = async (tok) => { const b = (await call('GET', '/auth/me', { token: tok })).body; return b.id || b.user.id; };
      const PM = await me(T.pm);

      // --- T1: who may, who is found
      let x = await call('GET', '/me/requesters?q=pmt', { token: T.pm });
      ok('T1: search finds active requesters with their division', x.status === 200 && x.body.items.some((i) => i.id === U.pmt && i.divisions[0].id === reqDiv.id) && !x.body.items.some((i) => i.id === U.mgr)
        && Array.isArray(x.body.teams) && x.body.teams.includes(handling), x.body);
      ok('T1: a "%" finds nobody by accident; one letter gives no list', (await call('GET', '/me/requesters?q=%25%25', { token: T.pm })).body.items.length === 0 && (await call('GET', '/me/requesters?q=p', { token: T.pm })).body.items.length === 0);
      x = [await call('GET', '/me/requesters?q=pmt', { token: T.pmt }), await call('GET', '/me/requesters?q=pmt', { token: T.pa }), await post(T.pmt, { ...forBody, requester: { userId: U.pmt2 } }), await post(T.pa, { ...forBody, requester: { userId: U.pmt } })];
      ok('T1: not for requesters and artists (403)', x.every((i) => i.status === 403), x.map((i) => i.status));
      const n0 = await cnt('SELECT COUNT(*) AS n FROM work_requests');
      x = await post(T.other, { ...forBody, requester: { userId: U.pmt } });
      ok('T1: a manager of another vertical cannot start work of this team (403)', x.status === 403, x.body);
      x = [await post(T.pm, forBody), await post(T.pm, { ...forBody, requester: { name: '', email: 'nope', divisionId: 0 } }), await post(T.pm, { ...forBody, requester: { userId: PM } }),
        await post(T.pm, { ...forBody, requester: { userId: 999999 } }), await post(T.pm, { ...forBody, requester: { name: 'Out Sider', email: 'x@gmail.com', divisionId: reqDiv.id } }),
        await post(T.pm, { ...forBody, requester: { name: 'Sql', email: "a'--@alembic.co.in", divisionId: 999999 } })];
      ok('T1: nobody chosen, wrong details, myself, unknown, outside email, unknown division -> 400', x.every((i) => i.status === 400), x.map((i) => [i.status, i.body]));
      x = await post(T.pm, { ...forBody, requester: { name: 'Pin Artist', email: 'pinartist@alembic.co.in', divisionId: reqDiv.id } });
      ok('T1: a person who is in D-Map but no requester -> clear message, no new right given', x.status === 422 && /ask the admin/i.test(x.body.error.message)
        && await cnt("SELECT COUNT(*) AS n FROM user_role_scopes g JOIN roles r ON r.id = g.role_id WHERE g.user_id = ? AND r.code = 'PMT'", [PA]) === 0, x.body);
      x = await post(T.pm, { ...forBody, dueDate: '2020-01-01', requester: { userId: U.pmt } });
      ok('T1: a day in the past -> 400; nothing was saved by all these tries', x.status === 400 && await cnt('SELECT COUNT(*) AS n FROM work_requests') === n0, x.body);

      // --- T1: existing requester
      const sat = (() => { let d = new Date(Date.now() + 864e5); while (d.getUTCDay() !== 6) d = new Date(+d + 864e5); return d.toISOString().slice(0, 10); })();
      x = await post(T.pm, { ...forBody, title: 'Started by the manager', dueDate: sat, requester: { email: 'PMT@alembic.co.in', name: 'whatever', divisionId: reqDiv.id } });
      ok('169: the manager cannot give a Saturday as the date (400)', x.status === 400 && /Saturday/.test(JSON.stringify(x.body)), x.body);
      const mon = new Date(Date.parse(`${sat}T00:00:00Z`) + 2 * 864e5).toISOString().slice(0, 10);
      x = await post(T.pm, { ...forBody, title: 'Started by the manager', dueDate: mon, requester: { email: 'PMT@alembic.co.in', name: 'whatever', divisionId: reqDiv.id } });
      const a1 = x.body;
      const [r1] = await q("SELECT *, DATE_FORMAT(due_date, '%Y-%m-%d') AS dd FROM work_requests WHERE id = ?", [a1.id]);
      ok('T1: the email is known -> that person is used, no second account', x.status === 201 && a1.requester.isNew === false && a1.requester.id === U.pmt && r1.dd === mon
        && await cnt("SELECT COUNT(*) AS n FROM users WHERE email = 'pmt@alembic.co.in'") === 1, x.body);
      ok('T1: accepted at once; the project belongs to the requester, started by the manager', r1.status === 'MANAGER_ACCEPTED' && a1.status === 'MANAGER_ACCEPTED' && r1.requester_user_id === U.pmt && r1.created_by === PM && r1.accepted_at
        && r1.requester_division_id === reqDiv.id && await cnt('SELECT COUNT(*) AS n FROM work_request_managers WHERE work_request_id = ? AND manager_user_id = ?', [a1.id, PM]) === 1, r1);
      const hist = await q("SELECT transition_code AS c, actor_user_id AS u, actor_role_code AS r FROM status_history WHERE entity_type = 'work_request' AND entity_id = ? ORDER BY id", [a1.id]);
      const aud = await q("SELECT event_code AS c, actor_user_id AS u FROM audit_logs WHERE work_request_id = ? AND event_code IN ('WORK_REQUEST.CREATED','WORK_REQUEST.ACCEPTED') ORDER BY id", [a1.id]);
      ok('T1: both steps are in the history and the log with the manager\'s name', hist.map((h) => h.c).join() === 'create,accept' && hist.every((h) => h.u === PM && h.r === 'MANAGER') && aud.length === 2 && aud.every((h) => h.u === PM), { hist, aud });
      const nb = await q('SELECT recipient_user_id AS u, title FROM notifications WHERE work_request_id = ?', [a1.id]);
      ok('T1: one notice, to the requester: "... started a project for you"', nb.length === 1 && nb[0].u === U.pmt && /started a project for you/.test(nb[0].title), nb);
      const g1 = (await call('GET', `/work-requests/${a1.id}`, { token: T.pmt })).body;
      ok('T1: the requester sees the project and who started it for them', g1.requester_user_id === U.pmt && g1.history[0].raised_for && g1.view_only === false, g1.history);
      ok('T1: it is in "Raised by me" of both', (await call('GET', '/work-requests?mine=true&limit=200', { token: T.pm })).body.items.some((i) => i.id === a1.id) && (await call('GET', '/work-requests?mine=true&limit=200', { token: T.pmt })).body.items.some((i) => i.id === a1.id));
      x = await upload(`/work-requests/${a1.id}/attachments`, T.pm, 'brief.txt', 'the brief', { purpose: 'request_brief' });
      const lf = (await call('GET', `/work-requests/${a1.id}/attachments`, { token: T.pmt })).body;
      ok('T1: the brief file the manager adds is visible to the requester', x.status === 201 && x.body.sharedWithPmt === true && lf.items.some((i) => i.public_id === x.body.publicId), x.body);

      // --- T1: new person
      const [biz] = await q("SELECT id FROM divisions WHERE division_kind = 'business' AND status = 'active' ORDER BY id LIMIT 1");
      const nu = { name: 'Neha New', email: 'Neha.New@alembic.co.in', divisionId: biz.id };
      x = await post(T.pm, { ...forBody, requester: { ...nu, divisionId: handling } });
      ok('T1: a new requester cannot be put in a creative team', x.status === 400 && /creative team/.test(x.body.error.message), x.body);
      x = await post(T.pm, { ...forBody, title: 'For a new person', requester: nu });
      const a2 = x.body; const [u2] = await q("SELECT * FROM users WHERE email = 'neha.new@alembic.co.in'");
      const gr = await q('SELECT r.code, g.scope_type AS st, g.scope_id AS sid, g.granted_by AS gb FROM user_role_scopes g JOIN roles r ON r.id = g.role_id WHERE g.user_id = ?', [u2 && u2.id]);
      ok('T1: new person -> account, division and only the requester role of that division', x.status === 201 && a2.requester.isNew && u2.status === 'active' && u2.must_change_password === 1 && u2.created_by === PM && gr.length === 1 && gr[0].code === 'PMT'
        && gr[0].st === 'division' && gr[0].sid === biz.id && gr[0].gb === PM && await cnt('SELECT COUNT(*) AS n FROM division_members WHERE user_id = ? AND division_id = ?', [u2.id, biz.id]) === 1, { x: x.body, gr });
      const lg = await q("SELECT event_code AS c, actor_user_id AS u, after_data FROM audit_logs WHERE entity_type = 'user' AND entity_id = ? ORDER BY id", [u2.id]).catch(() => q("SELECT event_code AS c, actor_user_id AS u FROM audit_logs WHERE entity_type = 'user' AND entity_id = ? ORDER BY id", [u2.id]));
      ok('T1: every part is in the log; no password or link in the answer or the log', ['USER.CREATED', 'USER.DIVISION_MEMBER_ADDED', 'ACCESS.GRANTED', 'USER.INVITE_SENT'].every((c) => lg.some((l) => l.c === c)) && !/token|password/i.test(JSON.stringify(a2)) && !/password_hash|token=/.test(JSON.stringify(lg)), { lg, a2 });
      ok('T1: a "set your password" link was made for them', a2.requester.invite && await cnt("SELECT COUNT(*) AS n FROM user_tokens WHERE user_id = ? AND purpose = 'invite' AND used_at IS NULL", [u2.id]) === 1, a2);
      x = await post(T.pm, { ...forBody, title: 'Second for the same person', requester: nu });
      ok('T1: the same person again -> no second account', x.status === 201 && x.body.requester.isNew === false && x.body.requester.id === u2.id, x.body);
      await root.query("UPDATE users SET status = 'inactive' WHERE id = ?", [u2.id]);
      x = await post(T.pm, { ...forBody, requester: nu });
      ok('T1: a switched-off person -> clear message', x.status === 422 && /switched off/.test(x.body.error.message), x.body);
      const c0 = [await cnt('SELECT COUNT(*) AS n FROM users'), await cnt('SELECT COUNT(*) AS n FROM work_requests')];
      x = await post(T.pm, { ...forBody, requestTypeId: 999999, requester: { name: 'Never Made', email: 'never.made@alembic.co.in', divisionId: biz.id } });
      ok('T1: the project cannot be saved -> no account is left behind', x.status === 400 && (await cnt('SELECT COUNT(*) AS n FROM users')) === c0[0] && (await cnt('SELECT COUNT(*) AS n FROM work_requests')) === c0[1], x.body);

      // --- T2: the Creative Head
      const CH = await mk('crhead', 'CREATIVE_HEAD', 'tenant', 0); T.head = (await login('crhead')).body.token;
      const wA = a1.id;
      x = await call('POST', `/work-requests/${wA}/tasks`, { token: T.head, body: { title: 'Head gives work', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } });
      const ht = x.body;
      ok('T2: the Creative Head gives a task in a vertical they are no manager of', x.status === 201, x.body);
      const [oth] = await q('SELECT id, public_id, handling_division_id AS d FROM work_requests WHERE handling_division_id <> ? AND deleted_at IS NULL LIMIT 1', [handling]);
      let moved = null;
      if (!oth) { await root.query('UPDATE work_requests SET handling_division_id = ? WHERE id = ?', [reqDiv.id, a2.id]); moved = a2.id; }
      const o = oth ? oth.id : moved;
      const h1 = await call('GET', `/work-requests/${o}`, { token: T.head }); const p1 = await call('GET', `/work-requests/${o}`, { token: T.pm });
      ok('T2: opens a project of another vertical, a manager of this vertical does not', h1.status === 200 && p1.status === 403, [h1.status, p1.status]);
      ok('T2: starts a project for a requester too', (await post(T.head, { ...forBody, title: 'By the head', requester: { userId: U.pmt } })).status === 201);
      const dash = await call('GET', '/datatable/admin/taskdetails/data?page=1&limit=-1', { token: T.head }); const dashA = await call('GET', '/datatable/admin/taskdetails/data?page=1&limit=-1', { token: T.admin });
      ok('T2: the Dashboard shows every vertical, like the admin', dash.status === 200 && dash.body.data.length === dashA.body.data.length, [dash.status, (dash.body.data || []).length, (dashA.body.data || []).length]);
      x = [await call('GET', '/admin/users', { token: T.head }), await call('POST', '/admin/users', { token: T.head, body: { name: 'X', email: 'xx@alembic.co.in' } }), await call('POST', `/admin/users/${U.pmt}/grants`, { token: T.head, body: { role: 'MANAGER', scopeType: 'tenant' } }), await call('POST', '/holidays', { token: T.head, body: { date: FAR, name: 'No' } })];
      ok('T2: no admin work: add a user, give rights, add a holiday are refused', x.slice(1).every((i) => i.status === 403), x.map((i) => i.status));
      const headBell = async () => cnt('SELECT COUNT(*) AS n FROM notifications WHERE recipient_user_id = ?', [CH]);
      const t2 = (await call('POST', `/work-requests/${wA}/tasks`, { token: T.pm, body: { title: 'Ordinary work', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } })).body;
      const ver = async (id) => (await q('SELECT row_version AS v FROM tasks WHERE id = ?', [id]))[0].v;
      const go = async (id, token, code, b = {}) => call('POST', `/tasks/${id}/transitions/${code}`, { token, body: { rowVersion: await ver(id), ...b } });
      const hb = await headBell();
      await go(t2.id, T.pa, 'artist_accept'); x = await go(t2.id, T.pa, 'start');
      ok('T2: ordinary steps do not ring the bell of the Creative Head (C12)', x.status === 200 && (await headBell()) === hb, { hb, now: await headBell() });
      const t3 = (await call('POST', `/work-requests/${wA}/tasks`, { token: T.pm, body: { title: 'Will be declined', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } })).body;
      x = await go(t3.id, T.pa, 'artist_decline', { reason: 'No time' });
      ok('T2: a "no" of an artist does', x.status === 200 && (await headBell()) === hb + 1, { s: x.status, now: await headBell() });
      const ov = await call('GET', '/tasks?limit=200', { token: T.head });
      ok('T2: the task list has the tasks of every vertical', ov.status === 200 && ov.body.total >= (await cnt('SELECT COUNT(*) AS n FROM tasks t JOIN work_requests w ON w.id = t.work_request_id WHERE t.deleted_at IS NULL AND w.deleted_at IS NULL')), ov.body.total);
      { // daily: late work of every vertical in one message
        const jobs = require('../../backend/src/worker/jobs');
        await root.query('UPDATE task_revisions r JOIN tasks t ON t.current_revision_id = r.id SET r.deadline = ?, t.deadline = ? WHERE t.id = ?', ['2025-01-06', '2025-01-06', ht.id]);
        const at = (h, m = 0) => new Date(`${new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+05:30`);
        const job = { tenant_id: 1, timezone: 'Asia/Kolkata' };
        await jobs.daily_digest({ job, now: at(9) }); await jobs.daily_digest({ job, now: at(9, 10) });
        const l = await q("SELECT title, body, link_path FROM notifications WHERE recipient_user_id = ? AND event_code = 'DIGEST.DAILY'", [CH]);
        ok('T2: one "Late work" message a day with the number of each vertical', l.length === 1 && /Late work: \d+ task/.test(l[0].title) && /late/.test(l[0].body) && l[0].link_path === '/tasks', l);
        const dgJobs = (await q("SELECT outbox_job_id AS j FROM notifications WHERE event_code = 'DIGEST.DAILY' AND outbox_job_id IS NOT NULL")).map((i) => i.j);
        await root.query("DELETE FROM notifications WHERE event_code = 'DIGEST.DAILY'"); if (dgJobs.length) await root.query('DELETE FROM outbox_jobs WHERE id IN (?)', [dgJobs]); // the tests below run their own digest
        await root.query('UPDATE task_revisions r JOIN tasks t ON t.current_revision_id = r.id SET r.deadline = ?, t.deadline = ? WHERE t.id = ?', [FAR, FAR, ht.id]);
      }

      // --- T4: the bell for every action
      const st = (await bell(wA, 'TASK.STARTED')).map((n) => n.u);
      ok('T4: "started" -> requester and manager, not the artist who did it', st.includes(U.pmt) && st.includes(PM) && !st.includes(PA), st);
      const ad = await bell(wA, 'TASK.ADDED');
      ok('T4: a new task -> the requester, without a name', ad.length === 3 && ad.every((n) => n.u === U.pmt && !/pinartist/i.test(n.title)), ad);
      await call('PUT', `/tasks/${t2.id}/complexity`, { token: T.pm, body: { complexity: 'high' } }).then(async (z) => (z.status === 404 ? call('POST', `/tasks/${t2.id}/complexity`, { token: T.pm, body: { complexity: 'high' } }) : z));
      const cx = (await bell(wA, 'TASK.COMPLEXITY_CHANGED')).map((n) => n.u);
      ok('T4: difficulty changed -> the artist, not the requester', cx.includes(PA) && !cx.includes(U.pmt), cx);
      await upload(`/work-requests/${wA}/attachments`, T.pmt, 'a.txt', 'one', { purpose: 'pmt_upload' }); await upload(`/work-requests/${wA}/attachments`, T.pmt, 'b.txt', 'two', { purpose: 'pmt_upload' });
      const fb = (await bell(wA, 'ATTACHMENT.UPLOADED'));
      ok('T4: two files of the requester close together -> one notice per manager', fb.filter((n) => n.u === PM).length >= 1 && fb.filter((n) => n.u === PM).length <= 2 && !fb.some((n) => n.u === U.pmt), fb);
      x = await call('DELETE', `/tasks/${t3.id}`, { token: T.pm, body: { reason: 'Not needed' } });
      const dl = (await bell(wA, 'TASK.DELETED'));
      ok('T4: task removed -> the requester hears it, the link goes to the project', x.status === 200 && dl.some((n) => n.u === U.pmt && /work-requests/.test(n.link_path)), dl);
      const raw = (await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Will be edited' } })).body;
      await call('PUT', `/work-requests/${raw.id}`, { token: T.pmt, body: { title: 'Was edited', rowVersion: 1 } });
      ok('T4: the requester changes a waiting request -> the managers', (await bell(raw.id, 'WORK_REQUEST.UPDATED')).some((n) => n.u === PM), await bell(raw.id, 'WORK_REQUEST.UPDATED'));
      { // C9: bell only / email
        const { deliver } = require('../../backend/src/worker/notifications');
        const why = async (code, uid) => { const [n] = await q('SELECT id FROM notifications WHERE event_code = ? AND recipient_user_id = ? AND work_request_id = ? ORDER BY id DESC LIMIT 1', [code, uid, wA]); await root.query("UPDATE notifications SET status = 'PENDING' WHERE id = ?", [n.id]); return deliver({ payload: { notification_id: n.id } }); };
        const b1 = await why('TASK.STARTED', PM); const b2 = await why('TASK.ADDED', U.pmt); const b3 = await why('WORK_REQUEST.ACCEPTED', U.pmt).catch((e) => ({ error: e.message }));
        ok('C9: small steps stay in the bell; "project started for you" is an email', b1.skipped === 'bell_only' && b2.skipped && b3.skipped !== 'pmt_in_app_only' && b3.skipped !== 'bell_only', { b1, b2, b3 });
      }
      for (const id of [a1.id, a2.id, raw.id]) await call('DELETE', `/work-requests/${id}`, { token: T.admin, body: { reason: 'Test data' } });
      await root.query('UPDATE user_role_scopes SET revoked_at = UTC_TIMESTAMP(3) WHERE user_id = ?', [CH]); // the tests below count people without the head
    }

    console.log('\n-- alerts and reminders (items 33-35)');
    {
      const jobs = require('../../backend/src/worker/jobs');
      const settingsSvc = require('../../backend/src/services/settings.service');
      const ymd = (d) => d.toISOString().slice(0, 10);
      const istDay = (n) => { const d = new Date(Date.now() + 330 * 60000); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
      const today = istDay(0);
      const at = (h, m = 0) => new Date(`${today}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+05:30`);
      const job = { tenant_id: 1, timezone: 'Asia/Kolkata' };
      const [[pm]] = await root.query("SELECT id FROM users WHERE email = 'pinmgr@alembic.co.in'");
      const notes = (code, col, id) => q(`SELECT recipient_user_id AS u, title, body, dedupe_key FROM notifications WHERE event_code = ? AND ${col} = ? ORDER BY id`, [code, id]);
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Alerts test' } });
      const aw = x.body;
      await call('POST', `/work-requests/${aw.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      await root.query('UPDATE work_requests SET due_date = ? WHERE id = ?', [today, aw.id]);
      const mkTask = async (title) => {
        const res = await call('POST', `/work-requests/${aw.id}/tasks`, { token: T.pm, body: { title, taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } });
        const tk = res.body; let v = 1;
        tk.go = async (tok, code, b = {}) => { const r2 = await call('POST', `/tasks/${tk.id}/transitions/${code}`, { token: tok, body: { rowVersion: v, ...b } }); if (r2.status === 200) v = r2.body.rowVersion; return r2; };
        return tk;
      };
      const tA = await mkTask('Alert: not accepted');            // stays ASSIGNED
      const tB = await mkTask('Alert: waits for PMT');            // -> PMT_REVIEW
      await tB.go(T.pa, 'artist_accept'); await tB.go(T.pa, 'start'); await tB.go(T.pa, 'submit', { comment: 'v1', link: 'https://example.com/a' });
      x = await tB.go(T.pm, 'manager_approve');
      const tC = await mkTask('Alert: overdue');                  // accepted, deadline yesterday
      await tC.go(T.pa, 'artist_accept');
      await root.query('UPDATE tasks SET deadline = ? WHERE id = ?', [istDay(-2), tC.id]);
      const tD = await mkTask('Alert: waits for manager');        // -> MANAGER_REVIEW
      await tD.go(T.pa, 'artist_accept'); await tD.go(T.pa, 'start'); x = await tD.go(T.pa, 'submit', { comment: 'v1', link: 'https://example.com/d' });
      const [st] = await q('SELECT (SELECT status FROM tasks WHERE id = ?) b, (SELECT status FROM tasks WHERE id = ?) d', [tB.id, tD.id]);
      ok('setup: one task waits for the PMT, one for the manager', st.b === 'PMT_REVIEW' && st.d === 'MANAGER_REVIEW', st);

      // item 144: the project is due with its latest task: here no task yet, so the tentative date counts
      const ad = (await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Alerts test: due today' } })).body;
      await call('POST', `/work-requests/${ad.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      await root.query('UPDATE work_requests SET due_date = ? WHERE id = ?', [today, ad.id]);

      // item 34: deadlines
      const d1 = await jobs.deadline_alerts({ job, now: at(9, 30) });
      const d2 = await jobs.deadline_alerts({ job, now: at(9, 30) });
      const ov = await notes('TASK.OVERDUE', 'task_id', tC.id);
      ok('item 34 + 75: overdue task -> manager daily, "overdue by 2 days"; the artist gets it weekly instead', !ov.some((n) => n.u === PA) && ov.some((n) => n.u === pm.id) && /overdue by 2 days/.test(ov[0].title), ov);
      // item 75 (user 2026-12-11): one weekly mail per artist with the overdue tasks + changes
      const w1 = await jobs.artist_overdue_weekly({ job, now: at(10) });
      await jobs.artist_overdue_weekly({ job, now: at(10, 5) });
      const wk = await q("SELECT recipient_user_id AS u, title, body FROM notifications WHERE event_code = 'TASK.OVERDUE_WEEKLY' AND recipient_user_id = ?", [PA]);
      ok('item 75: weekly job -> ONE mail to the artist listing the overdue task (not the ones waiting for review), no repeat the same day',
        wk.length === 1 && /Overdue this week: .*task/.test(wk[0].title) && wk[0].body.includes('Alert: overdue') && !wk[0].body.includes('Alert: waits for')
        && w1.summary.artist_overdue >= 1, { wk, s: w1.summary });
      const pd = await notes('WORK_REQUEST.DEADLINE_NEAR', 'work_request_id', ad.id);
      ok('item 34: project due today -> PMT + manager', pd.some((n) => n.u === U.pmt) && pd.some((n) => n.u === pm.id) && /is due today/.test(pd[0].title), pd);
      ok('144: a tentative date of today is no alert while the tasks end later', (await notes('WORK_REQUEST.DEADLINE_NEAR', 'work_request_id', aw.id)).length === 0, 0);
      const far = await q("SELECT COUNT(*) n FROM notifications WHERE event_code IN ('TASK.OVERDUE','TASK.DEADLINE_NEAR') AND task_id IN (?, ?, ?)", [tA.id, tB.id, tD.id]);
      ok('item 34: tasks far from the deadline get nothing', far[0].n === 0, far);
      const ov2 = await notes('TASK.OVERDUE', 'task_id', tC.id);
      ok('item 34: second run on the same day adds nothing (once per item per day), run counts per kind', !d1.failed && ov2.length === ov.length && d2.summary.task_overdue >= 1 && d1.summary.project_due >= 1, { d1: d1.summary, d2: d2.summary });

      // item 80: morning digest for managers + leads (one mail, the team's day), not for artists
      const dg1 = await jobs.daily_digest({ job, now: at(9) });
      await jobs.daily_digest({ job, now: at(9, 10) });
      const dg = await q("SELECT recipient_user_id AS u, title, body FROM notifications WHERE event_code = 'DIGEST.DAILY'");
      const mine = dg.filter((n) => n.u === pm.id);
      ok('item 80: daily digest -> one mail per manager with the team\'s day (review, overdue ...), none for the artist, no repeat',
        mine.length === 1 && /to review|overdue|new request|due today/.test(mine[0].body) && !dg.some((n) => n.u === PA) && dg1.summary.digest >= 1, { mine, s: dg1.summary });

      // item 33: PMT twice a day (item 182: on a working day; on a Saturday / Sunday / holiday nothing is sent)
      const ltW = require('../../backend/src/utils/leadTime'); const holW = await require('../../backend/src/services/holiday.service').set(1);
      let wday = today; while (!ltW.isWorkingDay(wday, holW)) wday = ltW.addDays(wday, 1);
      const atW = (d, h, m = 0) => new Date(`${d}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+05:30`);
      let sat = today; while (new Date(`${sat}T00:00:00Z`).getUTCDay() !== 6) sat = ltW.addDays(sat, 1);
      const skS = await jobs.pmt_review_reminder({ job, now: atW(sat, 9) }); const skU = await jobs.pmt_review_reminder({ job, now: atW(ltW.addDays(sat, 1), 17) });
      await root.query("INSERT IGNORE INTO holidays (tenant_id, holiday_date, name, kind) VALUES (1, ?, 'Item 182 test holiday', 'regional')", [ltW.addDays(sat, 2)]);
      require('../../backend/src/services/holiday.service').clear();
      const skH = await jobs.pmt_review_reminder({ job, now: atW(ltW.addDays(sat, 2), 9) });
      await root.query("DELETE FROM holidays WHERE tenant_id = 1 AND name = 'Item 182 test holiday'");
      require('../../backend/src/services/holiday.service').clear();
      const skN = await q("SELECT COUNT(*) AS n FROM notifications WHERE event_code = 'PMT.REVIEW_PENDING_REMINDER' AND (dedupe_key LIKE ? OR dedupe_key LIKE ? OR dedupe_key LIKE ?)",
        [`%v${sat}-%`, `%v${ltW.addDays(sat, 1)}-%`, `%v${ltW.addDays(sat, 2)}-%`]);
      ok('182: no PMT review reminder on Saturday, Sunday or a regional holiday, the run says why', skN[0].n === 0 && !skS.summary.pmt_reminders && !skU.summary.pmt_reminders && !skH.summary.pmt_reminders
        && skS.summary.skipped_weekend === 1 && skU.summary.skipped_weekend === 1 && skH.summary.skipped_holiday === 1, { skN, s: skS.summary, u: skU.summary, h: skH.summary });
      await jobs.pmt_review_reminder({ job, now: atW(wday, 9) });
      await jobs.pmt_review_reminder({ job, now: atW(wday, 17) });
      await jobs.pmt_review_reminder({ job, now: atW(wday, 17, 5) });
      const pr = (await q("SELECT title, body, dedupe_key FROM notifications WHERE event_code = 'PMT.REVIEW_PENDING_REMINDER' AND recipient_user_id = ? AND dedupe_key LIKE ?",
        [U.pmt, `%v${wday}-%`]));
      ok('item 33: PMT reminded at 09:00 and 17:00 (2, not 3), with the task in the list', pr.length === 2 && pr.some((n) => /-am:/.test(n.dedupe_key)) && pr.some((n) => /-pm:/.test(n.dedupe_key))
        && /You have not approved/.test(pr[0].title) && pr[0].body.includes(tB.task_no || 'Alert: waits for PMT'), pr);

      // item 35: waiting too long (job time 30 h later)
      const later = new Date(Date.now() + 30 * 3600000);
      x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Alerts test: not accepted' } });
      const aw2 = x.body;
      await jobs.pending_reminders({ job, now: later });
      const ar = await notes('TASK.ACCEPT_REMINDER', 'task_id', tA.id);
      ok('item 35: task not accepted -> artist ("Please accept") + manager', ar.some((n) => n.u === PA && /Please accept/.test(n.title)) && ar.some((n) => n.u === pm.id && /not accepted by the artist/.test(n.title)), ar);
      const rr = await notes('TASK.REVIEW_REMINDER', 'task_id', tD.id);
      ok('item 35: submission not reviewed -> manager, not the artist', rr.some((n) => n.u === pm.id) && !rr.some((n) => n.u === PA), rr);
      const nr = await notes('WORK_REQUEST.ACCEPT_REMINDER', 'work_request_id', aw2.id);
      ok('item 35: new request not accepted -> managers of the team', nr.length >= 1 && !nr.some((n) => n.u === U.pmt) && /waiting for you to accept/.test(nr[0].title), nr);
      const none = await q("SELECT COUNT(*) n FROM notifications WHERE event_code IN ('TASK.ACCEPT_REMINDER','TASK.REVIEW_REMINDER') AND task_id IN (?, ?)", [tB.id, tC.id]);
      ok('item 35: nothing for tasks that do not wait', none[0].n === 0, none);
      // escalation after 3 days: the team's Creative Lead
      const lead = await mk('alertlead', 'CREATIVE_LEAD', 'division', handling);
      await jobs.pending_reminders({ job, now: new Date(Date.now() + 80 * 3600000) });
      const er = await notes('TASK.REVIEW_REMINDER', 'task_id', tD.id);
      ok('item 35: after 3 days the Creative Lead is reminded too (not before)', !rr.some((n) => n.u === lead) && er.some((n) => n.u === lead), er);
      // item 85: "Where is my project" (5 steps) on the project page
      {
        const tp = (await call('GET', `/work-requests/${aw.id}`, { token: T.pmt })).body.tracker;
        const st = Object.fromEntries(tp.steps.map((x) => [x.key, x]));
        ok('item 85: running project -> 5 steps, Request/Accepted/In work done with dates, Review now (work waits for the PMT)',
          tp.steps.map((x) => x.key).join() === 'request,accepted,in_work,review,delivered' && st.request.state === 'done' && st.accepted.done_at
          && st.in_work.state === 'done' && tp.now === 'review' && st.review.state === 'now' && tp.tasks.waiting_review >= 1 && st.delivered.state === 'todo', tp);
        ok('item 85: expected delivery = the latest task deadline; needed-by = the project date; not stopped',
          tp.expected_delivery && tp.expected_delivery >= tp.steps[0].done_at.slice(0, 10) && tp.stopped === null && tp.tasks.total >= 3 && 'late' in tp, tp);
        const tn = (await call('GET', `/work-requests/${aw2.id}`, { token: T.pmt })).body.tracker;
        ok('item 85: new request -> Accepted is the step now, with an expected date; no tasks yet',
          tn.now === 'accepted' && tn.steps[1].state === 'now' && /^\d{4}-\d{2}-\d{2}$/.test(tn.steps[1].expected) && tn.tasks.total === 0 && tn.steps[2].note === 'Tasks not made yet', tn);
      }
      // item 82: step SLA by "How planned" (these projects are Rushed = high: limit 1 working day; twice the limit = the admin too)
      {
        const sla = () => q("SELECT recipient_user_id AS u, title, task_id, work_request_id, dedupe_key, payload FROM notifications WHERE event_code = 'SLA.BREACHED' ORDER BY id");
        const s0 = await jobs.sla_alerts({ job, now: new Date() });
        ok('item 82: fresh steps -> no SLA alert', (await sla()).filter((n) => [tA.id, tD.id].includes(n.task_id) || n.work_request_id === aw2.id).length === 0, s0.summary);
        const FUT = Date.now() + 14 * 86400000; // the job runs 14 days later (status_history cannot be changed): >= 8 working days waited
        const s1 = await jobs.sla_alerts({ job, now: new Date(FUT) });
        const admins = (await q("SELECT DISTINCT g.user_id AS u FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code IN ('TENANT_ADMIN','PLATFORM_ADMIN') JOIN users u ON u.id = g.user_id AND u.status = 'active' WHERE g.revoked_at IS NULL")).map((r) => r.u);
        const all = await sla();
        const rev = all.filter((n) => n.task_id === tD.id); const acc = all.filter((n) => n.task_id === tA.id); const req = all.filter((n) => n.work_request_id === aw2.id && !n.task_id);
        ok('item 82: review waiting 10 days on a Rushed project -> the Creative Lead + the admin (second level), "limit 1 day, Rushed"',
          rev.some((n) => n.u === lead) && admins.length > 0 && admins.every((a) => rev.some((n) => n.u === a)) && /Late: .* waiting for the manager's review .*limit 1 day, Rushed/.test(rev[0].title)
          && /second alert/.test(rev[0].title), rev.map((n) => [n.u, n.title]));
        ok('item 82: artist has not accepted -> the task\'s manager is told (not the artist)', acc.some((n) => n.u === pm.id) && !acc.some((n) => n.u === PA), acc.map((n) => [n.u, n.title]));
        ok('item 82: new request not accepted -> the Creative Lead; the PMT never gets SLA alerts', req.some((n) => n.u === lead) && !all.some((n) => n.u === U.pmt), req.map((n) => [n.u, n.title]));
        await jobs.sla_alerts({ job, now: new Date(FUT + 60000) });
        ok('item 82: a second run the same day adds nothing; run counts per step', (await sla()).length === all.length && s1.summary.manager_review_late >= 1 && s1.summary.artist_accept_late >= 1, s1.summary);
        await root.query("INSERT INTO tenant_settings (tenant_id, setting_key, setting_value) VALUES (1, 'sla.limit_days', '{\"high\": 30}') ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)");
        settingsSvc.clear();
        const nBefore = (await sla()).filter((n) => [tA.id, tD.id].includes(n.task_id)).length;
        await jobs.sla_alerts({ job, now: new Date(FUT + 86400000) }); // the next day: a new alert would be due without the setting
        ok('item 82: limits come from tenant_settings sla.limit_days (Rushed = 30 days -> nothing late)', (await sla()).filter((n) => [tA.id, tD.id].includes(n.task_id)).length === nBefore, nBefore);
        await root.query("DELETE FROM tenant_settings WHERE tenant_id = 1 AND setting_key = 'sla.limit_days'");
        settingsSvc.clear();
        const [js] = await q("SELECT cron_expression, is_enabled FROM scheduled_jobs WHERE code = 'sla_alerts'");
        ok('item 82: job sla_alerts Mon-Sat 11:00, on', js && js.cron_expression === '0 11 * * 1-6' && js.is_enabled === 1, js);
      }

      await root.query('UPDATE user_role_scopes SET revoked_at = UTC_TIMESTAMP(3) WHERE user_id = ?', [lead]);
      // switched off in settings -> nothing
      await root.query("UPDATE tenant_settings SET setting_value = 'false' WHERE tenant_id = 1 AND setting_key = 'notify.deadline_alerts_enabled'");
      settingsSvc.clear();
      const off = await jobs.deadline_alerts({ job, now: new Date(Date.now() + 26 * 3600000) });
      await root.query("UPDATE tenant_settings SET setting_value = 'true' WHERE tenant_id = 1 AND setting_key = 'notify.deadline_alerts_enabled'");
      settingsSvc.clear();
      ok('alerts switched off in settings -> none sent', off.processed === 0, off);
      const [jr] = await q("SELECT code, cron_expression, is_enabled FROM scheduled_jobs WHERE code = 'pmt_review_reminder'");
      const [jn] = await q("SELECT COUNT(*) n FROM scheduled_jobs WHERE code IN ('deadline_alerts','pending_reminders') AND is_enabled = 1");
      ok('jobs: PMT reminder ON at 09:00 + 17:00, deadline + pending jobs ON', jr.cron_expression === '0 9,17 * * 1-6' && jr.is_enabled === 1 && jn.n === 2, { jr, jn });
      await root.query('UPDATE tasks SET deleted_at = UTC_TIMESTAMP(3) WHERE work_request_id IN (?, ?)', [aw.id, aw2.id]);
      await root.query('UPDATE work_requests SET deleted_at = UTC_TIMESTAMP(3) WHERE id IN (?, ?)', [aw.id, aw2.id]);
    }

    console.log('\n-- hold with limits: project hold, keep on hold x3, 30-day check (item 45)');
    {
      const jobs = require('../../backend/src/worker/jobs');
      const [[pm]] = await root.query("SELECT id FROM users WHERE email = 'pinmgr@alembic.co.in'");
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Hold test' } });
      const hw = x.body; let wv = 1;
      const wa = async (code, b = {}, tok = T.pm) => { const r2 = await call('POST', `/work-requests/${hw.id}/transitions/${code}`, { token: tok, body: { rowVersion: wv, ...b } }); if (r2.status === 200) wv = r2.body.rowVersion; return r2; };
      await wa('accept');
      const mkT = async (title) => {
        const res = await call('POST', `/work-requests/${hw.id}/tasks`, { token: T.pm, body: { title, taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } });
        const tk = res.body;
        tk.go = async (tok, code, b = {}) => { const [[r0]] = await root.query('SELECT row_version FROM tasks WHERE id = ?', [tk.id]);
          return call('POST', `/tasks/${tk.id}/transitions/${code}`, { token: tok, body: { rowVersion: r0.row_version, ...b } }); };
        return tk;
      };
      const h1 = await mkT('Hold: working'); await h1.go(T.pa, 'artist_accept'); await h1.go(T.pa, 'start');
      const h2 = await mkT('Hold: in review'); await h2.go(T.pa, 'artist_accept'); await h2.go(T.pa, 'start'); await h2.go(T.pa, 'submit', { comment: 'v1', link: 'https://example.com/h' });
      const h3 = await mkT('Hold: held on its own'); x = await h3.go(T.pm, 'hold', { reason: 'Waiting for the product photo' });
      ok('setup: one task held on its own', x.status === 200 && x.body.to === 'ON_HOLD', x.body);
      const [[w0]] = await root.query('SELECT row_version FROM work_requests WHERE id = ?', [hw.id]); wv = w0.row_version;
      x = await wa('hold');
      ok('project hold needs a reason (400)', x.status === 400 || x.status === 422, x.body);
      x = await wa('hold', { reason: 'Client paused the launch' });
      const st = async () => (await q('SELECT id, status, status_before_hold AS b FROM tasks WHERE id IN (?, ?, ?) ORDER BY id', [h1.id, h2.id, h3.id]));
      let s1 = await st();
      ok('item 45: project on hold -> every open task on hold too (in work + in review), old status kept', x.status === 200 && x.body.to === 'ON_HOLD'
        && s1[0].status === 'ON_HOLD' && s1[0].b === 'IN_PROGRESS' && s1[1].status === 'ON_HOLD' && s1[1].b === 'MANAGER_REVIEW', { b: x.body, s1 });
      x = await h1.go(T.pm, 'resume');
      ok('a task cannot be resumed while its project is on hold', x.status === 422 && /project is on hold/.test(x.body.error.message), x.body);
      x = await call('POST', `/work-requests/${hw.id}/tasks`, { token: T.pm, body: { title: 'New while held', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } });
      ok('no new task while the project is on hold', x.status === 422, x.body);
      // keep on hold: 3 times, then refused
      const kh = [];
      for (let i = 0; i < 4; i++) kh.push((await wa('keep_hold', { reason: `Still paused ${i + 1}` })).status);
      ok('item 45: "keep on hold" works 3 times, the 4th is refused (resume or cancel)', kh.join() === '200,200,200,422', kh);
      x = await wa('keep_hold');
      ok('"keep on hold" needs a reason', x.status === 400 || x.status === 422, x.body);
      // 30-day check
      const later = new Date(Date.now() + 31 * 86400000);
      const r1 = await jobs.hold_check({ job: { tenant_id: 1, timezone: 'Asia/Kolkata' }, now: later });
      const nw = await q("SELECT recipient_user_id AS u, title FROM notifications WHERE event_code = 'WORK_REQUEST.HOLD_CHECK' AND work_request_id = ?", [hw.id]);
      const nt = await q("SELECT recipient_user_id AS u, title FROM notifications WHERE event_code = 'TASK.HOLD_CHECK' AND task_id IN (?, ?, ?)", [h1.id, h2.id, h3.id]);
      ok('item 45: on hold 30+ days -> managers alerted for the project ("resume or cancel" after 3 keeps), not for its tasks one by one',
        nw.some((n) => n.u === pm.id) && /resume or cancel it/.test(nw[0].title) && nt.length === 0 && !r1.failed, { nw, nt, r1: r1.summary });
      // resume: the tasks the hold stopped come back, the one held on its own stays held
      x = await wa('resume');
      s1 = await st();
      ok('item 45: project resume -> its tasks back where they were; the task held on its own stays on hold', x.status === 200 && x.body.to === 'IN_PROGRESS'
        && s1[0].status === 'IN_PROGRESS' && s1[1].status === 'MANAGER_REVIEW' && s1[2].status === 'ON_HOLD', { b: x.body, s1 });
      const r2 = await jobs.hold_check({ job: { tenant_id: 1, timezone: 'Asia/Kolkata' }, now: later });
      const nt2 = await q("SELECT recipient_user_id AS u, title FROM notifications WHERE event_code = 'TASK.HOLD_CHECK' AND task_id = ?", [h3.id]);
      ok('item 45: a task on hold on its own for 30+ days -> managers alerted (3 of 3 keeps left)', nt2.some((n) => n.u === pm.id) && /3 of 3 left/.test(nt2[0].title), { nt2, r2: r2.summary });
      x = await h3.go(T.pm, 'keep_hold', { reason: 'Photo next month' });
      ok('task "keep on hold" logged with the count', x.status === 200, x.body);
      const [lg] = await q("SELECT JSON_EXTRACT(metadata, '$.extension') AS n FROM status_history WHERE entity_type = 'task' AND entity_id = ? AND transition_code = 'keep_hold'", [h3.id]);
      ok('log: keep on hold 1 of 3 with the reason', Number(lg.n) === 1, lg);
      const hh = await q("SELECT transition_code, reason FROM status_history WHERE entity_type = 'work_request' AND entity_id = ? AND transition_code IN ('hold','keep_hold','resume') ORDER BY id", [hw.id]);
      ok('log: project hold / keep x3 / resume with reasons', hh.map((r) => r.transition_code).join() === 'hold,keep_hold,keep_hold,keep_hold,resume' && hh[0].reason === 'Client paused the launch', hh);
      // TAT: held days are not late days
      x = await call('GET', `/tasks/${h3.id}`, { token: T.pm });
      ok('task dates: held_days given (hold time left out of late days)', x.status === 200 && typeof x.body.dates.held_days === 'number', x.body.dates);
      await root.query('UPDATE tasks SET deleted_at = UTC_TIMESTAMP(3) WHERE work_request_id = ?', [hw.id]);
      await root.query('UPDATE work_requests SET deleted_at = UTC_TIMESTAMP(3) WHERE id = ?', [hw.id]);
    }

    console.log('\n-- self sign-up + forgot password (item 37)');
    {
      const mailS = require('../../backend/src/services/mail.service');
      const sent = [];
      mailS.setTransport({ sendMail: async (m) => { sent.push(m); return { messageId: `<su${sent.length}@test.invalid>` }; } });
      const tokenIn = (re) => { const m = sent.length ? String(sent[sent.length - 1].text).match(re) : null; return m ? decodeURIComponent(m[1]) : null; };
      // a designation whose job role gives ARTIST, its department, a division of it, a location
      const [[pick]] = await root.query(`SELECT djr.designation_id AS des, djr.department_id AS dep,
                                                (SELECT id FROM divisions WHERE department_id = djr.department_id AND status = 'active' ORDER BY id LIMIT 1) AS divi,
                                                (SELECT id FROM locations WHERE status = 'active' ORDER BY id LIMIT 1) AS loc
                                           FROM designation_job_roles djr JOIN job_roles jr ON jr.id = djr.job_role_id AND jr.default_role_code = 'ARTIST'
                                           JOIN designation_departments dd ON dd.designation_id = djr.designation_id AND dd.department_id = djr.department_id
                                          WHERE EXISTS (SELECT 1 FROM divisions WHERE department_id = djr.department_id AND status = 'active') LIMIT 1`);
      let x = await call('GET', '/auth/signup/options');
      ok('sign-up form options (public): departments, divisions, designations, locations', x.status === 200 && x.body.departments.length && x.body.divisions.length
        && x.body.designations.some((d) => d.id === pick.des) && x.body.locations.length, x.body && Object.keys(x.body));
      x = await call('POST', '/auth/signup/start', { body: { email: 'someone@gmail.com' } });
      ok('sign-up: other email domains refused', x.status === 400 || x.status === 403 || x.status === 422, x.body);
      x = await call('POST', '/auth/signup/start', { body: { email: 'pmt@alembic.co.in' } });
      ok('sign-up: an existing account -> 409 "sign in or forgot password"', x.status === 409, x.body);
      x = await call('POST', '/auth/signup/start', { body: { email: 'New.Joiner@alembic.co.in' } });
      const tok = tokenIn(/signup\?token=([A-Za-z0-9_%-]+)/);
      const [pu] = await q("SELECT status, password_hash FROM users WHERE email = 'new.joiner@alembic.co.in'");
      ok('sign-up start: verify link emailed, user pending without password', x.status === 200 && tok && pu.status === 'pending' && pu.password_hash === null, { b: x.body, pu });
      ok('email sender name says what it is: "D-Map Sign Up", link 30 minutes', /^"D-Map Sign Up" </.test(sent[sent.length - 1].from) && x.body.minutes === 30
        && /expires in 30 minutes/.test(sent[sent.length - 1].text), { from: sent[sent.length - 1].from, m: x.body.minutes });
      x = await call('POST', '/auth/login', { body: { email: 'new.joiner@alembic.co.in', password: 'x' } });
      ok('a pending sign-up cannot log in', x.status !== 200, x.status);
      x = await call('POST', '/auth/signup/check', { body: { token: tok } });
      ok('link check -> valid with the email', x.status === 200 && x.body.email === 'new.joiner@alembic.co.in', x.body);
      x = await call('POST', '/auth/signup/check', { body: { token: 'A'.repeat(43) } });
      ok('unknown link -> 400 (logged)', x.status === 400, x.body);
      const form = { token: tok, firstName: 'New', lastName: 'Joiner', phone: '9876543210', password: 'Joiner-Pass-2026',
        departmentId: pick.dep, divisionIds: [pick.divi], designationId: pick.des, locationId: pick.loc };
      x = await call('POST', '/auth/signup/complete', { body: { ...form, phone: '12' } });
      ok('complete: bad phone -> 400', x.status === 400, x.body);
      x = await call('POST', '/auth/signup/complete', { body: { ...form, password: 'short' } });
      ok('complete: weak password -> 400 (policy)', x.status === 400, x.body);
      x = await call('POST', '/auth/signup/complete', { body: form });
      const [nu] = await q(`SELECT u.id, u.status, u.name, u.email_verified_at IS NOT NULL AS ver, u.phone,
                                   (SELECT COUNT(*) FROM division_members m WHERE m.user_id = u.id AND m.division_id = ?) AS mem,
                                   (SELECT GROUP_CONCAT(r.code) FROM user_role_scopes g JOIN roles r ON r.id = g.role_id WHERE g.user_id = u.id AND g.revoked_at IS NULL) AS roles
                              FROM users u WHERE u.email = 'new.joiner@alembic.co.in'`, [pick.divi]);
      ok('complete: account ACTIVE at once, verified, member of the division, ARTIST from the designation', x.status === 200 && nu.status === 'active' && Number(nu.ver) === 1
        && nu.name === 'New Joiner' && nu.mem === 1 && nu.roles === 'ARTIST', { b: x.body, nu });
      x = await call('POST', '/auth/login', { body: { email: 'new.joiner@alembic.co.in', password: 'Joiner-Pass-2026' } });
      ok('the new user logs in', x.status === 200 && x.body.token, x.status);
      x = await call('POST', '/auth/signup/complete', { body: form });
      ok('the link works once', x.status === 400, x.body);
      const [lg] = await q(`SELECT (SELECT COUNT(*) FROM auth_events WHERE user_id = ? AND event_code = 'AUTH.EMAIL_VERIFICATION_SENT') s,
                                   (SELECT COUNT(*) FROM auth_events WHERE user_id = ? AND event_code = 'AUTH.EMAIL_VERIFIED') v,
                                   SUM(event_code = 'USER.REGISTERED') r, SUM(event_code = 'ACCESS.GRANTED') g
                              FROM audit_logs WHERE entity_type = 'user' AND entity_id = ?`, [nu.id, nu.id, nu.id]);
      ok('log: link sent, email verified, registered, access granted', Number(lg.s) >= 1 && Number(lg.v) === 1 && Number(lg.r) === 1 && Number(lg.g) === 1, lg);
      // admin designation: account made, but no admin role by itself
      const [[adm]] = await root.query(`SELECT djr.designation_id AS des, djr.department_id AS dep,
                                               (SELECT id FROM divisions WHERE department_id = djr.department_id AND status = 'active' ORDER BY id LIMIT 1) AS divi
                                          FROM designation_job_roles djr JOIN job_roles jr ON jr.id = djr.job_role_id AND jr.default_role_code = 'TENANT_ADMIN'
                                          JOIN designation_departments dd ON dd.designation_id = djr.designation_id AND dd.department_id = djr.department_id
                                         WHERE EXISTS (SELECT 1 FROM divisions WHERE department_id = djr.department_id AND status = 'active') LIMIT 1`);
      if (adm) {
        await call('POST', '/auth/signup/start', { body: { email: 'want.admin@alembic.co.in' } });
        const t2 = tokenIn(/signup\?token=([A-Za-z0-9_%-]+)/);
        x = await call('POST', '/auth/signup/complete', { body: { ...form, token: t2, departmentId: adm.dep, divisionIds: [adm.divi], designationId: adm.des } });
        const [ar] = await q(`SELECT COUNT(*) n FROM user_role_scopes g JOIN users u ON u.id = g.user_id WHERE u.email = 'want.admin@alembic.co.in'`);
        ok('admin designation: account made, NO admin role by sign-up (admin grants it)', x.status === 200 && x.body.needsAdmin === true && ar.n === 0, { b: x.body, ar });
      }
      // forgot password
      const before = sent.length;
      x = await call('POST', '/auth/forgot-password', { body: { email: 'nobody.here@alembic.co.in' } });
      ok('forgot password: unknown email -> same answer, no email', x.status === 200 && x.body.ok && sent.length === before, x.body);
      x = await call('POST', '/auth/forgot-password', { body: { email: 'new.joiner@alembic.co.in' } });
      const rt = tokenIn(/set-password\?token=([A-Za-z0-9_%-]+)/);
      ok('forgot password: known email -> set-password link emailed ("you asked")', x.status === 200 && rt && /request to reset the password/.test(sent[sent.length - 1].text) && /Reset your password/.test(sent[sent.length - 1].html), x.body);
      ok('forgot password email comes from "D-Map Forgot Password"', /^"D-Map Forgot Password" </.test(sent[sent.length - 1].from), sent[sent.length - 1].from);
      const mq = require('../../backend/src/services/mail.service');
      ok('sender name per email kind: Project Request / Task Update / Approval Reminder / Deadline Alert / Leave', mq.topicFor('WORK_REQUEST.CREATED') === 'Project Request'
        && mq.topicFor('TASK.ASSIGNED') === 'Task Update' && mq.topicFor('PMT.REVIEW_PENDING_REMINDER') === 'Approval Reminder' && mq.topicFor('TASK.OVERDUE') === 'Deadline Alert'
        && mq.topicFor('LEAVE.APPLIED') === 'Leave' && mq.fromFor(null).startsWith('"D-Map" <'), [mq.topicFor('WORK_REQUEST.CREATED'), mq.fromFor('Leave')]);
      x = await call('POST', '/auth/password-link/use', { body: { token: rt, newPassword: 'Joiner-Newpass-2026' } });
      const lg2 = await call('POST', '/auth/login', { body: { email: 'new.joiner@alembic.co.in', password: 'Joiner-Newpass-2026' } });
      ok('forgot password: new password works', x.status === 200 && lg2.status === 200, { a: x.body, b: lg2.status });
      // item 51: link follows the URL the app was opened on (trusted hosts only), base path always present
      x = await call('POST', '/auth/forgot-password', { body: { email: 'new.joiner@alembic.co.in' }, headers: { 'X-Forwarded-Host': 'localhost:4321' } });
      const l1 = String(sent[sent.length - 1].text).match(/(\S+)\/set-password\?token=/);
      ok('item 51: opened on localhost:4321 -> link http://localhost:4321/digilabs/dmap/set-password', x.status === 200 && l1 && l1[1] === 'http://localhost:4321/digilabs/dmap', l1 && l1[1]);
      x = await call('POST', '/auth/forgot-password', { body: { email: 'new.joiner@alembic.co.in' }, headers: { 'X-Forwarded-Host': 'evil.example' } });
      const l2 = String(sent[sent.length - 1].text).match(/(\S+)\/set-password\?token=/);
      ok('item 51: forged host -> link stays on FRONTEND_URL (never evil.example)', x.status === 200 && l2 && l2[1] === 'https://dmap.test/digilabs/dmap' && !/evil/.test(sent[sent.length - 1].html), l2 && l2[1]);
      {
        const au = require('../../backend/src/utils/appUrl'); const envX = require('../../backend/src/config/env'); const keep = envX.frontendUrl;
        envX.frontendUrl = 'http://localhost:1005'; const noBase = au.configured();
        envX.frontendUrl = 'https://dmap.new-domain.example'; const nd = au.appUrl('https://dmap.new-domain.example'); const other = au.appUrl('https://other.example');
        envX.frontendUrl = keep;
        ok('item 51: FRONTEND_URL without base path gets /digilabs/dmap; FRONTEND_URL host trusted, others not', noBase === 'http://localhost:1005/digilabs/dmap'
          && nd === 'https://dmap.new-domain.example/digilabs/dmap' && other === 'https://dmap.new-domain.example/digilabs/dmap', { noBase, nd, other });
      }
      const [fr] = await q("SELECT COUNT(*) n FROM auth_events WHERE event_code = 'AUTH.PASSWORD_RESET_REQUESTED'");
      ok('log: every forgot-password request (known or not)', fr.n >= 2, fr);
    }

    console.log('\n-- asset complexity (item 46)');
    {
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Complexity test' } });
      const cw = x.body;
      await call('POST', `/work-requests/${cw.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      x = await call('POST', `/work-requests/${cw.id}/tasks`, { token: T.pm, body: { title: 'No level', taskTypeId: tt.id, assigneeUserId: PA } });
      ok('create without complexity -> 400', x.status === 400 && /complexity/.test(JSON.stringify(x.body)), x.body);
      x = await call('POST', `/work-requests/${cw.id}/tasks`, { token: T.pm, body: { title: 'Bad level', taskTypeId: tt.id, complexity: 'extreme' } });
      ok('create with an unknown level -> 400', x.status === 400, x.body);
      x = await call('POST', `/work-requests/${cw.id}/tasks`, { token: T.pm, body: { title: 'Hero video', taskTypeId: tt.id, complexity: 'High', assigneeUserId: PA, deadline: FAR } });
      const ct = x.body;
      let g = await call('GET', `/tasks/${ct.id}`, { token: T.pmt });
      ok('create with "High" -> stored as high, PMT sees it on the task', x.status === 201 && g.body.complexity === 'high', g.body.complexity);
      const ls = await call('GET', `/tasks?limit=100`, { token: T.pm });
      const wd = await call('GET', `/work-requests/${cw.id}`, { token: T.pm });
      ok('complexity in the task list and on the project tasks', (ls.body.items.find((i) => i.id === ct.id) || {}).complexity === 'high'
        && ((wd.body.tasks || []).find((i) => i.id === ct.id) || {}).complexity === 'high', null);
      x = await call('PUT', `/tasks/${ct.id}/complexity`, { token: T.pa, body: { complexity: 'low' } });
      ok('artist cannot change complexity (403)', x.status === 403, x.status);
      x = await call('PUT', `/tasks/${ct.id}/complexity`, { token: T.pmt, body: { complexity: 'low' } });
      ok('PMT cannot change complexity (403)', x.status === 403, x.status);
      x = await call('PUT', `/tasks/${ct.id}/complexity`, { token: T.pm, body: { complexity: 'ultra', reason: 'Needs 3D' } });
      g = await call('GET', `/tasks/${ct.id}`, { token: T.pm });
      ok('manager changes to ultra', x.status === 200 && x.body.changed === true && g.body.complexity === 'ultra', x.body);
      const [al] = await q("SELECT before_data, after_data, reason FROM audit_logs WHERE event_code = 'TASK.COMPLEXITY_CHANGED' AND task_id = ?", [ct.id]);
      const bd = typeof al.before_data === 'string' ? JSON.parse(al.before_data) : al.before_data; const ad = typeof al.after_data === 'string' ? JSON.parse(al.after_data) : al.after_data;
      ok('change logged with before / after / reason', bd.complexity === 'high' && ad.complexity === 'ultra' && al.reason === 'Needs 3D', al);
      await call('DELETE', `/tasks/${ct.id}`, { token: T.pm, body: { reason: 'Test data' } });
      await call('DELETE', `/work-requests/${cw.id}`, { token: T.admin, body: { reason: 'Test data' } });
    }

    console.log('\n-- QC questions to CM + CU after the client approves (item 47)');
    {
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'QC test' } });
      const qw = x.body;
      await call('POST', `/work-requests/${qw.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      x = await call('POST', `/work-requests/${qw.id}/tasks`, { token: T.pm, body: { title: 'Mailer', taskTypeId: tt.id, complexity: 'low', assigneeUserId: PA, deadline: FAR } });
      const qt = x.body; let qv = 1;
      const qa = async (tok, code, b = {}) => { const res = await call('POST', `/tasks/${qt.id}/transitions/${code}`, { token: tok, body: { rowVersion: qv, ...b } }); if (res.status === 200) qv = res.body.rowVersion; return res; };
      await qa(T.pa, 'artist_accept'); await qa(T.pa, 'start'); await qa(T.pa, 'submit', { comment: 'Done', link: 'https://example.com/mailer' });
      x = await call('GET', `/tasks/${qt.id}/qc`, { token: T.pa });
      ok('no QC before the client approves (404)', x.status === 404, x.status);
      await qa(T.pm, 'manager_approve');
      x = await qa(T.pmt, 'pmt_approve');
      ok('PMT approves -> COMPLETED', x.status === 200 && x.body.to === 'COMPLETED', x.body);
      const pm = await call('GET', '/qc/pending', { token: T.pm });
      const pa = await call('GET', '/qc/pending', { token: T.pa });
      ok('CM (manager) and CU (artist) each get one pending QC form', pm.body.items.some((i) => i.task_id === qt.id && i.role === 'cm') && pa.body.items.some((i) => i.task_id === qt.id && i.role === 'cu'), { pm: pm.body.items.length, pa: pa.body.items.length });
      const [nq] = await q("SELECT COUNT(*) n FROM notifications WHERE event_code = 'QC.ASKED' AND task_id = ?", [qt.id]);
      ok('both notified QC.ASKED', nq.n === 2, nq);
      x = await call('GET', `/tasks/${qt.id}/qc`, { token: T.pmt });
      const pp = await call('GET', '/qc/pending', { token: T.pmt });
      ok('PMT never sees the QC (404, nothing pending)', x.status === 404 && pp.body.items.length === 0, x.status);
      x = await call('GET', `/tasks/${qt.id}/qc`, { token: T.pa });
      ok('artist gets the 4 CU star questions', x.status === 200 && x.body.mine.role === 'cu' && x.body.questions.cu.length === 4 && x.body.questions.cu.every((qq) => qq.type === 'stars'), x.body.mine);
      x = await call('POST', `/tasks/${qt.id}/qc`, { token: T.pa, body: { answers: { brief_complete: 5, inputs_on_time: 6 } } });
      ok('missing / out-of-range answers -> 400', x.status === 400 && x.body.error.details.length === 3, x.body);
      x = await call('POST', `/tasks/${qt.id}/qc`, { token: T.pa, body: { answers: { brief_complete: 4, inputs_on_time: 3, feedback_clear: 5, review_on_time: 2 }, comment: 'Late replies on Friday' } });
      ok('artist answers', x.status === 200 && x.body.status === 'ANSWERED' && x.body.role === 'cu', x.body);
      x = await call('POST', `/tasks/${qt.id}/qc`, { token: T.pa, body: { answers: { brief_complete: 1, inputs_on_time: 1, feedback_clear: 1, review_on_time: 1 } } });
      ok('answering twice -> 422', x.status === 422 && x.body.error.code === 'QC_ANSWERED', x.body);
      x = await call('POST', `/tasks/${qt.id}/qc`, { token: T.pm, body: { answers: { date_genuine: 'maybe', one_decision_maker: 'yes', ease: 4 } } });
      ok('CM with an unknown choice -> 400', x.status === 400, x.body);
      x = await call('POST', `/tasks/${qt.id}/qc`, { token: T.pm, body: { answers: { date_genuine: 'partly', one_decision_maker: 'no', ease: 3 } } });
      ok('manager answers the CM questions', x.status === 200 && x.body.role === 'cm', x.body);
      const mv = await call('GET', `/tasks/${qt.id}/qc`, { token: T.pm });
      const av = await call('GET', `/tasks/${qt.id}/qc`, { token: T.pa });
      const cuRow = (mv.body.items || []).find((i) => i.role === 'cu') || {};
      ok('manager sees both answers; the artist only their own', mv.body.items.length === 2 && cuRow.answers.review_on_time === 2 && cuRow.comment === 'Late replies on Friday' && av.body.items.length === 1 && av.body.items[0].role === 'cu', { m: mv.body.items.length, a: av.body.items.length });
      const after = await call('GET', '/qc/pending', { token: T.pa });
      ok('answered forms leave My work', !after.body.items.some((i) => i.task_id === qt.id), after.body.items.length);
      const [lg] = await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'QC.ANSWERED' AND task_id = ?", [qt.id]);
      ok('each answer logged (QC.ANSWERED x2)', lg.n === 2, lg);
      await call('DELETE', `/tasks/${qt.id}`, { token: T.pm, body: { reason: 'Test data' } });
      await call('DELETE', `/work-requests/${qw.id}`, { token: T.admin, body: { reason: 'Test data' } });
    }

    console.log('\n-- TAT report (time per step)');
    {
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'TAT test' } });
      const tw = x.body;
      await call('POST', `/work-requests/${tw.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      x = await call('POST', `/work-requests/${tw.id}/tasks`, { token: T.pm, body: { title: 'TAT banner', taskTypeId: tt.id, complexity: 'ultra', assigneeUserId: PA, deadline: FAR } });
      const tk2 = x.body; let tv = 1;
      const ta = async (tok, code, b = {}) => { const res = await call('POST', `/tasks/${tk2.id}/transitions/${code}`, { token: tok, body: { rowVersion: tv, ...b } }); if (res.status === 200) tv = res.body.rowVersion; return res; };
      await ta(T.pa, 'artist_accept'); await ta(T.pa, 'start'); await ta(T.pa, 'submit', { comment: 'v1', link: 'https://example.com/v1' });
      await ta(T.pm, 'manager_reject', { reason: 'Fix the logo' }); await ta(T.pa, 'submit', { comment: 'v2', link: 'https://example.com/v2' });
      await ta(T.pm, 'manager_approve');
      x = await ta(T.pmt, 'pmt_approve');
      ok('setup: task with 1 rework round, approved', x.status === 200 && x.body.to === 'COMPLETED', x.body);
      x = await call('GET', '/reports/tat?complexity=ultra', { token: T.pm });
      const row = (x.body.tasks || []).find((r) => r.task_id === tk2.id) || {};
      ok('TAT: the task with its steps (2 manager reviews, 1 rework, 1 PMT review, total time)', x.status === 200 && row.manager_reviews === 2 && row.rework_rounds === 1
        && row.pmt_reviews === 1 && row.changes === 0 && row.total_h !== null && row.assign_to_accept_h !== null && row.complexity === 'ultra' && row.artist_id === Number(PA), row);
      ok('TAT: per artist / manager / PMT averages + by complexity', x.body.byArtist.some((g) => g.id === Number(PA)) && x.body.byManager.length >= 1 && x.body.byPmt.some((g) => g.id === Number(U.pmt))
        && x.body.summary.by_complexity.find((c) => c.complexity === 'ultra').tasks >= 1, x.body.summary);
      x = await call('GET', '/reports/tat?complexity=low', { token: T.pm });
      ok('TAT: complexity filter', x.status === 200 && !(x.body.tasks || []).some((r) => r.task_id === tk2.id), x.body.totalTasks);
      x = await call('GET', '/reports/tat', { token: T.pmt });
      ok('TAT: PMT cannot open it (names artists) -> 403', x.status === 403, x.status);
      x = await call('GET', '/reports/tat?from=2026-01-01&to=2027-06-01', { token: T.pm });
      ok('TAT: window over 366 days -> 400', x.status === 400, x.status);
      const raw = await fetch(`${base}/reports/tat?format=csv&complexity=ultra`, { headers: { Authorization: `Bearer ${T.pm}` } });
      const csv = await raw.text();
      ok('TAT: CSV export for Excel (header + the task row)', raw.status === 200 && /task_no,title,project/.test(csv) && csv.includes('TAT banner'), csv.slice(0, 80));
      const [ex] = await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code = 'DATA.REPORT_EXPORTED' AND resource_type = 'tat_report'");
      ok('TAT: export logged', ex.n >= 1, ex);
      await call('DELETE', `/tasks/${tk2.id}`, { token: T.pm, body: { reason: 'Test data' } });
      await call('DELETE', `/work-requests/${tw.id}`, { token: T.admin, body: { reason: 'Test data' } });
    }

    console.log('\n-- raw file on request (item 49)');
    {
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Raw file test' } });
      const rw = x.body;
      await call('POST', `/work-requests/${rw.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      x = await call('POST', `/work-requests/${rw.id}/tasks`, { token: T.pm, body: { title: 'Poster', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } });
      const rt = x.body; let rv = 1;
      x = await call('POST', `/work-requests/${rw.id}/tasks`, { token: T.pm, body: { title: 'Leaflet', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } });
      const r2 = x.body; let v2 = 1;
      const ra = async (tok, code, b = {}) => { const res = await call('POST', `/tasks/${rt.id}/transitions/${code}`, { token: tok, body: { rowVersion: rv, ...b } }); if (res.status === 200) rv = res.body.rowVersion; return res; };
      await ra(T.pa, 'artist_accept'); await ra(T.pa, 'start'); await ra(T.pa, 'submit', { comment: 'Final', link: 'https://example.com/poster' });
      x = await call('POST', `/tasks/${rt.id}/raw-file/answer`, { token: T.pmt, body: { want: true } });
      ok('raw file: PMT cannot ask before the team offers it (422)', x.status === 422 && x.body.error.code === 'RAW_FILE_NOT_OFFERED', x.body);
      x = await ra(T.pm, 'manager_approve', { rawAvailable: true });
      ok('manager approves with "Raw file available" -> PMT_REVIEW + raw file OFFERED (task moves as normal)', x.status === 200 && x.body.to === 'PMT_REVIEW' && x.body.rawFile === 'OFFERED', x.body);
      let pv = await call('GET', `/tasks/${rt.id}`, { token: T.pmt });
      ok('PMT sees the question; no artist name, no upload flag', pv.body.raw_file && pv.body.raw_file.status === 'OFFERED' && pv.body.raw_file.offered_by_name === 'Creative team' && pv.body.raw_file.can_upload === undefined, pv.body.raw_file);
      const [n1] = await q("SELECT COUNT(*) n FROM notifications WHERE event_code = 'RAW_FILE.OFFERED' AND task_id = ? AND recipient_user_id = ?", [rt.id, U.pmt]);
      ok('PMT notified RAW_FILE.OFFERED', n1.n === 1, n1);
      x = await upload(`/tasks/${rt.id}/attachments`, T.pa, 'poster-layers.png', PNG, { purpose: 'raw_file' });
      ok('raw file upload refused before the PMT asks (422)', x.status === 422, x.body);
      x = await call('POST', `/tasks/${rt.id}/raw-file/answer`, { token: T.pmt2, body: { want: true } });
      ok('a colleague PMT cannot answer (403)', x.status === 403, x.body);
      x = await call('POST', `/tasks/${rt.id}/raw-file/answer`, { token: T.pm, body: { want: true } });
      ok('the manager cannot answer for the requester (403)', x.status === 403, x.body);
      x = await call('POST', `/tasks/${rt.id}/raw-file/answer`, { token: T.pmt, body: { want: false } });
      ok('PMT says no -> DECLINED', x.status === 200 && x.body.status === 'DECLINED', x.body);
      x = await ra(T.pmt, 'pmt_approve');
      ok('PMT approves the work: task COMPLETED (raw file is a side request)', x.status === 200 && x.body.to === 'COMPLETED', x.body);
      x = await call('POST', `/tasks/${rt.id}/raw-file/answer`, { token: T.pmt, body: { want: true } });
      ok('PMT changes mind after completion -> REQUESTED, task stays COMPLETED', x.status === 200 && x.body.status === 'REQUESTED', x.body);
      const [n2] = await q("SELECT GROUP_CONCAT(recipient_user_id ORDER BY recipient_user_id) ids FROM notifications WHERE event_code = 'RAW_FILE.REQUESTED' AND task_id = ?", [rt.id]);
      const [pmU] = await q("SELECT id FROM users WHERE email = 'pinmgr@alembic.co.in'");
      ok('artist who did it + manager notified RAW_FILE.REQUESTED', String(n2.ids).split(',').map(Number).includes(Number(PA)) && String(n2.ids).split(',').map(Number).includes(Number(pmU.id)), n2);
      const up = await upload(`/tasks/${rt.id}/attachments`, T.pa, 'poster-layers.png', PNG, { purpose: 'raw_file' });
      ok('artist uploads the raw file now', up.status === 201 && up.body.purpose === 'raw_file' && up.body.sharedWithPmt === false, up.body);
      let pf = await call('GET', `/tasks/${rt.id}/attachments`, { token: T.pmt });
      ok('PMT cannot see the raw file before it is sent', !pf.body.items.some((f) => f.purpose === 'raw_file'), pf.body.items.map((f) => f.original_name));
      x = await call('POST', `/tasks/${rt.id}/raw-file/share`, { token: T.art, body: { link: 'https://example.com/not-mine' } });
      ok('an artist who did not work on it cannot send (403/404)', [403, 404].includes(x.status), x.status);
      x = await call('POST', `/tasks/${rt.id}/raw-file/share`, { token: T.pa, body: {} });
      ok('send with nothing -> 400', x.status === 400, x.body);
      x = await call('POST', `/tasks/${rt.id}/raw-file/share`, { token: T.pa, body: { fileIds: [up.body.id], link: 'https://example.com/raw', note: 'Layers named' } });
      ok('artist sends file + link -> SHARED', x.status === 200 && x.body.status === 'SHARED' && x.body.shared.files.join() === 'poster-layers.png' && x.body.shared.link === true, x.body);
      pf = await call('GET', `/tasks/${rt.id}/attachments`, { token: T.pmt });
      pv = await call('GET', `/tasks/${rt.id}`, { token: T.pmt });
      ok('PMT now sees the raw file, link and note; sender shown as Creative team; task still COMPLETED',
        pf.body.items.some((f) => f.purpose === 'raw_file' && f.original_name === 'poster-layers.png') && pv.body.raw_file.status === 'SHARED' && pv.body.raw_file.link === 'https://example.com/raw'
        && pv.body.raw_file.note === 'Layers named' && pv.body.raw_file.shared_by_name === 'Creative team' && pv.body.status === 'COMPLETED', pv.body.raw_file);
      const dl = await call('GET', `/attachments/${up.body.publicId}/download`, { token: T.pmt });
      ok('PMT can download the raw file', dl.status === 200, dl.status);
      x = await call('POST', `/tasks/${rt.id}/raw-file/share`, { token: T.pm, body: { link: 'https://example.com/raw2' } });
      ok('sending twice -> 422', x.status === 422 && x.body.error.code === 'RAW_FILE_NOT_REQUESTED', x.body);
      const [lg] = await q("SELECT GROUP_CONCAT(event_code ORDER BY id) c FROM audit_logs WHERE task_id = ? AND event_code LIKE 'RAW_FILE.%'", [rt.id]);
      ok('every step logged: OFFERED, DECLINED, REQUESTED, SHARED', lg.c === 'RAW_FILE.OFFERED,RAW_FILE.DECLINED,RAW_FILE.REQUESTED,RAW_FILE.SHARED', lg);
      const [n3] = await q("SELECT COUNT(*) n FROM notifications WHERE event_code = 'RAW_FILE.SHARED' AND task_id = ? AND recipient_user_id = ?", [rt.id, U.pmt]);
      ok('PMT notified RAW_FILE.SHARED', n3.n === 1, n3);
      // manager can send too (task 2, approved through "Approve & send")
      const rb = async (tok, code, b = {}) => { const res = await call('POST', `/tasks/${r2.id}/transitions/${code}`, { token: tok, body: { rowVersion: v2, ...b } }); if (res.status === 200) v2 = res.body.rowVersion; return res; };
      await rb(T.pa, 'artist_accept'); await rb(T.pa, 'start'); await rb(T.pa, 'submit', { comment: 'Done', link: 'https://example.com/leaflet' });
      x = await call('POST', `/work-requests/${rw.id}/forward`, { token: T.pm, body: { items: [{ taskId: r2.id, rowVersion: v2, rawAvailable: true }] } });
      ok('"Approve & send" carries the raw file tick', x.status === 200 && x.body.done.length === 1, x.body);
      await call('POST', `/tasks/${r2.id}/raw-file/answer`, { token: T.pmt, body: { want: true } });
      x = await call('POST', `/tasks/${r2.id}/raw-file/share`, { token: T.pm, body: { link: 'https://example.com/leaflet-raw' } });
      ok('the manager can send the raw file (link only)', x.status === 200 && x.body.status === 'SHARED', x.body);
      for (const id of [rt.id, r2.id]) await call('DELETE', `/tasks/${id}`, { token: T.pm, body: { reason: 'Test data' } });
      await call('DELETE', `/work-requests/${rw.id}`, { token: T.admin, body: { reason: 'Test data' } });
    }

    console.log('\n-- leave cover: PMT backup (D-038)');
    const [[thirdDiv]] = await root.query('SELECT id FROM divisions WHERE id NOT IN (?, ?) ORDER BY id LIMIT 1', [handling, reqDiv.id]);
    const PA2 = await mk('pmtaway', 'PMT', 'division', reqDiv.id);
    const PC = await mk('pmtcover', 'PMT', 'division', reqDiv.id); // backup = PMT of the SAME division (user 2026-12-08)
    const PX = await mk('pmtfar', 'PMT', 'division', thirdDiv.id);   // PMT of another division: never a backup
    const PC2 = await mk('pmtcover2', 'PMT', 'division', reqDiv.id); // 2nd backup at the same time (limit 2)
    const PC3 = await mk('pmtcover3', 'PMT', 'division', reqDiv.id); // 3rd one -> COVER_LIMIT
    T.pa2 = (await login('pmtaway')).body.token;
    T.pc = (await login('pmtcover')).body.token;
    r = await call('POST', '/work-requests', { token: T.pa2, body: { ...wrBody, title: 'Away PMT request' } });
    const wav = r.body;
    // same division: PMTs already see each other's requests (Q1 rule), but only the requester (or the backup) may edit / is told
    r = await call('GET', `/work-requests/${wav.id}`, { token: T.pc });
    ok('before the cover: the colleague sees it (same division) but may not edit it', r.status === 200 && r.body.can_edit === false, r.body.can_edit);
    ok('...and the page says view only', r.body.view_only === true, r.body.view_only);
    // item 145: a task that waits for a colleague's approval is not "waiting for me"
    const wap = (await call('POST', '/work-requests', { token: T.pa2, body: { ...wrBody, title: 'Away PMT approval' } })).body;
    await call('POST', `/work-requests/${wap.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
    const tap = (await call('POST', `/work-requests/${wap.id}/tasks`, { token: T.pm, body: { title: 'Colleague poster', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } })).body;
    { let v = 1; for (const [tok, code, b] of [[T.pa, 'artist_accept'], [T.pa, 'start'], [T.pa, 'submit', { link: 'https://example.com/a', comment: 'done' }], [T.pm, 'manager_approve']]) { const s = await call('POST', `/tasks/${tap.id}/transitions/${code}`, { token: tok, body: { rowVersion: v, ...(b || {}) } }); if (s.status === 200) v = s.body.rowVersion; } }
    const turnOf = async (tok) => { const l = await call('GET', '/tasks?turn=mine&limit=100', { token: tok }); const s = await call('GET', '/me/summary', { token: tok }); return { has: l.body.items.some((i) => i.id === tap.id), total: l.body.total, badge: s.body.myTurn.tasks }; };
    const [turnOwn, turnCol] = [await turnOf(T.pa2), await turnOf(T.pc)];
    ok('item 145: the requester has the task to approve on Home', turnOwn.has && turnOwn.total === turnOwn.badge, turnOwn);
    ok('item 145: a colleague of the same division does not have it (list and count)', !turnCol.has && turnCol.total === 0 && turnCol.badge === 0, turnCol);
    r = await call('GET', `/work-requests/${wav.id}`, { token: (await login('pmtfar')).body.token });
    ok('a PMT of another division cannot open it (403)', r.status === 403, r.body);
    // user 2026-12-08: a teammate's project is view only until it is handed over
    r = await call('PUT', `/work-requests/${wav.id}`, { token: T.pc, body: { title: 'Taken over?', rowVersion: 1 } });
    ok('without a handover the colleague cannot edit it (403 / 422)', r.status === 403 || r.status === 422, r.body);
    r = await call('POST', `/work-requests/${wav.id}/transitions/cancel`, { token: T.pc, body: { rowVersion: 1, reason: 'Not mine' } });
    ok('...nor cancel it (403)', r.status === 403, r.body);
    const [[wvx]] = await root.query('SELECT status, title FROM work_requests WHERE id = ?', [wav.id]);
    ok('...and the project is unchanged', wvx.status === 'REQUESTED' && wvx.title === 'Away PMT request', wvx);
    r = await call('POST', `/work-requests/${wav.id}/comments`, { token: T.pc, body: { body: 'Use the festive palette please' } });
    ok('...but the colleague may comment on it', r.status === 201, r.body);
    r = await call('GET', `/work-requests/${wav.id}/comments`, { token: T.pm });
    ok('...and the manager sees that comment', r.status === 200 && JSON.stringify(r.body).includes('festive palette'), r.body);
    r = await upload(`/work-requests/${wav.id}/attachments`, T.pc, 'colleague.pdf', PDF, { purpose: 'request_brief' });
    ok('...but cannot upload a file (403)', r.status === 403, r.body);
    r = await call('GET', '/me/cover-candidates', { token: T.pa2 });
    ok('backup candidates: only PMTs of my own division, never myself', r.status === 200 && r.body.items.some((x) => x.id === PC)
      && !r.body.items.some((x) => x.id === PA2 || x.id === PX) && r.body.items.every((x) => x.same_division === true), r.body.items && r.body.items.slice(0, 3));
    const [[dtv]] = await root.query("SELECT DATE_FORMAT(DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE), '%Y-%m-%d') AS d0, DATE_FORMAT(DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE) + INTERVAL 2 DAY, '%Y-%m-%d') AS d2, DATE_FORMAT(DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE) - INTERVAL 3 DAY, '%Y-%m-%d') AS dm3");
    r = await call('POST', '/me/covers', { token: T.pa2, body: { coverUserId: PA2, startsOn: dtv.d0, endsOn: dtv.d2 } });
    ok('own self as backup -> 400', r.status === 400, r.body);
    r = await call('POST', '/me/covers', { token: T.pa2, body: { coverUserId: PX, startsOn: dtv.d0, endsOn: dtv.d2 } });
    ok('PMT of another division as backup -> 400', r.status === 400, r.body);
    r = await call('POST', '/me/covers', { token: T.pa2, body: { coverUserId: PC, startsOn: dtv.dm3, endsOn: dtv.dm3 } });
    ok('dates in the past -> 400', r.status === 400, r.body);
    r = await call('POST', '/me/covers', { token: T.pa, body: { coverUserId: PC, startsOn: dtv.d0, endsOn: dtv.d2 } });
    ok('an artist cannot choose a leave backup (403)', r.status === 403, r.body);
    r = await call('POST', '/me/covers', { token: T.pa2, body: { coverUserId: PC, startsOn: dtv.d0, endsOn: dtv.d2, note: 'On leave till Wednesday' } });
    const cva = r.body;
    ok('PMT chooses a backup for today..+2 days -> 201, active', r.status === 201 && cva.active === true && cva.cover_name === 'pmtcover', r.body);
    r = await call('POST', '/me/covers', { token: T.pa2, body: { coverUserId: PC, startsOn: dtv.d2, endsOn: dtv.d2 } });
    ok('same backup again on overlapping days -> 409 COVER_OVERLAP', r.status === 409 && r.body.error.code === 'COVER_OVERLAP', r.body);
    r = await call('POST', '/me/covers', { token: T.pa2, body: { coverUserId: PC2, startsOn: dtv.d0, endsOn: dtv.d2 } });
    const cvb = r.body;
    ok('a 2nd backup for the same days is allowed (hand over to 2)', r.status === 201 && cvb.active === true, r.body);
    r = await call('POST', '/me/covers', { token: T.pa2, body: { coverUserId: PC3, startsOn: dtv.d2, endsOn: dtv.d2 } });
    ok('a 3rd backup on those days -> 409 COVER_LIMIT', r.status === 409 && r.body.error.code === 'COVER_LIMIT', r.body);
    r = await call('GET', `/work-requests/${wav.id}`, { token: (await login('pmtcover2')).body.token });
    ok('the 2nd backup may edit it too', r.status === 200 && r.body.can_edit === true, r.body.can_edit);
    r = await call('DELETE', `/me/covers/${cvb.id}`, { token: T.pa2 });
    ok('2nd backup removed', r.status === 200, r.body);
    const [cvn] = await q("SELECT COUNT(*) n FROM notifications WHERE recipient_user_id = ? AND event_code = 'ACCESS.COVER_SET'", [PC]);
    const [cvl] = await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'ACCESS.COVER_SET' AND entity_id = ?", [PC]);
    ok('backup notified + ACCESS.COVER_SET logged', cvn.n === 1 && cvl.n === 1, { cvn, cvl });
    r = await call('GET', '/me/covers', { token: T.pc });
    ok('the backup sees it under "forMe"', r.status === 200 && r.body.forMe.length === 1 && r.body.forMe[0].absent_name === 'pmtaway', r.body);
    r = await call('GET', `/work-requests/${wav.id}`, { token: T.pc });
    ok('during the cover the backup opens the absent PMT\'s request and may edit it', r.status === 200 && r.body.can_edit === true, r.body.can_edit);
    ok('...and it is not view only for the backup', r.body.view_only === false, r.body.view_only);
    ok('item 145: during the cover the backup has the approval on Home', (await turnOf(T.pc)).has);
    r = await call('GET', '/work-requests?limit=100', { token: T.pc });
    ok('...and it is in the backup\'s list', r.status === 200 && r.body.items.some((x) => x.id === wav.id), r.body.total);
    const [[rva]] = await root.query('SELECT row_version FROM work_requests WHERE id = ?', [wav.id]);
    r = await call('POST', `/work-requests/${wav.id}/transitions/defer`, { token: T.pm, body: { rowVersion: rva.row_version, deferReason: 'insufficient_details', reason: 'Sizes?' } });
    const [dfn] = await q("SELECT COUNT(*) n FROM notifications WHERE recipient_user_id = ? AND event_code = 'WORK_REQUEST.DEFERRED' AND work_request_id = ?", [PC, wav.id]);
    ok('manager defers it -> the backup is notified too', r.status === 200 && dfn.n === 1, { status: r.status, dfn });
    r = await call('GET', '/work-requests?turn=mine', { token: T.pc });
    ok('the deferred request is "waiting for me" for the backup', r.body.items.some((x) => x.id === wav.id && x.my_turn), r.body.items && r.body.items.map((x) => x.id));
    r = await call('POST', `/work-requests/${wav.id}/transitions/resubmit`, { token: T.pc, body: { rowVersion: rva.row_version + 1 } });
    const [rsa] = await q("SELECT actor_user_id, actor_scope_type, actor_scope_id, metadata FROM status_history WHERE entity_type = 'work_request' AND entity_id = ? AND transition_code = 'resubmit'", [wav.id]);
    const rsm = rsa && (typeof rsa.metadata === 'string' ? JSON.parse(rsa.metadata) : rsa.metadata) || {};
    ok('the backup sends it again; history: done by the backup ON BEHALF OF the absent PMT', r.status === 200 && rsa && rsa.actor_user_id === PC
      && rsm.on_behalf_of && rsm.on_behalf_of.type === 'pmt_backup' && rsm.on_behalf_of.user_id === PA2 && rsm.on_behalf_of.name === 'pmtaway', { body: r.body, rsa });
    const [rsl] = await q("SELECT metadata FROM audit_logs WHERE work_request_id = ? AND action = 'resubmit' ORDER BY id DESC LIMIT 1", [wav.id]);
    const rslm = rsl && (typeof rsl.metadata === 'string' ? JSON.parse(rsl.metadata) : rsl.metadata) || {};
    ok('audit log has the same on_behalf_of', rslm.on_behalf_of && rslm.on_behalf_of.user_id === PA2, rsl);
    r = await call('GET', `/work-requests/${wav.id}`, { token: T.pa2 });
    ok('request timeline returns on_behalf_of for that step', (r.body.history || []).some((x) => x.transition_code === 'resubmit' && x.on_behalf_of
      && JSON.stringify(x.on_behalf_of).includes('pmtaway')), (r.body.history || []).slice(-1));
    r = await call('DELETE', `/me/covers/${cva.id}`, { token: T.pc });
    ok('the backup cannot remove the cover (403)', r.status === 403, r.body);
    r = await call('DELETE', `/me/covers/${cva.id}`, { token: T.pa2 });
    ok('the absent PMT removes the backup', r.status === 200 && r.body.removed, r.body);
    r = await call('GET', `/work-requests/${wav.id}`, { token: T.pc });
    ok('after removal the backup rights are gone at once (no edit)', r.status === 200 && r.body.can_edit === false, r.body.can_edit);

    console.log('\n-- item 146: Creative Lead acts only for an away manager (Away button / leave in D-Map)');
    const LD = await mk('leadcover', 'CREATIVE_LEAD', 'division', handling);
    T.ld = (await login('leadcover')).body.token;
    const [[PMU]] = await root.query("SELECT id FROM users WHERE email = 'pinmgr@alembic.co.in'");
    const meLd = async () => (await call('GET', '/auth/me', { token: T.ld })).body.permissions;
    r = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'While managers are away' } });
    const wlv = r.body;
    r = await call('POST', `/work-requests/${wlv.id}/transitions/reject`, { token: T.ld, body: { rowVersion: 1, reason: 'Not for us' } });
    const r2 = await call('POST', `/work-requests/${wlv.id}/transitions/accept`, { token: T.ld, body: { rowVersion: 1 } });
    let pl = await meLd();
    ok('item 146: managers at work: the lead may not reject or accept (403), the app shows no such button', r.status === 403 && r2.status === 403
      && !pl.includes('work_request.accept') && !pl.includes('task.create') && pl.includes('work_request.view') && pl.includes('comment.create'), { r: r.status, r2: r2.status });
    r = await call('GET', '/work-requests?turn=mine', { token: T.ld });
    ok('item 146: ...and nothing waits for the lead', r.status === 200 && !r.body.items.some((x) => x.id === wlv.id), r.body.total);
    r = await call('GET', `/work-requests/${wlv.id}`, { token: T.ld });
    ok('item 146: ...but the lead still sees the project', r.status === 200, r.status);
    // a manager on leave today (D-Map leave): switched on by itself
    const mgrsAway = await q(`SELECT DISTINCT g.user_id FROM user_role_scopes g JOIN roles ro ON ro.id = g.role_id AND ro.code = 'MANAGER'
                           WHERE g.scope_type = 'division' AND g.scope_id = ? AND g.revoked_at IS NULL`, [handling]);
    await root.query(`INSERT INTO leaves (tenant_id, user_id, from_date, to_date, day_type) VALUES (1, ?, DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE), DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE), 'WFH')`, [PMU.id]);
    await root.query(`INSERT INTO leaves (tenant_id, user_id, from_date, to_date, day_type) VALUES (1, ?, DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE), DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE), 'Full day')`, [PMU.id]);
    r = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Arrives while a manager is on leave' } });
    const wlv2 = r.body;
    const [ldn] = await q("SELECT COUNT(*) n FROM notifications WHERE recipient_user_id = ? AND event_code = 'WORK_REQUEST.CREATED' AND work_request_id = ?", [LD, wlv2.id]);
    ok('item 146: a manager on leave today: the lead gets the "new request" notification', ldn.n === 1, ldn);
    r = await call('GET', '/work-requests?turn=mine', { token: T.ld });
    ok('...and the waiting requests are "waiting for me" for the lead', r.status === 200 && r.body.items.some((x) => x.id === wlv2.id && x.my_turn), r.body.total);
    let sm = (await call('GET', '/me/summary', { token: T.ld })).body;
    ok('item 146: the lead\'s banner says for whom (on leave)', sm.covering.length === 1 && sm.covering[0].absent.some((a) => a.name === 'pinmgr' && a.why === 'leave') && sm.coverKey === String(handling), sm.covering);
    pl = await meLd();
    ok('item 146: covering: the app shows accept / tasks / review, still no reject / cancel / delete', pl.includes('work_request.accept') && pl.includes('task.create') && pl.includes('review.manager_decide')
      && pl.includes('task.assign') && !pl.includes('work_request.reject') && !pl.includes('work_request.delete') && !pl.includes('task.cancel'), pl.filter((x) => /work_request|task\./.test(x)));
    r = await call('POST', `/work-requests/${wlv2.id}/transitions/reject`, { token: T.ld, body: { rowVersion: 1, reason: 'Not for us' } });
    ok('item 146: covering: reject is still refused (403)', r.status === 403, r.body);
    r = await call('POST', `/work-requests/${wlv2.id}/transitions/accept`, { token: T.ld, body: { rowVersion: 1 } });
    const [ob] = await q("SELECT actor_role_code, JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.on_behalf_of.name')) AS n, JSON_EXTRACT(metadata, '$.on_behalf_of.user_ids') AS ids FROM status_history WHERE entity_type = 'work_request' AND entity_id = ? AND transition_code = 'accept'", [wlv2.id]);
    const [oba] = await q("SELECT JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.on_behalf_of.type')) AS t FROM audit_logs WHERE event_code = 'WORK_REQUEST.ACCEPTED' AND entity_id = ? ORDER BY id DESC LIMIT 1", [wlv2.id]);
    ok('item 146: covering: the lead accepts; history + log say "for pinmgr"', r.status === 200 && ob && ob.n === 'pinmgr' && String(ob.ids).includes(String(PMU.id)) && oba && oba.t === 'manager_leave', { s: r.status, ob, oba });
    r = await call('GET', '/team', { token: T.ld });
    const ldg = r.body.groups && r.body.groups.find((g) => g.division.id === handling);
    ok('team view of the lead marks the manager on leave', r.status === 200 && ldg && ldg.members.some((m) => m.id === PMU.id && m.on_leave), ldg && ldg.totals);
    await root.query('UPDATE leaves SET deleted_at = UTC_TIMESTAMP(3) WHERE user_id IN (?) AND deleted_at IS NULL', [mgrsAway.map((m) => m.user_id)]);
    r = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'After the leave' } });
    const wlv3 = r.body;
    r = await call('POST', `/work-requests/${wlv3.id}/transitions/accept`, { token: T.ld, body: { rowVersion: 1 } });
    ok('item 146: manager back from leave: the lead may not accept any more (403)', r.status === 403, r.status);
    // the Away button
    r = await call('POST', '/me/away', { token: T.pmt, body: { leadUserIds: [LD], hours: 2 } });
    ok('item 146: only a manager can set Away (requester 403)', r.status === 403, r.status);
    r = await call('POST', '/me/away', { token: T.pm, body: { leadUserIds: [U.art], hours: 2 } });
    const rx = await call('POST', '/me/away', { token: T.pm, body: { leadUserIds: [LD], untilDate: '2099-01-01' } });
    const ry = await call('POST', '/me/away', { token: T.pm, body: { leadUserIds: [LD] } });
    ok('item 146: Away: not a Creative Lead / more than 7 days / no end -> 400', r.status === 400 && rx.status === 400 && ry.status === 400, { r: r.body, rx: rx.body, ry: ry.body });
    r = await call('GET', '/me/away', { token: T.pm });
    ok('item 146: the manager sees the leads of the vertical to choose from', r.status === 200 && r.body.canSet === true && r.body.leads.some((l) => l.id === LD) && r.body.current.length === 0, r.body);
    r = await call('POST', '/me/away', { token: T.pm, body: { leadUserIds: [LD], hours: 3, note: 'Client meeting' } });
    const [as] = await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'ACCESS.AWAY_SET' AND actor_user_id = ?", [PMU.id]);
    const [asn] = await q("SELECT COUNT(*) AS n FROM notifications WHERE event_code = 'ACCESS.AWAY_SET' AND recipient_user_id = ?", [LD]);
    const [cv] = await q("SELECT cover_type, TIMESTAMPDIFF(MINUTE, starts_at, ends_at) AS m FROM access_covers WHERE absent_user_id = ? AND revoked_at IS NULL ORDER BY id DESC LIMIT 1", [PMU.id]);
    ok('item 146: manager sets Away for 3 hours: saved, logged, the lead is told', r.status === 200 && r.body.current.length === 1 && as.n >= 1 && asn.n >= 1 && cv.cover_type === 'manager_away' && cv.m === 180, { b: r.body.current, as, asn, cv });
    sm = (await call('GET', '/me/summary', { token: T.pm })).body;
    const sl = (await call('GET', '/me/summary', { token: T.ld })).body;
    ok('item 146: banners: the manager "away until", the lead "you act for pinmgr"', sm.away && sm.away.leads.includes('leadcover') && sl.covering.some((c) => c.absent.some((a) => a.why === 'away' && a.until)), { m: sm.away, l: sl.covering });
    r = await call('POST', `/work-requests/${wlv3.id}/transitions/accept`, { token: T.ld, body: { rowVersion: 1 } });
    ok('item 146: away: the lead accepts the request', r.status === 200, r.body);
    r = await call('GET', '/me/away', { token: T.pm });
    ok('item 146: the manager sees what was done for them', r.body.done.some((d) => d.transition_code === 'accept' && d.wr_title === 'After the leave' && d.actor_name === 'leadcover'), r.body.done.slice(0, 3));
    r = await call('GET', `/work-requests/${wlv3.id}/feedback/ask`, { token: T.ld });
    ok('item 146: covering does not give the lead "Ask for feedback" (403)', r.status === 403, r.status);
    r = await call('POST', '/me/away/end', { token: T.pm });
    const [ae] = await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'ACCESS.AWAY_ENDED' AND actor_user_id = ?", [PMU.id]);
    ok('item 146: "I am back": ended and logged; a second time -> 409', r.status === 200 && r.body.current.length === 0 && ae.n >= 1 && (await call('POST', '/me/away/end', { token: T.pm })).status === 409, { b: r.body.current, ae });
    r = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'After Away' } });
    r = await call('POST', `/work-requests/${r.body.id}/transitions/accept`, { token: T.ld, body: { rowVersion: 1 } });
    ok('item 146: after "I am back" the lead may not accept (403)', r.status === 403, r.status);
    r = await call('GET', '/me/covers', { token: T.pm });
    ok('item 146: Away rows are not shown as requester leave backups', r.status === 200 && r.body.mine.length === 0, r.body);

    console.log('\n-- profile + my team (D-039)');
    r = await call('GET', '/team', { token: T.pm });
    const tmg = r.body.groups && r.body.groups.find((g) => g.division.id === handling);
    const pam = tmg && tmg.members.find((m) => m.id === PA);
    ok('manager: team of the division with each member\'s workload (open tasks, review, changes, overdue)', r.status === 200 && tmg && tmg.side === 'creative'
      && pam && pam.open_tasks >= 1 && 'in_review' in pam && 'changes' in pam && 'overdue' in pam && ['available', 'balanced', 'overloaded'].includes(pam.load), pam);
    ok('...with totals (available / balanced / overloaded, open tasks)', tmg.totals.members === tmg.members.length && tmg.totals.openTasks >= 1, tmg.totals);
    ok('admins are not team members', !tmg.members.some((m) => m.id === U.admin));
    {
      // item 77 (workload board): due today / within 7 days per person and for the team
      const [[{ d }]] = await root.query("SELECT DATE_FORMAT(DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE), '%Y-%m-%d') AS d");
      const [[open]] = await root.query(`SELECT t.id FROM tasks t JOIN task_assignments a ON a.task_id = t.id AND a.assignee_user_id = ? AND a.status IN ('PENDING','ACCEPTED')
                                         WHERE t.status NOT IN ('COMPLETED','CANCELLED') AND t.deleted_at IS NULL LIMIT 1`, [PA]);
      const [[old]] = await root.query('SELECT deadline FROM tasks WHERE id = ?', [open.id]);
      await root.query('UPDATE tasks SET deadline = ? WHERE id = ?', [d, open.id]);
      const r2 = await call('GET', '/team', { token: T.pm });
      const g2 = r2.body.groups.find((g) => g.division.id === handling); const p2 = g2.members.find((m) => m.id === PA);
      await root.query('UPDATE tasks SET deadline = ? WHERE id = ?', [old.deadline, open.id]);
      ok('item 77: workload board: due today + due in 7 days per person, team totals', p2.due_today >= 1 && typeof p2.due_week === 'number'
        && g2.totals.dueToday >= 1 && typeof g2.totals.dueWeek === 'number' && typeof g2.totals.overdue === 'number', { p: [p2.due_today, p2.due_week], t: g2.totals });
    }
    {
      // admin sees every team and every project (user 2026-12-08)
      const at = await call('GET', '/team', { token: T.admin });
      ok('admin: My Team shows the teams of every division (creative + PMT side)', at.status === 200
        && at.body.groups.some((g) => g.division.id === handling && g.side === 'creative') && at.body.groups.some((g) => g.division.id === reqDiv.id && g.side === 'requester')
        && at.body.groups.every((g) => g.members.length > 0 || false), at.body.groups.map((g) => `${g.division.name}/${g.side}`));
      const ap = await call('GET', '/team/projects?status=all&limit=200', { token: T.admin });
      const [[wn]] = await root.query('SELECT COUNT(*) n FROM work_requests WHERE deleted_at IS NULL');
      ok('admin: team projects = every project', ap.status === 200 && ap.body.total === Number(wn.n), { total: ap.body.total, wn });
    }
    {
      // tasks (round 1) and changes (round 2+) counted apart, per member and per team (user 2026-12-08)
      const [[cnt]] = await root.query(`SELECT SUM(t.current_revision_no <= 1) AS tk, SUM(t.current_revision_no > 1) AS ch FROM task_assignments ta JOIN tasks t ON t.id = ta.task_id AND t.deleted_at IS NULL
         WHERE ta.assignee_user_id = ? AND ta.status IN ('PENDING','ACCEPTED') AND t.status NOT IN ('COMPLETED','CANCELLED')`, [PA]);
      ok('member: tasks_running and changes_running apart, adding up to open tasks', pam.tasks_running === Number(cnt.tk || 0) && pam.changes_running === Number(cnt.ch || 0)
        && pam.tasks_running + pam.changes_running === pam.open_tasks, { pam, cnt });
      ok('team totals: tasksRunning + changesRunning', tmg.totals.tasksRunning + tmg.totals.changesRunning === tmg.totals.openTasks, tmg.totals);
    }
    {
      // team projects (user 2026-12-08): manager -> projects the division works on; PMT -> projects raised from the division
      const mp = await call('GET', '/team/projects?status=all&limit=200', { token: T.pm });
      const [[mx]] = await root.query('SELECT COUNT(*) n FROM work_requests WHERE handling_division_id = ? AND deleted_at IS NULL', [handling]);
      ok('manager: team projects = projects of the handling division, with task / change / done counts', mp.status === 200 && mp.body.total === Number(mx.n)
        && mp.body.items.every((x) => 'tasks_running' in x && 'changes_running' in x && 'tasks_done' in x), { total: mp.body.total, mx });
      const op = await call('GET', '/team/projects', { token: T.pm });
      ok('default = open projects only', op.status === 200 && op.body.items.every((x) => !['COMPLETED', 'REJECTED', 'CANCELLED'].includes(x.status)), op.body.items.map((x) => x.status));
      const pp = await call('GET', '/team/projects?status=all&limit=200', { token: T.pa2 });
      const [[px]] = await root.query('SELECT COUNT(*) n FROM work_requests WHERE requester_division_id = ? AND deleted_at IS NULL', [reqDiv.id]);
      ok('PMT: projects raised from the division', pp.status === 200 && pp.body.total === Number(px.n), { total: pp.body.total, px });
      ok('PMT: no artist names in team projects', !JSON.stringify(pp.body).includes('assignee'));
    }
    {
      // item 135: can_open in Team projects / the member page says exactly what the project / task page answers
      const bad = []; const seen = { yes: 0, no: 0 };
      for (const who of ['pa', 'pm', 'pa2', 'admin']) {
        const tp = await call('GET', '/team/projects?status=all&limit=200', { token: T[who] });
        for (const x of [...tp.body.items.filter((y) => y.can_open).slice(0, 10), ...tp.body.items.filter((y) => !y.can_open).slice(0, 10)]) {
          const o = await call('GET', `/work-requests/${x.public_id}`, { token: T[who] });
          if (who === 'pa') seen[x.can_open ? 'yes' : 'no'] += 1;
          if ((o.status === 200) !== x.can_open) bad.push([who, x.id, x.can_open, o.status]);
        }
      }
      // item 207: an artist now opens every team project listed (read only), so none is locked for them
      ok('item 135 + 207: team projects: can_open = the project page opens (artist, manager, PMT, admin); the artist opens all', bad.length === 0 && seen.yes > 0 && seen.no === 0, { bad, seen });
      const bad2 = []; let rowsSeen = 0;
      const tm = await call('GET', '/team', { token: T.pa });
      for (const m of tm.body.groups.flatMap((g) => g.members).slice(0, 15)) {
        const mb = await call('GET', `/team/members/${m.id}`, { token: T.pa });
        for (const x of (mb.body.tasks || []).slice(0, 5)) {
          rowsSeen += 1;
          const o = await call('GET', `/tasks/${x.id}`, { token: T.pa });
          if ((o.status === 200) !== x.can_open) bad2.push([m.id, x.id, x.can_open, o.status]);
        }
      }
      ok('item 135: member page: can_open = the task page opens for an artist', bad2.length === 0 && rowsSeen > 0, { bad2, rowsSeen });
    }
    r = await call('GET', '/team?q=pinart', { token: T.pm });
    ok('search by name', r.body.groups.every((g) => g.members.every((m) => m.name.includes('pinart'))), r.body.groups.map((g) => g.members.length));
    r = await call('GET', '/team', { token: T.pa2 });
    const pmg = r.body.groups && r.body.groups[0];
    ok('PMT: their division\'s PMTs with open projects', r.status === 200 && pmg.side === 'requester' && pmg.members.some((m) => m.id === PA2 && m.me && m.open_projects >= 1)
      && pmg.members.every((m) => m.roles.includes('PMT')), pmg && pmg.members.map((m) => [m.name, m.open_projects]));
    r = await call('GET', '/team', { token: T.pa });
    ok('artist: sees their creative team', r.status === 200 && r.body.groups.some((g) => g.side === 'creative' && g.members.some((m) => m.id === LD)), r.body.groups && r.body.groups.length);
    r = await call('GET', `/team/members/${PA}`, { token: T.pm });
    ok('manager opens a member: their open tasks + workload', r.status === 200 && r.body.tasks.length >= 1 && r.body.open_tasks >= 1 && r.body.roles.length, r.body);
    r = await call('GET', `/team/members/${PA}`, { token: T.other });
    ok('a manager of another division cannot open that member (403)', r.status === 403, r.body);
    r = await call('GET', `/team/members/${PA}`, { token: T.admin });
    ok('admin may open anyone', r.status === 200, r.body);
    r = await call('GET', `/team/members/${PA2}`, { token: T.pmt });
    ok('PMT opens a PMT colleague: their open projects', r.status === 200 && r.body.projects.some((x) => x.id === wav.id), r.body.projects);
    r = await call('GET', '/me/profile', { token: T.pa });
    ok('profile: roles with division names, divisions, my managers, my workload', r.status === 200 && r.body.roles.some((x) => x.division)
      && r.body.divisions.length && r.body.managers.some((m) => m.name === 'pinmgr') && r.body.workload.open_tasks >= 1, r.body);

    console.log('\n-- frontend served by the API process');
    const web = base.replace('/api', '');
    let fr = await fetch(`${web}/digilabs/dmap/tasks/5`);
    let html = await fr.text();
    ok('deep link /digilabs/dmap/tasks/5 -> index.html with <base href="/digilabs/dmap/">, not cached', fr.status === 200 && html.includes('<base href="/digilabs/dmap/">')
      && /no-store/.test(fr.headers.get('cache-control') || ''), fr.status);
    fr = await fetch(`${web}/digilabs/dmap/assets/js/main.js`);
    ok('static JS served with a JavaScript type', fr.status === 200 && /javascript/.test(fr.headers.get('content-type') || ''), fr.headers.get('content-type'));
    fr = await fetch(`${web}/digilabs/dmap/assets/js/nope.js`);
    ok('missing static file -> 404 (no HTML fallback for files)', fr.status === 404, fr.status);
    fr = await fetch(`${web}/digilabs/dmap/api/nope`, { headers: { Authorization: `Bearer ${T.pmt}` } });
    ok('unknown API path still answers JSON 404', fr.status === 404 && /json/.test(fr.headers.get('content-type') || ''), fr.status);
    await new Promise((res) => setTimeout(res, 300));
    const [fl] = await q("SELECT COUNT(*) n FROM api_request_logs WHERE http_path LIKE '%/assets/%' OR http_path = '/digilabs/dmap/tasks/5'");
    ok('page / file requests are not written to api_request_logs', fl.n === 0, fl);

    }

    console.log('\n-- dashboard (item 36: legacy admin panel copy)');
    {
      const D = '/datatable/admin/';
      // the first manager (mgr) handed the division over earlier (handover test), so use a manager who still holds the role
      await mk('dashmgr', 'MANAGER', 'division', handling);
      T.dm = (await login('dashmgr')).body.token;
      // item 124: the page opens at <app>/admin/<page> (no "api" in the address); the old address redirects there
      const host = base.replace(/\/api$/, '');
      let d = await fetch(base + D + 'overview?x=1', { redirect: 'manual' });
      ok('124: old dashboard page address -> 301 to <app>/admin/<page> (query kept)', d.status === 301 && /\/digilabs\/dmap\/admin\/overview\?x=1$/.test(d.headers.get('location') || ''), [d.status, d.headers.get('location')]);
      const js = await fetch(`${host}/digilabs/dmap/admin/admin-app.js`);
      const nf = await fetch(`${host}/digilabs/dmap/admin/no-such-page`);
      ok('124: page script served next to the pages; unknown page is not a dashboard page', js.status === 200 && /javascript/.test(js.headers.get('content-type') || '')
        && !/sha256-/.test(nf.headers.get('content-security-policy') || ''), [js.status, nf.status]);
      d = await fetch(`${host}/digilabs/dmap/admin/overview`);
      const csp = d.headers.get('content-security-policy') || '';
      ok('dashboard page served without a token, CSP with script hashes, no script from the internet (item 105, U20)', d.status === 200 && /sha256-/.test(csp)
        && !/script-src[^;]*https?:/.test(csp) && !/script-src[^;]*'unsafe-inline'/.test(csp), csp.slice(0, 200));
      d = await call('GET', D + 'overview/data', { token: T.pmt });
      ok('PMT: dashboard data 403 (coming soon)', d.status === 403, d.body);
      d = await call('GET', D + 'overview/data', { token: T.admin });
      ok('admin: overview data', d.status === 200 && d.body.success, d.body && d.body.error);
      {
        // item 115: the status table on top = the same counts as the Status column (projects without drafts, tasks, changes)
        const m = d.body.data.status_matrix; const sum = (k) => m.rows.reduce((x, r) => x + r[k], 0);
        const [[cnt]] = await root.query("SELECT (SELECT COUNT(*) FROM work_requests WHERE tenant_id = 1 AND deleted_at IS NULL AND status <> 'DRAFT') AS p, (SELECT COUNT(*) FROM tasks WHERE tenant_id = 1 AND deleted_at IS NULL) AS t, (SELECT COUNT(*) FROM task_revisions r JOIN tasks t ON t.id = r.task_id AND t.deleted_at IS NULL WHERE r.tenant_id = 1 AND r.revision_no > 1) AS c");
        ok('115: Overview status table: 9 rows, columns add up to all projects / tasks / changes', m && m.rows.length === 9 && m.rows.map((r) => r.label).includes('On hold')
          && sum('projects') === Number(cnt.p) && sum('tasks') === Number(cnt.t) && sum('changes') === Number(cnt.c) && m.totals.tasks === Number(cnt.t), { m, cnt });
      }
      const glance = d.body.data.status_matrix;
      d = await call('GET', D + 'taskdetails/data?page=1&limit=-1', { token: T.admin });
      const at = d.body && d.body.data;
      {
        // item 128: the task column of the status table = the task itself (V1), the same as the Tasks grid's Status column
        const pc = {}; (at || []).forEach((r) => { pc[r.current_status] = (pc[r.current_status] || 0) + 1; });
        const bad = glance.rows.filter((r) => r.tasks !== (pc[r.label] || 0)).map((r) => [r.label, r.tasks, pc[r.label] || 0]);
        const [[withCh]] = await root.query('SELECT COUNT(*) AS n FROM tasks WHERE tenant_id = 1 AND deleted_at IS NULL AND current_revision_no > 1');
        ok('128: status table task column = Tasks grid Status (V1, a change counts only under Changes)', Number(withCh.n) > 0 && bad.length === 0, { bad, withCh });
      }
      {
        // item 131: "Task manager" = a Manager of the creative user's vertical (the top one), with that vertical.
        // Test data: the creative users here have no vertical, so one of them joins Graphic for this check (taken out after).
        const mg = await q(`SELECT u.id, u.name, d.id AS did, d.name AS division FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code = 'MANAGER'
          JOIN users u ON u.id = g.user_id JOIN divisions d ON d.id = g.scope_id WHERE g.scope_type = 'division' AND g.revoked_at IS NULL`);
        const row = (at || []).find((r) => r.assigned_creative_user !== 'N/A' && r.cu_vertical === 'N/A' && !mg.some((x) => x.name === r.assigned_creative_user));
        const gdiv = mg.find((x) => x.division === 'Graphic');
        let got = null;
        if (row && gdiv) {
          const [cuU] = await q('SELECT id FROM users WHERE name = ? LIMIT 1', [row.assigned_creative_user]);
          const [ins] = await root.query('INSERT INTO division_members (tenant_id, user_id, division_id, is_primary) VALUES (1, ?, ?, 0)', [cuU.id, gdiv.did]);
          const d131 = await call('GET', D + 'taskdetails/data?page=1&limit=-1', { token: T.admin });
          got = d131.body.data.find((r) => Number(r.task_id) === Number(row.task_id));
          await root.query('DELETE FROM division_members WHERE id = ?', [ins.insertId]);
        }
        const graphicMgrs = mg.filter((x) => x.division === 'Graphic').map((x) => x.name);
        ok('131: Dashboard Tasks: task manager = a manager of the creative user\'s vertical (Graphic), with that vertical', got && got.cu_vertical === 'Graphic'
          && graphicMgrs.includes(got.task_manager) && got.task_manager_vertical === 'Graphic', got && [got.assigned_creative_user, got.cu_vertical, got.task_manager, got.task_manager_vertical, graphicMgrs]);
      }
      ok('admin: task grid rows with cost columns', d.status === 200 && at.length > 0 && 'task_cost' in at[0] && 'total_cost' in at[0], d.body && (d.body.error || Object.keys(at[0] || {})));
      // a manager sees the tasks of their division's team (division_members). mgr2 took over the first manager's
      // work in the handover test (a task for art), so make mgr2 + art members of that division for this check.
      const [[m2u]] = await root.query("SELECT id FROM users WHERE email LIKE 'mgr2@%' LIMIT 1");
      for (const uid of [m2u.id, U.art]) {
        await root.query('INSERT IGNORE INTO division_members (tenant_id, user_id, division_id, is_primary) SELECT 1, ?, ?, 0 FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM division_members WHERE user_id = ? AND division_id = ? AND valid_to IS NULL)', [uid, handling, uid, handling]);
      }
      const managerToken = (await login('mgr2')).body.token;
      d = await call('GET', D + 'taskdetails/data?page=1&limit=-1', { token: managerToken });
      ok('manager: task grid without cost columns', d.status === 200 && d.body.data.length > 0 && d.body.data.every((x) => !('task_cost' in x) && !('total_cost' in x)), d.body && d.body.data && Object.keys(d.body.data[0] || {}));
      // Compare every status and row ID against the unfiltered Excel data.
      {
        const [division] = await q('SELECT name FROM divisions WHERE id = ?', [handling]);
        // Give a task with changes a responsible manager but no eligible artist, like cancelled task 4097.
        const [sample] = await q(`SELECT t.id, t.responsible_manager_id, w.id AS wid, w.request_type_id, w.handling_division_id, r.id AS rid
          FROM tasks t JOIN task_revisions r ON r.task_id = t.id JOIN work_requests w ON w.id = t.work_request_id
          JOIN task_assignments a ON a.revision_id = r.id AND a.assignment_role = 'artist' AND a.status <> 'DECLINED'
          WHERE t.deleted_at IS NULL AND w.deleted_at IS NULL AND r.revision_no > 1 ORDER BY t.id LIMIT 1`);
        const [sister] = await q(`SELECT request_type_id, MIN(division_id) AS did FROM request_type_divisions
          GROUP BY request_type_id HAVING COUNT(*) = 1 AND MIN(division_id) <> ? LIMIT 1`, [handling]);
        const saved = await q("SELECT id, revision_id, assignee_user_id, status, declined_at FROM task_assignments WHERE task_id = ? AND assignment_role = 'artist' AND status <> 'DECLINED'", [sample.id]);
        try {
          await q('UPDATE work_requests SET request_type_id = ?, handling_division_id = ? WHERE id = ?', [sister.request_type_id, sister.did, sample.wid]);
          await q('UPDATE tasks SET responsible_manager_id = ? WHERE id = ?', [m2u.id, sample.id]);
          for (const a of saved) {
            if (a.revision_id === sample.rid) await q('UPDATE task_assignments SET assignee_user_id = ? WHERE id = ?', [U.other, a.id]);
            else await q("UPDATE task_assignments SET status = 'DECLINED', declined_at = UTC_TIMESTAMP(3) WHERE id = ?", [a.id]);
          }
          const matrix = (await call('GET', D + 'overview/data', { token: managerToken })).body.data.status_matrix;
          const adminMatrix = (await call('GET', D + 'overview/data?division_id=' + handling, { token: T.admin })).body.data.status_matrix;
          const projects = (await call('GET', D + 'projectsdetails/data?page=1&limit=-1', { token: managerToken })).body.data;
          const sisterScope = encodeURIComponent(JSON.stringify({ division_id: sister.did }));
          const owners = (await call('GET', D + 'projectsdetails/data?page=1&limit=-1&scope=' + sisterScope, { token: T.admin })).body.data;
          ok('only the requested vertical counts a sister project', !projects.some((p) => p.work_request_id === sample.wid)
            && owners.some((p) => p.work_request_id === sample.wid) && projects.length === matrix.totals.projects);
          const taskManagers = new Map();
          for (const [page, kind, key] of [['taskdetails', 'tasks', 'task_id'], ['issuedetails', 'changes', 'issue_id']]) {
            const url = D + page + '/data?page=1&limit=-1';
            const exported = (await call('GET', url, { token: T.admin })).body.data;
            if (kind === 'tasks') exported.forEach((x) => taskManagers.set(x.task_id, x));
            else {
              const differentArtist = exported.find((x) => x.issue_id === sample.rid);
              ok('every change keeps its V1 manager and vertical even with a different artist',
                differentArtist && differentArtist.cu_vertical !== division.name && exported.every((x) => {
                  const v1 = taskManagers.get(x.task_id);
                  return v1 && x.task_manager === v1.task_manager && x.task_manager_vertical === v1.task_manager_vertical;
                }));
            }
            const expected = exported.filter((x) => x.task_manager_vertical === division.name);
            const visible = (await call('GET', url, { token: managerToken })).body.data;
            const rowIds = (rows) => rows.map((x) => x[key]).sort().join(',');
            ok(page + ': manager list matches Task Manager Vertical in Excel', expected.some((x) => Number(x.task_id) === Number(sample.id)) && rowIds(expected) === rowIds(visible), [expected.length, visible.length]);
            for (const report of [matrix, adminMatrix]) {
              ok(page + ': status matrix matches Excel for ' + (report === matrix ? 'manager' : 'admin vertical filter'),
                report.totals[kind] === expected.length && report.rows.every((r) => r[kind] === expected.filter((x) => x.current_status === r.label).length));
            }
          }
        } finally {
          await q('UPDATE work_requests SET request_type_id = ?, handling_division_id = ? WHERE id = ?', [sample.request_type_id, sample.handling_division_id, sample.wid]);
          for (const a of saved) await q('UPDATE task_assignments SET assignee_user_id = ?, status = ?, declined_at = ? WHERE id = ?', [a.assignee_user_id, a.status, a.declined_at, a.id]);
          await q('UPDATE tasks SET responsible_manager_id = ? WHERE id = ?', [sample.responsible_manager_id, sample.id]);
        }
      }
      d = await call('GET', D + 'workrequesttasks/data?page=1&limit=5', { token: T.dm });
      ok('raw data: manager 403', d.status === 403, d.status);
      d = await call('GET', D + 'workrequesttasks/data?page=1&limit=5', { token: T.admin });
      ok('raw data: admin 200', d.status === 200 && Array.isArray(d.body.data), d.status);
      // item 67 + 68: end dates show in the Dashboard (projects, tasks, changes)
      {
        const pr = (await call('GET', D + 'projectsdetails/data?page=1&limit=-1', { token: T.admin })).body.data || [];
        const tk = (await call('GET', D + 'taskdetails/data?page=1&limit=-1', { token: T.admin })).body.data || [];
        const ch = (await call('GET', D + 'issuedetails/data?page=1&limit=-1', { token: T.admin })).body.data || [];
        const [cw] = await q("SELECT COUNT(*) AS n FROM work_requests WHERE status = 'COMPLETED' AND deleted_at IS NULL");
        const doneRows = pr.filter((r) => /complete/i.test(String(r.project_request_status || '')));
        ok('item 67: Dashboard projects: every completed project has an end date; some tasks + changes have end dates',
          pr.some((r) => r.project_end_date) && (cw.n === 0 || (doneRows.length > 0 && doneRows.every((r) => r.project_end_date)))
          && tk.some((r) => r.task_end_date) && ch.some((r) => r.issue_end_date),
          { proj: pr.length, done: doneRows.map((r) => [r.project_request_status, r.project_end_date]).slice(0, 5), cw, tk: tk.filter((r) => r.task_end_date).length, ch: ch.filter((r) => r.issue_end_date).length });
      }

      // item 142: the 4 breakdown tables, the two new feedback lists, pages taken out
      {
        const B = D + 'overview/breakdown';
        const M2 = (await login('mgr2')).body.token;
        const f = (x) => 'f=' + encodeURIComponent(JSON.stringify(x));
        const grids = async (token) => [(await call('GET', D + 'taskdetails/data?page=1&limit=-1', { token })).body.data, (await call('GET', D + 'issuedetails/data?page=1&limit=-1', { token })).body.data];
        for (const [who, token] of [['admin', T.admin], ['manager', M2], ['artist', T.art]]) {
          const b = await call('GET', B + '?fresh=1', { token });
          const mx = (await call('GET', D + 'overview/data', { token })).body.data.status_matrix.totals;
          const [tk, ch] = await grids(token);
          const sum = (l, k) => l.reduce((a, x) => a + Number(x[k] || 0), 0);
          const tabs = b.status === 200 ? Object.values(b.body.data.tables) : [];
          ok(`item 142: ${who}: every table has the totals of Status at a glance and the pages of the lists`, tabs.length === 4 && tabs.every((t) => t.total.projects === mx.projects && t.total.tasks === mx.tasks && t.total.changes === mx.changes
            && t.total.task_pages === sum(tk, 'task_no_of_work_pages') && t.total.change_pages === sum(ch, 'issue_no_of_work_pages') && t.total.pages === t.total.task_pages + t.total.change_pages),
          { status: b.status, mx, totals: tabs.map((t) => t.total), tp: sum(tk, 'task_no_of_work_pages'), cp: sum(ch, 'issue_no_of_work_pages') });
          ok(`item 142: ${who}: the rows add up to the grand total (a project may be in several creative user rows)`, tabs.every((t) => ['tasks', 'changes', 'task_pages', 'change_pages', 'pages'].every((k) => sum(t.rows, k) === t.total[k])
            && (t.key === 'creative' ? sum(t.rows, 'projects') >= t.total.projects : sum(t.rows, 'projects') === t.total.projects)), tabs.map((t) => [t.key, t.rows.length]));
        }
        const all = (await call('GET', B, { token: T.admin })).body.data;
        const [tk, ch] = await grids(T.admin);
        // master filters: status counts every status, also cancelled; month + FY = the end date of the project / task / change
        const st = async (label) => (await call('GET', `${B}?table=vertical&${f({ master: { status: [label] } })}`, { token: T.admin })).body.data.tables.vertical.total;
        const [done, gone] = [await st('Completed'), await st('Cancelled')];
        const n = (l, k) => l.filter((x) => x.current_status === k).length;
        ok('item 142: master filter Status counts the same as the lists, also Cancelled', done.tasks === n(tk, 'Completed') && done.changes === n(ch, 'Completed') && gone.tasks === n(tk, 'Cancelled') && gone.changes === n(ch, 'Cancelled') && gone.tasks + gone.projects > 0, { done, gone });
        const one = tk.find((x) => x.task_end_date);
        const by = { master: { fy: [one.fy], month: [one.month] } };
        const mm = (await call('GET', `${B}?${f(by)}`, { token: T.admin })).body.data.tables.requester.total;
        const pj = (await call('GET', D + 'projectsdetails/data?page=1&limit=-1', { token: T.admin })).body.data;
        const inM = (l) => l.filter((x) => x.fy === one.fy && x.month === one.month).length;
        ok('item 142: month + financial year = the end date of the project, the task and the change', mm.tasks === inM(tk) && mm.changes === inM(ch) && mm.projects === inM(pj) && mm.tasks > 0, { mm, fy: one.fy, m: one.month, t: inM(tk), c: inM(ch), p: inM(pj) });
        // own filter + sort of one table; the other tables do not change; the table sort wins over the master sort
        const person = all.tables.creative.rows.find((x) => x.cu !== 'Not assigned');
        const own = (await call('GET', `${B}?${f({ master: { sort: { key: 'name', dir: 'asc' } }, creative: { cu: [person.cu], sort: { key: 'tasks', dir: 'desc' } } })}`, { token: T.admin })).body.data.tables;
        const names = own.requester.rows.map((x) => x.requester).filter((x) => x !== 'Not assigned');
        ok('item 142: a table filter changes only its own table; master sort by name, own sort by tasks', own.creative.rows.every((x) => x.cu === person.cu) && own.creative.sort.key === 'tasks' && own.creative.total.projects > 0
          && own.vertical.total.tasks === all.tables.vertical.total.tasks && names.join('|') === [...names].sort((a, b) => a.localeCompare(b)).join('|'), { own: own.creative.total, names: names.slice(0, 5) });
        ok('item 142: wrong table / filters are refused', (await call('GET', `${B}?table=nope`, { token: T.admin })).status === 400 && (await call('GET', `${B}?f=%7Bx`, { token: T.admin })).status === 400);
        ok('item 142: a vertical outside the own ones is refused', (await call('GET', `${B}?division_id=999999`, { token: M2 })).status === 403);
        ok('item 142: PMT cannot read the breakdown', (await call('GET', B, { token: T.pmt })).status === 403);
        // Excel: one sheet per table with the numbers of the screen + the rows behind them
        const file = async (qs) => { const x = await fetch(`${base}${B}/export${qs}`, { headers: { Authorization: `Bearer ${T.admin}` } }); const wb = new (require('exceljs').Workbook)(); await wb.xlsx.load(Buffer.from(await x.arrayBuffer())); return { x, wb }; };
        const full = await file('');
        const vs = full.wb.getWorksheet('Digilabs vertical'); const lastRow = vs.getRow(vs.rowCount).values.slice(1);
        const vt = all.tables.vertical.total;
        ok('item 142: full Excel = 4 tables + projects, tasks and changes data; grand total = screen', full.x.status === 200 && full.wb.worksheets.length === 7 && lastRow[0] === 'Grand Total' && lastRow.slice(1, 7).join() === [vt.projects, vt.tasks, vt.changes, vt.task_pages, vt.change_pages, vt.pages].join()
          && full.wb.getWorksheet('Projects data').rowCount === vt.projects + 1 && full.wb.getWorksheet('Tasks data').rowCount === vt.tasks + 1 && full.wb.getWorksheet('Changes data').rowCount === vt.changes + 1, { sheets: full.wb.worksheets.map((w) => [w.name, w.rowCount]), lastRow, vt });
        // item 143: the data sheets have every column of the 3 tables, with the same values, also the TATs
        const COLS = require('../../backend/src/services/legacyAdmin/gridColumns');
        const html = { projects: 'admin', tasks: 'taskdetails', changes: 'issuedetails' };
        for (const [k, sheet, id, rows] of [['projects', 'Projects data', 'work_request_id', pj], ['tasks', 'Tasks data', 'task_id', tk], ['changes', 'Changes data', 'issue_id', ch]]) {
          const page = require('fs').readFileSync(require('path').join(__dirname, `../../frontend/admin/${html[k]}.html`), 'utf8');
          const onPage = [...page.matchAll(/^\s+C\('([a-z_]+)', '([^']+)', '([a-z]+)'(.*)$/gm)].filter((x) => !/filterOnly: true/.test(x[4])).map((x) => x.slice(1, 4).join('|'));
          ok(`item 143: ${k}: the Excel columns are the columns of the page`, onPage.length > 40 && COLS[k].slice(4).map((c) => c.slice(0, 3).join('|')).join() === onPage.join(), { page: onPage.length, list: COLS[k].length });
          const ws = full.wb.getWorksheet(sheet); const at = COLS[k].findIndex((c) => c[0] === id) + 1; const by = new Map();
          ws.eachRow((x, i) => { if (i > 1) by.set(Number(x.getCell(at).value), x); });
          const wrong = []; let tats = 0;
          for (const x of rows) COLS[k].forEach(([key, title, type], i) => {
            const cell = by.get(Number(x[id])).getCell(i + 1); const v = x[key];
            if (type === 'tat' && v && v !== 'N/A') tats += 1;
            if (String(cell.value ?? '') !== String(v ?? '')) wrong.push([title, v, cell.value]);
          });
          ok(`item 143: ${k}: every value of the table is in the Excel, also the TATs`, by.size === rows.length && tats > 0 && !wrong.length, { rows: rows.length, sheet: by.size, tats, wrong: wrong.slice(0, 5) });
        }
        const part = await file(`?table=creative&${f({ creative: { cu: [person.cu] } })}`);
        ok('item 142: Excel of one table with its filter; the data sheets hold only its rows', part.wb.worksheets.length === 4 && part.wb.getWorksheet('Tasks data').rowCount === own.creative.total.tasks + 1 && /Creative user: /.test(String(part.wb.worksheets[0].getCell(3, 1).value)), part.wb.worksheets.map((w) => [w.name, w.rowCount]));
        const [ex] = await q("SELECT COUNT(*) AS n FROM data_access_logs WHERE event_code = 'DATA.REPORT_EXPORTED' AND resource_type = 'overview_breakdown' AND access_type = 'export' AND export_format = 'xlsx' AND record_count > 0 AND user_id IS NOT NULL");
        ok('item 142: each download is logged', Number(ex.n) === 2, ex);

        // feedback lists
        for (const [page, role, key, answers] of [['feedback-manager', 'cm', 'ease', { date_genuine: 'yes', one_decision_maker: 'no', ease: 4 }], ['feedback-creative', 'cu', 'brief_complete', { brief_complete: 5, inputs_on_time: 4, feedback_clear: 3, review_on_time: 4 }]]) {
          // one answered form for the list (put back below: later tests need it waiting)
          const [form] = await q('SELECT id FROM qc_feedback WHERE respondent_role = ? ORDER BY id LIMIT 1', [role]);
          await q("UPDATE qc_feedback SET status = 'ANSWERED', answers = ?, answered_at = UTC_TIMESTAMP(3) WHERE id = ?", [JSON.stringify(answers), form.id]);
          const [db] = await q("SELECT COUNT(*) AS n, COALESCE(SUM(f.status = 'ANSWERED'), 0) AS a FROM qc_feedback f JOIN tasks t ON t.id = f.task_id AND t.deleted_at IS NULL JOIN work_requests w ON w.id = f.work_request_id AND w.deleted_at IS NULL WHERE f.respondent_role = ?", [role]);
          const g = await call('GET', `${D}${page}/data?page=1&limit=-1`, { token: T.admin });
          const sm = (g.body && g.body.summary) || {}; const rows = (g.body && g.body.data) || [];
          const vOf = new Map(tk.map((x) => [x.task_id || x.id, x.task_manager_vertical]));
          ok(`item 142: ${page}: every form, answers and the vertical of the Tasks list`, g.status === 200 && rows.length === Number(db.n) && sm.answered === Number(db.a) && sm.answered > 0 && rows.filter((x) => x.answer_status === 'Answered').every((x) => x[key] >= 1 && x[key] <= 5)
            && rows.every((x) => (x.digilabs_vertical || 'N/A') === vOf.get(x.task_id)), { s: g.status, n: rows.length, db, sm });
          const v = rows.find((x) => x.digilabs_vertical).digilabs_vertical;
          const fv = (await call('GET', `${D}${page}/data?page=1&limit=-1&col_exact=${encodeURIComponent(JSON.stringify({ digilabs_vertical: [v] }))}`, { token: T.admin })).body.data;
          ok(`item 142: ${page}: Digilabs vertical filter`, fv.length > 0 && fv.length === rows.filter((x) => x.digilabs_vertical === v).length, { v, n: fv.length });
          const mine = await call('GET', `${D}${page}/data?page=1&limit=-1`, { token: M2 });
          ok(`item 142: ${page}: a manager sees a part; artist and PMT 403`, mine.status === 200 && mine.body.data.length <= rows.length && (await call('GET', `${D}${page}/data`, { token: T.art })).status === 403 && (await call('GET', `${D}${page}/data`, { token: T.pmt })).status === 403);
          await q("UPDATE qc_feedback SET status = 'PENDING', answers = NULL, answered_at = NULL WHERE id = ?", [form.id]);
        }
        const cf = (await call('GET', D + 'feedback/data?page=1&limit=-1', { token: T.admin })).body.data;
        ok('item 142: client feedback rows have the Digilabs vertical', cf.every((x) => 'digilabs_vertical' in x), cf[0]);
        // pages
        const host = base.replace(/\/api$/, '');
        const go = (u) => fetch(`${host}${u}`, { redirect: 'manual' });
        for (const old of ['powerbi', 'main-report']) {
          const [a, b] = [await go(`/digilabs/dmap/admin/${old}`), await go(`/digilabs/dmap/api/datatable/admin/${old}`)];
          ok(`item 142: ${old} is taken out: an old link opens the overview`, [a, b].every((x) => x.status === 302 && /\/admin\/overview$/.test(x.headers.get('location') || '')), [a.status, b.status, a.headers.get('location')]);
        }
        ok('item 142: the main report data is gone', (await call('GET', D + 'main-report/data', { token: T.admin })).status === 404);
        for (const pg of ['feedback-manager', 'feedback-creative', 'reports']) { const x = await go(`/digilabs/dmap/admin/${pg}`); ok(`item 142: page ${pg} opens`, x.status === 200 && !/powerbi/.test(x.headers.get('content-security-policy') || ''), x.status); }
      }
      {
        const M2 = (await login('mgr2')).body.token;
        // item 79: cost per project = the sum of its tasks' costs (Tasks grid), totals per division / brand / month; admin only
        const cr = await call('GET', D + 'cost-report/data?page=1&limit=-1', { token: T.admin });
        const tkc = (await call('GET', D + 'taskdetails/data?page=1&limit=-1', { token: T.admin })).body.data || [];
        const sumT = Math.round(tkc.reduce((a, t) => a + (Number(t.total_cost) || 0), 0) * 100) / 100;
        const cs = (cr.body && cr.body.summary) || {};
        ok('item 79: project cost: one row per project, total = sum of the task costs, split by division / brand / month',
          cr.status === 200 && cr.body.data.length === new Set(tkc.map((t) => t.work_request_id)).size && Math.abs(cs.total_cost - sumT) < 0.05
          && Array.isArray(cs.by_division) && Array.isArray(cs.by_brand) && Array.isArray(cs.by_month), { status: cr.status, n: cr.body && cr.body.data && cr.body.data.length, total: cs.total_cost, sumT });
        const crm = await call('GET', D + 'cost-report/data?page=1&limit=5', { token: M2 });
        ok('item 79: project cost is for the Super Admin only (manager 403)', crm.status === 403, crm.status);
        // item 81: first time right: one row per round the manager approved; no manager rework + no PMT changes = first time right
        const fr = await call('GET', D + 'first-time-right/data?page=1&limit=-1', { token: T.admin });
        const frows = (fr.body && fr.body.data) || []; const fs = (fr.body && fr.body.summary) || {};
        const [rv] = await q("SELECT COUNT(DISTINCT d.revision_id) AS n FROM review_decisions d JOIN tasks t ON t.id = d.task_id AND t.deleted_at IS NULL WHERE d.stage = 'manager' AND d.decision = 'approved'");
        const [rw] = await q(`SELECT COUNT(*) AS n FROM (SELECT d.revision_id FROM review_decisions d JOIN tasks t ON t.id = d.task_id AND t.deleted_at IS NULL GROUP BY d.revision_id
                               HAVING SUM(d.stage = 'manager' AND d.decision = 'approved') > 0 AND SUM(d.stage = 'manager' AND d.decision = 'rejected') > 0) x`);
        ok('item 81: admin: one row per manager-approved round; rework rounds match the DB; first time right = no rework and no PMT changes',
          fr.status === 200 && frows.length === Number(rv.n) && fs.rework_rounds === Number(rw.n) && fs.rework_rounds > 0
          && frows.every((r) => (r.first_time_right === 'Yes') === (r.manager_reworks === 0 && r.pmt_changes === 0))
          && fs.ftr === frows.filter((r) => r.first_time_right === 'Yes').length && fs.ftr_pct === Math.round((fs.ftr / frows.length) * 1000) / 10,
          { status: fr.status, rows: frows.length, rv, rw, fs: { ...fs, by_artist: undefined, by_division: undefined } });
        ok('item 81: by artist + by team add up to all rounds', fs.by_artist.reduce((a, x) => a + x.rounds, 0) === frows.length
          && fs.by_division.reduce((a, x) => a + x.rounds, 0) === frows.length && fs.by_artist.every((x) => x.ftr_pct >= 0 && x.ftr_pct <= 100), fs.by_artist);
        const frm = await call('GET', D + 'first-time-right/data?page=1&limit=-1', { token: M2 });
        ok('item 81: a manager sees only their team (a part of the admin rows)', frm.status === 200 && frm.body.data.length <= frows.length, { s: frm.status, n: frm.body && frm.body.data && frm.body.data.length });
        const fra = await call('GET', D + 'first-time-right/data?page=1&limit=5', { token: T.art });
        ok('item 81: an artist cannot open it (403)', fra.status === 403, fra.status);
        const fry = await call('GET', D + 'first-time-right/data?page=1&limit=-1&col_exact=' + encodeURIComponent(JSON.stringify({ first_time_right: ['No'] })), { token: T.admin });
        ok('item 81: filter "First time right = No"', fry.status === 200 && fry.body.data.length === frows.length - fs.ftr && fry.body.data.every((r) => r.first_time_right === 'No'), fry.body && fry.body.recordsFiltered);
      }

      // item 86: "Repeat" copies an old project into a new request (same brand / type / brief), logged with the old number
      {
        const [old] = await q("SELECT id, public_id, request_no FROM work_requests WHERE requester_user_id = ? AND deleted_at IS NULL ORDER BY id LIMIT 1", [U.pmt]);
        const src = (await call('GET', `/work-requests/${old.public_id}`, { token: T.pmt })).body;
        const due = (await call('GET', '/reference/lead-times', { token: T.pmt })).body.items.find((x) => x.priority === 'low').earliest;
        const rb = { title: src.title, description: src.description, brand: src.brand, requestTypeId: src.request_type_id, projectTypeId: src.project_type_id || undefined,
          requesterDivisionId: src.requester_division_id, handlingDivisionId: src.handling_division_id, priority: 'low', dueDate: due, executionDate: due, brief: src.brief || undefined, repeatOf: old.public_id };
        let rr = await call('POST', '/work-requests', { token: T.pmt, body: rb });
        const nw = rr.body || {};
        const [al] = rr.status === 201 ? await q("SELECT JSON_UNQUOTE(JSON_EXTRACT(after_data, '$.repeat_of')) AS ro FROM audit_logs WHERE entity_type = 'work_request' AND entity_id = ? ORDER BY id LIMIT 1", [nw.id]) : [{}];
        const nd = rr.status === 201 ? (await call('GET', `/work-requests/${nw.publicId}`, { token: T.pmt })).body : {};
        ok('item 86: repeat -> a new request (new number) with the same brand, type, brief; logged "repeat of" the old number',
          rr.status === 201 && nw.requestNo !== old.request_no && nw.repeatOf === old.request_no && al && al.ro === old.request_no
          && nd.brand === src.brand && nd.request_type_id === src.request_type_id && nd.status === 'REQUESTED', { s: rr.status, b: rr.body, al });
        rr = await call('POST', '/work-requests', { token: T.pmt, body: { ...rb, repeatOf: '00000000-0000-0000-0000-000000000000' } });
        ok('item 86: repeat of a project that does not exist -> 404, nothing made', rr.status === 404, rr.status);
      }

      // leaves: own leave through the legacy page (leave.service rules + LEAVE.* events)
      // item 168: a backup is needed; art + art2 become members of their division for this test (the team comes from division_members)
      const addedDm = [];
      for (const uid of [U.art, U.art2]) {
        const [has] = await q('SELECT id FROM division_members WHERE user_id = ? AND division_id = ? AND valid_to IS NULL', [uid, handling]);
        if (!has) addedDm.push((await root.query('INSERT INTO division_members (tenant_id, user_id, division_id, is_primary) VALUES (1, ?, ?, 0)', [uid, handling]))[0].insertId);
      }
      const bk = await call('GET', D + 'leaves/backups?from=2027-03-03&to=2027-03-03', { token: T.art });
      const bkId = bk.body && bk.body.data && (bk.body.data.find((x) => !x.onLeave) || {}).id;
      ok('item 168: Dashboard backup list (same division, active)', bk.status === 200 && bkId, bk.body);
      d = await call('POST', D + 'leaves', { token: T.art, body: { from_date: '2027-03-03', to_date: '2027-03-03', leave_day_type: 'Half day', leave_type: 'Planned', status: 'Inform', leave_reason: 'Personal', remark: 'dash', backup_user_id: bkId } });
      const leaveId = d.body && d.body.data && d.body.data.id;
      ok('leaves: artist adds own leave (legacy body)', d.status === 201 && leaveId && d.body.email.status === 'queued', d.body);
      d = await call('GET', D + 'leaves/data?page=1&limit=-1', { token: T.art });
      ok('leaves: grid row in legacy keys + KPIs', d.status === 200 && d.body.data.some((x) => x.id === leaveId && x.leave_day_type === 'Half day' && x.days_count === 0.5 && x.day === 'Wednesday') && d.body.summary.half_day >= 1, d.body.summary);
      d = await call('GET', D + `leaves/${leaveId}/logs`, { token: T.art });
      ok('leaves: history is Super Admin only', d.status === 403, d.status);
      d = await call('GET', D + `leaves/${leaveId}/logs`, { token: T.admin });
      ok('leaves: admin sees added + email steps', d.status === 200 && d.body.data.some((l) => l.action === 'created'), d.body);
      d = await call('POST', D + 'leaves/upload', { token: T.admin, body: {} });
      ok('leaves: upload without a file is refused (400)', d.status === 400, d.status);
      d = await call('DELETE', D + `leaves/${leaveId}`, { token: T.art });
      ok('leaves: delete own leave', d.status === 200, d.body);
      const [ld] = await q("SELECT COUNT(*) n FROM audit_logs WHERE entity_type = 'leave' AND entity_id = ? AND event_code IN ('LEAVE.CREATED','LEAVE.DELETED')", [leaveId]);
      ok('leaves: LEAVE.CREATED + LEAVE.DELETED logged', ld.n === 2, ld);
      if (addedDm.length) await root.query(`UPDATE division_members SET valid_to = UTC_TIMESTAMP(3) WHERE id IN (${addedDm.map(() => '?').join(',')})`, addedDm);

      // daily report
      d = await call('GET', D + 'work-report/options', { token: T.admin });
      ok('daily report: admin options (Operational vertical, statuses)', d.status === 200 && d.body.data.admin && d.body.data.operationalWorkType === 'Operational', d.body && d.body.error);
      const wrDay = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10); // today in India: completed work cannot be in the future (B-17)
      d = await call('POST', D + 'work-report/data', { token: T.admin, body: { work_name: 'Dash test', work_type: 'Operational', task_type: 'Meeting', start_date: '2027-03-03', end_date: '2027-03-03', no_of_work: 2, status: 'Completed', division_id: 'operational', user_id: U.admin } });
      ok('daily report: completed work in the future is refused', d.status === 400 || d.status === 422, d.status);
      d = await call('POST', D + 'work-report/data', { token: T.admin, body: { work_name: 'Dash test', work_type: 'Operational', task_type: 'Meeting', start_date: wrDay, end_date: wrDay, no_of_work: 2, status: 'Completed', division_id: 'operational', user_id: U.admin } });
      const wrId = d.body && d.body.data && d.body.data.id;
      ok('daily report: admin adds an Operational entry', d.status === 201 && wrId, d.body);
      d = await call('GET', D + 'work-report/data?page=1&limit=25', { token: T.admin });
      ok('daily report: grid in legacy keys', d.status === 200 && d.body.data.some((x) => x.id === wrId && x.vertical === 'Operational' && x.no_of_work === 2 && x.task_type === 'Meeting'), d.body && d.body.data && d.body.data[0]);
      d = await call('GET', D + 'work-report/data?view=team', { token: T.art });
      ok('daily report: team view only for managers', d.status === 403, d.status);
      let xr = await fetch(base + D + `work-report/export-pivot?pivot_from=${wrDay}&pivot_to=${wrDay}`, { headers: { Authorization: `Bearer ${T.admin}` } });
      ok('daily report: pivot workbook (xlsx)', xr.status === 200 && /spreadsheetml/.test(xr.headers.get('content-type') || '') && (await xr.arrayBuffer()).byteLength > 5000, xr.status);
      xr = await fetch(base + D + `work-report/export-pivot?pivot_from=${wrDay}&pivot_to=${wrDay}`, { headers: { Authorization: `Bearer ${T.dm}` } });
      ok('daily report: pivot is Super Admin only', xr.status === 403, xr.status);
      d = await call('DELETE', D + `work-report/data/${wrId}`, { token: T.admin });
      ok('daily report: delete', d.status === 200, d.body);
      d = await call('DELETE', D + 'work-report/data/undefined', { token: T.admin });
      ok('daily report: an id that is no number answers 404', d.status === 404, d.status);

      // master data
      d = await call('GET', D + 'master/meta', { token: T.art });
      ok('master data: artist 403', d.status === 403, d.status);
      d = await call('GET', D + 'master/meta', { token: T.dm });
      ok('master data: manager view only, no people setup', d.status === 200 && !d.body.data.scope.all && !d.body.data.entities.some((e) => e.key === 'designation') && d.body.data.entities.every((e) => !e.canCreate), d.body && d.body.data && d.body.data.scope);
      d = await call('POST', D + 'master/change_type', { token: T.dm, body: { name: 'Nope' } });
      ok('master data: manager cannot create', d.status === 403, d.status);
      const [[tt2]] = await root.query("SELECT id FROM task_types WHERE status = 'active' ORDER BY id LIMIT 1");
      d = await call('POST', D + 'master/change_type', { token: T.admin, body: { name: 'Dash change type', quantification: 'Per page', state: 'active', links: { task_types: [tt2.id] } } });
      const ctId = d.body && d.body.data && d.body.data.row.id;
      ok('master data: admin creates a change type with a task type link', d.status === 201 && d.body.data.row.links.task_types.length === 1, d.body);
      d = await call('PUT', D + `master/change_type/${ctId}`, { token: T.admin, body: { name: 'Dash change type', state: 'inactive', links: { task_types: [] } } });
      ok('master data: set inactive + unlink', d.status === 200 && d.body.data.row.state === 'inactive' && d.body.data.row.links.task_types.length === 0, d.body);
      d = await call('DELETE', D + `master/change_type/${ctId}`, { token: T.admin });
      ok('master data: delete answers 422 (keep rows, set inactive)', d.status === 422, d.status);
      const [ml] = await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'CATALOG.MAPPING_CHANGED' AND entity_id = ?", [ctId]);
      ok('master data: link changes logged', ml.n >= 2, ml);
      d = await call('POST', D + 'master/requests', { token: T.dm, body: { entity: 'task_type', action: 'add', title: 'Add Reels', details: 'Video team needs it' } });
      const mrId = d.body && d.body.data && d.body.data.id;
      ok('master data: manager raises a change request', d.status === 201 && mrId, d.body);
      d = await call('PUT', D + `master/requests/${mrId}`, { token: T.dm, body: { status: 'done', remark: 'x' } });
      ok('master data: only the Super Admin updates a request', d.status === 403, d.status);
      d = await call('PUT', D + `master/requests/${mrId}`, { token: T.admin, body: { status: 'rejected' } });
      ok('master data: reject needs a reason', d.status === 400, d.status);
      d = await call('PUT', D + `master/requests/${mrId}`, { token: T.admin, body: { status: 'done', remark: 'Added' } });
      const mr = await call('GET', D + `master/requests/${mrId}`, { token: T.dm });
      ok('master data: request done, history for the requester', d.status === 200 && mr.body.data.status === 'done' && mr.body.data.history.some((h) => h.to_status === 'done'), mr.body);

      // weekly report
      d = await call('GET', D + 'reports/data', { token: T.art });
      ok('weekly report: artist 403', d.status === 403, d.status);
      d = await call('GET', D + 'reports/data', { token: T.admin });
      ok('weekly report: admin data (division, week, settings)', d.status === 200 && d.body.data.division && d.body.data.week.start && d.body.data.settings.unit, d.body && d.body.error);
      d = await call('POST', D + 'reports/action/nope', { token: T.admin, body: {} });
      const alive = await call('GET', '/health');
      ok('weekly report: unknown action 404 and the server keeps running', d.status === 404 && alive.status === 200, { s: d.status, a: alive.status });
      d = await call('POST', D + 'reports/generate', { token: T.admin, body: {} });
      ok('weekly report: PowerPoint generated', d.status === 200 && /\.pptx$/.test(d.body.file), d.body && (d.body.error || d.body.file));
      xr = await fetch(base + D + `reports/download?f=${encodeURIComponent('../../../.env')}`, { headers: { Authorization: `Bearer ${T.admin}` } });
      ok('weekly report: download outside the report list 404', xr.status === 404, xr.status);

      // feedback + rate card
      // item 90: managers / leads see their projects' feedback too (scoped); others 403
      d = await call('GET', D + 'feedback/data?page=1&limit=-1', { token: T.dm });
      const allFb = await call('GET', D + 'feedback/data?page=1&limit=-1', { token: T.admin });
      ok('item 90: feedback list: manager 200 with only their part', d.status === 200 && d.body.data.length <= allFb.body.data.length, { s: d.status, n: d.body && d.body.data && d.body.data.length, all: allFb.body.data.length });
      d = await call('GET', D + 'feedback/data', { token: T.art });
      ok('item 90: feedback list: artist 403', d.status === 403, d.status);
      d = await call('GET', D + 'feedback/data', { token: T.admin });
      ok('feedback: admin grid + summary without NPS (item 146)', d.status === 200 && !('nps' in d.body.summary) && 'avg_output' in d.body.summary, d.body && d.body.error);
      const [[div1]] = await root.query('SELECT id, name FROM divisions ORDER BY id LIMIT 1');
      const [[tt3]] = await root.query('SELECT name FROM task_types WHERE id = ?', [tt2.id]);
      const csv = `Vertical,Task Type,Unit Basis,New Work Rate,Changes Work Rate,Financial Year\n"${div1.name}","${tt3.name}",Per page,500,50,FY 27-28\nNo Such Division,X,y,1,1,FY 27-28\n`;
      d = await upload(D + 'master-card/upload', T.admin, 'rates.csv', Buffer.from(csv), { jobId: 'job_1234567890123_abc' });
      ok('rate card: CSV import (unknown names skipped, never created)', d.status === 200 && d.body.added + d.body.updated === 1 && d.body.skipped.length === 1, d.body);
      d = await call('GET', D + 'master-card/data?limit=-1&col_exact=' + encodeURIComponent(JSON.stringify({ financial_year: ['FY 27-28'] })), { token: T.admin });
      const rate = d.body.data[0];
      ok('rate card: imported row in legacy keys', d.status === 200 && rate && rate.new_work_rate === 500 && rate.division_name === div1.name, rate);
      d = await call('PUT', D + `master-card/${rate.id}`, { token: T.admin, body: { ...rate, new_work_rate: 600, last_moment: '20' } });
      ok('rate card: edit', d.status === 200, d.body);
      d = await call('PUT', D + `master-card/${rate.id}`, { token: T.dm, body: { ...rate } });
      ok('rate card: manager 403', d.status === 403, d.status);
      d = await call('DELETE', D + `master-card/${rate.id}`, { token: T.admin });
      const [rl] = await q("SELECT GROUP_CONCAT(event_code ORDER BY id) c FROM audit_logs WHERE event_code LIKE 'RATE_CARD.%'");
      ok('rate card: delete + IMPORTED / UPDATED / DELETED logged', d.status === 200 && /IMPORTED/.test(rl.c) && /UPDATED/.test(rl.c) && /DELETED/.test(rl.c), rl);
      xr = await fetch(base + D + 'master-card/upload/progress/not-a-job');
      ok('upload progress: unknown job id 404', xr.status === 404, xr.status);
    }

    console.log('\n-- item 94: mails along the whole flow (changes included)');
    {
      const ob = require('../../backend/src/worker/outbox'); let k; do { k = await ob.drain(50); } while (k);
      const st = await q(`SELECT n.event_code, n.status, n.skip_reason, (n.recipient_user_id = w.requester_user_id) AS to_pmt
                            FROM notifications n JOIN work_requests w ON w.id = n.work_request_id`);
      const sentTo = (code, pmt) => st.some((r) => r.event_code === code && r.status === 'SENT' && Number(r.to_pmt) === (pmt ? 1 : 0));
      const flow = { rework_to_artist: sentTo('REVIEW.MANAGER_REJECTED', false), pmt_changes_to_manager: sentTo('REVIEW.PMT_CHANGES_REQUESTED', false),
        completed_to_managers: sentTo('WORK_REQUEST.COMPLETED', false), // the PMT did the last approval, so the PMT is not mailed about their own step task_and_change_assign_to_artist: st.filter((r) => r.event_code === 'TASK.ASSIGNED' && r.status === 'SENT').length >= 2,
        submit_to_manager: st.filter((r) => r.event_code === 'TASK.SUBMITTED' && r.status === 'SENT').length >= 2 };
      ok('item 94: manager asks rework -> artist, PMT asks changes -> manager, change assigned/submitted mailed, project completed -> managers',
        Object.values(flow).every(Boolean), flow);
      const pmtSkipped = st.filter((r) => Number(r.to_pmt) === 1 && r.skip_reason === 'pmt_in_app_only').map((r) => r.event_code);
      const { PMT_EMAIL_EVENTS } = require('../../backend/src/worker/notifications');
      ok('item 94: PMT mails = the important list only (others stay in the bell)', pmtSkipped.every((c) => !PMT_EMAIL_EVENTS.includes(c)), [...new Set(pmtSkipped)]);
      // item 91: work handed to a division = ONE email: To = the picked person, CC = the other managers + leads of the division
      const { DIVISION_CC_EVENTS } = require('../../backend/src/services/notify.service');
      const hand = await q(`SELECT n.id, n.event_code, n.status, n.skip_reason, n.payload, n.dedupe_key, u.email FROM notifications n JOIN users u ON u.id = n.recipient_user_id
                              LEFT JOIN work_requests w ON w.id = n.work_request_id
                              WHERE (w.id IS NULL OR n.recipient_user_id <> w.requester_user_id) -- the PMT gets their own mail (not the division team)
                                AND n.event_code IN (${[...DIVISION_CC_EVENTS].map(() => '?').join(',')})`, [...DIVISION_CC_EVENTS]);
      const pl = (r) => (r.payload ? (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) : {});
      const withCc = hand.filter((r) => (pl(r).cc || []).length);
      const groups = new Map(); for (const r of hand) { const k = r.dedupe_key.replace(/:u\d+$/, ''); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
      const twoMails = [...groups.values()].filter((g) => g.filter((r) => r.status === 'SENT').length > 1).length;
      ok('item 91: hand-over mail carries the division team in CC (never the recipient), the others get no second mail',
        withCc.length > 0 && withCc.every((r) => !pl(r).cc.includes(String(r.email).toLowerCase())) && twoMails === 0
        && hand.filter((r) => r.skip_reason === 'in_cc').every((r) => pl(r).email === 'in_cc'),
        { withCc: withCc.length, twoMails, inCc: hand.filter((r) => r.skip_reason === 'in_cc').length, sample: [...groups.entries()].filter(([, g]) => g.filter((r) => r.status === 'SENT').length > 1).slice(0, 2).map(([k, g]) => [k, g.map((r) => [r.email, r.status, r.skip_reason, pl(r)])]) });
      const [ccl] = await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'NOTIFICATION.SENT' AND JSON_LENGTH(JSON_EXTRACT(metadata, '$.cc')) > 0");
      ok('item 91: the sent mail itself had the CC addresses (masked in the log)', Number(ccl.n) > 0, ccl);
    }

    console.log('\n-- logs');
    const [st] = await q("SELECT COUNT(*) n FROM status_history WHERE entity_type = 'task' AND entity_id = ?", [task.id]);
    ok('status_history rows for the task', st.n >= 13, st);
    const ev = await q('SELECT event_code, COUNT(*) n FROM audit_logs WHERE task_id = ? GROUP BY event_code', [task.id]);
    const codes = ev.map((e) => e.event_code);
    ok('audit events for every step', ['TASK.ASSIGNED', 'TASK.ACCEPTED', 'TASK.STARTED', 'TASK.SUBMITTED', 'REVIEW.MANAGER_REJECTED',
      'REVIEW.MANAGER_APPROVED', 'REVIEW.PMT_CHANGES_REQUESTED', 'CHANGE_REQUEST.CREATED', 'CHANGE_REQUEST.ACCEPTED', 'REVIEW.PMT_APPROVED'].every((c) => codes.includes(c)), codes);
    const [ar] = await q("SELECT actor_role_code, actor_scope_type, correlation_id, http_route FROM audit_logs WHERE event_code = 'REVIEW.PMT_APPROVED'");
    ok('audit row keeps role, scope, correlation id, route template', ar.actor_role_code === 'PMT' && ar.actor_scope_type === 'division' && ar.correlation_id && ar.http_route === '/api/tasks/:id/transitions/:code', ar);
    const sec = await q('SELECT event_code, COUNT(*) n FROM security_events GROUP BY event_code');
    const sc = Object.fromEntries(sec.map((s) => [s.event_code, s.n]));
    ok('security events: denied, scope violation, invalid transition, stale version, replay',
      sc['SECURITY.PERMISSION_DENIED'] && sc['SECURITY.SCOPE_VIOLATION'] && sc['SECURITY.INVALID_TRANSITION'] && sc['SECURITY.CONCURRENCY_CONFLICT'] && sc['SECURITY.IDEMPOTENT_REPLAY'], sc);
    const [api] = await q('SELECT COUNT(*) n, SUM(http_route IS NULL) noroute, SUM(http_path LIKE "%?%") qs FROM api_request_logs');
    ok('api_request_logs: one row per call, no query strings', api.n > 50 && Number(api.qs) === 0, api);
    const [da] = await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code IN ('DATA.TASK_VIEWED','DATA.WORK_REQUEST_VIEWED')");
    ok('detail views logged to data_access_logs', da.n >= 2, da);
    const [ob] = await q("SELECT COUNT(*) n FROM outbox_jobs WHERE job_type = 'notification.deliver'");
    // item 133: a notification made while mail was OFF has no job (closed at once as SKIPPED mail_disabled)
    const [nt] = await q('SELECT COUNT(*) n FROM notifications WHERE outbox_job_id IS NOT NULL OR NOT (status = \'SKIPPED\' AND skip_reason = \'mail_disabled\')');
    ok('one outbox job per notification (mail worker picks them up)', ob.n === nt.n && ob.n > 5, { ob, nt });
    const [leak] = await q(`SELECT (SELECT COUNT(*) FROM audit_logs WHERE CAST(after_data AS CHAR) LIKE ? OR CAST(metadata AS CHAR) LIKE ?)
                               + (SELECT COUNT(*) FROM auth_events WHERE CAST(metadata AS CHAR) LIKE ?) n`, [`%${PW}%`, `%${PW}%`, `%${PW}%`]);
    ok('no password text in any log', leak.n === 0, leak);

    const lr = await fetch(base.replace('/api', '/digilabs/dmap/api') + '/tasks?limit=1', { headers: { Authorization: `Bearer ${T.admin}` } });
    await new Promise((res) => setTimeout(res, 300)); // api log row is written after the response
    const [rt] = await q("SELECT http_route FROM api_request_logs WHERE http_path = '/digilabs/dmap/api/tasks' ORDER BY id DESC LIMIT 1");
    ok('long mount /digilabs/dmap/api works and logs the same route template /api/tasks', lr.status === 200 && rt && rt.http_route === '/api/tasks', rt);
    const [nr] = await q("SELECT COUNT(*) n FROM api_request_logs WHERE http_route IS NOT NULL AND http_route NOT LIKE '/api/%'");
    ok('every logged route template starts with /api/', nr.n === 0, nr);

    console.log('\n-- item 101: What\'s new per role');
    {
      const cur = require('../../package.json').version;
      const [{ id: PMID }] = await q("SELECT id FROM users WHERE email LIKE 'pinmgr@%' LIMIT 1");
      const clearSettings = () => require('../../backend/src/services/settings.service').clear();
      const titles = (b) => (b.unseen || []).flatMap((r) => r.items.map((i) => i.title));
      const all = (b) => (b.releases || []).flatMap((r) => r.items.map((i) => i.title));
      const a = (await call('GET', '/me/whats-new', { token: T.pmt })).body;
      const m = (await call('GET', '/me/whats-new', { token: T.pm })).body;
      const r = (await call('GET', '/me/whats-new', { token: T.art })).body;
      const ad = (await call('GET', '/me/whats-new', { token: T.admin })).body;
      ok('item 101: first time: popup with at most the last 3 releases that have something for the person', a.popup === true && a.seen === null
        && a.unseen.length >= 1 && a.unseen.length <= 3 && a.current === cur && a.unseen.every((x) => x.items.length), { n: a.unseen.length, cur: a.current });
      ok('item 101: per role: the PMT does not see manager things, the manager sees Task templates, the admin sees Handover',
        !all(a).includes('Task templates page') && all(a).includes('Project tracker') && all(m).includes('Task templates page')
        && !all(m).includes('Handover page') && all(ad).includes('Handover page') && !all(r).includes('Task templates page'), { pmt: all(a), mgr: all(m), art: all(r) });
      ok('item 101: plain words only (no API / DB / endpoint text)', [...all(a), ...all(m), ...all(r), ...all(ad)].length > 0
        && ![a, m, r, ad].some((b) => JSON.stringify(b.releases).match(/\bAPI\b|endpoint|\/api\/|transition|patch|SQL/i)), null);
      let x = await call('POST', '/me/whats-new/seen', { token: T.pmt, body: { version: a.unseen[0].version } });
      const a2 = (await call('GET', '/me/whats-new', { token: T.pmt })).body;
      const [row] = await q("SELECT whats_new_seen FROM users WHERE id = ?", [U.pmt]);
      ok('item 101: "Got it" -> kept on the user (every device), no popup any more, logged WHATS_NEW.SEEN', x.status === 200 && a2.popup === false
        && a2.unseen.length === 0 && row.whats_new_seen === a.unseen[0].version && a2.releases.length === a.releases.length
        && (await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'WHATS_NEW.SEEN' AND entity_id = ?", [U.pmt]))[0].n === 1, { s: x.status, a2: a2.popup, row });
      x = await call('POST', '/me/whats-new/seen', { token: T.pmt, body: { version: '0.1.0' } });
      const y = await call('POST', '/me/whats-new/seen', { token: T.pmt, body: { version: 'abc' } });
      ok('item 101: never goes back to an older version; a bad version -> 400', x.status === 200 && x.body.changed === false && y.status === 400, [x.body, y.status]);
      await root.query("UPDATE users SET whats_new_seen = '0.69.0' WHERE id = ?", [PMID]);
      const m2 = (await call('GET', '/me/whats-new', { token: T.pm })).body;
      ok('item 101: after an update only the releases newer than the last seen one come', m2.popup === true && m2.unseen.length >= 1
        && m2.unseen.every((rel) => Number(rel.version.split('.')[1]) > 69), m2.unseen.map((rel) => rel.version));
      await root.query("INSERT INTO tenant_settings (tenant_id, setting_key, setting_value) VALUES (1, 'whats_new.popup', 'false') ON DUPLICATE KEY UPDATE setting_value = 'false'");
      clearSettings();
      const off = (await call('GET', '/me/whats-new', { token: T.pm })).body;
      ok('item 101: setting whats_new.popup = false -> no window (the list stays)', off.popup === false && off.releases.length > 0, off.popup);
      await root.query("DELETE FROM tenant_settings WHERE setting_key = 'whats_new.popup'");
      clearSettings();
      await root.query('UPDATE users SET whats_new_seen = NULL WHERE id IN (?, ?)', [U.pmt, PMID]);
    }

    console.log('\n-- item 99: admin handover screen (overview, preview, run)');
    {
      const OLD = await mk('holead', 'CREATIVE_LEAD', 'division', handling);
      const NEW = await mk('honew', 'ARTIST', 'division', handling);
      const ot = (await login('holead')).body.token;
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Handover screen test' } });
      const hw = x.body;
      await call('POST', '/me/away', { token: T.pm, body: { leadUserIds: [OLD], hours: 1 } }); // item 146: the lead acts while the manager is away
      await call('POST', `/work-requests/${hw.id}/transitions/accept`, { token: ot, body: { rowVersion: 1 } });
      x = await call('POST', `/work-requests/${hw.id}/tasks`, { token: ot, body: { title: 'Handover screen task', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: U.art, deadline: FAR } });
      const ht = x.body;
      await call('POST', '/me/away/end', { token: T.pm });
      await root.query("UPDATE users SET status = 'inactive' WHERE id = ?", [OLD]); // the lead left
      x = await call('GET', '/admin/handovers/overview', { token: T.admin });
      const row = (x.body.items || []).find((i) => i.user_id === OLD && i.division_id === handling) || {};
      const team = (x.body.teams || []).find((d) => d.id === handling) || {};
      ok('item 99: overview: the inactive lead still holds work -> needs a handover (project + task counted)', x.status === 200 && row.needs_handover === true
        && row.active === false && row.projects >= 1 && row.tasks >= 1, row);
      ok('item 99: overview: per team who can take over now (managers) and others of the team (need the role first)',
        (team.managers || []).length >= 1 && !(team.managers || []).some((m) => m.id === NEW) && (team.others || []).some((m) => m.id === NEW), { m: team.managers, o: team.others });
      x = await call('GET', `/admin/handovers/preview?fromUserId=${OLD}&divisionId=${handling}`, { token: T.admin });
      ok('item 99: preview lists the project + task (nothing written)', x.status === 200 && x.body.counts.projects === 1 && x.body.counts.tasks === 1
        && x.body.items.some((i) => i.request_no === hw.requestNo || i.request_title === 'Handover screen test')
        && (await q("SELECT COUNT(*) n FROM handovers WHERE from_user_id = ?", [OLD]))[0].n === 0, x.body);
      x = await call('POST', '/admin/handovers/run', { token: T.admin, body: { fromUserId: OLD, toUserId: NEW, divisionId: handling, reason: 'Lead left' } });
      ok('item 99: run to someone without a manager role (and no role asked) -> 422, no draft left', x.status === 422 && x.body.error.code === 'SUCCESSOR_NO_ACCESS'
        && (await q("SELECT COUNT(*) n FROM handovers WHERE from_user_id = ? AND status = 'DRAFT'", [OLD]))[0].n === 0, x.body);
      x = await call('POST', '/admin/handovers/run', { token: T.admin, body: { fromUserId: OLD, toUserId: NEW, divisionId: handling } });
      ok('item 99: run without a reason -> 400', x.status === 400, x.body);
      x = await call('GET', '/admin/handovers/overview', { token: T.pm });
      const y = await call('POST', '/admin/handovers/run', { token: T.art, body: { fromUserId: OLD, toUserId: NEW, divisionId: handling, reason: 'x' } });
      ok('item 99: a manager / an artist cannot use the handover screen (403)', x.status === 403 && y.status === 403, [x.status, y.status]);
      x = await call('POST', '/admin/handovers/run', { token: T.admin, body: { fromUserId: OLD, toUserId: NEW, divisionId: handling, reason: 'Lead left the company', grantRole: 'MANAGER' } });
      const [tk] = await q('SELECT responsible_manager_id FROM tasks WHERE id = ?', [ht.id]);
      const [wm] = await q('SELECT COUNT(*) n FROM work_request_managers WHERE work_request_id = ? AND manager_user_id = ? AND released_at IS NULL', [hw.id, NEW]);
      const [gr] = await q(`SELECT COUNT(*) n FROM user_role_scopes g JOIN roles r ON r.id = g.role_id WHERE g.user_id = ? AND r.code = 'MANAGER'
                              AND g.scope_type = 'division' AND g.scope_id = ? AND g.revoked_at IS NULL`, [NEW, handling]);
      const [og] = await q('SELECT COUNT(*) n FROM user_role_scopes WHERE user_id = ? AND scope_type = \'division\' AND scope_id = ? AND revoked_at IS NULL', [OLD, handling]);
      ok('item 99: run with "give the Manager role": role given, project + task moved, the old lead\'s access to the team removed',
        x.status === 200 && x.body.status === 'COMPLETED' && x.body.roleGranted === true && x.body.itemsTransferred === 2
        && tk.responsible_manager_id === NEW && wm.n === 1 && gr.n === 1 && og.n === 0, { b: x.body, tk, wm, gr, og });
      const [sn] = await q("SELECT body FROM notifications WHERE event_code = 'ACCESS.HANDOVER_COMPLETED' AND recipient_user_id = ? ORDER BY id DESC LIMIT 1", [NEW]);
      const [pn] = await q("SELECT COUNT(*) n FROM notifications WHERE event_code = 'WORK_REQUEST.MANAGER_CHANGED' AND recipient_user_id = ? AND work_request_id = ?", [U.pmt, hw.id]);
      ok('item 99: the new manager gets the list (project + task) and the PMT is told who the manager is now', sn && /Project .*Handover screen test/.test(sn.body || '')
        && /Task .*Handover screen task/.test(sn.body || '') && pn.n === 1, { sn, pn });
      const nt = (await login('honew')).body.token;
      x = await call('GET', `/tasks/${ht.id}`, { token: nt });
      const ov = (await call('GET', '/admin/handovers/overview', { token: T.admin })).body;
      ok('item 99: the new manager opens the task; the lead has no open work left; the handover is in the history', x.status === 200
        && !ov.items.some((i) => i.user_id === OLD) && ov.history.some((h) => h.from_user_id === OLD && h.status === 'COMPLETED'), { s: x.status });
      await root.query('UPDATE work_requests SET deleted_at = UTC_TIMESTAMP(3) WHERE id = ?', [hw.id]);
      await root.query('UPDATE tasks SET deleted_at = UTC_TIMESTAMP(3) WHERE work_request_id = ?', [hw.id]);
    }

    console.log('\n-- item 84: comments pinned on an image');
    {
      const IMG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(300)]);
      const DOC = Buffer.from('%PDF-1.4\n% test file\n');
      const [{ id: PMID }] = await q("SELECT id FROM users WHERE email LIKE 'pinmgr@%' LIMIT 1");
      const [{ id: PA }] = await q("SELECT id FROM users WHERE email LIKE 'pinartist@%' LIMIT 1");
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Pin on image test', brand: 'Acme Pharma' } });
      const iw = x.body;
      await call('POST', `/work-requests/${iw.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      x = await call('POST', `/work-requests/${iw.id}/tasks`, { token: T.pm, body: { title: 'Pin image task', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } });
      const it = x.body;
      const img = (await upload(`/tasks/${it.id}/attachments`, T.pa, 'layout.png', IMG)).body;
      const doc = (await upload(`/tasks/${it.id}/attachments`, T.pa, 'notes.pdf', DOC)).body;
      x = await call('GET', `/attachments/${img.publicId}/annotations`, { token: T.pm });
      ok('item 84: an image without pins: manager may add (also internal ones)', x.status === 200 && x.body.image === true && x.body.items.length === 0
        && x.body.canAdd === true && x.body.canInternal === true, x.body);
      x = await call('POST', `/attachments/${img.publicId}/annotations`, { token: T.pm, body: { x: 25.5, y: 40, body: 'Make the logo bigger' } });
      const p1 = x.body;
      const [n1] = await q("SELECT COUNT(*) n FROM notifications WHERE event_code = 'ANNOTATION.CREATED' AND recipient_user_id = ?", [PA]);
      const [n1p] = await q("SELECT COUNT(*) n FROM notifications WHERE event_code = 'ANNOTATION.CREATED' AND recipient_user_id = ?", [U.pmt]);
      ok('item 84: manager pins #1 at 25.5 % / 40 %; the artist who uploaded it is told; the PMT is not (file not shared)',
        x.status === 201 && p1.pinNo === 1 && n1.n === 1 && n1p.n === 0, { b: x.body, n1, n1p });
      x = await call('POST', `/attachments/${img.publicId}/annotations`, { token: T.pm, body: { x: 80, y: 10, body: 'Internal: check the colour code', visibility: 'internal' } });
      const p2 = x.body;
      ok('item 84: internal pin #2', x.status === 201 && p2.pinNo === 2 && p2.visibility === 'internal', x.body);
      const bad1 = await call('POST', `/attachments/${img.publicId}/annotations`, { token: T.pm, body: { x: 120, y: 10, body: 'Off the image' } });
      const bad2 = await call('POST', `/attachments/${img.publicId}/annotations`, { token: T.pm, body: { x: 10, y: 10, body: '  ' } });
      const bad3 = await call('POST', `/attachments/${doc.publicId}/annotations`, { token: T.pm, body: { x: 10, y: 10, body: 'On a PDF' } });
      const lpdf = await call('GET', `/attachments/${doc.publicId}/annotations`, { token: T.pm });
      ok('item 84: x outside 0-100, an empty text and a pin on a PDF -> 400; a PDF says image: false', bad1.status === 400 && bad2.status === 400
        && bad3.status === 400 && lpdf.body.image === false, [bad1.status, bad2.status, bad3.status, lpdf.body]);
      x = await call('GET', `/attachments/${img.publicId}/annotations`, { token: T.pmt });
      ok('item 84: the PMT cannot see the pins of a file not shared with them (404)', x.status === 404, x.status);
      await call('POST', `/attachments/${img.publicId}/share`, { token: T.pm });
      x = await call('GET', `/attachments/${img.publicId}/annotations`, { token: T.pmt });
      ok('item 84: after sharing the PMT sees pin #1 only (not the internal one), may add but not internal', x.status === 200
        && x.body.items.map((p) => p.pinNo).join() === '1' && x.body.items[0].x === 25.5 && x.body.canAdd === true && x.body.canInternal === false, x.body);
      x = await call('POST', `/attachments/${img.publicId}/annotations`, { token: T.pmt, body: { x: 50, y: 50, body: 'Secret', visibility: 'internal' } });
      const y = await call('POST', `/attachments/${img.publicId}/annotations`, { token: T.pmt, body: { x: 50, y: 60, body: 'Please use the new tagline here' } });
      const p3 = y.body;
      const [n3] = await q("SELECT COUNT(*) n FROM notifications WHERE event_code = 'ANNOTATION.CREATED' AND body = 'Please use the new tagline here' AND recipient_user_id IN (?, ?)", [PA, PMID]);
      ok('item 84: PMT internal pin -> 403; PMT pin #3 rings the bell of the artist and the manager', x.status === 403 && y.status === 201 && p3.pinNo === 3 && n3.n === 2, [x.status, y.body, n3]);
      x = await call('POST', `/attachments/${img.publicId}/annotations`, { token: T.pa, body: { x: 5, y: 95, body: 'Done, logo is bigger now' } });
      const p4 = x.body;
      const pl = (await call('GET', `/attachments/${img.publicId}/annotations`, { token: T.pmt })).body;
      const ml = (await call('GET', `/attachments/${img.publicId}/annotations`, { token: T.pm })).body;
      const [pn] = await q("SELECT title FROM notifications WHERE event_code = 'ANNOTATION.CREATED' AND recipient_user_id = ? ORDER BY id DESC LIMIT 1", [U.pmt]);
      ok('item 84: the PMT sees the artist\'s pin as "Creative team" (no artist name), the manager sees the name', p4.pinNo === 4
        && (pl.items.find((p) => p.pinNo === 4) || {}).author.name === 'Creative team' && (ml.items.find((p) => p.pinNo === 4) || {}).author.name === 'pinartist'
        && pn && /^The creative team pinned/.test(pn.title), { pl: pl.items.map((p) => p.author), pn });
      x = await call('POST', `/annotations/${p1.publicId}/resolve`, { token: T.pa });
      const again = await call('POST', `/annotations/${p1.publicId}/resolve`, { token: T.pa });
      const rl = (await call('GET', `/attachments/${img.publicId}/annotations`, { token: T.pmt })).body;
      ok('item 84: the artist marks pin #1 done; twice -> 409; the PMT sees it done', x.status === 200 && again.status === 409
        && (rl.items.find((p) => p.pinNo === 1) || {}).resolved === true, [x.status, again.status]);
      x = await call('POST', `/annotations/${p1.publicId}/reopen`, { token: T.pmt });
      ok('item 84: the PMT opens it again', x.status === 200 && x.body.resolved === false, x.body);
      x = await call('POST', `/annotations/${p2.publicId}/resolve`, { token: T.pmt });
      ok('item 84: the PMT cannot touch an internal pin (404)', x.status === 404, x.status);
      x = await call('DELETE', `/annotations/${p1.publicId}`, { token: T.pmt });
      const del = await call('DELETE', `/annotations/${p3.publicId}`, { token: T.pmt });
      ok('item 84: the PMT cannot remove the manager\'s pin (403), removes their own', x.status === 403 && del.status === 200
        && (pl.items.find((p) => p.pinNo === 3) || {}).canDelete === true && (pl.items.find((p) => p.pinNo === 1) || {}).canDelete === false, [x.status, del.status]);
      const mf = (await call('GET', `/tasks/${it.id}/attachments`, { token: T.pm })).body.items.find((f) => f.public_id === img.publicId) || {};
      const pf = (await call('GET', `/tasks/${it.id}/attachments`, { token: T.pmt })).body.items.find((f) => f.public_id === img.publicId) || {};
      ok('item 84: the file lists count the pins each side can see (manager 3, PMT 2)', mf.pins === 3 && mf.openPins === 3 && pf.pins === 2, { m: [mf.pins, mf.openPins], p: pf.pins });
      const ev = await q("SELECT event_code, COUNT(*) n FROM audit_logs WHERE event_code LIKE 'ANNOTATION.%' GROUP BY event_code");
      const evn = Object.fromEntries(ev.map((e) => [e.event_code, Number(e.n)]));
      ok('item 84: every step logged (created 4, resolved 1, reopened 1, deleted 1); a pin is bell only (no email)', evn['ANNOTATION.CREATED'] === 4
        && evn['ANNOTATION.RESOLVED'] === 1 && evn['ANNOTATION.REOPENED'] === 1 && evn['ANNOTATION.DELETED'] === 1
        && require('../../backend/src/worker/notifications').BELL_ONLY_EVENTS.includes('ANNOTATION.CREATED'), evn);

      console.log('\n-- item 87: brand asset library');
      x = await call('GET', '/brands', { token: T.pmt });
      const ac = (x.body.items || []).find((b) => b.brand === 'Acme Pharma') || {};
      ok('item 87: brands list: the brands of my projects (no files yet); the PMT may add', x.status === 200 && ac.projects >= 1 && ac.assets === 0 && x.body.canUpload === true, x.body);
      x = await upload('/brands/assets', T.pa, 'logo.png', IMG, { brand: 'Acme Pharma', category: 'logo', title: 'Logo' });
      const al = await call('GET', '/brands', { token: T.pa });
      ok('item 87: an artist sees the library but cannot add (403)', x.status === 403 && al.status === 200 && al.body.canUpload === false, [x.status, al.body.canUpload]);
      x = await upload('/brands/assets', T.pmt, 'acme-logo.png', IMG, { brand: 'acme pharma ', category: 'logo', title: 'Main logo' });
      const a1 = x.body;
      const [row] = await q('SELECT storage_key, checksum_sha256, brand FROM brand_assets WHERE public_id = ?', [a1.publicId]);
      ok('item 87: PMT adds the logo; same spelling as the project brand; stored under brands/ with sha256', x.status === 201 && a1.brand === 'Acme Pharma'
        && /^t1\/brands\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.png$/.test(row.storage_key) && row.checksum_sha256 === sha(IMG), { b: x.body, row });
      const b1 = await upload('/brands/assets', T.pmt, 'x.png', IMG, { brand: 'Acme Pharma', category: 'poster', title: 'x' });
      const b2 = await upload('/brands/assets', T.pmt, 'fake.png', Buffer.from('not a png'), { brand: 'Acme Pharma', category: 'logo' });
      const b3 = await upload('/brands/assets', T.pmt, 'x.png', IMG, { category: 'logo' });
      ok('item 87: a bad category / no brand -> 400; a fake image -> 422 (same checks as project files)', b1.status === 400 && b2.status === 422 && b3.status === 400, [b1.status, b2.status, b3.status]);
      x = await upload('/brands/assets', T.pm, 'brand-guide.pdf', DOC, { brand: 'Acme Pharma', category: 'guideline', title: 'Brand guide 2026', description: 'Colours and fonts' });
      const a2 = x.body;
      x = await call('GET', `/brands/assets?brand=${encodeURIComponent('ACME PHARMA')}`, { token: T.pa });
      ok('item 87: the artist opens the brand (any case): logo first, then the guide; cannot change them', x.status === 200 && x.body.items.length === 2
        && x.body.items[0].title === 'Main logo' && x.body.items[1].category === 'guideline' && x.body.items.every((i) => i.canEdit === false), x.body);
      const dl = await fetch(`${base}/brand-assets/${a1.publicId}/download`, { headers: { Authorization: `Bearer ${T.pa}` } });
      const got = Buffer.from(await dl.arrayBuffer());
      const pv = await fetch(`${base}/brand-assets/${a1.publicId}/download?inline=1`, { headers: { Authorization: `Bearer ${T.pa}` } });
      await pv.arrayBuffer();
      const [dla] = await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code = 'DATA.ATTACHMENT_DOWNLOADED' AND resource_type = 'brand_asset' AND resource_id = ?",
        [String((await q('SELECT id FROM brand_assets WHERE public_id = ?', [a1.publicId]))[0].id)]);
      ok('item 87: download (same bytes) + preview (inline image), both logged', dl.status === 200 && got.equals(IMG) && /^attachment;/.test(dl.headers.get('content-disposition'))
        && pv.status === 200 && /^inline;/.test(pv.headers.get('content-disposition')) && dla.n === 2, { s: dl.status, p: pv.status, dla });
      x = await call('PATCH', `/brand-assets/${a1.publicId}`, { token: T.pa, body: { title: 'Hacked' } });
      const y2 = await call('PATCH', `/brand-assets/${a1.publicId}`, { token: T.pm, body: { title: 'Main logo (colour)' } });
      const y3 = await call('PATCH', `/brand-assets/${a1.publicId}`, { token: T.pm, body: { title: 'Main logo (colour)' } });
      ok('item 87: the artist cannot rename (403); the manager can; nothing changed -> 409', x.status === 403 && y2.status === 200 && y3.status === 409, [x.status, y2.status, y3.status]);
      x = await call('DELETE', `/brand-assets/${a2.publicId}`, { token: T.pmt2 });
      const y4 = await call('DELETE', `/brand-assets/${a1.publicId}`, { token: T.pmt, body: { reason: 'Old logo' } });
      const left = (await call('GET', '/brands/assets?brand=Acme%20Pharma', { token: T.pmt })).body;
      ok('item 87: another PMT cannot remove the manager\'s file (403); the PMT removes their own; one file left', x.status === 403 && y4.status === 200
        && left.items.length === 1 && left.items[0].title === 'Brand guide 2026', [x.status, y4.status, left.items.length]);
      x = await call('GET', '/brands?q=acme', { token: T.pmt2 });
      const ev2 = await q("SELECT event_code, COUNT(*) n FROM audit_logs WHERE event_code LIKE 'BRAND_ASSET.%' GROUP BY event_code");
      const e2 = Object.fromEntries(ev2.map((e) => [e.event_code, Number(e.n)]));
      ok('item 87: search finds the brand with 1 file; logged (2 added, 1 changed, 1 removed)', x.status === 200
        && (x.body.items.find((b) => b.brand === 'Acme Pharma') || {}).assets === 1 && e2['BRAND_ASSET.UPLOADED'] === 2 && e2['BRAND_ASSET.UPDATED'] === 1
        && e2['BRAND_ASSET.REMOVED'] === 1, { items: x.body.items, e2 });
      await root.query('UPDATE work_requests SET deleted_at = UTC_TIMESTAMP(3) WHERE id = ?', [iw.id]);
      await root.query('UPDATE tasks SET deleted_at = UTC_TIMESTAMP(3) WHERE work_request_id = ?', [iw.id]);
    }

    console.log('\n-- old files not brought over: "File not available" + Upload again (user 2026-12-15)');
    {
      const IMG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(120)]);
      const [{ id: PA }] = await q("SELECT id FROM users WHERE email LIKE 'pinartist@%' LIMIT 1");
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Old file test' } });
      const ow = x.body;
      await call('POST', `/work-requests/${ow.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      x = await call('POST', `/work-requests/${ow.id}/tasks`, { token: T.pm, body: { title: 'Old file task', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } });
      const ot = x.body;
      const [ins] = await root.query(`INSERT INTO attachments (tenant_id, public_id, work_request_id, task_id, purpose, original_name, storage_key, mime_type, size_bytes,
                          upload_status, uploaded_by, uploader_side, shared_with_pmt, source) VALUES (1, UUID(), ?, ?, 'submission', 'old-artwork.png', 'legacy/OldProject/task/V1/old-artwork.png', 'image/png', 10, 'UPLOADED', ?, 'artist', 1, 'migration')`,
      [ow.id, ot.id, PA]);
      const [{ public_id: OP }] = await q('SELECT public_id FROM attachments WHERE id = ?', [ins.insertId]);
      const ml = (await call('GET', `/tasks/${ot.id}/attachments`, { token: T.pm })).body;
      const pl = (await call('GET', `/tasks/${ot.id}/attachments`, { token: T.pmt })).body;
      const al = (await call('GET', `/tasks/${ot.id}/attachments`, { token: T.pa })).body;
      const mf = ml.items.find((f) => f.public_id === OP) || {};
      ok('old file without its bytes: listed as missing (no storage path sent); manager, PMT and (item 188) the artist may upload again',
        mf.missing === true && !('storage_key' in mf) && ml.canReupload === true && (pl.items.find((f) => f.public_id === OP) || {}).missing === true
        && pl.canReupload === true && al.canReupload === true, { mf, m: ml.canReupload, p: pl.canReupload, a: al.canReupload });
      const before = (await q('SELECT COUNT(*) n FROM error_logs'))[0].n;
      x = await call('GET', `/attachments/${OP}/download`, { token: T.pm });
      ok('download of a missing old file -> 410 FILE_MISSING (no error log row)', x.status === 410 && x.body.error.code === 'FILE_MISSING'
        && (await q('SELECT COUNT(*) n FROM error_logs'))[0].n === before, x.body);
      x = await upload(`/attachments/${OP}/reupload`, T.pa, 'old-artwork.pdf', Buffer.from('%PDF-1.4\n'));
      const y = await upload(`/attachments/${OP}/reupload`, T.pm, 'old-artwork.pdf', Buffer.from('%PDF-1.4\n'));
      const z = await upload(`/attachments/${OP}/reupload`, T.pm, 'fake.png', Buffer.from('not a png'));
      ok('upload again: artist allowed (item 188, wrong type 400 not 403); another file type 400; fake content 422', x.status === 400 && y.status === 400 && z.status === 422, [x.status, y.status, z.status]);
      x = await upload(`/attachments/${OP}/reupload`, T.pmt, 'my copy.png', IMG);
      const [row] = await q('SELECT original_name, storage_key, checksum_sha256, size_bytes FROM attachments WHERE id = ?', [ins.insertId]);
      const dl = await fetch(`${base}/attachments/${OP}/download`, { headers: { Authorization: `Bearer ${T.pm}` } });
      const got = Buffer.from(await dl.arrayBuffer());
      const ml2 = (await call('GET', `/tasks/${ot.id}/attachments`, { token: T.pm })).body.items.find((f) => f.public_id === OP) || {};
      ok('PMT uploads it again: same record + name, new bytes stored, downloads, no longer missing', x.status === 200 && x.body.reuploaded === true
        && row.original_name === 'old-artwork.png' && row.storage_key === 'legacy/OldProject/task/V1/old-artwork.png' && Number(row.size_bytes) === IMG.length
        && dl.status === 200 && got.equals(IMG) && ml2.missing === false, { b: x.body, row, s: dl.status });
      x = await upload(`/attachments/${OP}/reupload`, T.pm, 'old-artwork.png', IMG);
      const [lg] = await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'ATTACHMENT.UPLOADED' AND entity_id = ? AND after_data LIKE '%reupload%'", [ins.insertId]);
      ok('a file that is there already cannot be replaced (409); the upload again is logged', x.status === 409 && lg.n === 1, [x.status, lg]);
      // item 188: the artist uploads a missing old file of their own task again (logged with the ARTIST role)
      const [ins2] = await root.query(`INSERT INTO attachments (tenant_id, public_id, work_request_id, task_id, purpose, original_name, storage_key, mime_type, size_bytes,
                          upload_status, uploaded_by, uploader_side, shared_with_pmt, source) VALUES (1, UUID(), ?, ?, 'submission', 'old-artwork-2.png', 'legacy/OldProject/task/V2/old-artwork-2.png', 'image/png', 10, 'UPLOADED', ?, 'artist', 1, 'migration')`,
      [ow.id, ot.id, PA]);
      const [{ public_id: OP2 }] = await q('SELECT public_id FROM attachments WHERE id = ?', [ins2.insertId]);
      x = await upload(`/attachments/${OP2}/reupload`, T.pa, 'artist copy.png', IMG);
      const [lg2] = await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'ATTACHMENT.UPLOADED' AND entity_id = ? AND actor_role_code = 'ARTIST' AND after_data LIKE '%reupload%'", [ins2.insertId]);
      const al2 = ((await call('GET', `/tasks/${ot.id}/attachments`, { token: T.pa })).body.items || []).find((f) => f.public_id === OP2) || {};
      ok('188: the artist uploads an old file again: 200, no longer missing, logged as ARTIST', x.status === 200 && x.body.reuploaded === true && al2.missing === false && lg2.n === 1, { b: x.body, lg2, al2 });

      // item 191: big files in parts (upload) and Range (download)
      {
        const PART = 5 * 1024 * 1024;
        const BIG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(PART + 4096 - 8)]);
        const putPart = async (id, offset, bytes, tok = T.pm) => {
          const res = await fetch(`${base}/uploads/${id}/chunk?offset=${offset}`, { method: 'PUT', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/octet-stream' }, body: bytes });
          let json = null; try { json = await res.json(); } catch (_) { /* empty */ }
          return { status: res.status, body: json };
        };
        let s1 = await call('POST', '/uploads', { token: T.pm, body: { name: 'big.png', size: BIG.length, fingerprint: 'big.png|1|2' } });
        const U = s1.body.uploadId;
        const [st] = await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'ATTACHMENT.UPLOAD_STARTED' AND entity_public_id = ?", [U]);
        ok('191: start an upload in parts: 201, part size 5 MB, nothing received yet, logged', s1.status === 201 && s1.body.chunkBytes === PART && s1.body.receivedBytes === 0 && st.n === 1, s1.body);
        const bad1 = await call('POST', '/uploads', { token: T.pm, body: { name: 'evil.exe', size: 10 } });
        const bad2 = await call('POST', '/uploads', { token: T.pm, body: { name: 'huge.png', size: 101 * 1024 * 1024 } });
        ok('191: refused before any byte: wrong type 422, over 100 MB 413', bad1.status === 422 && bad2.status === 413, [bad1.status, bad2.status]);
        let x1 = await putPart(U, 0, BIG.subarray(0, PART));
        const dup = await putPart(U, 0, BIG.subarray(0, PART));
        const gap = await putPart(U, PART + 100, BIG.subarray(PART + 100));
        ok('191: part 1 saved; the same part again is fine; a part at the wrong place -> 409 with the bytes the server has',
          x1.status === 200 && x1.body.receivedBytes === PART && dup.status === 200 && dup.body.receivedBytes === PART
          && gap.status === 409 && gap.body.error.code === 'CHUNK_OFFSET' && gap.body.error.details.receivedBytes === PART, [x1.body, dup.body, gap.body]);
        const other = await putPart(U, PART, BIG.subarray(PART), T.pmt);
        const st2 = await call('GET', `/uploads/${U}`, { token: T.pm });
        ok('191: someone else cannot add to the upload (404); the owner sees how far it is', other.status === 404 && st2.status === 200 && st2.body.receivedBytes === PART, [other.status, st2.body]);
        const again = await call('POST', '/uploads', { token: T.pm, body: { name: 'big.png', size: BIG.length, fingerprint: 'big.png|1|2' } });
        ok('191: the same file chosen again goes on from the last part', again.status === 201 && again.body.uploadId === U && again.body.receivedBytes === PART, again.body);
        const early = await call('POST', `/tasks/${ot.id}/attachments`, { token: T.pm, body: {}, headers: { 'X-Upload-Id': U } });
        ok('191: saving before all parts came -> 409 UPLOAD_INCOMPLETE', early.status === 409 && early.body.error.code === 'UPLOAD_INCOMPLETE', early.body);
        x1 = await putPart(U, PART, BIG.subarray(PART));
        const steal = await call('POST', `/tasks/${ot.id}/attachments`, { token: T.pmt, body: {}, headers: { 'X-Upload-Id': U } });
        const fin = await call('POST', `/tasks/${ot.id}/attachments`, { token: T.pm, body: {}, headers: { 'X-Upload-Id': U } });
        const [att] = fin.body && fin.body.publicId ? await q('SELECT id, size_bytes, checksum_sha256 FROM attachments WHERE public_id = ?', [fin.body.publicId]) : [{}];
        const [lgU] = await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'ATTACHMENT.UPLOADED' AND entity_id = ? AND after_data LIKE '%in_parts%'", [att.id || 0]);
        const [ses] = await q('SELECT status FROM upload_sessions WHERE public_id = ?', [U]);
        ok('191: last part -> complete; another person cannot use it; the owner saves it through the normal route (checks + log), used once',
          x1.status === 200 && x1.body.status === 'COMPLETE' && steal.status !== 201 && fin.status === 201 && Number(att.size_bytes) === BIG.length
          && att.checksum_sha256 === crypto.createHash('sha256').update(BIG).digest('hex') && lgU.n === 1 && ses.status === 'USED', { steal: steal.status, fin: fin.body, att, lgU, ses });
        const twice = await call('POST', `/tasks/${ot.id}/attachments`, { token: T.pm, body: {}, headers: { 'X-Upload-Id': U } });
        ok('191: the same upload cannot be saved twice (409)', twice.status === 409 && twice.body.error.code === 'UPLOAD_USED', twice.body);
        // the content check still runs on a file sent in parts
        const fk = await call('POST', '/uploads', { token: T.pm, body: { name: 'fake.png', size: 9 } });
        await putPart(fk.body.uploadId, 0, Buffer.from('not a png'));
        const fkS = await call('POST', `/tasks/${ot.id}/attachments`, { token: T.pm, body: {}, headers: { 'X-Upload-Id': fk.body.uploadId } });
        ok('191: a fake file sent in parts is refused like any upload (422)', fkS.status === 422, fkS.body);
        // cancel + clean-up job
        const c1 = await call('POST', '/uploads', { token: T.pm, body: { name: 'stop.png', size: 20 } });
        await putPart(c1.body.uploadId, 0, BIG.subarray(0, 10));
        const cx = await call('DELETE', `/uploads/${c1.body.uploadId}`, { token: T.pm });
        const [lgC] = await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'ATTACHMENT.UPLOAD_CANCELLED' AND entity_public_id = ?", [c1.body.uploadId]);
        ok('191: cancel: parts deleted, logged', cx.status === 200 && cx.body.status === 'CANCELLED' && lgC.n === 1
          && !fs.existsSync(path.join(UPLOAD_DIR, '.tmp', `${c1.body.uploadId}.chunks`)), { cx: cx.body, lgC });
        const e1 = await call('POST', '/uploads', { token: T.pm, body: { name: 'old.png', size: 20 } });
        await putPart(e1.body.uploadId, 0, BIG.subarray(0, 10));
        await root.query('UPDATE upload_sessions SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 HOUR WHERE public_id = ?', [e1.body.uploadId]);
        const late = await putPart(e1.body.uploadId, 10, BIG.subarray(10, 20));
        const jr = await require('../../backend/src/worker/jobs').upload_cleanup();
        const [es] = await q('SELECT status FROM upload_sessions WHERE public_id = ?', [e1.body.uploadId]);
        ok('191: an upload older than a day takes no more parts; job upload_cleanup deletes its parts (EXPIRED)',
          late.status === 409 && jr.summary.expired >= 1 && es.status === 'EXPIRED' && !fs.existsSync(path.join(UPLOAD_DIR, '.tmp', `${e1.body.uploadId}.chunks`)), { late: late.body, jr, es });
        // download in parts (Range): 206 + Content-Range, logged once (first part only)
        const dlog = async () => (await q("SELECT COUNT(*) n FROM data_access_logs WHERE resource_type = 'attachment' AND resource_id = ?", [att.id || 0]))[0].n;
        const n0 = await dlog();
        const r1 = await fetch(`${base}/attachments/${fin.body.publicId}/download`, { headers: { Authorization: `Bearer ${T.pm}`, Range: `bytes=0-${PART - 1}` } });
        const b1 = Buffer.from(await r1.arrayBuffer());
        const n1 = await dlog();
        const r2 = await fetch(`${base}/attachments/${fin.body.publicId}/download`, { headers: { Authorization: `Bearer ${T.pm}`, Range: `bytes=${PART}-${PART * 2 - 1}` } });
        const b2 = Buffer.from(await r2.arrayBuffer());
        const n2 = await dlog();
        const r3 = await fetch(`${base}/attachments/${fin.body.publicId}/download`, { headers: { Authorization: `Bearer ${T.pm}`, Range: `bytes=${BIG.length}-` } });
        ok('191: download in parts: 206 with Content-Range, the parts join to the file, logged once, a part past the end 416',
          r1.status === 206 && r1.headers.get('content-range') === `bytes 0-${PART - 1}/${BIG.length}` && r1.headers.get('accept-ranges') === 'bytes'
          && r2.status === 206 && Buffer.concat([b1, b2]).equals(BIG) && n1 === n0 + 1 && n2 === n1 && r3.status === 416
          && r1.headers.get('x-checksum-sha256') === att.checksum_sha256, { s: [r1.status, r2.status, r3.status], cr: r1.headers.get('content-range'), n0, n1, n2 });
      }

      // item 193: each side uploads only in its own places
      {
        const PNG1 = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(64)]);
        const blk = async (reason) => (await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'ATTACHMENT.UPLOAD_FAILED' AND metadata LIKE ?", [`%${reason}%`]))[0].n;
        const b0 = await blk('wrong_side_area');
        const p1 = await upload(`/tasks/${ot.id}/attachments`, T.pmt, 'mine.png', PNG1, {});
        const p2 = await upload(`/tasks/${ot.id}/attachments`, T.pmt, 'mine.png', PNG1, { purpose: 'pmt_upload' });
        const a1 = await upload(`/work-requests/${ow.id}/attachments`, T.pa, 'art.png', PNG1, {});
        const m1 = await upload(`/work-requests/${ow.id}/attachments`, T.pm, 'mgr.png', PNG1, { purpose: 'other' });
        const okP = await upload(`/work-requests/${ow.id}/attachments`, T.pmt, 'brief2.png', PNG1, { purpose: 'pmt_upload' });
        const okA = await upload(`/tasks/${ot.id}/attachments`, T.pa, 'work.png', PNG1, { purpose: 'other' });
        const b1 = await blk('wrong_side_area');
        // item 201: the creative team now adds project ASSETS too ('other' with no task); the PMT still adds no output on a task
        ok('193/201: PMT cannot add files on the task (403, logged); artist / manager add project assets; each in their own place works',
          p1.status === 403 && p2.status === 403 && a1.status === 201 && m1.status === 201 && okP.status === 201 && okA.status === 201 && b1 === b0 + 2,
          [p1.status, p2.status, a1.status, m1.status, okP.status, okA.status, b0, b1]);
        // reference files: only the person who asked the change
        const [cr] = await root.query(`INSERT INTO change_requests (tenant_id, public_id, change_no, task_id, work_request_id, revision_id, origin, requested_by, reason, status)
          SELECT 1, UUID(), 'CR-TEST-193', ?, ?, (SELECT id FROM task_revisions WHERE task_id = ? ORDER BY revision_no DESC LIMIT 1), 'pmt_review', ?, 'test change 193', 'OPEN'`, [ot.id, ow.id, ot.id, U.pmt]).catch((e) => [{ err: e.message }]);
        if (cr.err) ok('193: test change row', false, cr.err);
        else {
          const r1 = await upload(`/tasks/${ot.id}/attachments`, T.pmt, 'ref.png', PNG1, { purpose: 'change_reference', changeRequestId: String(cr.insertId) });
          const r2 = await upload(`/tasks/${ot.id}/attachments`, T.pm, 'ref.png', PNG1, { purpose: 'change_reference', changeRequestId: String(cr.insertId) });
          const r3 = await upload(`/tasks/${ot.id}/attachments`, T.pa, 'ref.png', PNG1, { purpose: 'change_reference', changeRequestId: String(cr.insertId) });
          const r4 = await upload(`/tasks/${ot.id}/attachments`, T.pmt, 'ref.png', PNG1, { purpose: 'change_reference' });
          ok('201: change assets: the requester, the manager and the artist add them (201); without the change 400',
            r1.status === 201 && r2.status === 201 && r3.status === 201 && r4.status === 400, [r1.status, r2.status, r3.status, r4.status]);
          await root.query('UPDATE change_requests SET deleted_at = UTC_TIMESTAMP(3) WHERE id = ?', [cr.insertId]).catch(() => {});
        }
      }

      // item 201: assets from a task page stay PROJECT assets; the task page lists them (?with=project_assets); the requester sees
      // a team asset only after the manager shares it
      {
        const PNG2 = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(64)]);
        const x1 = await upload(`/tasks/${ot.id}/attachments`, T.pa, 'asset-art.png', PNG2, { assetOf: 'project' });
        const x2 = await upload(`/tasks/${ot.id}/attachments`, T.pmt, 'asset-pmt.png', PNG2, { assetOf: 'project' });
        const x3 = await upload(`/tasks/${ot.id}/attachments`, T.pa, 'asset-bad.png', PNG2, { assetOf: 'task' });
        const x4 = await upload(`/tasks/${ot.id}/attachments`, T.pa, 'asset-bad.png', PNG2, { assetOf: 'project', purpose: 'submission' });
        const rows = await q('SELECT original_name, task_id, purpose, uploader_side, shared_with_pmt FROM attachments WHERE original_name IN (?, ?) AND work_request_id = ? ORDER BY id', ['asset-art.png', 'asset-pmt.png', ow.id]);
        const [lg] = await q("SELECT JSON_UNQUOTE(JSON_EXTRACT(after_data, '$.asset_of')) AS a FROM audit_logs WHERE event_code = 'ATTACHMENT.UPLOADED' AND entity_label = 'asset-art.png' ORDER BY id DESC LIMIT 1");
        ok('201: a task page adds PROJECT assets (no task, artist = other not shared, requester = pmt_upload shared), logged asset_of; wrong assetOf / purpose 400',
          x1.status === 201 && x2.status === 201 && x3.status === 400 && x4.status === 400 && rows.length === 2
          && rows.every((r) => r.task_id === null) && rows[0].purpose === 'other' && Number(rows[0].shared_with_pmt) === 0
          && rows[1].purpose === 'pmt_upload' && Number(rows[1].shared_with_pmt) === 1 && lg && lg.a === 'project', { s: [x1.status, x2.status, x3.status, x4.status], rows, lg });
        const la = await call('GET', `/tasks/${ot.id}/attachments?with=project_assets`, { token: T.pa });
        const lp = await call('GET', `/tasks/${ot.id}/attachments?with=project_assets`, { token: T.pmt });
        const ln = await call('GET', `/tasks/${ot.id}/attachments`, { token: T.pa });
        const names = (r) => (r.body.items || []).map((f) => f.original_name);
        ok('201: task page lists the project assets (artist: both; requester: only its own until shared); without ?with only the task files',
          la.status === 200 && names(la).includes('asset-art.png') && names(la).includes('asset-pmt.png')
          && lp.status === 200 && names(lp).includes('asset-pmt.png') && !names(lp).includes('asset-art.png') && !names(ln).includes('asset-pmt.png'),
          { a: names(la), p: names(lp), n: names(ln) });
      }

      // item 204 (user 2026-12-29): every asset of the project on every task / change page (change assets tagged with their number +
      // task), the creative user filter and the PMT-name search on Projects / Tasks / Changes / Pinned
      {
        const PNG3 = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(64)]);
        // the test change of item 193 (one change per revision): brought back for this check, removed again after
        const [[c193]] = await root.query("SELECT id FROM change_requests WHERE change_no = 'CR-TEST-193' AND task_id = ?", [ot.id]);
        const cr = c193 ? { insertId: c193.id } : { err: 'no CR-TEST-193 row' };
        if (c193) await root.query('UPDATE change_requests SET deleted_at = NULL WHERE id = ?', [c193.id]);
        if (cr.err) ok('204: test change row', false, cr.err);
        else {
          const up = await upload(`/tasks/${ot.id}/attachments`, T.pmt, 'ref-204.png', PNG3, { purpose: 'change_reference', changeRequestId: String(cr.insertId) });
          const mine = await call('GET', `/tasks/${ot.id}/attachments?with=project_assets`, { token: T.pa });
          const f = (mine.body.items || []).find((x) => x.original_name === 'ref-204.png');
          const [other] = await q('SELECT id FROM tasks WHERE work_request_id = ? AND id <> ? AND deleted_at IS NULL ORDER BY id LIMIT 1', [ow.id, ot.id]);
          const oth = other ? await call('GET', `/tasks/${other.id}/attachments?with=project_assets`, { token: T.pm }) : null;
          const seen = !other || (oth.body.items || []).some((x) => x.original_name === 'ref-204.png');
          const dl = up.body && up.body.publicId ? await fetch(`${base}/attachments/${up.body.publicId}/download`, { headers: { Authorization: `Bearer ${T.pa}` } }) : { status: 0 };
          ok('204: a change asset is listed with its change number + task on the task page (and on the other tasks of the project), downloads',
            up.status === 201 && f && Number(f.change_revision_no) >= 1 && f.change_task_title && seen && dl.status === 200,
            { up: up.status, f, other: other && other.id, seen, dl: dl.status });
          await root.query('UPDATE change_requests SET deleted_at = UTC_TIMESTAMP(3) WHERE id = ?', [cr.insertId]).catch(() => {});
        }
        const [pu] = await q('SELECT u.name FROM work_requests w JOIN users u ON u.id = w.requester_user_id WHERE w.id = ?', [ow.id]);
        const word = pu.name.split(' ')[0];
        const sw = await call('GET', `/work-requests?limit=200&q=${encodeURIComponent(word)}`, { token: T.pm });
        const stk = await call('GET', `/tasks?limit=200&q=${encodeURIComponent(word)}`, { token: T.pm });
        ok('204: search by the PMT name finds the project and its task', sw.status === 200 && (sw.body.items || []).some((x) => Number(x.id) === Number(ow.id))
          && stk.status === 200 && (stk.body.items || []).some((x) => Number(x.id) === Number(ot.id)), { word, s: [sw.status, stk.status] });
        const [as] = await q('SELECT assignee_user_id AS u FROM task_assignments WHERE task_id = ? ORDER BY id DESC LIMIT 1', [ot.id]);
        const fo = await call('GET', '/work-requests/filter-options', { token: T.pm });
        const mt = as ? await call('GET', `/tasks?limit=200&memberId=${as.u}`, { token: T.pm }) : null;
        const mw = as ? await call('GET', `/work-requests?limit=200&memberId=${as.u}`, { token: T.pm }) : null;
        const none = await call('GET', `/tasks?limit=200&memberId=${U.pmt}`, { token: T.pm });
        ok('204: creative user filter: team members listed; tasks / projects they worked on; nobody else\'s',
          fo.status === 200 && Array.isArray(fo.body.members) && fo.body.members.length > 0 && as && mt.status === 200
          && (mt.body.items || []).some((x) => Number(x.id) === Number(ot.id)) && (mw.body.items || []).some((x) => Number(x.id) === Number(ow.id))
          && none.status === 200 && (none.body.items || []).length === 0, { fo: fo.body.members, m: mt && mt.status, none: (none.body.items || []).length });
        // item 206: My Team -> a member: everything of one person (worked on by them, or asked for by them)
        const [rq] = await q('SELECT requester_user_id AS u FROM work_requests WHERE id = ?', [ow.id]);
        const pw = as ? await call('GET', `/work-requests?limit=200&personId=${as.u}`, { token: T.pm }) : null;
        const pt2 = as ? await call('GET', `/tasks?limit=200&personId=${as.u}`, { token: T.pm }) : null;
        const pr = await call('GET', `/work-requests?limit=200&personId=${rq.u}`, { token: T.pm });
        const prt = await call('GET', `/tasks?limit=200&personId=${rq.u}`, { token: T.pm });
        ok('206: personId lists the projects / tasks a person works on and the ones a requester asked for',
          pw && pw.status === 200 && (pw.body.items || []).some((x) => Number(x.id) === Number(ow.id)) && (pt2.body.items || []).some((x) => Number(x.id) === Number(ot.id))
          && pr.status === 200 && (pr.body.items || []).some((x) => Number(x.id) === Number(ow.id)) && (prt.body.items || []).some((x) => Number(x.id) === Number(ot.id)),
          { s: [pw && pw.status, pt2 && pt2.status, pr.status, prt.status] });
        // item 207 (user 2026-12-29): an artist of the project's team without a task in it opens the project from My Team, read only
        {
          const [wd] = await q('SELECT handling_division_id AS d FROM work_requests WHERE id = ?', [ow.id]);
          await mkUser('peekart', 'ARTIST', 'division', wd.d); const TK = (await login('peekart')).body.token;
          const [od] = await q('SELECT id FROM divisions WHERE id <> ? AND id NOT IN (SELECT handling_division_id FROM tasks WHERE work_request_id = ?) ORDER BY id LIMIT 1', [wd.d, ow.id]);
          await mkUser('peekout', 'ARTIST', 'division', od.id); const TO = (await login('peekout')).body.token;
          const pg = await call('GET', `/work-requests/${ow.id}`, { token: TK });
          const tk = await call('GET', `/tasks/${ot.id}`, { token: TK });
          const lst = await call('GET', '/work-requests?limit=200', { token: TK });
          const tp = await call('GET', '/team/projects?status=all&limit=200', { token: TK });
          const fl = await call('GET', `/work-requests/${ow.id}/attachments`, { token: TK });
          const [outF] = await q("SELECT public_id FROM attachments WHERE work_request_id = ? AND task_id = ? AND purpose = 'other' AND deleted_at IS NULL ORDER BY id LIMIT 1", [ow.id, ot.id]);
          const [asF] = await q("SELECT public_id FROM attachments WHERE work_request_id = ? AND task_id IS NULL AND purpose = 'pmt_upload' AND deleted_at IS NULL ORDER BY id LIMIT 1", [ow.id]);
          const dOut = outF ? await fetch(`${base}/attachments/${outF.public_id}/download`, { headers: { Authorization: `Bearer ${TK}` } }) : { status: 0 };
          const dAs = asF ? await fetch(`${base}/attachments/${asF.public_id}/download`, { headers: { Authorization: `Bearer ${TK}` } }) : { status: 0 };
          const cm = await call('GET', `/work-requests/${ow.id}/comments`, { token: TK });
          const cw = await call('POST', `/work-requests/${ow.id}/comments`, { token: TK, body: { body: 'peek', visibility: 'internal' } });
          const ac = await call('GET', `/work-requests/${ow.id}/activity`, { token: TK });
          const out = await call('GET', `/work-requests/${ow.id}`, { token: TO });
          const outRow = (fl.body.items || []).find((f) => outF && f.public_id === outF.public_id);
          ok('207: team artist opens the team project read only (tasks closed, output names only, assets + comments read), not in Projects; others 403',
            pg.status === 200 && pg.body.team_peek === true && pg.body.view_only === true && (pg.body.tasks || []).every((x) => x.can_open === false)
            && tk.status === 403 && !(lst.body.items || []).some((x) => Number(x.id) === Number(ow.id))
            && (tp.body.items || []).some((x) => Number(x.id) === Number(ow.id) && x.can_open === true)
            && fl.status === 200 && outRow && outRow.name_only === true && !outRow.downloadPath && dOut.status === 403 && dAs.status === 200
            && cm.status === 200 && cw.status === 403 && ac.status === 200 && out.status === 403,
            { pg: [pg.status, pg.body.team_peek, pg.body.view_only], tk: tk.status, tp: tp.status, fl: fl.status, outRow, d: [dOut.status, dAs.status], c: [cm.status, cw.status], ac: ac.status, out: out.status });
          // item 208 (user 2026-12-29): on a teammate's page the artist gets all the teammate's tasks (locked) and projects
          const [mate] = await q(`SELECT ta.assignee_user_id AS u FROM task_assignments ta JOIN user_role_scopes g ON g.user_id = ta.assignee_user_id
              AND g.scope_type = 'division' AND g.scope_id = ? AND g.revoked_at IS NULL JOIN roles r ON r.id = g.role_id AND r.code = 'ARTIST'
             WHERE ta.task_id = ? ORDER BY ta.id LIMIT 1`, [wd.d, ot.id]);
          const mt2 = mate ? await call('GET', `/tasks?limit=200&personId=${mate.u}`, { token: TK }) : null;
          const mw2 = mate ? await call('GET', `/work-requests?limit=200&personId=${mate.u}`, { token: TK }) : null;
          const mo = mate ? await call('GET', `/tasks?limit=200&personId=${mate.u}`, { token: TO }) : null;
          const row = mt2 && (mt2.body.items || []).find((x) => Number(x.id) === Number(ot.id));
          ok('208: artist on a teammate page: the teammate\'s tasks listed locked (can_open false) + their projects; not for another team',
            mate && mt2.status === 200 && row && row.can_open === false && (mw2.body.items || []).some((x) => Number(x.id) === Number(ow.id))
            && mo.status === 200 && !(mo.body.items || []).some((x) => Number(x.id) === Number(ot.id)),
            { mate, row: row && row.can_open, n: mt2 && mt2.body.total, w: mw2 && mw2.body.total, mo: mo && mo.body.total });
          // item 209: a number of My Team clicked -> the list holds exactly that many (manager viewer)
          if (mate) {
            const mp = await call('GET', `/team/members/${mate.u}`, { token: T.pm });
            const cnt = async (show) => (await call('GET', `/tasks?limit=1&personId=${mate.u}&show=${show}`, { token: T.pm })).body.total;
            const got = {}; for (const k of ['tasks_running', 'changes_running', 'in_review', 'overdue']) got[k] = await cnt(k);
            const tr = await call('GET', `/tasks?limit=200&personId=${mate.u}&show=tasks_running&kind=task`, { token: T.pm });
            ok('209: My Team numbers = the filtered lists (tasks / changes running, in review, overdue)', mp.status === 200
              && ['tasks_running', 'changes_running', 'in_review', 'overdue'].every((k) => Number(got[k]) === Number(mp.body[k]))
              && tr.status === 200 && Number(tr.body.total) === Number(mp.body.tasks_running), { got, m: mp.body && { t: mp.body.tasks_running, c: mp.body.changes_running, r: mp.body.in_review, o: mp.body.overdue } });
          }
          // item 211 (user 2026-12-29 TSK-LEG-4029 shown twice): an old task with two people at once = one row, both names
          {
            const [act] = await q(`SELECT a.task_id, a.revision_id, a.assignee_user_id AS u, t.task_no FROM task_assignments a JOIN tasks t ON t.id = a.task_id
                                   WHERE a.status IN ('PENDING','ACCEPTED') AND t.deleted_at IS NULL AND a.assignee_user_id <> ? ORDER BY a.id LIMIT 1`, [U.other]);
            const ins = act ? await root.query(`INSERT INTO task_assignments (tenant_id, task_id, revision_id, assignee_user_id, assignment_role, status, assigned_by, assigned_at)
                                                VALUES (1, ?, ?, ?, 'artist', 'PENDING', ?, UTC_TIMESTAMP(3))`, [act.task_id, act.revision_id, U.other, U.other]).then(([r]) => r.insertId).catch((e) => e.message) : 'no task';
            const lt2 = act ? await call('GET', `/tasks?limit=200&q=${encodeURIComponent(act.task_no)}`, { token: T.admin }) : null;
            if (Number(ins)) await root.query("UPDATE task_assignments SET status = 'RELEASED', released_at = UTC_TIMESTAMP(3) WHERE id = ?", [ins]).catch(() => {});
            const rows2 = lt2 ? (lt2.body.items || []).filter((x) => Number(x.id) === Number(act.task_id)) : [];
            const [on] = await q('SELECT name FROM users WHERE id = ?', [U.other]);
            ok('211: a task with two people at once is listed once, with both names', Number(ins) > 0 && lt2.status === 200 && rows2.length === 1
              && String(rows2[0].assignee_name || '').includes(on.name) && String(rows2[0].assignee_name || '').includes(','), { ins, n: rows2.length, name: rows2[0] && rows2[0].assignee_name });
          }
        }
      }

      // item 194: a manager of another team who works on a task (sister vertical, e.g. a Content manager doing a Graphic task)
      {
        const before = await call('GET', `/tasks/${ot.id}`, { token: T.other });
        const [rv] = await q('SELECT id FROM task_revisions WHERE task_id = ? ORDER BY revision_no DESC LIMIT 1', [ot.id]);
        await root.query(`INSERT INTO task_assignments (tenant_id, task_id, revision_id, assignee_user_id, assignment_role, status, assigned_by, assigned_at)
                          VALUES (1, ?, ?, ?, 'artist', 'COMPLETED', ?, UTC_TIMESTAMP(3))`, [ot.id, rv.id, U.other, U.other]);
        const tk = await call('GET', `/tasks/${ot.id}`, { token: T.other });
        const pj = await call('GET', `/work-requests/${ow.id}`, { token: T.other });
        const tl = await call('GET', '/tasks', { token: T.other, headers: {} });
        const pl = await call('GET', '/work-requests', { token: T.other });
        const me = await call('GET', '/auth/me', { token: T.other });
        const hold = await call('POST', `/tasks/${ot.id}/transitions/hold`, { token: T.other, body: { rowVersion: tk.body && tk.body.row_version, reason: 'test' } });
        ok('194: a manager of another team assigned to a task sees the task + its project (page + lists) and gets the work buttons, not the manager decisions',
          before.status !== 200 && tk.status === 200 && pj.status === 200 && (tl.body.items || []).some((x) => Number(x.id) === Number(ot.id))
          && (pl.body.items || []).some((x) => Number(x.id) === Number(ow.id)) && me.body.permissions.includes('task.submit') && hold.status === 403,
          { before: before.status, tk: tk.status, pj: pj.status, tl: (tl.body.items || []).length, pl: (pl.body.items || []).length, hold: hold.status, holdB: hold.body });
        await root.query('DELETE FROM task_assignments WHERE task_id = ? AND assignee_user_id = ?', [ot.id, U.other]).catch(() => {});

        // item 202: the manager of a team member who works on another team's task SEES that task + project (view + comment),
        // on My Team too; no decisions
        {
        const [{ scope_id: oDiv }] = await q("SELECT scope_id FROM user_role_scopes WHERE user_id = ? AND scope_type = 'division' LIMIT 1", [U.other]);
        const tm = await mkUser('teamart202', 'ARTIST', 'division', oDiv);
        // a task of another team's project where nobody of othermgr's team works yet (and not othermgr)
        const [xt] = await q(`SELECT t.id, t.current_revision_id, t.work_request_id FROM tasks t JOIN work_requests w ON w.id = t.work_request_id
            WHERE w.handling_division_id <> ? AND t.deleted_at IS NULL AND w.deleted_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM tasks t4 WHERE t4.work_request_id = w.id AND t4.handling_division_id = ?)
              AND NOT EXISTS (SELECT 1 FROM tasks t2 JOIN task_assignments a ON a.task_id = t2.id JOIN user_role_scopes g ON g.user_id = a.assignee_user_id
                               AND g.scope_type = 'division' AND g.scope_id = ? WHERE t2.work_request_id = w.id)
              AND NOT EXISTS (SELECT 1 FROM tasks t3 JOIN task_assignments a3 ON a3.task_id = t3.id WHERE t3.work_request_id = w.id AND a3.assignee_user_id = ?)
            ORDER BY t.id DESC LIMIT 1`, [oDiv, oDiv, oDiv, U.other]);
        if (!xt) throw new Error('202 test: no task of another team found');
        const ot = { id: xt.id }; const ow = { id: xt.work_request_id }; const rv = { id: xt.current_revision_id };
        const b0 = await call('GET', `/tasks/${ot.id}`, { token: T.other });
        const [original] = await q('SELECT task_no, responsible_manager_id FROM tasks WHERE id = ?', [ot.id]);
        await q('UPDATE tasks SET responsible_manager_id = ? WHERE id = ?', [U.other, ot.id]);
        const modern = await call('GET', `/tasks/${ot.id}`, { token: T.other });
        ok('new task keeps its original division checks', modern.status === 403, modern.status);
        await q("UPDATE tasks SET task_no = CONCAT('TSK-LEG-', id) WHERE id = ?", [ot.id]);
        const named = await call('GET', `/tasks/${ot.id}`, { token: T.other });
        const project = await call('GET', `/work-requests/${ow.id}`, { token: T.other });
        ok('recorded task manager can manage and open the task from its project', named.body.can_assign && !named.body.can_delegate
          && project.body.tasks?.some((x) => Number(x.id) === Number(ot.id) && x.can_open), [named.status, project.status]);
        await q('UPDATE tasks SET responsible_manager_id = ? WHERE id = ?', [original.responsible_manager_id, ot.id]);
        await root.query(`INSERT INTO task_assignments (tenant_id, task_id, revision_id, assignee_user_id, assignment_role, status, assigned_by, assigned_at)
                          VALUES (1, ?, ?, ?, 'artist', 'COMPLETED', ?, UTC_TIMESTAMP(3))`, [ot.id, rv.id, tm, U.other]);
        const legacy = await call('GET', `/tasks/${ot.id}`, { token: T.other });
        ok('legacy task: the manager of the latest artist can manage the task', legacy.status === 200 && legacy.body.can_assign && !legacy.body.view_only && !legacy.body.can_delegate, legacy.body.can_assign);
        const update = await call('PUT', `/tasks/${ot.id}/complexity`, { token: T.other, body: { complexity: legacy.body.complexity === 'low' ? 'medium' : 'low' } });
        ok('legacy task manager can save a task update', update.status === 200 && update.body.changed, update.body);
        // item 205 (user 2026-12-29): the manager has the old task herself (sister vertical manager given the task / doing it):
        // she manages it too, as in the new flow (was: no manager rights from her own assignment)
        const [la] = await q('SELECT id FROM task_assignments WHERE task_id = ? ORDER BY id DESC LIMIT 1', [ot.id]);
        const sw = await root.query('UPDATE task_assignments SET assignee_user_id = ? WHERE id = ?', [U.other, la.id]).then(() => true).catch((e) => e.message);
        const selfT = await call('GET', `/tasks/${ot.id}`, { token: T.other });
        await root.query('UPDATE task_assignments SET assignee_user_id = ? WHERE id = ?', [tm, la.id]).catch(() => {});
        ok('205: legacy task the manager has herself: she manages it (can assign, not view only)', sw === true && selfT.status === 200
          && selfT.body.can_assign && !selfT.body.view_only, { sw, s: selfT.status, a: selfT.body.can_assign, v: selfT.body.view_only });
        await q('UPDATE tasks SET task_no = ? WHERE id = ?', [original.task_no, ot.id]);
        const t2 = await call('GET', `/tasks/${ot.id}`, { token: T.other });
        const p2 = await call('GET', `/work-requests/${ow.id}`, { token: T.other });
        const l2 = await call('GET', '/tasks?limit=200', { token: T.other });
        const w2 = await call('GET', '/work-requests?limit=200', { token: T.other });
        const tp = await call('GET', '/team/projects?status=all&limit=200', { token: T.other });
        const h2 = await call('POST', `/tasks/${ot.id}/transitions/hold`, { token: T.other, body: { rowVersion: t2.body && t2.body.row_version, reason: 'test' } });
        const c2 = await call('POST', `/tasks/${ot.id}/comments`, { token: T.other, body: { body: 'Looks fine from our side', visibility: 'internal' } });
        const pt = (p2.body.tasks || []).find((x) => Number(x.id) === Number(ot.id));
        ok('202: a manager sees a team member\'s task in another team (view only + comment), its project (task openable), lists and My Team; no hold',
          b0.status === 403 && t2.status === 200 && t2.body.view_only === true && t2.body.team_view === true && p2.status === 200 && pt && pt.can_open === true
          && (l2.body.items || []).some((x) => Number(x.id) === Number(ot.id)) && (w2.body.items || []).some((x) => Number(x.id) === Number(ow.id))
          && (tp.body.items || []).some((x) => Number(x.id) === Number(ow.id)) && h2.status === 403 && c2.status === 201,
          { b0: b0.status, t2: t2.status, vo: t2.body.view_only, p2: p2.status, pt, h2: h2.status, c2: c2.status, c2b: c2.body, tp: (tp.body.items || []).length });
        // the person leaves the team (role revoked): their old work is no longer the team's
        await root.query('UPDATE user_role_scopes SET revoked_at = UTC_TIMESTAMP(3) WHERE user_id = ?', [tm]);
        const t3 = await call('GET', `/tasks/${ot.id}`, { token: T.other });
        ok('202: once that person is no longer in the team, the task is closed again (403)', t3.status === 403, t3.status);
        }
      }
      await root.query('UPDATE work_requests SET deleted_at = UTC_TIMESTAMP(3) WHERE id = ?', [ow.id]);
      await root.query('UPDATE tasks SET deleted_at = UTC_TIMESTAMP(3) WHERE work_request_id = ?', [ow.id]);
    }

    console.log('\n-- 0.78.0: clear notifications + the open bugs of BUGS-104');
    {
      const D = '/datatable/admin/';
      const [{ id: PA }] = await q("SELECT id FROM users WHERE email LIKE 'pinartist@%' LIMIT 1");
      const acts = async (code, id) => q('SELECT * FROM audit_logs WHERE event_code = ? AND entity_id = ? ORDER BY id DESC', [code, id]);
      const J = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

      const rvOf = async (id) => (await q('SELECT row_version v FROM tasks WHERE id = ?', [id]))[0].v;

      // B-18: the same request twice at the same moment = one project
      const twice = { ...wrBody, title: 'Pressed twice' };
      const [t1, t2] = await Promise.all([call('POST', '/work-requests', { token: T.pmt, body: { ...twice } }), call('POST', '/work-requests', { token: T.pmt, body: { ...twice } })]);
      const [tw] = await q("SELECT COUNT(*) n FROM work_requests WHERE title = 'Pressed twice'");
      ok('B-18: two requests at the same moment -> one project, both answers name it', t1.status === 201 && t2.status === 201 && t1.body.id === t2.body.id && tw.n === 1, [t1.body, t2.body, tw]);
      const bw = t1.body;
      let x = await call('GET', `/work-requests/${bw.id}`, { token: T.pmt });
      ok('B-25: tracker waits at "Accepted"', x.body.tracker.now === 'accepted' && x.body.can_manage && !x.body.can_manage.hold, x.body.tracker);
      await call('POST', `/work-requests/${bw.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      const mkT = (body) => call('POST', `/work-requests/${bw.id}/tasks`, { token: T.pm, body: { title: 'Bug task', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR, ...body } });

      // B-09 / B-10 / B-11 / B-13
      for (const quantity of [0, -2, 1.5, 100000, 'many']) { x = await mkT({ quantity }); ok(`B-09: work count ${quantity} refused`, x.status === 400, x.body); }
      x = await mkT({ startDate: '2026-01-05' }); ok('B-13: start date in the past refused', x.status === 400, x.body);
      x = await mkT({ quantity: 3 }); const bt = x.body;
      ok('a good count is taken', x.status === 201, x.body);

      // B-20
      x = await call('POST', `/tasks/${bt.id}/transitions/reassign`, { token: T.pm, body: { assigneeUserId: PA, reason: 'Same person', rowVersion: await rvOf(bt.id) } });
      ok('B-20: giving it again to the same person -> 409 NO_CHANGE', x.status === 409 && x.body.error.code === 'NO_CHANGE', x.body);

      // 103.8: the bell
      const bell = async (token) => (await call('GET', '/notifications', { token })).body.items;
      let items = await bell(T.pa);
      ok('the artist has notifications', items.length > 1, items.length);
      x = await call('POST', `/notifications/${items[0].id}/clear`, { token: T.pmt });
      ok('nobody clears the bell of someone else', x.status === 200 && x.body.cleared === 0 && (await bell(T.pa)).length === items.length, x.body);
      x = await call('POST', `/notifications/${items[0].id}/clear`, { token: T.pa });
      ok('clear one', x.body.cleared === 1 && !(await bell(T.pa)).some((n) => n.id === items[0].id), x.body);
      items = await bell(T.pa);
      x = await call('POST', '/notifications/clear-all', { token: T.pa, body: { upToId: items[1].id } });
      ok('clear all up to the one I saw: a newer one stays', (await bell(T.pa)).map((n) => n.id).join() === String(items[0].id), x.body);
      const [{ n: nBefore }] = await q('SELECT COUNT(*) n FROM notifications WHERE recipient_user_id = ?', [PA]);
      await call('POST', '/notifications/clear-all', { token: T.pa, body: {} });
      const up = (await call('GET', '/me/updates', { token: T.pa })).body;
      const [{ n: nAfter }] = await q('SELECT COUNT(*) n FROM notifications WHERE recipient_user_id = ?', [PA]);
      ok('clear all: bell empty, count 0, no row deleted', (await bell(T.pa)).length === 0 && Number(up.summary.unread ?? up.summary.unreadNotifications ?? 0) === 0 && nBefore === nAfter, up.summary);
      ok('NOTIFICATION.CLEARED logged with the person and the role', (await acts('NOTIFICATION.CLEARED', PA)).length === 3 && (await acts('NOTIFICATION.CLEARED', PA)).every((l) => l.actor_role_code), await acts('NOTIFICATION.CLEARED', PA));

      // B-26: an open page learns that a step happened
      x = await call('GET', `/work-requests/${bw.id}`, { token: T.pmt }); const step0 = x.body.last_step;
      x = await call('GET', `/me/updates?watch=${bw.id}`, { token: T.pmt });
      ok('B-26: nothing happened -> same step', step0 > 0 && x.body.watch.step === step0, [step0, x.body.watch]);
      x = await call('POST', `/tasks/${bt.id}/transitions/artist_accept`, { token: T.pa, body: { rowVersion: await rvOf(bt.id) } });
      ok('the artist accepts', x.status === 200, x.body);
      x = await call('GET', `/me/updates?watch=${bw.id}`, { token: T.pmt });
      ok('B-26: a step of a task -> another number', x.body.watch.step > step0, x.body.watch);
      x = await call('GET', `/me/updates?watch=${bw.id}`, { token: T.other });
      ok('B-26: someone who may not see the project gets nothing', x.status === 200 && !x.body.watch, x.body.watch);

      // B-34: edit a task from the Dashboard
      x = await call('GET', `${D}admin/edit/task/${bt.id}`.replace('admin/edit', 'edit'), { token: T.admin });
      ok('B-34: task form answers', x.status === 200 && x.body.record.task_name === 'Bug task' && x.body.record.deadline === FAR, x.body);
      x = await call('PUT', `${D}edit/task/${bt.id}`, { token: T.admin, body: { task_name: 'Bug task renamed', description: 'New text', complexity: 'high' } });
      const tu = (await acts('TASK.UPDATED', bt.id))[0] || {};
      ok('B-34: name, text, difficulty saved + logged with before / after', x.status === 200 && J(tu.before_data).title === 'Bug task' && J(tu.after_data).title === 'Bug task renamed' && tu.actor_role_code === 'TENANT_ADMIN', { b: x.body, tu });
      const later = new Date(Date.parse(FAR) + 7 * 864e5).toISOString().slice(0, 10);
      x = await call('PUT', `${D}edit/task/${bt.id}`, { token: T.admin, body: { deadline: later } });
      ok('B-34: a new deadline needs a reason', x.status === 400, x.body);
      x = await call('PUT', `${D}edit/task/${bt.id}`, { token: T.admin, body: { deadline: later, reason: 'Client asked' } });
      const [tdl] = await q("SELECT DATE_FORMAT(deadline, '%Y-%m-%d') d FROM tasks WHERE id = ?", [bt.id]);
      ok('B-34: deadline moved through the normal rule', x.status === 200 && tdl.d === later, [x.body, tdl]);
      x = await call('PUT', `${D}edit/task/${bt.id}`, { token: T.pa, body: { task_name: 'Hacked' } });
      ok('B-34: an artist cannot', x.status === 403, x.body);

      // B-35 + B-30
      x = await call('PUT', `${D}edit/client/${bw.id}`, { token: T.admin, body: { project_name: 'Pressed once', description: 'Text corrected by the admin' } });
      const wu = (await acts('WORK_REQUEST.UPDATED', bw.id))[0] || {};
      ok('B-35: the admin corrects an accepted request; old and new text in the log', x.status === 200 && J(wu.after_data).title === 'Pressed once' && J(wu.before_data).description === wrBody.description, { b: x.body, wu });
      x = await call('PUT', `${D}edit/client/${bw.id}`, { token: T.pm, body: { project_name: 'By the manager' } });
      ok('B-35: a manager still cannot', x.status === 403, x.body);
      x = await call('GET', `/work-requests/${bw.id}/activity`, { token: T.pmt });
      const pe = x.body.items.filter((i) => i.transition_code === 'edit');
      ok('B-30: the requester sees the edit of the project, not the one of the task', pe.length === 1 && pe[0].entity_type === 'work_request', pe);
      x = await call('GET', `/work-requests/${bw.id}/activity`, { token: T.pm });
      ok('B-30: the manager sees both', x.body.items.filter((i) => i.transition_code === 'edit').length >= 2, x.body.items.length);

      // B-32 + B-37 + B-38: files
      const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(60)]);
      x = await upload(`/tasks/${bt.id}/attachments`, T.pm, 'inside.png', PNG); const fid = x.body.publicId || x.body.public_id;
      const [{ n: s0 }] = await q("SELECT COUNT(*) n FROM security_events WHERE event_code = 'SECURITY.SCOPE_VIOLATION' AND resource_type = 'attachment'");
      x = await call('GET', `/attachments/${fid}/download`, { token: T.pmt });
      const [{ n: s1 }] = await q("SELECT COUNT(*) n FROM security_events WHERE event_code = 'SECURITY.SCOPE_VIOLATION' AND resource_type = 'attachment'");
      ok('B-32: a file not shared -> 404 and a security log row', x.status === 404 && s1 === s0 + 1, [x.status, s0, s1]);
      x = await call('GET', `/tasks/${bt.id}/attachments`, { token: T.pm }); const xa = await call('GET', `/tasks/${bt.id}/attachments`, { token: T.pa });
      ok('B-37: the manager may share, the artist not', x.body.canShare === true && xa.body.canShare === false, [x.body.canShare, xa.body.canShare]);
      const cm = (await call('POST', `/tasks/${bt.id}/comments`, { token: T.pm, body: { body: 'Only for the team', visibility: 'internal' } })).body;
      const cu = (await call('POST', `/tasks/${bt.id}/comments`, { token: T.pm, body: { body: 'For everyone' } })).body;
      x = await upload(`/tasks/${bt.id}/attachments`, T.pm, 'secret.png', PNG, { purpose: 'comment', commentId: String(cm.id) });
      const x2 = await upload(`/tasks/${bt.id}/attachments`, T.pm, 'open.png', PNG, { purpose: 'comment', commentId: String(cu.id) });
      const seen = (await call('GET', `/tasks/${bt.id}/comments`, { token: T.pmt })).body.items; const teamSees = (await call('GET', `/tasks/${bt.id}/comments`, { token: T.pa })).body.items;
      ok('B-38: files of a comment: the team sees both, the requester only the open one', x.status === 201 && x2.status === 201
        && teamSees.flatMap((c) => c.files).length === 2 && seen.flatMap((c) => c.files).map((f) => f.original_name).join() === 'open.png', [x.body, x2.body, seen.map((c) => c.files)]);
      x = await upload(`/tasks/${bt.id}/attachments`, T.pmt, 'steal.png', PNG, { purpose: 'comment', commentId: String(cm.id) });
      ok('B-38: the requester cannot add a file to an internal comment', x.status === 400, x.body);

      // B-38: draft
      x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'My draft', draft: true } }); const dr = x.body;
      const inList = async (token) => (await call('GET', '/work-requests?limit=200&sort=newest', { token })).body.items.some((w) => w.id === dr.id);
      ok('B-38: a draft is in my list, not in the list of the manager', dr.status === 'DRAFT' && await inList(T.pmt) && !(await inList(T.pm)), dr);
      x = await call('POST', `/work-requests/${dr.id}/transitions/submit_draft`, { token: T.pmt, body: { rowVersion: dr.rowVersion } });
      ok('B-38: sent -> the manager has it', x.status === 200 && await inList(T.pm), x.body);

      // B-28
      x = await call('DELETE', `${D}delete/client/${dr.id}`, { token: T.admin });
      ok('B-28: deleting without a reason is refused', x.status === 400, x.body);
      x = await call('DELETE', `${D}delete/client/${dr.id}`, { token: T.admin, body: { reason: 'Raised by mistake' } });
      ok('B-28: with the reason it works and the reason is logged', x.status === 200 && (await acts('WORK_REQUEST.DELETED', dr.id)).some((l) => l.reason === 'Raised by mistake'), x.body);

      // B-17
      await root.query('INSERT INTO division_members (tenant_id, user_id, division_id, is_primary) VALUES (1, ?, ?, 1)', [PA, handling]);
      const wrep = (b) => call('POST', '/work-reports', { token: T.pa, body: { workName: 'Future', workType: 'Operational', operationalTask: 'Meeting', quantity: 1, divisionId: handling, ...b } });
      x = await wrep({ startDate: '2099-01-05', status: 'Completed' }); ok('B-17: completed work in the future refused', x.status === 400 && /future/.test(JSON.stringify(x.body)), x.body);
      x = await wrep({ startDate: '2099-01-05', status: 'Upcoming' }); ok('B-17: upcoming work may be in the future', x.status === 201, x.body);

      // item 107: one status (9 words) + second status, in lists, pages, filters and the Dashboard
      const PH = require(path.join(ROOT, 'backend/src/utils/phase'));
      x = await call('GET', `/tasks/${bt.id}`, { token: T.pm });
      ok('107: the task page has its status in the new words', x.status === 200 && PH.KEYS.includes(x.body.phase) && x.body.phase_label === PH.LABEL[x.body.phase] && typeof x.body.overdue === 'boolean', [x.body.phase, x.body.phase_label]);
      const tPhase = x.body.phase;
      x = await call('GET', `/tasks?kind=task&phase=${tPhase}&limit=200`, { token: T.pm });
      ok('107: filter by status finds the task, every row has that status', x.status === 200 && x.body.items.some((i) => i.id === bt.id) && x.body.items.every((i) => i.phase === tPhase && i.phase_label), x.body.items.length);
      x = await call('GET', '/tasks?kind=task&phase=completed&limit=200', { token: T.pm });
      ok('107: another status leaves it out', x.status === 200 && !x.body.items.some((i) => i.id === bt.id), x.body.items.length);
      await root.query("UPDATE tasks SET deadline = DATE(UTC_TIMESTAMP() - INTERVAL 3 DAY) WHERE id = ?", [bt.id]);
      await root.query("UPDATE task_revisions SET deadline = DATE(UTC_TIMESTAMP() - INTERVAL 3 DAY) WHERE task_id = ?", [bt.id]);
      x = await call('GET', '/tasks?overdue=true&limit=200', { token: T.pm });
      const od = x.body.items.find((i) => i.id === bt.id);
      ok('107: overdue filter + days overdue', x.status === 200 && od && od.overdue === true && od.days_overdue >= 2 && x.body.items.every((i) => i.overdue), od);
      x = await call('GET', `/work-requests/${bw.id}`, { token: T.pmt });
      ok('107: the project page has its status', x.status === 200 && PH.KEYS.includes(x.body.phase) && x.body.tasks.every((t) => PH.KEYS.includes(t.phase)), [x.body.phase, x.body.tasks.map((t) => t.phase)]);
      const wPhase = x.body.phase;
      x = await call('GET', `/work-requests?phase=${wPhase}&limit=200`, { token: T.pmt });
      ok('107: project filter by status (SQL = page)', x.status === 200 && x.body.items.some((i) => i.id === bw.id) && x.body.items.every((i) => i.phase === wPhase), [wPhase, x.body.items.map((i) => [i.id, i.phase])]);
      x = await call('GET', '/work-requests?waiting=manager&limit=200', { token: T.admin });
      ok('107: the admin filters by who it waits for', x.status === 200 && x.body.items.every((i) => i.waiting_on === 'manager'), x.body.items.map((i) => i.waiting_on));
      ok('107: unknown words are ignored', (await call('GET', '/tasks?phase=x%27%20OR%201%3D1', { token: T.pm })).status === 200);
      // Upcoming = accepted by the artist, start date after today
      ok('107: rules', PH.taskPhase({ status: 'ARTIST_ACCEPTED', start_date: '2099-01-01' }) === 'upcoming' && PH.taskPhase({ status: 'ARTIST_ACCEPTED', start_date: '2020-01-01' }) === 'accepted'
        && PH.wrPhase({ status: 'REJECTED' }) === 'cancelled' && PH.wrPhase({ status: 'DEFERRED' }) === 'details_needed'
        && PH.wrPhase({ status: 'IN_PROGRESS' }, [{ status: 'MANAGER_REVIEW' }, { status: 'COMPLETED' }]) === 'under_review'
        && PH.wrPhase({ status: 'MANAGER_ACCEPTED' }, [{ status: 'ARTIST_ACCEPTED', start_date: '2099-01-01' }]) === 'upcoming'
        && PH.wrPhase({ status: 'MANAGER_ACCEPTED' }, [{ status: 'ARTIST_ACCEPTED', start_date: null }]) === 'accepted');
      ok('117: project rules for held tasks', PH.wrPhase({ status: 'IN_PROGRESS' }, [{ status: 'ON_HOLD' }, { status: 'COMPLETED' }]) === 'on_hold'
        && PH.wrPhase({ status: 'IN_PROGRESS' }, [{ status: 'ON_HOLD' }, { status: 'IN_PROGRESS' }]) === 'in_progress'
        && PH.wrOverdue({ status: 'IN_PROGRESS', due_date: '2020-01-01' }, [{ status: 'ON_HOLD' }]) === false
        && PH.wrOverdue({ status: 'IN_PROGRESS', due_date: '2020-01-01' }, [{ status: 'IN_PROGRESS' }]) === true);
      for (const [first, expected] of [['MANAGER_REVIEW', 'under_review'], ['PMT_REVIEW', 'under_review'], ['ON_HOLD', 'on_hold'], ['IN_PROGRESS', 'in_progress']]) {
        const tasks = [first, 'ON_HOLD', 'COMPLETED'].map((status) => ({ status }));
        const [row] = await q(`WITH tasks AS (
          SELECT 1 AS work_request_id, ? AS status, NULL AS deleted_at, 1 AS current_revision_no, NULL AS current_revision_id, NULL AS start_date
          UNION ALL SELECT 1, 'ON_HOLD', NULL, 1, NULL, NULL
          UNION ALL SELECT 1, 'COMPLETED', NULL, 1, NULL, NULL
        ) SELECT ${PH.wrPhaseSql('wr')} AS phase FROM (SELECT 1 AS id, 'IN_PROGRESS' AS status, NULL AS send_on) wr`, [first]);
        ok('project status with ' + first + ', held and completed tasks (dashboard and list)',
          row.phase === expected && PH.wrPhase({ status: 'IN_PROGRESS' }, tasks) === expected, row);
      }
      ok('112: change rules', PH.changePhase({ status: 'OPEN', current: true }, { status: 'ON_HOLD' }) === 'on_hold'
        && PH.changePhase({ status: 'CANCELLED', current: true }, { status: 'PMT_REVIEW' }) === 'cancelled'
        && PH.changePhase({ status: 'ACCEPTED', current: true }, { status: 'CANCELLED' }) === 'cancelled'
        && PH.changePhase({ status: 'RESOLVED', current: false }, { status: 'ON_HOLD' }) === 'completed');
      await root.query("UPDATE tasks SET status = 'ARTIST_ACCEPTED', start_date = DATE(UTC_TIMESTAMP() + INTERVAL 5 DAY) WHERE id = ?", [bt.id]);
      x = await call('GET', '/tasks?phase=upcoming&limit=200', { token: T.pm });
      ok('107: SQL and JS agree on "Upcoming"', x.body.items.some((i) => i.id === bt.id && i.phase === 'upcoming'), x.body.items.map((i) => [i.id, i.phase]));
      // Dashboard grids + Excel columns
      for (const [pg, key] of [['clients', 'work_request_id'], ['projectsdetails', 'work_request_id'], ['taskdetails', 'task_id']]) {
        x = await call('GET', `${D}${pg}/data?page=1&limit=-1`, { token: T.admin });
        const row = (x.body.data || []).find((rr) => rr[key] === (key === 'task_id' ? bt.id : bw.id));
        ok(`107: Dashboard ${pg}: status, waiting on, overdue`, x.status === 200 && row && Object.values(PH.LABEL).includes(row.current_status) && (['Manager', 'Requester', 'Artist', 'Nobody'].includes(row.waiting_on) || /\((Artist|Manager|Requester)(, on hold)?\)|^Manager · /.test(row.waiting_on))
          && ['Yes', 'No'].includes(row.overdue) && x.body.summary.phase_counts, row && [row.current_status, row.waiting_on, row.overdue]);
      }
      {
        // item 118: admin tables as per the "DMap Admin Table Format" sheet
        const [[acc]] = await root.query("SELECT u.name FROM status_history sh JOIN users u ON u.id = sh.actor_user_id WHERE sh.entity_type = 'work_request' AND sh.entity_id = ? AND sh.transition_code = 'accept' ORDER BY sh.id LIMIT 1", [bw.id]);
        const pj = (await call('GET', `${D}projectsdetails/data?page=1&limit=-1`, { token: T.admin })).body.data.find((rr) => rr.work_request_id === bw.id);
        const cl = (await call('GET', `${D}clients/data?page=1&limit=-1`, { token: T.admin })).body.data.find((rr) => rr.work_request_id === bw.id);
        const tk = (await call('GET', `${D}taskdetails/data?page=1&limit=-1`, { token: T.admin })).body.data;
        const ch = (await call('GET', `${D}issuedetails/data?page=1&limit=-1`, { token: T.admin })).body.data;
        const open = ['Acceptance pending', 'Accepted', 'Upcoming', 'In progress', 'Under review', 'On hold'];
        ok('118: accepted by = the one who accepted; open project has no end date; status description is not the brief', acc && pj.request_accepted_by === acc.name && cl.digi_vertical_manager_name === acc.name
          && (!open.includes(pj.current_status) || pj.project_end_date === null) && cl.description !== bw.description, { pj: [pj.request_accepted_by, pj.project_end_date, pj.current_status], acc, d: cl.description });
        ok('118: one creative user + one project manager per task row, version N/A on tasks, N/A counters on changes, video in whole seconds',
          tk.every((rr) => !String(rr.assigned_creative_user).includes(', ') && !String(rr.project_manager).includes(', ') && rr.change_version === 'N/A' && Number.isInteger(Number(rr.video_duration)))
          && ch.every((rr) => rr.client_change_requested_counter === 'N/A' && /^V\d+$/.test(rr.change_version)), tk.slice(0, 2).map((rr) => [rr.assigned_creative_user, rr.project_manager, rr.change_version]));
        const shared = tk.filter((rr) => rr.task_output_shared_with_client_timestamp && ['Completed'].includes(rr.current_status));
        ok('118: every approved task has the client response time', shared.every((rr) => rr.task_output_response_by_client_timestamp), shared.filter((rr) => !rr.task_output_response_by_client_timestamp).map((rr) => rr.task_id));
      }
      {
        // item 119: same status everywhere, "With", versions, month / FY by end date, data check, filters
        const WITH = /\((Artist|Manager|Requester|Creative)(, on hold)?\)|^Manager · /;
        let r = await call('GET', '/tasks?limit=200', { token: T.pm });
        ok('119: task list rows say who has it ("With: name (role)") and carry the last deadline field', r.status === 200 && r.body.items.every((i) => 'with' in i && 'last_deadline' in i)
          && r.body.items.filter((i) => i.with).every((i) => WITH.test(i.with)), r.body.items.slice(0, 3).map((i) => [i.status, i.with]));
        r = await call('GET', '/tasks?limit=200', { token: T.pmt });
        ok('119: the requester never reads an artist name in "With"', r.status === 200 && r.body.items.filter((i) => / \(Artist/.test(i.with || '')).length === 0, r.body.items.map((i) => i.with).filter(Boolean).slice(0, 5));
        r = await call('GET', `/work-requests/${bw.id}`, { token: T.pm });
        ok('119: project page: every task lists its versions (V1 ...) with a status, changes have a status', r.status === 200 && r.body.tasks.every((t) => Array.isArray(t.versions) && (t.versions.length === 0 || (t.versions[0].label === 'V1' && t.versions.every((v) => PH.KEYS.includes(v.phase)))))
          && (r.body.changes || []).every((c) => PH.KEYS.includes(c.phase)), r.body.tasks.map((t) => t.versions));
        r = await call('GET', '/work-requests?limit=200', { token: T.pm });
        ok('119: project list rows say who has it', r.status === 200 && r.body.items.every((i) => 'with' in i) && r.body.items.filter((i) => i.with).every((i) => i.with.split(', ').every((w) => WITH.test(w))), r.body.items.slice(0, 3).map((i) => [i.status, i.with]));
        r = await call('GET', '/tasks?held=mine&limit=200', { token: T.pmt });
        ok('119: "On hold by you" lists only held work', r.status === 200 && r.body.items.every((i) => i.status === 'ON_HOLD'), r.body.items.map((i) => i.status));
        r = await call('GET', '/work-requests/filter-options', { token: T.pm });
        ok('119: filter options (verticals, managers) of what I may see', r.status === 200 && Array.isArray(r.body.divisions) && Array.isArray(r.body.managers), r.body);
        const dv = r.body.divisions[0];
        if (dv) { r = await call('GET', `/work-requests?divisionId=${dv.id}&limit=200`, { token: T.pm }); ok('119: vertical filter', r.status === 200 && r.body.items.every((i) => Number(i.handling_division_id) === Number(dv.id)), r.body.items.map((i) => i.handling_division_id)); }
        ok('119: a change round is Upcoming by its own start date', PH.taskPhase({ status: 'ARTIST_ACCEPTED', start_date: '2020-01-01', round_start: '2099-01-01' }) === 'upcoming'
          && PH.taskPhase({ status: 'ARTIST_ACCEPTED', start_date: '2099-01-01', round_start: null }) === 'accepted');
        // month / FY: tasks by the task end date (V1), changes by the change end date, projects by the project end date; no end date -> 00
        const MO = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
        const byEnd = (rows, k) => rows.every((rr) => (rr[k] ? rr.month === MO[Number(String(rr[k]).slice(5, 7)) - 1] && /^FY \d{4}-\d{2}$/.test(rr.fy) : rr.month === '00' && rr.fy === '00'));
        const tk2 = (await call('GET', `${D}taskdetails/data?page=1&limit=-1`, { token: T.admin })).body.data;
        const ch2 = (await call('GET', `${D}issuedetails/data?page=1&limit=-1`, { token: T.admin })).body.data;
        const pj2 = (await call('GET', `${D}projectsdetails/data?page=1&limit=-1`, { token: T.admin })).body.data;
        ok('119: month / FY follow the end date (task, change, project)', byEnd(tk2, 'task_end_date') && byEnd(ch2, 'issue_end_date') && byEnd(pj2, 'project_end_date'),
          [tk2.find((rr) => !byEnd([rr], 'task_end_date')), ch2.find((rr) => !byEnd([rr], 'issue_end_date')), pj2.find((rr) => !byEnd([rr], 'project_end_date'))].map((rr) => rr && [rr.month, rr.fy, rr.task_end_date || rr.issue_end_date || rr.project_end_date]));
        // the creative team sees only their own work in the Dashboard
        const mineT = new Set((await q('SELECT DISTINCT task_id FROM task_assignments WHERE assignee_user_id = ?', [PA])).map((z) => Number(z.task_id)));
        r = await call('GET', `${D}taskdetails/data?page=1&limit=-1`, { token: T.pa });
        ok('119: artist Dashboard = only their own tasks', r.status === 200 && r.body.data.every((rr) => mineT.has(Number(rr.task_id))), r.body.data && r.body.data.filter((rr) => !mineT.has(Number(rr.task_id))).map((rr) => rr.task_id));
        // data check (Super Admin)
        r = await call('GET', '/admin/data-check', { token: T.admin });
        ok('119: data check lists every check with rows to open', r.status === 200 && r.body.checks.length === 11 && r.body.checks.every((c) => c.title && c.help && Array.isArray(c.items)), r.body.checks && r.body.checks.map((c) => `${c.code}:${c.count}`));
        ok('119: data check is for the Super Admin only', (await call('GET', '/admin/data-check', { token: T.pm })).status === 403);
        r = await call('POST', '/admin/data-check/fix', { token: T.admin, body: { code: 'task_no_person', id: 1 } });
        ok('119: only the project status check has a one-click fix', r.status === 400, r.body);
      }
      {
        // item 120: My work (Open / Done), search, team projects with status and "With"
        const act = new Set((await q("SELECT DISTINCT ta.task_id FROM task_assignments ta JOIN tasks tt ON tt.id = ta.task_id AND tt.deleted_at IS NULL WHERE ta.assignee_user_id = ? AND ta.status IN ('PENDING','ACCEPTED')", [PA])).map((z) => Number(z.task_id)));
        let r = await call('GET', '/tasks?assigned=open&limit=200', { token: T.pa });
        const mineOld = await call('GET', '/tasks?mine=true&limit=200', { token: T.pa }); // the same rule as "Assigned to me" before
        ok('120: My work Open = only work given to me now (same rows as "Assigned to me")', r.status === 200 && r.body.items.every((i) => act.has(Number(i.id)))
          && r.body.total === mineOld.body.total, [r.body.total, mineOld.body.total, act.size]);
        r = await call('GET', '/tasks?assigned=done&limit=200', { token: T.pa });
        const doneOk = r.status === 200 && r.body.items.every((i) => !act.has(Number(i.id)));
        const doneIds = new Set((await q("SELECT DISTINCT task_id FROM task_assignments WHERE assignee_user_id = ? AND status = 'COMPLETED'", [PA])).map((z) => Number(z.task_id)));
        ok('120: My work Done = finished by me, nothing still open for me', doneOk && r.body.items.every((i) => doneIds.has(Number(i.id))), r.body.items.map((i) => i.id));
        const one = (await call('GET', '/tasks?limit=1', { token: T.pm })).body.items[0];
        if (one) {
          r = await call('GET', `/tasks?q=${encodeURIComponent(one.task_no)}&limit=50`, { token: T.pm });
          ok('120: search finds a task by its number', r.status === 200 && r.body.items.some((i) => i.id === one.id) && r.body.items.length <= 50, r.body.items.length);
        }
        r = await call('GET', '/tasks?q=%25%25zz_no_such_thing%25&limit=5', { token: T.pm });
        ok('120: search with % finds nothing (no wildcard trick)', r.status === 200 && r.body.items.length === 0, r.body.items.length);
        r = await call('GET', '/team/projects?limit=50', { token: T.pm });
        ok('120: team projects carry status words, overdue and "With"', r.status === 200 && r.body.items.every((i) => PH.KEYS.includes(i.phase) && 'with' in i && typeof i.overdue === 'boolean'), r.body.items.slice(0, 2));
      }
      {
        // item 123: the Super Admin corrects data directly (status, dates, work pages), reason required, tracked; values restored after
        const [tk] = await q("SELECT t.id, t.quantity, t.status, r.id AS rid, DATE_FORMAT(r.start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(r.end_date, '%Y-%m-%d') AS end_date FROM tasks t JOIN task_revisions r ON r.task_id = t.id AND r.revision_no = 1 WHERE t.deleted_at IS NULL AND t.status = 'COMPLETED' AND t.current_revision_no = 1 ORDER BY t.id LIMIT 1");
        let r = await call('GET', `/admin/correct/task/${tk.id}`, { token: T.admin });
        ok('123: admin reads the values to correct', r.status === 200 && r.body.values.status === 'COMPLETED' && r.body.statuses.includes('CANCELLED'), r.body);
        ok('123: only the Super Admin may correct', (await call('GET', `/admin/correct/task/${tk.id}`, { token: T.pm })).status === 403
          && (await call('PUT', `/admin/correct/task/${tk.id}`, { token: T.pmt, body: { quantity: 9, reason: 'trying it' } })).status === 403);
        r = await call('PUT', `/admin/correct/task/${tk.id}`, { token: T.admin, body: { quantity: 9 } });
        ok('123: a reason is required', r.status === 400, r.body);
        r = await call('PUT', `/admin/correct/task/${tk.id}`, { token: T.admin, body: { start_date: '2026-03-10', end_date: '2026-03-01', reason: 'wrong dates from old data' } });
        ok('123: start after end is refused', r.status === 400, r.body);
        r = await call('PUT', `/admin/correct/task/${tk.id}`, { token: T.admin, body: { start_date: '2026-03-01', end_date: '2026-03-05', reason: 'old data' } });
        ok('169: Correct data refuses a Sunday (1 Mar 2026)', r.status === 400 && /Sunday/.test(r.body.error.message), r.body);
        r = await call('PUT', `/admin/correct/task/${tk.id}`, { token: T.admin, body: { start_date: '2026-03-02', end_date: '2026-03-05', quantity: 9, reason: 'old data had no pages' } });
        const [after] = await q("SELECT t.quantity, t.row_version, DATE_FORMAT(r.start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(r.end_date, '%Y-%m-%d') AS end_date FROM tasks t JOIN task_revisions r ON r.id = ? WHERE t.id = ?", [tk.rid, tk.id]);
        ok('123: dates + work pages saved (completed task too)', r.status === 200 && Number(after.quantity) === 9 && String(after.start_date).slice(0, 10) === '2026-03-02' && String(after.end_date).slice(0, 10) === '2026-03-05', [r.body, after]);
        const [sh] = await q("SELECT actor_user_id, reason, metadata FROM status_history WHERE transition_code = 'admin_correct' AND entity_type = 'task' AND entity_id = ? ORDER BY id DESC LIMIT 1", [tk.id]);
        const [al] = await q("SELECT before_data, after_data, reason, actor_user_id FROM audit_logs WHERE event_code = 'TASK.UPDATED' AND action = 'admin_correct' AND entity_id = ? ORDER BY id DESC LIMIT 1", [tk.id]);
        const js = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
        ok('123: tracked on the timeline + audit log (who, why, old -> new)', sh && /old data had no pages/.test(sh.reason) && /Work pages: .* → 9/.test(sh.reason)
          && al && al.reason === 'old data had no pages' && Number(js(al.after_data).quantity) === 9 && Number(js(al.before_data).quantity) === Number(tk.quantity), [sh, al]);
        r = await call('GET', `${D}taskdetails/data?page=1&limit=-1`, { token: T.admin });
        const row = r.body.data.find((rr) => Number(rr.task_id) === Number(tk.id));
        ok('123: the Dashboard shows the corrected pages + start date', row && Number(row.task_no_of_work_pages) === 9 && row.task_start_date === '2026-03-02', row && [row.task_no_of_work_pages, row.task_start_date]);
        r = await call('PUT', `/admin/correct/task/${tk.id}`, { token: T.admin, body: { status: 'ON_HOLD', reason: 'checking the status fix' } });
        const [held] = await q('SELECT t.status, r.status AS rs FROM tasks t JOIN task_revisions r ON r.id = t.current_revision_id WHERE t.id = ?', [tk.id]);
        ok('123: status corrected directly, its round follows', r.status === 200 && held.status === 'ON_HOLD' && held.rs === 'open', held);
        r = await call('PUT', `/admin/correct/task/${tk.id}`, { token: T.admin, body: { status: 'COMPLETED', quantity: Number(tk.quantity) || 0,
          start_date: tk.start_date || null, end_date: tk.end_date || null, reason: 'put back after the test' } });
        const [back] = await q('SELECT t.status, t.quantity, r.status AS rs FROM tasks t JOIN task_revisions r ON r.id = t.current_revision_id WHERE t.id = ?', [tk.id]);
        ok('123: and back to completed', r.status === 200 && back.status === 'COMPLETED' && back.rs === 'completed' && Number(back.quantity) === (Number(tk.quantity) || 0), [r.body, back]);
        const [cr] = await q("SELECT c.id, c.quantity, c.revision_id FROM change_requests c JOIN tasks t ON t.id = c.task_id AND t.deleted_at IS NULL JOIN task_revisions rv ON rv.id = c.revision_id AND rv.status <> 'cancelled' WHERE c.deleted_at IS NULL ORDER BY c.id LIMIT 1");
        if (cr) {
          r = await call('PUT', `/admin/correct/change/${cr.id}`, { token: T.admin, body: { quantity: 4, reason: 'change pages were missing' } });
          const ch = (await call('GET', `${D}issuedetails/data?page=1&limit=-1`, { token: T.admin })).body.data.find((rr) => Number(rr.issue_id) === Number(cr.revision_id));
          ok('123: a change corrected (pages on the Dashboard)', r.status === 200 && ch && Number(ch.issue_no_of_work_pages) === 4, [r.body, ch && ch.issue_no_of_work_pages]);
          await call('PUT', `/admin/correct/change/${cr.id}`, { token: T.admin, body: { quantity: Number(cr.quantity) || 0, reason: 'put back after the test' } });
        }
        const [wr] = await q("SELECT id, DATE_FORMAT(due_date, '%Y-%m-%d') AS due_date FROM work_requests WHERE deleted_at IS NULL ORDER BY id LIMIT 1");
        r = await call('PUT', `/admin/correct/project/${wr.id}`, { token: T.admin, body: { due_date: '2026-12-31', reason: 'needed-by date fixed' } });
        ok('123: a project corrected', r.status === 200 && r.body.changed.includes('due_date'), r.body);
        await call('PUT', `/admin/correct/project/${wr.id}`, { token: T.admin, body: { due_date: wr.due_date || null, reason: 'put back after the test' } });
        // item 125: names, types, people, also on cancelled / completed work; values put back after
        const [ct] = await q("SELECT id, title FROM tasks WHERE deleted_at IS NULL AND status = 'CANCELLED' ORDER BY id LIMIT 1");
        if (ct) {
          r = await call('PUT', `/admin/correct/task/${ct.id}`, { token: T.admin, body: { title: 'Renamed by admin 125', reason: 'old name was wrong' } });
          const [nt] = await q('SELECT title FROM tasks WHERE id = ?', [ct.id]);
          ok('125: a cancelled task can be renamed by the admin', r.status === 200 && nt.title === 'Renamed by admin 125', [r.body, nt]);
          await call('PUT', `/admin/correct/task/${ct.id}`, { token: T.admin, body: { title: ct.title, reason: 'put back after the test' } });
          // item 129: the artist set on a cancelled task is shown on the task page ("<name> (stopped)"), not "Nobody yet"
          const [ctr] = await q('SELECT r.id AS rid, t.public_id FROM tasks t JOIN task_revisions r ON r.task_id = t.id AND r.revision_no = 1 WHERE t.id = ?', [ct.id]);
          const before129 = await q("SELECT id, assignee_user_id, status, released_at FROM task_assignments WHERE revision_id = ? AND assignment_role = 'artist'", [ctr.rid]);
          const [pick] = await q("SELECT id, name FROM users WHERE user_type = 'staff' AND deleted_at IS NULL AND name IS NOT NULL ORDER BY id DESC LIMIT 1");
          r = await call('PUT', `/admin/correct/task/${ct.id}`, { token: T.admin, body: { artist_user_id: pick.id, reason: 'artist missing on cancelled task' } });
          const dv = await call('GET', `/tasks/${ctr.public_id}`, { token: T.admin });
          const shown = ((dv.body && dv.body.assignments) || []).filter((x) => x.status === 'RELEASED' && x.assignment_role === 'artist' && Number(x.revision_id) === Number(ctr.rid));
          ok('129: artist corrected on a cancelled task: kept as the stopped artist, shown on the task page', r.status === 200 && shown.length > 0
            && Number(shown[shown.length - 1].assignee_user_id) === Number(pick.id), [r.body, shown]);
          // item 130: the Dashboard Tasks page shows that person too (Assigned creative user)
          const drow = (await call('GET', `${D}taskdetails/data?page=1&limit=-1`, { token: T.admin })).body.data.find((x) => Number(x.task_id) === Number(ct.id));
          ok('130: Dashboard Tasks: the corrected artist of a cancelled task is the assigned creative user', drow && drow.assigned_creative_user === pick.name && drow.cu_vertical !== undefined, drow && [drow.assigned_creative_user, pick.name]);
          {
            // item 132: a manager counts a cancelled task of their vertical (its creative user is released, still in their vertical)
            const [mg132] = await q("SELECT id FROM users WHERE email LIKE 'mgr@%' LIMIT 1");
            const [hd] = await q('SELECT handling_division_id AS d FROM tasks WHERE id = ?', [ct.id]);
            const added = [];
            for (const uid of [mg132.id, pick.id]) {
              const [has] = await q('SELECT id FROM division_members WHERE user_id = ? AND division_id = ? AND valid_to IS NULL', [uid, hd.d]);
              if (!has) { const [ins] = await root.query('INSERT INTO division_members (tenant_id, user_id, division_id, is_primary) VALUES (1, ?, ?, 0)', [uid, hd.d]); added.push(ins.insertId); }
            }
            const mt = (await login('mgr')).body.token;
            const mrows = (await call('GET', `${D}taskdetails/data?page=1&limit=-1`, { token: mt })).body.data || [];
            const ov = (await call('GET', `${D}overview/data`, { token: mt })).body.data;
            const canc = ov && ov.status_matrix ? (ov.status_matrix.rows.find((x) => x.key === 'cancelled') || {}).tasks : null;
            ok('132: manager: a cancelled task of their vertical is in their Tasks page and in the Cancelled count', mrows.some((x) => Number(x.task_id) === Number(ct.id))
              && canc === mrows.filter((x) => x.current_status === 'Cancelled').length, [mrows.length, canc]);
            if (added.length) await q(`DELETE FROM division_members WHERE id IN (${added.join(',')})`);
          }
          // put the rows back as they were
          await q("DELETE FROM task_assignments WHERE revision_id = ? AND assignment_role = 'artist' AND id NOT IN (" + (before129.map((x) => Number(x.id)).join(',') || '0') + ')', [ctr.rid]);
          for (const x of before129) await q('UPDATE task_assignments SET assignee_user_id = ?, status = ?, released_at = ? WHERE id = ?', [x.assignee_user_id, x.status, x.released_at, x.id]);
        }
        r = await call('GET', `/admin/correct/task/${tk.id}`, { token: T.admin });
        const opt = r.body.options;
        ok('125: the form gets the lists (people, types, verticals)', r.status === 200 && opt.users.length > 0 && opt.task_types.length > 0 && opt.divisions.length > 0 && 'artist_user_id' in r.body.values, Object.keys(r.body.values));
        const was = r.body.values;
        const other = opt.users.find((u) => Number(u.id) !== Number(was.artist_user_id) && Number(u.id) !== Number(was.manager_user_id));
        const otherType = opt.task_types.find((x) => Number(x.id) !== Number(was.task_type_id));
        r = await call('PUT', `/admin/correct/task/${tk.id}`, { token: T.admin, body: { artist_user_id: other.id, manager_user_id: other.id, task_type_id: otherType.id, reason: 'wrong person on old task' } });
        const [ta] = await q("SELECT assignee_user_id FROM task_assignments WHERE revision_id = ? AND assignment_role = 'artist' ORDER BY id DESC LIMIT 1", [tk.rid]);
        const [tt] = await q('SELECT responsible_manager_id, task_type_id FROM tasks WHERE id = ?', [tk.id]);
        const [sh2] = await q("SELECT reason FROM status_history WHERE transition_code = 'admin_correct' AND entity_id = ? ORDER BY id DESC LIMIT 1", [tk.id]);
        ok('125: artist, task manager and task type corrected on a completed task, logged by name', r.status === 200 && Number(ta.assignee_user_id) === Number(other.id)
          && Number(tt.responsible_manager_id) === Number(other.id) && Number(tt.task_type_id) === Number(otherType.id) && sh2.reason.includes(other.name.replace(/ \(inactive\)$/, '')), [r.body, ta, tt, sh2]);
        r = await call('PUT', `/admin/correct/task/${tk.id}`, { token: T.admin, body: { artist_user_id: 999999, reason: 'checking a wrong person' } });
        ok('125: an unknown person is refused', r.status === 400, r.body);
        {
          // item 129: on a completed task the corrected artist row is COMPLETED (a "said no" / released row is not left behind), so the page shows "<name> (done)"
          await q("UPDATE task_assignments SET status = 'DECLINED', declined_at = UTC_TIMESTAMP(3) WHERE revision_id = ? AND assignment_role = 'artist' ORDER BY id DESC LIMIT 1", [tk.rid]);
          const nowArt = (await call('GET', `/admin/correct/task/${tk.id}`, { token: T.admin })).body.values.artist_user_id;
          const third = opt.users.find((u) => Number(u.id) !== Number(nowArt));
          r = await call('PUT', `/admin/correct/task/${tk.id}`, { token: T.admin, body: { artist_user_id: third.id, reason: 'artist row was declined' } });
          const rows129 = await q("SELECT assignee_user_id, status FROM task_assignments WHERE revision_id = ? AND assignment_role = 'artist' ORDER BY id DESC", [tk.rid]);
          ok('129: artist corrected on a completed task: the row is COMPLETED, shown as done', r.status === 200 && rows129[0].status === 'COMPLETED', [r.body, rows129]);
          if (was.artist_user_id) await call('PUT', `/admin/correct/task/${tk.id}`, { token: T.admin, body: { artist_user_id: was.artist_user_id, reason: 'put back after the test' } });
        }
        await call('PUT', `/admin/correct/task/${tk.id}`, { token: T.admin, body: { artist_user_id: was.artist_user_id || undefined, manager_user_id: was.manager_user_id || undefined, task_type_id: was.task_type_id, reason: 'put back after the test' } });
        r = await call('GET', `/admin/correct/project/${wr.id}`, { token: T.admin });
        const pw = r.body.values;
        const div2 = r.body.options.divisions.find((x) => Number(x.id) !== Number(pw.handling_division_id));
        r = await call('PUT', `/admin/correct/project/${wr.id}`, { token: T.admin, body: { title: 'Admin renamed 125', handling_division_id: div2.id, manager_user_id: other.id, requester_user_id: other.id, reason: 'project was under the wrong vertical' } });
        const [pw2] = await q('SELECT title, handling_division_id, requester_user_id FROM work_requests WHERE id = ?', [wr.id]);
        const [pm2] = await q('SELECT manager_user_id FROM work_request_managers WHERE work_request_id = ? AND released_at IS NULL AND division_id = ? ORDER BY id LIMIT 1', [wr.id, div2.id]);
        ok('125: project name, vertical, requester and project manager corrected', r.status === 200 && pw2.title === 'Admin renamed 125' && Number(pw2.handling_division_id) === Number(div2.id)
          && Number(pw2.requester_user_id) === Number(other.id) && (!pm2 || Number(pm2.manager_user_id) === Number(other.id)), [r.body, pw2, pm2]);
        await call('PUT', `/admin/correct/project/${wr.id}`, { token: T.admin, body: { title: pw.title, handling_division_id: pw.handling_division_id, requester_user_id: pw.requester_user_id,
          manager_user_id: pw.manager_user_id || undefined, reason: 'put back after the test' } });
      }
      x = await call('GET', `${D}taskdetails/data?page=1&limit=-1&col_exact=${encodeURIComponent(JSON.stringify({ current_status: ['Upcoming'] }))}`, { token: T.admin });
      ok('107: Dashboard filter by the new status', x.status === 200 && x.body.data.length >= 1 && x.body.data.every((rr) => rr.current_status === 'Upcoming'), x.body.data && x.body.data.length);

      // B-36: leaves from a file
      const csv = (rows) => Buffer.from(['email,from_date,to_date,day_type,leave_type,status,reason,remark', ...rows].join('\n'));
      const [{ email: pe1 }] = await q('SELECT email FROM users WHERE id = ?', [PA]);
      const mails0 = (await q("SELECT COUNT(*) n FROM notifications WHERE event_code = 'LEAVE.CREATED'"))[0].n;
      const file = csv([`${pe1},2027-05-03,2027-05-04,Full day,Planned,Inform,Personal,trip`, `${pe1},06/05/2027,,half day,Planned,Inform,Personal,`, 'nobody@nowhere.test,2027-05-03,,,,,,', `${pe1},not a date,,,,,,`]);
      x = await upload(`${D}leaves/upload`, T.admin, 'leaves.csv', file);
      ok('B-36: 2 leaves added, 2 rows left out with the reason', x.status === 200 && x.body.added === 2 && x.body.skipped.map((k) => k.row).join() === '4,5', x.body);
      x = await upload(`${D}leaves/upload`, T.admin, 'leaves.csv', file);
      const mails1 = (await q("SELECT COUNT(*) n FROM notifications WHERE event_code = 'LEAVE.CREATED'"))[0].n;
      ok('B-36: the same file again adds nothing; no message per row; logged', x.body.added === 0 && mails0 === mails1 && (await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'LEAVE.IMPORTED'"))[0].n === 2, [x.body, mails0, mails1]);
      x = await upload(`${D}leaves/upload`, T.pmt, 'leaves.csv', file); ok('B-36: a requester cannot', x.status === 403, x.status);

      // B-44 + B-02: work of the old D-Map
      const alerts = require('../../backend/src/worker/jobs/alerts'); // eslint-disable-line global-require
      ok('alerts module loads', Boolean(alerts), 1);

      // B-01: log filters
      x = await call('GET', `/admin/logs/audit?project=${bw.requestNo}&person=pinartist&limit=20`, { token: T.admin });
      ok('B-01: logs of one person on one project', x.status === 200 && x.body.items.length > 0 && x.body.items.every((l) => Number(l.work_request_id) === bw.id && Number(l.actor_user_id) === PA), x.body.items && x.body.items.length);
      x = await call('GET', '/admin/logs/auth?project=WR-1', { token: T.admin }); ok('B-01: project filter where there is no project -> 400', x.status === 400, x.status);

      // B-08: last, because the person cannot sign in afterwards
      x = await call('POST', `/admin/users/${PA}/deactivate`, { token: T.admin, body: { reason: 'Left' } });
      const told = await q("SELECT recipient_user_id, title, body FROM notifications WHERE event_code = 'USER.DEACTIVATED' AND dedupe_key LIKE ?", [`%user:${PA}:%`]);
      ok('B-08: the managers of the open tasks get one message each; the admin sees the tasks', x.status === 200 && x.body.openTasks.some((o) => o.id === bt.id) && told.length === x.body.managersTold && told.length >= 1
        && new Set(told.map((n) => n.recipient_user_id)).size === told.length, [x.body, told]);
      await call('POST', `/admin/users/${PA}/activate`, { token: T.admin, body: {} });
      const [{ n: noRole }] = await q(`SELECT COUNT(*) n FROM audit_logs a WHERE a.actor_type = 'user' AND a.actor_role_code IS NULL AND EXISTS (SELECT 1 FROM user_role_scopes g WHERE g.user_id = a.actor_user_id AND g.revoked_at IS NULL) AND a.occurred_at > UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE`);
      ok('B-29: no log row of a person without the role', noRole === 0, noRole);
    }

    console.log('\n-- item 144: own projects, urgency + execution date, scheduled requests, brief received, complexity, video numbers');
    {
      const P = (tok, p, b) => call('POST', p, { token: tok, body: b }); const G = (tok, p) => call('GET', p, { token: tok });
      const sched = require('../../backend/src/worker/scheduler'); const lt = require('../../backend/src/utils/leadTime');
      const [{ id: PA }] = await q("SELECT id FROM users WHERE email = 'pinartist@alembic.co.in'");
      T.pa = (await login('pinartist')).body.token; // B-08 above ended the old session
      const today = lt.todayIndia(); const dayOf = async (id) => (await q("SELECT status, DATE_FORMAT(due_date, '%Y-%m-%d') AS due, DATE_FORMAT(execution_date, '%Y-%m-%d') AS uses, DATE_FORMAT(send_on, '%Y-%m-%d') AS send_on, requested_at FROM work_requests WHERE id = ?", [id]))[0];
      const hol = await require('../../backend/src/services/holiday.service').set(1);
      let sendDay = lt.addDays(today, 3); while (!lt.isWorkingDay(sendDay, hol)) sendDay = lt.addDays(sendDay, 1);
      const useDay = ((d) => { while (!lt.isWorkingDay(d, hol)) d = lt.addDays(d, 1); return d; })(lt.addDays(sendDay, 40)); // item 169: a working day
      const base = { ...wrBody, dueDate: undefined, executionDate: useDay };

      // 1. my own projects, tasks, changes
      let x = await G(T.pmt, '/work-requests?owner=me&limit=200'); const all = await G(T.pmt, '/work-requests?limit=200');
      const own = Number((await q('SELECT COUNT(*) AS n FROM work_requests WHERE requester_user_id = ? AND deleted_at IS NULL', [U.pmt]))[0].n);
      ok('144: projects "only mine" = exactly the ones I asked for', x.status === 200 && x.body.total === own && x.body.total <= all.body.total && own > 0, { mine: x.body.total, own, all: all.body.total });
      const mineIds = new Set((await q('SELECT id FROM work_requests WHERE requester_user_id = ?', [U.pmt])).map((r1) => Number(r1.id)));
      for (const k of ['task', 'change']) {
        x = await G(T.pmt, `/tasks?owner=me&kind=${k}&limit=200`);
        const ids = x.body.items.map((i) => i.id); const wrs = ids.length ? await q(`SELECT DISTINCT work_request_id AS w FROM tasks WHERE id IN (${ids.map(Number).join(',')})`) : [];
        ok(`144: ${k}s "only mine" are of my projects`, x.status === 200 && ids.length > 0 && wrs.every((w1) => mineIds.has(Number(w1.w))), { n: ids.length, wrs });
      }

      // 2. the day of use is required; the tentative date is counted by the server
      x = await P(T.pmt, '/work-requests', { ...base, title: 'No day of use', executionDate: undefined });
      ok('144: without the day of use -> 400, says what is missing', x.status === 400 && /executionDate/.test(JSON.stringify(x.body)), x.body);
      x = await P(T.pmt, '/work-requests', { ...base, title: 'Used yesterday', executionDate: lt.addDays(today, -1) });
      ok('144: a day of use in the past -> 400', x.status === 400, x.body);
      x = await P(T.pmt, '/work-requests', { ...base, title: 'Not a date', executionDate: '2027-02-31' }); ok('144: 31 February -> 400', x.status === 400, x.body);
      x = await P(T.pmt, '/work-requests', { ...base, title: 'Item 144 main', priority: 'medium' });
      const a = x.body; let d = await dayOf(a.id);
      ok('144: sent: tentative date = 5 working days, day of use saved', x.status === 201 && d.due === lt.earliestDue('medium', today, hol) && d.uses === useDay && d.send_on === null, { b: x.body, d });

      // 3. scheduled for a later day
      let sun = lt.addDays(today, 1); while (new Date(`${sun}T00:00:00Z`).getUTCDay() !== 0) sun = lt.addDays(sun, 1);
      const bad = [];
      for (const v of [today, sun, lt.addDays(today, 500), 'soon']) bad.push((await P(T.pmt, '/work-requests', { ...base, title: 'Bad day', sendOn: v })).status);
      bad.push((await P(T.pmt, '/work-requests', { ...base, title: 'Used before sent', sendOn: sendDay, executionDate: today })).status);
      ok('144: send day today, on a Sunday, too far, not a date, or after the day of use -> 400', bad.every((s1) => s1 === 400), bad);
      const [{ n: bell0 }] = await q("SELECT COUNT(*) AS n FROM notifications WHERE event_code IN ('WORK_REQUEST.CREATED','WORK_REQUEST.SUBMITTED')");
      x = await P(T.pmt, '/work-requests', { ...base, title: 'Item 144 later', priority: 'high', sendOn: sendDay });
      const b = x.body; d = await dayOf(b.id);
      const [{ n: bell1 }] = await q("SELECT COUNT(*) AS n FROM notifications WHERE event_code IN ('WORK_REQUEST.CREATED','WORK_REQUEST.SUBMITTED')");
      ok('144: scheduled: a draft with its day, tentative date counted from that day, nobody told', x.status === 201 && b.status === 'DRAFT' && b.sendOn === sendDay && d.send_on === sendDay
        && d.due === lt.earliestDue('high', sendDay, hol) && d.requested_at === null && bell0 === bell1, { b, d, bell0, bell1 });
      x = [await G(T.pm, `/work-requests/${b.id}`), await G(T.pmt, `/work-requests/${b.id}`), await G(T.pmt, '/work-requests?phase=scheduled'), await G(T.pm, '/work-requests?limit=200')];
      ok('144: the manager does not see it; the requester sees it as Scheduled', [403, 404].includes(x[0].status) && x[1].body.phase === 'scheduled' && x[1].body.phase_label === 'Scheduled'
        && x[2].body.items.some((i) => i.id === b.id && i.send_on) && !x[3].body.items.some((i) => i.id === b.id), [x[0].status, x[1].body.phase, x[2].body.items && x[2].body.items.length]);
      x = [await G(T.pm, `/work-requests/${b.id}/attachments`), await G(T.pm, `/work-requests/${b.id}/comments`), await G(T.pm, '/search?q=Item%20144%20later'), await G(T.pm, '/team/projects?q=Item%20144%20later'), await G(T.pmt, '/search?q=Item%20144%20later')];
      ok('144: not by its files, comments, the search or My Team either; the requester finds it', [403, 404].includes(x[0].status) && [403, 404].includes(x[1].status) && x[2].status === 200 && x[2].body.projects.length === 0
        && x[3].status === 200 && x[3].body.items.length === 0 && x[4].body.projects.length === 1, x.map((i) => [i.status, JSON.stringify(i.body).slice(0, 160)]));
      x = await call('PUT', `/work-requests/${b.id}`, { token: T.pmt, body: { title: 'Item 144 later (edited)', rowVersion: 1 } });
      ok('144: it can be edited while it waits, the day stays', x.status === 200 && (await dayOf(b.id)).send_on === sendDay, x.body);
      await sched.runNow('scheduled_requests');
      ok('144: the job sends nothing before the day', (await dayOf(b.id)).status === 'DRAFT', await dayOf(b.id));
      await root.query('UPDATE work_requests SET send_on = ? WHERE id = ?', [today, b.id]); // its day has come
      await sched.runNow('scheduled_requests'); d = await dayOf(b.id);
      const [h1] = await q("SELECT actor_user_id, transition_code FROM status_history WHERE entity_type = 'work_request' AND entity_id = ? ORDER BY id DESC LIMIT 1", [b.id]);
      const tell = await q("SELECT recipient_user_id AS u, event_code FROM notifications WHERE work_request_id = ?", [b.id]);
      ok('144: on its day the job sends it: with the manager, date counted from today, logged, manager + requester told', d.status === 'REQUESTED' && d.send_on === null && d.requested_at && d.due === lt.earliestDue('high', today, hol)
        && h1.transition_code === 'submit_draft' && h1.actor_user_id === null && tell.some((n) => n.u === U.pmt && n.event_code === 'WORK_REQUEST.SCHEDULE_SENT') && tell.some((n) => n.u !== U.pmt)
        && (await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'WORK_REQUEST.SCHEDULE_SENT' AND work_request_id = ?", [b.id]))[0].n === 1, { d, h1, tell });
      await sched.runNow('scheduled_requests');
      ok('144: a second run does not send it again', (await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'WORK_REQUEST.SCHEDULE_SENT' AND work_request_id = ?", [b.id]))[0].n === 1, 0);
      x = await P(T.pmt, '/work-requests', { ...base, title: 'Item 144 send now', sendOn: sendDay }); const c = x.body;
      x = await P(T.pmt, `/work-requests/${c.id}/transitions/submit_draft`, { rowVersion: 1 }); d = await dayOf(c.id);
      ok('144: "Send now": sent today, no day left', x.status === 200 && d.status === 'REQUESTED' && d.send_on === null && d.due === lt.earliestDue(wrBody.priority, today, hol), { b: x.body, d });
      x = await call('PUT', `/work-requests/${c.id}`, { token: T.pmt, body: { sendOn: sendDay } }); ok('144: a sent request cannot be scheduled any more (400)', x.status === 400, x.body);
      x = await P(T.pmt, '/work-requests', { ...base, title: 'Item 144 cancelled', sendOn: sendDay }); const c2 = x.body;
      x = await P(T.pmt, `/work-requests/${c2.id}/transitions/cancel`, { rowVersion: 1, reason: 'Not needed' });
      await root.query('UPDATE work_requests SET send_on = ? WHERE id = ?', [today, c2.id]); await sched.runNow('scheduled_requests');
      ok('144: a cancelled one is never sent', x.status === 200 && (await dayOf(c2.id)).status === 'CANCELLED', { b: x.body, d: await dayOf(c2.id) });

      // 4. brief received: asked with the acceptance, or ticked later
      x = await G(T.pm, `/work-requests/${a.id}`);
      ok('144: the manager is asked at the acceptance (nothing answered yet)', x.body.brief_receipts.mine && x.body.brief_receipts.mine.received === null, x.body.brief_receipts);
      x = await P(T.pm, `/work-requests/${a.id}/transitions/accept`, { rowVersion: 1, briefReceived: false });
      const brief = async (tok) => (await G(tok, `/work-requests/${a.id}`)).body.brief_receipts;
      let br = await brief(T.pm);
      ok('144: accepted with "Not yet": saved for this manager', x.status === 200 && br.mine.received === false && br.mine.can === true, { b: x.body, br });
      x = await P(T.pm, `/work-requests/${a.id}/tasks`, { title: 'Item 144 film', taskTypeId: tt.id, complexity: 'high', assigneeUserId: PA, deadline: FAR }); const k1 = x.body;
      x = await P(T.pa, `/tasks/${k1.id}/transitions/artist_accept`, { rowVersion: 1, briefReceived: true });
      const tv = (await G(T.pa, `/tasks/${k1.id}`)).body;
      ok('144: the creative user answers with the task', x.status === 200 && tv.brief_receipts.mine.received === true, { b: x.body, br: tv.brief_receipts });
      x = await call('PUT', `/work-requests/${a.id}/brief-received`, { token: T.pm, body: { received: true } }); br = await brief(T.pm);
      ok('144: the manager ticks it later', x.status === 200 && br.mine.received === true && Boolean(br.mine.received_at) && br.people.length === 2, br);
      ok('144: every answer is logged (3)', (await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'WORK_REQUEST.BRIEF_ANSWERED' AND work_request_id = ?", [a.id]))[0].n === 3, 0);
      const [{ name: paName }] = await q('SELECT name FROM users WHERE id = ?', [PA]); br = await brief(T.pmt);
      ok('144: the requester sees who has the brief, but no name of a creative user, and cannot answer', br.people.length === 2 && br.mine === null && !JSON.stringify(br).includes(paName), br);
      x = [await call('PUT', `/work-requests/${a.id}/brief-received`, { token: T.pmt, body: { received: true } }), await call('PUT', `/work-requests/${a.id}/brief-received`, { token: T.other, body: { received: true } }), await call('PUT', `/work-requests/${a.id}/brief-received`, { token: T.pm, body: { received: 'yes' } })];
      ok('144: requester and another vertical -> refused; a wrong value -> 400', [403, 404].includes(x[0].status) && [403, 404].includes(x[1].status) && x[2].status === 400, x.map((i) => i.status));

      // 5. final deadline = the latest deadline of the tasks; overdue follows it
      x = (await G(T.pmt, `/work-requests/${a.id}`)).body;
      ok('144: the project shows the latest task deadline as final', String(x.final_deadline).slice(0, 10) === FAR && x.tracker.tentative === false && String(x.tracker.used_on).slice(0, 10) === useDay, [x.final_deadline, x.tracker]);
      await root.query('UPDATE work_requests SET due_date = ? WHERE id = ?', [lt.addDays(today, -5), a.id]);
      const inList = async () => (await G(T.pmt, '/work-requests?limit=200')).body.items.find((i) => i.id === a.id);
      const l1 = await inList(); await root.query('UPDATE tasks SET deadline = ? WHERE id = ?', [lt.addDays(today, -2), k1.id]); const l2 = await inList(); const p2 = (await G(T.pmt, `/work-requests/${a.id}`)).body;
      ok('144: a passed tentative date is not overdue; a passed final deadline is (list = page)', !l1.overdue && Boolean(Number(l2.overdue)) && p2.overdue === true && p2.days_overdue === 2 && l2.days_overdue === 2, [l1.overdue, l2.overdue, p2.days_overdue]);
      await root.query('UPDATE tasks SET deadline = ? WHERE id = ?', [FAR, k1.id]);

      // 6. complexity in the details of a task (also for the requester) and 7. the numbers of a video
      ok('144: complexity comes with the task for the requester too', (await G(T.pmt, `/tasks/${k1.id}`)).body.complexity === 'high', 0);
      const SF = require('../../backend/src/utils/submitForm');
      ok('144: scenes + voice overs only on the video form', ['scenes', 'voice_overs'].every((k) => SF.codesOf(SF.formFor('Video')).has(k)) && ['Graphic', 'Shoot', 'Content', 'Web Application'].every((v) => !SF.codesOf(SF.formFor(v)).has('scenes')), 0);
      const [vid] = await q("SELECT id FROM divisions WHERE name = 'Video' LIMIT 1"); const [k0] = await q('SELECT handling_division_id AS h FROM tasks WHERE id = ?', [k1.id]);
      if (vid) await root.query('UPDATE tasks SET handling_division_id = ? WHERE id = ?', [vid.id, k1.id]);
      x = await P(T.pa, `/tasks/${k1.id}/transitions/start`, { rowVersion: 2 });
      const put = (m, v) => P(T.pa, `/tasks/${k1.id}/transitions/submit`, { rowVersion: v, link: 'https://example.com/film', quantity: 1, metrics: m });
      const e0 = await put({ scene_work: true }, x.body.rowVersion);
      x = await put({ scene_work: true, scenes: 12, voice_over: true, voice_overs: 2 }, x.body.rowVersion);
      ok('144: "Scenes" ticked without a number -> 400; with numbers -> sent', Boolean(vid) && e0.status === 400 && x.status === 200, { vid, e0: e0.body, b: x.body });
      await root.query('UPDATE tasks SET handling_division_id = ? WHERE id = ?', [k0.h, k1.id]);
      const grid = async (pg, key, id) => (await G(T.admin, `/datatable/admin/${pg}/data?page=1&limit=-1`)).body.data.find((r1) => r1[key] === id) || {};
      const gt = await grid('taskdetails', 'task_id', k1.id); const gp = await grid('projectsdetails', 'work_request_id', a.id);
      ok('144: admin tables: numbers, brief, final deadline and day of use', gt.task_no_of_scenes === 12 && gt.task_no_of_voice_overs === 2 && gt.brief_received_by_cu === 'Yes' && gp.brief_received_by_manager === 'Yes'
        && String(gp.project_deadline).slice(0, 10) === FAR && String(gp.project_execution_date).slice(0, 10) === useDay && gp.task_no_of_scenes === 12, [gt.task_no_of_scenes, gt.task_no_of_voice_overs, gt.brief_received_by_cu, gp.brief_received_by_manager, gp.project_deadline, gp.project_execution_date, gp.task_no_of_scenes]);

      // 8. links stay when the files of a finished project expire
      await root.query("UPDATE work_requests SET status = 'COMPLETED', completed_at = UTC_TIMESTAMP(3) - INTERVAL 70 DAY WHERE id = ?", [a.id]);
      await upload(`/tasks/${k1.id}/attachments`, T.pm, 'old.png', Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(80)])); // item 193: the manager's files go on the task
      await require('../../backend/src/services/fileExpiry.service').run({ workRequestId: a.id, now: new Date(Date.now() + 90 * 86400000), mode: 'on' });
      const [fx1] = await q('SELECT COUNT(*) AS n, SUM(expired_at IS NOT NULL) AS gone FROM attachments WHERE work_request_id = ?', [a.id]); x = (await G(T.pm, `/tasks/${k1.id}`)).body;
      ok('144: files expired, the link of the output is still there', Number(fx1.n) >= 1 && Number(fx1.gone) === Number(fx1.n) && x.submissions.some((s1) => s1.link === 'https://example.com/film'), { fx1, l: (x.submissions || []).map((s1) => s1.link) });
    }

    console.log('\n-- item 151: internal work (approved by the manager, the requester never sees it)');
    {
      const P = (tok, p, b) => call('POST', p, { token: tok, body: b }); const G = (tok, p) => call('GET', p, { token: tok });
      const lt = require('../../backend/src/utils/leadTime'); const hol = await require('../../backend/src/services/holiday.service').set(1);
      const [{ id: PA }] = await q("SELECT id FROM users WHERE email = 'pinartist@alembic.co.in'");
      let start = lt.todayIndia(); while (!lt.isWorkingDay(start, hol)) start = lt.addDays(start, 1);
      let far = lt.addDays(start, 30); while (!lt.isWorkingDay(far, hol)) far = lt.addDays(far, 1); // item 169: a working day
      let x = await P(T.pmt, '/work-requests', { ...wrBody, title: 'Video Framer website' }); const iw = x.body;
      await P(T.pm, `/work-requests/${iw.id}/transitions/accept`, { rowVersion: 1 });
      x = await P(T.pm, `/work-requests/${iw.id}/tasks`, { title: 'Backend Node.js', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: far, internal: true });
      const ti = x.body;
      x = await P(T.pm, `/work-requests/${iw.id}/tasks`, { title: 'Website (final URL)', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: far });
      const tf = x.body;
      const [ir] = await q('SELECT is_internal FROM tasks WHERE id = ?', [ti.id]);
      ok('154: internal is not chosen on create any more (internal: true ignored -> 0)', ti.id && ir.is_internal === 0, ir);
      // the requester sees both tasks while they run
      let pv = await G(T.pmt, `/work-requests/${iw.id}`);
      ok('154: the requester sees every task while it runs', pv.status === 200 && pv.body.tasks.length === 2, pv.body.tasks && pv.body.tasks.map((t1) => t1.title));
      x = await G(T.pmt, `/tasks/${ti.id}`);
      ok('154: the requester can open the task', x.status === 200, x.status);
      // the creative user does it
      let iv = 1; const art = async (code, b = {}) => { const res = await P(T.pa, `/tasks/${ti.id}/transitions/${code}`, { rowVersion: iv, ...b }); if (res.status === 200) iv = res.body.rowVersion; return res; };
      await art('artist_accept', { startDate: start }); await art('start');
      x = await art('submit', { link: 'https://example.com/api', comment: 'API done', quantity: 1 });
      ok('151: the creative user submits the internal task as usual', x.status === 200, x.body);
      let md = await G(T.pm, `/tasks/${ti.id}`);
      ok('154: manager review offers "Approve as internal" (not internal yet)', md.body.is_internal === false && md.body.can_complete_internal === true, { i: md.body.is_internal, c: md.body.can_complete_internal });
      x = await P(T.pmt, `/tasks/${ti.id}/transitions/manager_complete`, { rowVersion: iv });
      ok('151: the requester cannot approve internal work', [403, 404].includes(x.status), x.status);
      x = await P(T.pm, `/tasks/${ti.id}/transitions/manager_complete`, { rowVersion: iv });
      const [dec] = await q("SELECT COUNT(*) AS n FROM review_decisions WHERE task_id = ? AND stage = 'manager' AND decision = 'approved'", [ti.id]);
      const [ev] = await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'REVIEW.APPROVED_INTERNAL' AND task_id = ?", [ti.id]);
      const [fb] = await q('SELECT COUNT(*) AS n FROM feedback_asks WHERE task_id = ?', [ti.id]);
      const [rv] = await q("SELECT r.status, (SELECT COUNT(*) FROM task_assignments a WHERE a.task_id = r.task_id AND a.status = 'COMPLETED') AS done FROM task_revisions r WHERE r.task_id = ?", [ti.id]);
      ok('151: "Approve only" -> COMPLETED, manager decision + log, round closed, no feedback asked', x.status === 200 && x.body.to === 'COMPLETED'
        && dec.n === 1 && ev.n === 1 && fb.n === 0 && rv.status === 'completed' && Number(rv.done) === 1, { b: x.body, dec, ev, fb, rv });
      const [pn] = await q("SELECT COUNT(*) AS n FROM notifications WHERE recipient_user_id = ? AND task_id = ?", [U.pmt, ti.id]);
      const [pb] = await q("SELECT COUNT(*) AS n FROM notifications WHERE recipient_user_id = ? AND task_id = ? AND event_code = 'REVIEW.APPROVED_INTERNAL' AND title LIKE 'Done internally%'", [U.pmt, ti.id]);
      ok('154: the requester gets a bell "Done internally"', Number(pn.n) >= 1 && Number(pb.n) === 1, { pn, pb });
      pv = await G(T.pmt, `/work-requests/${iw.id}`); const pt = await G(T.pmt, `/tasks/${ti.id}`);
      const li = await G(T.pmt, '/tasks?limit=500'); const sr = await G(T.pmt, '/search?q=Backend%20Node');
      ok('154: after "Approve as internal" the requester still sees the task (project, page, list, search), marked internal, without its work',
        pv.body.tasks.some((t1) => t1.id === ti.id && t1.is_internal === true) && pt.status === 200 && pt.body.is_internal === true && pt.body.submissions.length === 0
        && pt.body.decisions.length === 0 && li.body.items.some((t1) => t1.id === ti.id) && JSON.stringify(sr.body).includes('Backend Node.js'), { s: pt.status, subs: pt.body.submissions && pt.body.submissions.length });
      const af = await G(T.pmt, `/work-requests/${iw.id}/attachments`);
      ok('154: no file of the internal task reaches the requester', af.status === 200 && !(af.body.items || []).some((f1) => Number(f1.task_id) === Number(ti.id)), af.body.items && af.body.items.length);
      const [wst] = await q('SELECT status FROM work_requests WHERE id = ?', [iw.id]);
      ok('151: the project stays open while the final task is open', wst.status === 'IN_PROGRESS', wst);
      const act = await G(T.pmt, `/work-requests/${iw.id}/activity`);
      ok('154: the requester\'s Updates show the internal approval step', act.status === 200 && act.body.items.some((i1) => Number(i1.entity_id) === Number(ti.id) && i1.transition_code === 'manager_complete'), act.body.items && act.body.items.map((i1) => i1.transition_code));
      // Dashboard: internal, the requester columns "Not needed"
      const dd = await G(T.admin, `/datatable/admin/taskdetails/data?page=1&limit=-1`);
      const drow = dd.body.data.find((r1) => r1.task_id === ti.id) || {};
      ok('151: Dashboard: Internal Work = Yes, requester columns "Not needed", CM response = the approval', drow.task_internal === 'Yes'
        && drow.task_output_shared_with_client_timestamp === 'Not needed' && drow.task_output_response_by_client_timestamp === 'Not needed' && drow.task_output_response_by_cm_timestamp
        && drow.task_output_response_by_cm_timestamp !== 'Not needed', drow);
      // the final task goes to the requester as before; once it went there it can never be internal
      let fv = 1; const fa = async (code, b = {}) => { const res = await P(T.pa, `/tasks/${tf.id}/transitions/${code}`, { rowVersion: fv, ...b }); if (res.status === 200) fv = res.body.rowVersion; return res; };
      await fa('artist_accept', { startDate: start }); await fa('start'); await fa('submit', { link: 'https://example.com/site', comment: 'site', quantity: 1 });
      x = await P(T.pm, `/tasks/${tf.id}/transitions/manager_approve`, { rowVersion: fv }); fv = x.body.rowVersion;
      x = await P(T.pmt, `/tasks/${tf.id}/transitions/pmt_request_changes`, { rowVersion: fv, reason: 'Make the logo bigger' }); fv = x.body.rowVersion;
      ok('151: the requester asks a change on the final task (V2)', x.status === 200, x.body);
      x = await P(T.pm, `/tasks/${tf.id}/transitions/accept_change`, { rowVersion: fv, assigneeUserId: PA, deadline: far, complexity: 'medium' }); fv = x.body.rowVersion;
      await fa('artist_accept', { startDate: start }); await fa('start'); await fa('submit', { link: 'https://example.com/site2', comment: 'v2', quantity: 1 });
      md = await G(T.pm, `/tasks/${tf.id}`);
      x = await P(T.pm, `/tasks/${tf.id}/transitions/manager_complete`, { rowVersion: fv });
      ok('151: a task that went to the requester cannot be approved internally (422 NOT_INTERNAL), the button is not offered', md.body.can_complete_internal === false
        && x.status === 422 && x.body.error.code === 'NOT_INTERNAL', { c: md.body.can_complete_internal, s: x.status, b: x.body });
      x = await P(T.pm, `/tasks/${tf.id}/transitions/manager_approve`, { rowVersion: fv }); fv = x.body.rowVersion;
      x = await P(T.pmt, `/tasks/${tf.id}/transitions/pmt_approve`, { rowVersion: fv }); fv = x.body.rowVersion;
      const [wst2] = await q('SELECT status FROM work_requests WHERE id = ?', [iw.id]);
      ok('151: requester approves the final task -> the project is complete (internal task counted as done)', x.status === 200 && wst2.status === 'COMPLETED', { s: x.status, wst2 });
      x = await P(T.pm, `/tasks/${tf.id}/transitions/send_to_requester`, { rowVersion: fv });
      ok('151: "Send to requester" only for internal work (422)', x.status === 422 && x.body.error.code === 'NOT_INTERNAL', x.body);
      // later the requester should see the internal task after all
      md = await G(T.pm, `/tasks/${ti.id}`);
      x = await P(T.pm, `/tasks/${ti.id}/transitions/send_to_requester`, { rowVersion: md.body.row_version });
      const [after] = await q('SELECT t.is_internal, t.status, w.status AS wr_status FROM tasks t JOIN work_requests w ON w.id = t.work_request_id WHERE t.id = ?', [ti.id]);
      const [pn2] = await q("SELECT COUNT(*) AS n FROM notifications WHERE recipient_user_id = ? AND task_id = ?", [U.pmt, ti.id]);
      pv = await G(T.pmt, `/tasks/${ti.id}`);
      ok('151: "Send to requester": requester review, not internal any more, project open again, requester told and can open it', x.status === 200 && after.status === 'PMT_REVIEW'
        && after.is_internal === 0 && after.wr_status === 'IN_PROGRESS' && Number(pn2.n) >= 1 && pv.status === 200 && (pv.body.submissions || []).length >= 1, { s: x.status, after, pn2, pv: pv.status });
      x = await P(T.pmt, `/tasks/${ti.id}/transitions/pmt_approve`, { rowVersion: pv.body.row_version });
      const [wst3] = await q('SELECT status FROM work_requests WHERE id = ?', [iw.id]);
      ok('151: the requester approves it -> the project is complete again', x.status === 200 && wst3.status === 'COMPLETED', { s: x.status, wst3 });
      const [ev2] = await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'REVIEW.SENT_TO_REQUESTER' AND task_id = ?", [ti.id]);
      ok('151: REVIEW.SENT_TO_REQUESTER logged', ev2.n === 1, ev2);
    }

    console.log('\n-- item 152 B: the manager corrects wrong project details (reason, logs, the requester is told)');
    {
      const P = (tok, p, b1) => call('PUT', p, { token: tok, body: b1 }); const G = (tok, p) => call('GET', p, { token: tok });
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Wrong details', brand: 'Wrng Brand' } }); const dw = x.body;
      await call('POST', `/work-requests/${dw.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      let pg = await G(T.pm, `/work-requests/${dw.id}`); const pgp = await G(T.pmt, `/work-requests/${dw.id}`);
      ok('152: "Edit details" for the manager, not for the requester', pg.body.can_manage.edit_details === true && !(pgp.body.can_manage && pgp.body.can_manage.edit_details), { m: pg.body.can_manage, p: pgp.body.can_manage });
      x = await P(T.pmt, `/work-requests/${dw.id}/details`, { brand: 'Right Brand', reason: 'x', rowVersion: pg.body.row_version });
      ok('152: the requester cannot use the manager correction (403)', x.status === 403, x.status);
      x = await P(T.pm, `/work-requests/${dw.id}/details`, { brand: 'Right Brand', rowVersion: pg.body.row_version });
      ok('152: no reason -> 400', x.status === 400 && /reason/.test(JSON.stringify(x.body)), x.body);
      const [other] = await q(`SELECT rt.id FROM request_types rt WHERE rt.status = 'active' AND NOT EXISTS (SELECT 1 FROM request_type_divisions d WHERE d.request_type_id = rt.id AND d.division_id = ?) LIMIT 1`, [pg.body.handling_division_id]);
      if (other) {
        x = await P(T.pm, `/work-requests/${dw.id}/details`, { requestTypeId: other.id, reason: 'Other work', rowVersion: pg.body.row_version });
        ok('152: a type of work of another vertical -> 400 (use Send to sister vertical)', x.status === 400 && /sister vertical/.test(JSON.stringify(x.body)), x.body);
      }
      const newPrio = pg.body.priority === 'high' ? 'medium' : 'high';
      x = await P(T.pm, `/work-requests/${dw.id}/details`, { brand: 'Right Brand', title: 'Right details', priority: newPrio, reason: 'The requester typed the brand wrong', rowVersion: pg.body.row_version });
      const [row] = await q('SELECT brand, title, priority, row_version FROM work_requests WHERE id = ?', [dw.id]);
      ok('152: saved: brand, name and urgency changed, row version up', x.status === 200 && row.brand === 'Right Brand' && row.title === 'Right details' && row.priority === newPrio
        && x.body.changed.length === 3 && row.row_version === pg.body.row_version + 1, { b: x.body, row });
      const [al] = await q("SELECT reason, actor_user_id, JSON_EXTRACT(before_data, '$.brand') AS b, JSON_EXTRACT(after_data, '$.brand') AS a FROM audit_logs WHERE event_code = 'WORK_REQUEST.DETAILS_CORRECTED' AND work_request_id = ?", [dw.id]);
      ok('152: audit log: before / after + reason + who', al && al.reason === 'The requester typed the brand wrong' && /Wrng Brand/.test(String(al.b)) && /Right Brand/.test(String(al.a)) && Number(al.actor_user_id) === Number((await q("SELECT id FROM users WHERE email = 'pinmgr@alembic.co.in'"))[0].id), al);
      const [sh] = await q("SELECT reason FROM status_history WHERE entity_type = 'work_request' AND entity_id = ? AND transition_code = 'details_corrected'", [dw.id]);
      ok('152: project timeline: why + each change', sh && /typed the brand wrong/.test(sh.reason) && /Brand: Wrng Brand → Right Brand/.test(sh.reason) && /Urgency:/.test(sh.reason), sh);
      const [nt] = await q("SELECT title, body FROM notifications WHERE recipient_user_id = ? AND work_request_id = ? AND event_code = 'WORK_REQUEST.DETAILS_CORRECTED'", [U.pmt, dw.id]);
      ok('152: the requester is told what changed and why', nt && /corrected/.test(nt.title) && /Why: The requester typed the brand wrong/.test(nt.body) && /Brand: Wrng Brand → Right Brand/.test(nt.body), nt);
      ok('152: this message also goes by email to the requester', require('../../backend/src/worker/notifications').PMT_EMAIL_EVENTS.includes('WORK_REQUEST.DETAILS_CORRECTED'));
      const act = await G(T.pmt, `/work-requests/${dw.id}/activity`);
      ok('152: the requester sees the correction in Updates', act.body.items.some((i1) => i1.transition_code === 'details_corrected'), act.body.items.map((i1) => i1.transition_code));
      x = await P(T.pm, `/work-requests/${dw.id}/details`, { brand: 'Other', reason: 'again', rowVersion: pg.body.row_version });
      ok('152: an old page cannot overwrite (409)', x.status === 409, x.status);
    }

    console.log('\n-- item 153: the manager edits a task / a change after giving it (internal work too)');
    {
      const P = (tok, p, b1) => call('POST', p, { token: tok, body: b1 }); const U1 = (tok, p, b1) => call('PUT', p, { token: tok, body: b1 }); const G = (tok, p) => call('GET', p, { token: tok });
      const lt = require('../../backend/src/utils/leadTime'); const hol = await require('../../backend/src/services/holiday.service').set(1);
      const [{ id: PA }] = await q("SELECT id FROM users WHERE email = 'pinartist@alembic.co.in'");
      let start = lt.todayIndia(); while (!lt.isWorkingDay(start, hol)) start = lt.addDays(start, 1);
      let far = lt.addDays(start, 30); while (!lt.isWorkingDay(far, hol)) far = lt.addDays(far, 1); // item 169: a working day
      let x = await P(T.pmt, '/work-requests', { ...wrBody, title: 'Edit task project' }); const ew = x.body;
      await P(T.pm, `/work-requests/${ew.id}/transitions/accept`, { rowVersion: 1 });
      x = await P(T.pm, `/work-requests/${ew.id}/tasks`, { title: 'Backend APIs', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: far, quantity: 1 });
      const et = x.body;
      let md = await G(T.pm, `/tasks/${et.id}`); const pd = await G(T.pmt, `/tasks/${et.id}`);
      ok('153: "Edit task" for the manager, not for the requester or the artist', md.body.can_edit === true && pd.body.can_edit === false
        && (await G(T.pa, `/tasks/${et.id}`)).body.can_edit === false, { m: md.body.can_edit, p: pd.body.can_edit });
      x = await U1(T.pm, `/tasks/${et.id}/details`, { title: 'No reason', rowVersion: md.body.row_version });
      ok('153: no reason -> 400', x.status === 400 && /reason/.test(JSON.stringify(x.body)), x.body);
      x = await U1(T.pmt, `/tasks/${et.id}/details`, { title: 'mine', reason: 'x', rowVersion: md.body.row_version });
      ok('153: the requester cannot edit a task (403)', x.status === 403, x.status);
      x = await U1(T.pa, `/tasks/${et.id}/details`, { title: 'mine', reason: 'x', rowVersion: md.body.row_version });
      ok('153: the artist cannot edit a task (403)', x.status === 403, x.status);
      const types = (await G(T.pm, `/work-requests/${ew.id}/task-types?taskId=${et.id}`)).body.items;
      const other = types.find((y) => Number(y.id) !== Number(tt.id));
      x = await U1(T.pm, `/tasks/${et.id}/details`, { taskTypeId: 999999, reason: 'x', rowVersion: md.body.row_version });
      ok('153: a task type outside the team -> 400', x.status === 400, x.status);
      const [pn0] = await q('SELECT COUNT(*) AS n FROM notifications WHERE recipient_user_id = ? AND task_id = ?', [U.pmt, et.id]);
      x = await U1(T.pm, `/tasks/${et.id}/details`, { title: 'Backend APIs (Node)', quantity: 3, complexity: 'high', internal: true, description: 'Only the API',
        ...(other ? { taskTypeId: other.id } : {}), reason: 'Wrong count and name', rowVersion: md.body.row_version });
      const [row] = await q('SELECT title, quantity, complexity, is_internal, task_type_id, description, row_version, status FROM tasks WHERE id = ?', [et.id]);
      ok('153: saved: name, how many, difficulty, instructions (+ type), internal mark (156); status unchanged, version up', x.status === 200 && row.title === 'Backend APIs (Node)' && row.quantity === 3
        && row.complexity === 'high' && row.is_internal === 1 && row.description === 'Only the API' && (!other || Number(row.task_type_id) === Number(other.id))
        && row.row_version === md.body.row_version + 1 && row.status === md.body.status, { b: x.body, row });
      const [al] = await q("SELECT reason, changed_fields, JSON_EXTRACT(before_data, '$.quantity') AS b, JSON_EXTRACT(after_data, '$.quantity') AS a FROM audit_logs WHERE event_code = 'TASK.UPDATED' AND task_id = ? ORDER BY id DESC LIMIT 1", [et.id]);
      ok('153: audit log: reason + before / after (how many 1 -> 3)', al && al.reason === 'Wrong count and name' && String(al.b) === '1' && String(al.a) === '3' && /is_internal/.test(JSON.stringify(al.changed_fields)), al);
      const [sh] = await q("SELECT reason, actor_user_id FROM status_history WHERE entity_type = 'task' AND entity_id = ? AND transition_code = 'task_edited'", [et.id]);
      ok('153: task timeline: why + each change', sh && /Wrong count and name/.test(sh.reason) && /How many: 1 → 3/.test(sh.reason) && /Difficulty: medium → high/.test(sh.reason), sh);
      const [an] = await q("SELECT COUNT(*) AS n FROM notifications WHERE recipient_user_id = ? AND task_id = ? AND event_code = 'TASK.UPDATED'", [PA, et.id]);
      const [pn1] = await q('SELECT COUNT(*) AS n FROM notifications WHERE recipient_user_id = ? AND task_id = ?', [U.pmt, et.id]);
      ok('153: the artist is told, the requester gets nothing new', Number(an.n) >= 1 && Number(pn1.n) === Number(pn0.n), { an, pn0, pn1 });
      md = await G(T.pm, `/tasks/${et.id}`);
      ok('153: the manager sees the edit in the timeline', md.body.history.some((h1) => h1.transition_code === 'task_edited'), md.body.history.map((h1) => h1.transition_code));
      x = await U1(T.pm, `/tasks/${et.id}/details`, { title: 'Stale', reason: 'x', rowVersion: md.body.row_version - 1 });
      ok('153: an old page cannot overwrite (409)', x.status === 409, x.status);
      // the work goes to the requester, who asks a change
      let fv = (await G(T.pm, `/tasks/${et.id}`)).body.row_version;
      const fa = async (code, b1 = {}) => { const res = await P(T.pa, `/tasks/${et.id}/transitions/${code}`, { rowVersion: fv, ...b1 }); if (res.status === 200) fv = res.body.rowVersion; return res; };
      await fa('artist_accept', { startDate: start }); await fa('start'); await fa('submit', { link: 'https://example.com/api', comment: 'done', quantity: 3 });
      x = await P(T.pm, `/tasks/${et.id}/transitions/manager_approve`, { rowVersion: fv }); fv = x.body.rowVersion;
      // change: the requester asks, the manager corrects the text
      x = await P(T.pmt, `/tasks/${et.id}/transitions/pmt_request_changes`, { rowVersion: fv, reason: 'Add the login API' }); fv = x.body.rowVersion;
      const [cr] = await q('SELECT id, public_id, reason FROM change_requests WHERE task_id = ? ORDER BY id DESC LIMIT 1', [et.id]);
      x = await U1(T.pmt, `/changes/${cr.public_id}/details`, { changeReason: 'mine', reason: 'x' });
      ok('153: the requester cannot use "Edit change" (403)', x.status === 403, x.status);
      x = await U1(T.pm, `/changes/${cr.public_id}/details`, { changeReason: 'Add the login and logout API' });
      ok('153: change edit without a reason -> 400', x.status === 400, x.status);
      x = await U1(T.pm, `/changes/${cr.public_id}/details`, { changeReason: 'Add the login and logout API', description: 'Use JWT', reason: 'Requester said it on call' });
      const [cr2] = await q('SELECT reason, description FROM change_requests WHERE id = ?', [cr.id]);
      const [sh2] = await q("SELECT reason FROM status_history WHERE entity_type = 'task' AND entity_id = ? AND transition_code = 'task_edited' ORDER BY id DESC LIMIT 1", [et.id]);
      const [al2] = await q("SELECT reason FROM audit_logs WHERE event_code = 'TASK.UPDATED' AND task_id = ? AND action = 'update_change' ORDER BY id DESC LIMIT 1", [et.id]);
      ok('153: change saved + audit (reason) + timeline line', x.status === 200 && cr2.reason === 'Add the login and logout API' && cr2.description === 'Use JWT'
        && al2 && al2.reason === 'Requester said it on call' && sh2 && /Requester said it on call/.test(sh2.reason), { b: x.body, cr2, al2, sh2 });
      const pt = await G(T.pmt, `/tasks/${et.id}`); const pa = await G(T.pmt, `/work-requests/${ew.id}/activity`);
      ok('153: the requester sees no edit lines (task timeline, Updates)', pt.status === 200 && !pt.body.history.some((h1) => h1.transition_code === 'task_edited')
        && !pa.body.items.some((i1) => i1.transition_code === 'task_edited'), pt.body.history.map((h1) => h1.transition_code));
      const pins = await call('PUT', `/pins/tasks/${et.id}`, { token: T.pm });
      const pl = await G(T.pm, '/pins');
      ok('153: pinned list carries is_internal (for the tag)', [200, 201].includes(pins.status) && pl.body.tasks.some((t1) => t1.id === et.id && 'is_internal' in t1), pins.status);
      await call('DELETE', `/pins/tasks/${et.id}`, { token: T.pm });
    }

    console.log('\n-- item 156: the internal tick in "Edit task" (mark before approval, untick after = send to the requester)');
    {
      const P = (tok, p, b1) => call('POST', p, { token: tok, body: b1 }); const U1 = (tok, p, b1) => call('PUT', p, { token: tok, body: b1 }); const G = (tok, p) => call('GET', p, { token: tok });
      const lt = require('../../backend/src/utils/leadTime'); const hol = await require('../../backend/src/services/holiday.service').set(1);
      const [{ id: PA }] = await q("SELECT id FROM users WHERE email = 'pinartist@alembic.co.in'");
      let start = lt.todayIndia(); while (!lt.isWorkingDay(start, hol)) start = lt.addDays(start, 1);
      let far = lt.addDays(start, 30); while (!lt.isWorkingDay(far, hol)) far = lt.addDays(far, 1); // item 169: a working day
      let x = await P(T.pmt, '/work-requests', { ...wrBody, title: 'Internal tick project' }); const iw = x.body;
      await P(T.pm, `/work-requests/${iw.id}/transitions/accept`, { rowVersion: 1 });
      const mk = async (title) => (await P(T.pm, `/work-requests/${iw.id}/tasks`, { title, taskTypeId: tt.id, complexity: 'low', assigneeUserId: PA, deadline: far })).body;
      const work = async (id) => { let v = (await G(T.pa, `/tasks/${id}`)).body.row_version; for (const [c, b1] of [['artist_accept', { startDate: start }], ['start', {}], ['submit', { link: 'https://example.com/x', comment: 'ok', quantity: 1 }]]) { const res = await P(T.pa, `/tasks/${id}/transitions/${c}`, { rowVersion: v, ...b1 }); v = res.body.rowVersion; } return v; };
      const a = await mk('DB schema'); const b2 = await mk('API layer');
      let md = await G(T.pm, `/tasks/${a.id}`);
      x = await U1(T.pm, `/tasks/${a.id}/details`, { internal: true, reason: 'Backend only', rowVersion: md.body.row_version });
      const [ra] = await q('SELECT is_internal, status FROM tasks WHERE id = ?', [a.id]);
      const [sa] = await q("SELECT reason FROM status_history WHERE entity_type = 'task' AND entity_id = ? AND transition_code = 'task_edited' ORDER BY id DESC LIMIT 1", [a.id]);
      ok('156: tick before approval -> marked (is_internal 1), status unchanged, timeline "Internal work: no → yes"', x.status === 200 && ra.is_internal === 1 && ra.status === md.body.status && sa && /Internal work: no → yes/.test(sa.reason), { b: x.body, ra, sa });
      ok('156: the requester still sees the marked task', (await G(T.pmt, `/tasks/${a.id}`)).status === 200);
      // marked, but the manager sends it to the requester after all -> normal work again
      let v = await work(a.id);
      x = await P(T.pm, `/tasks/${a.id}/transitions/manager_approve`, { rowVersion: v });
      const [ra2] = await q('SELECT is_internal, status FROM tasks WHERE id = ?', [a.id]);
      ok('156: marked task approved normally (no tick) -> requester review, mark gone', x.status === 200 && ra2.status === 'PMT_REVIEW' && ra2.is_internal === 0, ra2);
      md = await G(T.pm, `/tasks/${a.id}`);
      x = await U1(T.pm, `/tasks/${a.id}/details`, { internal: true, reason: 'x', rowVersion: md.body.row_version });
      ok('156: after it went to the requester the tick is locked (switch "sent", 422 NOT_INTERNAL)', md.body.internal_switch === 'sent' && x.status === 422 && x.body.error.code === 'NOT_INTERNAL', { sw: md.body.internal_switch, s: x.status });
      // approved internally, then unticked in Edit task -> sent to the requester
      v = await work(b2.id);
      x = await P(T.pm, `/tasks/${b2.id}/transitions/manager_complete`, { rowVersion: v });
      md = await G(T.pm, `/tasks/${b2.id}`);
      ok('156: approved internally -> switch "send"', x.status === 200 && md.body.status === 'COMPLETED' && md.body.internal_switch === 'send', md.body.internal_switch);
      x = await U1(T.pm, `/tasks/${b2.id}/details`, { internal: false, title: 'API layer (v1)', reason: 'Requester wants to see the API docs', rowVersion: md.body.row_version });
      const [rb] = await q('SELECT is_internal, status, title FROM tasks WHERE id = ?', [b2.id]);
      const [st] = await q("SELECT reason FROM status_history WHERE entity_type = 'task' AND entity_id = ? AND transition_code = 'send_to_requester'", [b2.id]);
      const [ev] = await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'REVIEW.SENT_TO_REQUESTER' AND task_id = ?", [b2.id]);
      ok('156: untick after the internal approval -> name saved + "Send to requester" step (reason, log), requester review', x.status === 200 && x.body.sentToRequester === true
        && rb.status === 'PMT_REVIEW' && rb.is_internal === 0 && rb.title === 'API layer (v1)' && st && st.reason === 'Requester wants to see the API docs' && Number(ev.n) === 1, { b: x.body, rb, st, ev });
      const pv = await G(T.pmt, `/tasks/${b2.id}`);
      ok('156: the requester can now check its work', pv.status === 200 && pv.body.submissions.length >= 1 && pv.body.is_internal === false, pv.body.submissions && pv.body.submissions.length);
    }

    console.log('\n-- item 159: difficulty always set by the manager (task without one, every change)');
    {
      const P = (tok, p, b1) => call('POST', p, { token: tok, body: b1 }); const G = (tok, p) => call('GET', p, { token: tok });
      const lt = require('../../backend/src/utils/leadTime'); const hol = await require('../../backend/src/services/holiday.service').set(1);
      const [{ id: PA }] = await q("SELECT id FROM users WHERE email = 'pinartist@alembic.co.in'");
      let start = lt.todayIndia(); while (!lt.isWorkingDay(start, hol)) start = lt.addDays(start, 1);
      let far = lt.addDays(start, 30); while (!lt.isWorkingDay(far, hol)) far = lt.addDays(far, 1); // item 169: a working day
      let x = await P(T.pmt, '/work-requests', { ...wrBody, title: 'Complexity project' }); const cw = x.body;
      await P(T.pm, `/work-requests/${cw.id}/transitions/accept`, { rowVersion: 1 });
      const tk = (await P(T.pm, `/work-requests/${cw.id}/tasks`, { title: 'Old style task', taskTypeId: tt.id, complexity: 'low', assigneeUserId: PA, deadline: far })).body;
      await root.query('UPDATE tasks SET complexity = NULL WHERE id = ?', [tk.id]); // like an old task without a difficulty
      const [{ id: PB }] = await q("SELECT id FROM users WHERE email = 'art@alembic.co.in'").catch(() => [{ id: null }]);
      let md = await G(T.pm, `/tasks/${tk.id}`);
      const other = (await G(T.pm, `/work-requests/${cw.id}/assignees?taskId=${tk.id}`)).body.items.find((p1) => Number(p1.id) !== Number(PA)) || { id: PB };
      x = await P(T.pm, `/tasks/${tk.id}/transitions/reassign`, { rowVersion: md.body.row_version, assigneeUserId: other.id, deadline: far, reason: 'Load' });
      ok('159: giving a task without a difficulty needs one (400)', x.status === 400 && /complexity/.test(JSON.stringify(x.body)), x.body);
      x = await P(T.pm, `/tasks/${tk.id}/transitions/reassign`, { rowVersion: md.body.row_version, assigneeUserId: other.id, deadline: far, reason: 'Load', complexity: 'high' });
      const [t1] = await q('SELECT complexity FROM tasks WHERE id = ?', [tk.id]);
      ok('159: with it -> saved on the task', x.status === 200 && t1.complexity === 'high', { s: x.status, t1 });
      // back to the first artist, work, approve, the requester asks a change
      md = await G(T.pm, `/tasks/${tk.id}`);
      x = await P(T.pm, `/tasks/${tk.id}/transitions/reassign`, { rowVersion: md.body.row_version, assigneeUserId: PA, deadline: far, reason: 'Back' });
      let v = x.body.rowVersion;
      for (const [c, b1] of [['artist_accept', { startDate: start }], ['start', {}], ['submit', { link: 'https://example.com/c', comment: 'ok', quantity: 1 }]]) { const res = await P(T.pa, `/tasks/${tk.id}/transitions/${c}`, { rowVersion: v, ...b1 }); v = res.body.rowVersion; }
      x = await P(T.pm, `/tasks/${tk.id}/transitions/manager_approve`, { rowVersion: v }); v = x.body.rowVersion;
      x = await P(T.pmt, `/tasks/${tk.id}/transitions/pmt_request_changes`, { rowVersion: v, reason: 'Bigger logo' }); v = x.body.rowVersion;
      x = await P(T.pm, `/tasks/${tk.id}/transitions/accept_change`, { rowVersion: v, assigneeUserId: PA, deadline: far });
      const [cr0] = await q('SELECT status, complexity FROM change_requests WHERE task_id = ? ORDER BY id DESC LIMIT 1', [tk.id]);
      ok('159: accepting a change without its difficulty -> 400, nothing saved', x.status === 400 && /complexity/.test(JSON.stringify(x.body)) && cr0.status === 'OPEN' && cr0.complexity === null, { s: x.status, cr0 });
      x = await P(T.pm, `/tasks/${tk.id}/transitions/accept_change`, { rowVersion: v, assigneeUserId: PA, deadline: far, complexity: 'medium' });
      const [cr1] = await q('SELECT id, public_id, status, complexity FROM change_requests WHERE task_id = ? ORDER BY id DESC LIMIT 1', [tk.id]);
      const [t2] = await q('SELECT complexity FROM tasks WHERE id = ?', [tk.id]);
      const [hs] = await q("SELECT JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.change_complexity.to')) AS cx FROM status_history WHERE entity_type = 'task' AND entity_id = ? AND transition_code = 'assign_change' ORDER BY id DESC LIMIT 1", [tk.id]);
      ok('159: change accepted with its own difficulty (task keeps its own), logged in the step', x.status === 200 && cr1.complexity === 'medium' && t2.complexity === 'high' && hs && hs.cx === 'medium', { cr1, t2, hs });
      md = await G(T.pm, `/tasks/${tk.id}`);
      ok('159: the task page lists the change with its difficulty', (md.body.changes || []).some((c) => c.id === cr1.id && c.complexity === 'medium'));
      x = await call('PUT', `/changes/${cr1.public_id}/details`, { token: T.pm, body: { complexity: 'ultra', reason: 'Much more work than it looked' } });
      const [cr2] = await q('SELECT complexity FROM change_requests WHERE id = ?', [cr1.id]);
      const [sl] = await q("SELECT reason FROM status_history WHERE entity_type = 'task' AND entity_id = ? AND transition_code = 'task_edited' ORDER BY id DESC LIMIT 1", [tk.id]);
      ok('159: "Edit change" corrects its difficulty (logged: "Difficulty: medium → ultra")', x.status === 200 && cr2.complexity === 'ultra' && sl && /Difficulty: medium → ultra/.test(sl.reason), { s: x.status, cr2, sl });
      x = await call('PUT', `/changes/${cr1.public_id}/details`, { token: T.pm, body: { complexity: 'huge', reason: 'x' } });
      ok('159: unknown difficulty -> 400', x.status === 400, x.status);
    }

    console.log('\n-- item 160: the manager raises a change on work sent to the requester; the requester confirms it');
    {
      const P = (tok, p, b1) => call('POST', p, { token: tok, body: b1 }); const G = (tok, p) => call('GET', p, { token: tok });
      const lt = require('../../backend/src/utils/leadTime'); const hol = await require('../../backend/src/services/holiday.service').set(1);
      const [{ id: PA }] = await q("SELECT id FROM users WHERE email = 'pinartist@alembic.co.in'");
      let start = lt.todayIndia(); while (!lt.isWorkingDay(start, hol)) start = lt.addDays(start, 1);
      let far = lt.addDays(start, 30); while (!lt.isWorkingDay(far, hol)) far = lt.addDays(far, 1); // item 169: a working day
      let x = await P(T.pmt, '/work-requests', { ...wrBody, title: 'Manager change project' }); const mw = x.body;
      await P(T.pm, `/work-requests/${mw.id}/transitions/accept`, { rowVersion: 1 });
      const rv = async (id) => (await G(T.pm, `/tasks/${id}`)).body.row_version;
      const artist = async (id, steps) => { let v = await rv(id); for (const [c, b1] of steps) { const res = await P(T.pa, `/tasks/${id}/transitions/${c}`, { rowVersion: v, ...b1 }); v = res.body.rowVersion; } return v; };
      const toReview = async (title) => {
        const t0 = (await P(T.pm, `/work-requests/${mw.id}/tasks`, { title, taskTypeId: tt.id, complexity: 'low', assigneeUserId: PA, deadline: far })).body;
        const v = await artist(t0.id, [['artist_accept', { startDate: start }], ['start', {}], ['submit', { link: 'https://example.com/m', comment: 'ok', quantity: 1 }]]);
        await P(T.pm, `/tasks/${t0.id}/transitions/manager_approve`, { rowVersion: v });
        return t0;
      };
      const lastCr = async (id) => (await q('SELECT * FROM change_requests WHERE task_id = ? ORDER BY id DESC LIMIT 1', [id]))[0];
      const A = await toReview('Banner A'); const B = await toReview('Banner B'); const C = await toReview('Banner C');

      x = await P(T.pmt, `/tasks/${A.id}/transitions/manager_raise_change`, { rowVersion: await rv(A.id), reason: 'x' });
      ok('160: the requester cannot use "Raise a change" (403)', x.status === 403, x.status);
      x = await P(T.pm, `/tasks/${A.id}/transitions/manager_raise_change`, { rowVersion: await rv(A.id) });
      ok('160: raising a change needs a reason (400)', x.status === 400, x.status);
      const [pn0] = await q("SELECT COUNT(*) AS n FROM notifications WHERE recipient_user_id = ? AND event_code = 'CHANGE_REQUEST.RAISED_BY_MANAGER'", [U.pmt]);
      x = await P(T.pm, `/tasks/${A.id}/transitions/manager_raise_change`, { rowVersion: await rv(A.id), reason: 'Logo is blurry on mobile' });
      let cr = await lastCr(A.id);
      const [ta] = await q('SELECT status, current_revision_no FROM tasks WHERE id = ?', [A.id]);
      const [al] = await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'CHANGE_REQUEST.RAISED_BY_MANAGER' AND task_id = ?", [A.id]);
      const [pn1] = await q("SELECT COUNT(*) AS n FROM notifications WHERE recipient_user_id = ? AND event_code = 'CHANGE_REQUEST.RAISED_BY_MANAGER'", [U.pmt]);
      ok('160: raised from the requester review: V2 opens (like today), origin manager, waiting for the requester, logged, requester told',
        x.status === 200 && x.body.requesterCheck === 'waiting' && cr.origin === 'manager_initiated' && cr.requester_check === 'waiting' && ta.status === 'CHANGES_REQUESTED'
        && Number(ta.current_revision_no) === 2 && Number(al.n) === 1 && Number(pn1.n) === Number(pn0.n) + 1, { b: x.body, cr, ta, al, pn0, pn1 });
      let pend = await G(T.pmt, '/me/change-checks');
      const sum = await G(T.pmt, '/me/summary');
      ok('160: the requester has it in /me/change-checks (+ summary count); the manager has none', pend.body.items.some((i1) => i1.id === cr.id && i1.reason === 'Logo is blurry on mobile' && i1.path)
        && sum.body.changeChecks >= 1 && (await G(T.pm, '/me/change-checks')).body.items.length === 0, { items: pend.body.items, s: sum.body.changeChecks });
      let pg = await G(T.pmt, `/changes/${cr.public_id}`);
      ok('160: the change page asks the requester (can_answer_check)', pg.status === 200 && pg.body.can_answer_check === true && pg.body.change.requester_check === 'waiting', pg.body.can_answer_check);
      x = await P(T.pm, `/changes/${cr.public_id}/requester-check`, { answer: 'genuine' });
      ok('160: only the requester of the project can answer (403)', x.status === 403, x.status);
      x = await P(T.pmt, `/changes/${cr.public_id}/requester-check`, { answer: 'not_genuine' });
      ok('160: "not genuine" needs a reason (400)', x.status === 400, x.status);
      // A: not started yet -> "not genuine" cancels it at once, back to the requester review of V1
      x = await P(T.pmt, `/changes/${cr.public_id}/requester-check`, { answer: 'not_genuine', reason: 'The logo is fine' });
      cr = await lastCr(A.id);
      const [ta2] = await q('SELECT status, current_revision_no FROM tasks WHERE id = ?', [A.id]);
      const [sd] = await q("SELECT reason FROM status_history WHERE entity_type = 'task' AND entity_id = ? AND transition_code = 'requester_disputed'", [A.id]);
      const [ad] = await q("SELECT reason FROM audit_logs WHERE event_code = 'CHANGE_REQUEST.REQUESTER_DISPUTED' AND task_id = ?", [A.id]);
      ok('160: not started + "not genuine" -> change cancelled, task back to the requester review (V1), answer logged (audit + timeline)',
        x.status === 200 && x.body.cancelled === true && cr.status === 'CANCELLED' && cr.requester_check === 'not_genuine' && cr.requester_check_note === 'The logo is fine'
        && ta2.status === 'PMT_REVIEW' && Number(ta2.current_revision_no) === 1 && sd && /The logo is fine/.test(sd.reason) && ad && ad.reason === 'The logo is fine', { b: x.body, cr, ta2, sd, ad });
      x = await P(T.pmt, `/changes/${cr.public_id}/requester-check`, { answer: 'genuine' });
      ok('160: answering twice -> 409', x.status === 409, x.status);

      // B: completed, the manager raises a change, the work starts, the requester says "not genuine", the manager stops it
      x = await P(T.pmt, `/tasks/${B.id}/transitions/pmt_approve`, { rowVersion: await rv(B.id) });
      x = await P(T.pm, `/tasks/${B.id}/transitions/manager_raise_change`, { rowVersion: await rv(B.id), reason: 'Wrong colour code used' });
      let crB = await lastCr(B.id);
      ok('160: raised on completed work -> waiting for the requester', x.status === 200 && crB.requester_check === 'waiting', crB);
      x = await P(T.pm, `/tasks/${B.id}/transitions/accept_change`, { rowVersion: await rv(B.id), assigneeUserId: PA, deadline: far, complexity: 'low' });
      ok('160: the team can start before the answer (accept + assign)', x.status === 200, x.body);
      await artist(B.id, [['artist_accept', { startDate: start }], ['start', {}]]);
      const [hn0] = await q("SELECT COUNT(*) AS n FROM notifications WHERE task_id = ? AND event_code = 'CHANGE_REQUEST.REQUESTER_DISPUTED'", [B.id]);
      x = await P(T.pmt, `/changes/${crB.public_id}/requester-check`, { answer: 'not_genuine', reason: 'We never asked for it' });
      crB = await lastCr(B.id);
      const [hn1] = await q("SELECT COUNT(*) AS n FROM notifications WHERE task_id = ? AND event_code = 'CHANGE_REQUEST.REQUESTER_DISPUTED'", [B.id]);
      const [tb] = await q('SELECT status FROM tasks WHERE id = ?', [B.id]);
      ok('160: started + "not genuine" -> not cancelled, managers told to decide', x.status === 200 && x.body.cancelled === false && crB.status !== 'CANCELLED'
        && crB.requester_check === 'not_genuine' && tb.status === 'IN_PROGRESS' && Number(hn1.n) > Number(hn0.n), { b: x.body, crB, tb, hn0, hn1 });
      pg = await G(T.pm, `/changes/${crB.public_id}`);
      ok('160: the manager sees the decision buttons (can_decide_dispute)', pg.body.can_decide_dispute === true, pg.body.can_decide_dispute);
      x = await P(T.pmt, `/changes/${crB.public_id}/dispute-decision`, { decision: 'cancel', reason: 'x' });
      ok('160: the requester cannot decide (403)', x.status === 403, x.status);
      x = await P(T.pm, `/changes/${crB.public_id}/dispute-decision`, { decision: 'cancel' });
      ok('160: a decision needs a reason (400)', x.status === 400, x.status);
      x = await P(T.pm, `/changes/${crB.public_id}/dispute-decision`, { decision: 'cancel', reason: 'Agreed with the requester' });
      crB = await lastCr(B.id);
      const [tb2] = await q('SELECT status, current_revision_no FROM tasks WHERE id = ?', [B.id]);
      const [ss] = await q("SELECT COUNT(*) AS n FROM status_history WHERE entity_type = 'task' AND entity_id = ? AND transition_code IN ('stop_change','dispute_decided')", [B.id]);
      const [ab] = await q("SELECT JSON_UNQUOTE(JSON_EXTRACT(after_data, '$.dispute_decision')) AS d, reason FROM audit_logs WHERE event_code = 'CHANGE_REQUEST.DISPUTE_DECIDED' AND task_id = ?", [B.id]);
      const [asg] = await q("SELECT COUNT(*) AS n FROM task_assignments WHERE task_id = ? AND status IN ('PENDING','ACCEPTED')", [B.id]);
      ok('160: "Cancel the change" after the start -> stopped, task completed again (V1), nobody holds it, logged (stop + decision)',
        x.status === 200 && x.body.cancelled === true && crB.status === 'CANCELLED' && crB.dispute_decision === 'cancel' && tb2.status === 'COMPLETED'
        && Number(tb2.current_revision_no) === 1 && Number(ss.n) === 2 && ab && ab.d === 'cancel' && ab.reason === 'Agreed with the requester' && Number(asg.n) === 0, { b: x.body, crB, tb2, ss, ab, asg });
      { // the manager's screen after the cancel: everything the "Raise a change" button needs
        const tp = await G(T.pm, `/tasks/${B.id}`); const wfc = await G(T.pm, '/workflow'); const me = await G(T.pm, '/auth/me');
        const row = wfc.body.transitions.find((w1) => w1.transition_code === 'manager_raise_change' && w1.from_state === tp.body.status);
        ok('160: after the cancel the manager can raise again (task current, can_edit, step + permission there)', tp.body.status === 'COMPLETED' && tp.body.can_edit === true
          && !(tp.body.changes || []).some((c) => c.current) && row && me.body.permissions.includes(row.permission_code), { st: tp.body.status, ce: tp.body.can_edit, row, perms: me.body.permissions && me.body.permissions.length });
        const again = await P(T.pm, `/tasks/${B.id}/transitions/manager_raise_change`, { rowVersion: tp.body.row_version, reason: 'Second try' });
        const [rb] = await q('SELECT r.revision_no FROM change_requests c JOIN task_revisions r ON r.id = c.revision_id WHERE c.task_id = ? ORDER BY c.id DESC LIMIT 1', [B.id]);
        ok('160: raised again after a cancelled V2 -> V3', again.status === 200 && Number(rb.revision_no) === 3, { s: again.status, rb });
        await P(T.pm, `/tasks/${B.id}/transitions/withdraw_change`, { rowVersion: again.body.rowVersion, reason: 'test cleanup' });
      }
      x = await P(T.pm, `/changes/${crB.public_id}/dispute-decision`, { decision: 'continue', reason: 'again' });
      ok('160: deciding twice -> 409', x.status === 409, x.status);

      // C: the requester confirms
      x = await P(T.pm, `/tasks/${C.id}/transitions/manager_raise_change`, { rowVersion: await rv(C.id), reason: 'Missing disclaimer' });
      let crC = await lastCr(C.id);
      x = await P(T.pmt, `/changes/${crC.public_id}/requester-check`, { answer: 'genuine' });
      crC = await lastCr(C.id);
      const [ac] = await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'CHANGE_REQUEST.REQUESTER_CONFIRMED' AND task_id = ?", [C.id]);
      const [mc] = await q("SELECT COUNT(*) AS n FROM notifications WHERE task_id = ? AND event_code = 'CHANGE_REQUEST.REQUESTER_CONFIRMED'", [C.id]);
      pend = await G(T.pmt, '/me/change-checks');
      ok('160: "Yes, it is needed" -> genuine, logged, manager told, no longer asked', x.status === 200 && crC.requester_check === 'genuine' && crC.status === 'OPEN'
        && Number(ac.n) === 1 && Number(mc.n) >= 1 && !pend.body.items.some((i1) => i1.id === crC.id), { crC, ac, mc });
      x = await P(T.pm, `/changes/${crC.public_id}/dispute-decision`, { decision: 'continue', reason: 'x' });
      ok('160: no decision on a confirmed change (422 NOT_DISPUTED)', x.status === 422 && x.body.error.code === 'NOT_DISPUTED', x.body);
      x = await P(T.pm, `/tasks/${C.id}/transitions/stop_change`, { rowVersion: await rv(C.id), reason: 'x' });
      ok('160: "stop change" only for a disputed change (422)', x.status === 422, x.status);

      // A again: raised, started, "not genuine", the manager continues
      x = await P(T.pm, `/tasks/${A.id}/transitions/manager_raise_change`, { rowVersion: await rv(A.id), reason: 'Logo really is blurry' });
      let crA = await lastCr(A.id);
      await P(T.pm, `/tasks/${A.id}/transitions/accept_change`, { rowVersion: await rv(A.id), assigneeUserId: PA, deadline: far, complexity: 'medium' });
      await artist(A.id, [['artist_accept', { startDate: start }], ['start', {}]]);
      await P(T.pmt, `/changes/${crA.public_id}/requester-check`, { answer: 'not_genuine', reason: 'Looks fine to me' });
      const [pc0] = await q("SELECT COUNT(*) AS n FROM notifications WHERE recipient_user_id = ? AND event_code = 'CHANGE_REQUEST.DISPUTE_DECIDED'", [U.pmt]);
      x = await P(T.pm, `/changes/${crA.public_id}/dispute-decision`, { decision: 'continue', reason: 'It is blurry on phones, screenshot in comments' });
      crA = await lastCr(A.id);
      const [ta3] = await q('SELECT status FROM tasks WHERE id = ?', [A.id]);
      const [pc1] = await q("SELECT COUNT(*) AS n FROM notifications WHERE recipient_user_id = ? AND event_code = 'CHANGE_REQUEST.DISPUTE_DECIDED'", [U.pmt]);
      ok('160: "Continue the change" -> work goes on, decision saved + requester told', x.status === 200 && crA.dispute_decision === 'continue' && crA.status !== 'CANCELLED'
        && ta3.status === 'IN_PROGRESS' && Number(pc1.n) === Number(pc0.n) + 1, { b: x.body, crA, ta3, pc0, pc1 });
      const ph = await G(T.pmt, `/tasks/${A.id}`);
      ok('160: the requester sees the steps in the task timeline', ['requester_disputed', 'dispute_decided'].every((c) => ph.body.history.some((h1) => h1.transition_code === c)), ph.body.history.map((h1) => h1.transition_code));
    }

    console.log('\n-- item 161: shared work must be answered within 7 working days, else D-Map is paused for the requester');
    {
      const P = (tok, p, b1) => call('POST', p, { token: tok, body: b1 }); const G = (tok, p) => call('GET', p, { token: tok });
      const lt = require('../../backend/src/utils/leadTime'); const hol = await require('../../backend/src/services/holiday.service').set(1);
      const rwS = require('../../backend/src/services/reviewWait.service');
      ok('161: working days: Fri -> Mon = 1; Monday a holiday = 0; same day = 0', rwS.workingDaysAfter('2026-12-18', '2026-12-21', new Set()) === 1
        && rwS.workingDaysAfter('2026-12-18', '2026-12-21', new Set(['2026-12-21'])) === 0 && rwS.workingDaysAfter('2026-12-21', '2026-12-21', new Set()) === 0);
      const [{ id: PA }] = await q("SELECT id FROM users WHERE email = 'pinartist@alembic.co.in'");
      let start = lt.todayIndia(); while (!lt.isWorkingDay(start, hol)) start = lt.addDays(start, 1);
      let far = lt.addDays(start, 30); while (!lt.isWorkingDay(far, hol)) far = lt.addDays(far, 1); // item 169: a working day
      let x = await P(T.pmt, '/work-requests', { ...wrBody, title: 'Answer window project' }); const rwp = x.body;
      await P(T.pm, `/work-requests/${rwp.id}/transitions/accept`, { rowVersion: 1 });
      const rv = async (id) => (await G(T.pm, `/tasks/${id}`)).body.row_version;
      const toReview = async (title) => {
        const t0 = (await P(T.pm, `/work-requests/${rwp.id}/tasks`, { title, taskTypeId: tt.id, complexity: 'low', assigneeUserId: PA, deadline: far })).body;
        let v = await rv(t0.id);
        for (const [c, b1] of [['artist_accept', { startDate: start }], ['start', {}], ['submit', { link: 'https://example.com/w', comment: 'ok', quantity: 1 }]]) { const res = await P(T.pa, `/tasks/${t0.id}/transitions/${c}`, { rowVersion: v, ...b1 }); v = res.body.rowVersion; }
        await P(T.pm, `/tasks/${t0.id}/transitions/manager_approve`, { rowVersion: v });
        return t0;
      };
      // status_history cannot be changed (DB trigger): the clock of the answer window moves 20 days ahead instead
      const realToday = lt.todayIndia; const ahead = () => { lt.todayIndia = () => lt.addDays(realToday(), 20); }; const nowAgain = () => { lt.todayIndia = realToday; };
      const W1 = await toReview('Poster 1'); const W2 = await toReview('Poster 2'); const W3 = await toReview('Poster 3');
      let pv = await G(T.pmt, `/tasks/${W1.id}`);
      ok('161: shared today -> the requester has 7 working days, not blocked', pv.body.review_wait && pv.body.review_wait.allowed === 7 && pv.body.review_wait.passed === 0
        && pv.body.review_wait.left === 7 && pv.body.review_wait.blocked === false, pv.body.review_wait);
      // the shares were made before the rule started (start time = now + 1 minute) -> they do not count
      await root.query("UPDATE tenant_settings SET setting_value = JSON_QUOTE(DATE_FORMAT(UTC_TIMESTAMP() + INTERVAL 1 MINUTE, '%Y-%m-%d %H:%i:%s')) WHERE tenant_id = 1 AND setting_key = 'review.response_start_at'");
      require('../../backend/src/services/settings.service').clear();
      ok('161: work shared before the rule started does not count (no window)', (await G(T.pmt, `/tasks/${W1.id}`)).body.review_wait === null);
      await root.query("UPDATE tenant_settings SET setting_value = JSON_QUOTE('2020-01-01 00:00:00') WHERE tenant_id = 1 AND setting_key = 'review.response_start_at'");
      require('../../backend/src/services/settings.service').clear();
      // W3 like old D-Map work: its last share row came from the migration
      await root.query(`INSERT INTO status_history (tenant_id, entity_type, entity_id, work_request_id, from_status, to_status, transition_code, actor_type, source, occurred_at)
                        VALUES (1, 'task', ?, ?, 'MANAGER_REVIEW', 'PMT_REVIEW', 'manager_approve', 'system', 'migration', UTC_TIMESTAMP(3) + INTERVAL 1 SECOND)`, [W3.id, rwp.id]);
      ahead(); // 20 days later -> past 7 working days
      let blk = await G(T.pmt, '/me/review-block');
      const sm = await G(T.pmt, '/me/summary');
      ok('161: after 7 working days -> blocked (W1, W2); migrated share W3 never blocks; summary count', blk.status === 200 && blk.body.items.some((i1) => i1.task_id === W1.id && i1.passed > 7)
        && blk.body.items.some((i1) => i1.task_id === W2.id) && !blk.body.items.some((i1) => i1.task_id === W3.id) && sm.body.reviewBlocked >= 2, { items: blk.body.items, s: sm.body.reviewBlocked });
      ok('161: the manager is never blocked', (await G(T.pm, '/me/review-block')).body.items.length === 0);
      pv = await G(T.pm, `/tasks/${W1.id}`);
      ok('161: the task page shows it blocked (for the manager too)', pv.body.review_wait && pv.body.review_wait.blocked === true, pv.body.review_wait);
      // the reminder job: day count + warning, the block logged once, the managers told
      const jobs = require('../../backend/src/worker/jobs'); const job = { tenant_id: 1, timezone: 'Asia/Kolkata' };
      const now = new Date(`${lt.todayIndia()}T09:00:00+05:30`);
      if (lt.isWorkingDay(lt.todayIndia(), await require('../../backend/src/services/holiday.service').set(1))) { // item 182: no reminder on weekends / holidays
        await jobs.pmt_review_reminder({ job, now }); await jobs.pmt_review_reminder({ job, now: new Date(now.getTime() + 60000) });
        const [pa] = await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'REVIEW.ACCESS_PAUSED' AND task_id = ?", [W1.id]);
        const [pw] = await q('SELECT paused_at FROM review_waits WHERE task_id = ?', [W1.id]);
        const [mn] = await q("SELECT COUNT(*) AS n FROM notifications WHERE task_id = ? AND event_code = 'REVIEW.ACCESS_PAUSED'", [W1.id]);
        const [rm] = await q("SELECT title, body FROM notifications WHERE event_code = 'PMT.REVIEW_PENDING_REMINDER' AND recipient_user_id = ? ORDER BY id DESC LIMIT 1", [U.pmt]);
        ok('161: reminder job -> block logged once (audit + review_waits), managers told once, reminder says "paused" + the warning',
          Number(pa.n) === 1 && pw && pw.paused_at && Number(mn.n) >= 1 && rm && /paused/.test(rm.title) && /lose access to D-Map/.test(rm.body) && /NOT ANSWERED IN TIME/.test(rm.body), { pa, pw, mn, rm });
      } else ok('161: (today is a holiday: reminder job skipped)', true);
      // extra days
      x = await P(T.pmt, `/tasks/${W1.id}/review-extra-days`, { days: 3, reason: 'x' });
      ok('161: the requester cannot give themselves extra days (403)', x.status === 403, x.status);
      x = await P(T.pm, `/tasks/${W1.id}/review-extra-days`, { days: 3 });
      const x0 = await P(T.pm, `/tasks/${W1.id}/review-extra-days`, { days: 0, reason: 'x' });
      ok('161: extra days need a reason and 1 to 30 days (400)', x.status === 400 && x0.status === 400, [x.status, x0.status]);
      x = await P(T.pm, `/tasks/${W1.id}/review-extra-days`, { days: 30, reason: 'Requester was on leave' });
      const [ex] = await q('SELECT extra_days FROM review_waits WHERE task_id = ?', [W1.id]);
      const [ea] = await q("SELECT reason FROM audit_logs WHERE event_code = 'REVIEW.EXTRA_DAYS_GIVEN' AND task_id = ?", [W1.id]);
      const [eh] = await q("SELECT reason FROM status_history WHERE entity_type = 'task' AND entity_id = ? AND transition_code = 'review_extra_days'", [W1.id]);
      const [en] = await q("SELECT COUNT(*) AS n FROM notifications WHERE task_id = ? AND event_code = 'REVIEW.EXTRA_DAYS_GIVEN' AND recipient_user_id = ?", [W1.id, U.pmt]);
      blk = await G(T.pmt, '/me/review-block');
      ok('161: manager gives 30 extra days -> not blocked by W1 any more; saved, logged (audit + timeline), requester told',
        x.status === 200 && x.body.blocked === false && Number(ex.extra_days) === 30 && ea && ea.reason === 'Requester was on leave' && eh && /30 more working days/.test(eh.reason)
        && Number(en.n) === 1 && !blk.body.items.some((i1) => i1.task_id === W1.id), { b: x.body, ex, ea, eh, en });
      pv = await G(T.pmt, `/tasks/${W1.id}`);
      ok('161: the share keeps its date: the timeline line does not restart the count', pv.body.review_wait && pv.body.review_wait.extra_days === 30 && pv.body.review_wait.passed > 7, pv.body.review_wait);
      // the requester answers W2 -> free
      nowAgain();
      x = await P(T.pmt, `/tasks/${W2.id}/transitions/pmt_approve`, { rowVersion: await rv(W2.id) });
      ahead();
      blk = await G(T.pmt, '/me/review-block');
      ok('161: answering (approve) frees the requester', x.status === 200 && !blk.body.items.some((i1) => i1.task_id === W2.id), blk.body.items);
      x = await P(T.pm, `/tasks/${W2.id}/review-extra-days`, { days: 2, reason: 'x' });
      ok('161: no extra days for work that is not waiting (422)', x.status === 422 && x.body.error.code === 'NOT_COUNTING', x.body);
      nowAgain();
      // back to "only new shares" for the rest of the tests
      await root.query("UPDATE tenant_settings SET setting_value = JSON_QUOTE(DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%d %H:%i:%s')) WHERE tenant_id = 1 AND setting_key = 'review.response_start_at'");
      require('../../backend/src/services/settings.service').clear();
    }

    console.log('\n-- item 162: help tips per page (seen list on the user)');
    {
      const G = (tok, p) => call('GET', p, { token: tok }); const P = (tok, p, b1) => call('POST', p, { token: tok, body: b1 });
      let x = await G(T.pmt, '/me/help');
      ok('162: a new person has seen no tips, auto show on', x.status === 200 && Array.isArray(x.body.seen) && x.body.seen.length === 0 && x.body.autoShow === true, x.body);
      x = await P(T.pmt, '/me/help/seen', { page: 'Bad Key!' });
      ok('162: unknown page key -> 400', x.status === 400, x.status);
      x = await P(T.pmt, '/me/help/seen', { page: 'project', how: 'skipped' });
      const x2 = await P(T.pmt, '/me/help/seen', { page: 'project', how: 'shown' });
      const [al] = await q("SELECT JSON_UNQUOTE(JSON_EXTRACT(after_data, '$.page')) AS p, JSON_UNQUOTE(JSON_EXTRACT(after_data, '$.how')) AS how FROM audit_logs WHERE event_code = 'HELP.TIPS_SEEN' AND actor_user_id = ? ORDER BY id DESC LIMIT 1", [U.pmt]);
      ok('162: seen saved once (second time no change), logged with page + skipped', x.status === 200 && x.body.seen.includes('project') && x2.body.changed === false && al && al.p === 'project' && al.how === 'skipped', { b: x.body, al });
      // item 196: the app saves 'shown' when the tips open; the end is still logged, the list does not change again
      const s1 = await P(T.pmt, '/me/help/seen', { page: 'task', how: 'shown' });
      const s2 = await P(T.pmt, '/me/help/seen', { page: 'task', how: 'shown' });
      const s3 = await P(T.pmt, '/me/help/seen', { page: 'task', how: 'skipped' });
      const hl = await q("SELECT JSON_UNQUOTE(JSON_EXTRACT(after_data, '$.how')) AS how FROM audit_logs WHERE event_code = 'HELP.TIPS_SEEN' AND actor_user_id = ? AND JSON_UNQUOTE(JSON_EXTRACT(after_data, '$.page')) = 'task' ORDER BY id", [U.pmt]);
      ok('196: tips seen the moment they open (shown saves once; skipped later is logged, no second change)',
        s1.body.changed === true && s1.body.seen.includes('task') && s2.body.changed === false && s3.body.changed === false
        && hl.map((r) => r.how).join(',') === 'shown,skipped', { s1: s1.body, hl });
      ok('162: kept for the person (every device)', (await G(T.pmt, '/me/help')).body.seen.includes('project') && !(await G(T.pm, '/me/help')).body.seen.includes('project'));
      x = await P(T.pmt, '/me/help/reset', {});
      const [ar] = await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'HELP.TIPS_SEEN' AND action = 'reset' AND actor_user_id = ?", [U.pmt]);
      ok('162: "Show all tips again" clears the list (logged)', x.status === 200 && (await G(T.pmt, '/me/help')).body.seen.length === 0 && Number(ar.n) === 1, ar);
    }

    console.log('\n-- item 166: "Help required" popup (everyone reads, admin picks Digilabs users, logged)');
    {
      const G = (tok, p) => call('GET', p, { token: tok }); const U1 = (tok, p, b1) => call('PUT', p, { token: tok, body: b1 });
      let x = await G(T.pmt, '/help/contacts');
      ok('166: everyone sees the help message; no one picked yet; a requester cannot edit', x.status === 200 && x.body.message.length > 10
        && x.body.contacts.length === 0 && x.body.canEdit === false, x.body);
      x = await G(T.pmt, '/help/contacts/people');
      ok('166: a requester cannot open the people list (403)', x.status === 403, x.status);
      // three registered users in the Digilabs department, one outside it
      const [{ id: dig }] = await q("SELECT id FROM departments WHERE tenant_id = 1 AND name = 'Digilabs'");
      const [{ id: other }] = await q("SELECT id FROM departments WHERE tenant_id = 1 AND name <> 'Digilabs' ORDER BY id LIMIT 1");
      const mkU = async (n, dept, phone) => (await root.query(`INSERT INTO users (tenant_id, public_id, user_type, name, email, phone, department_id, status)
        VALUES (1, UUID(), 'staff', ?, ?, ?, ?, 'active')`, [`Help ${n}`, `help166-${n}@alembic.co.in`, phone, dept]))[0].insertId;
      const u1 = await mkU('one', dig, '9876543210'); const u2 = await mkU('two', dig, null); const u3 = await mkU('three', dig, null); const u4 = await mkU('four', other, null);
      x = await G(T.admin, '/help/contacts/people');
      const pick = x.body.items || [];
      ok('166: the admin gets the Digilabs users for the dropdown (name, designation, email, phone)', x.status === 200 && x.body.department === 'Digilabs'
        && [u1, u2, u3].every((id) => pick.some((p) => p.id === id)) && pick.every((p) => 'email' in p && 'phone' in p && 'role' in p), { s: x.status, n: pick.length });
      x = await U1(T.admin, '/help/contacts', { message: 'Need help?', userIds: [] });
      ok('166: saving without a person refused (400)', x.status === 400 && JSON.stringify(x.body).includes('at least one person'), x.body);
      x = await U1(T.admin, '/help/contacts', { message: 'Need help?', userIds: [u1, u4] });
      ok('166: a user outside Digilabs cannot be picked (400); not in the dropdown', x.status === 400 && JSON.stringify(x.body).includes('Digilabs') && !pick.some((p) => p.id === u4), x.body);
      x = await U1(T.pmt, '/help/contacts', { message: 'x', userIds: [u1] });
      ok('166: a requester cannot change the contacts (403)', x.status === 403, x.status);
      x = await U1(T.admin, '/help/contacts', { message: 'D-Map issue? Contact us.', userIds: [u1, u2, u3] });
      const [ev] = await q("SELECT after_data FROM audit_logs WHERE event_code = 'CONFIG.SETTING_CHANGED' AND action = 'help_contacts' ORDER BY id DESC LIMIT 1");
      const now = (await G(T.artist || T.pa, '/help/contacts')).body;
      const [me1] = await q('SELECT name, email FROM users WHERE id = ?', [u1]);
      ok('166: the admin picks 3 people, logged; everyone sees their details from the user record (WhatsApp = phone)', x.status === 200 && x.body.changed === true && ev
        && now.contacts.map((c) => c.id).join() === [u1, u2, u3].join() && now.contacts[0].email === me1.email && now.contacts[0].phone === '9876543210'
        && now.contacts[0].whatsapp === '9876543210' && now.message === 'D-Map issue? Contact us.', { s: x.status, ev: Boolean(ev), now });
      x = await U1(T.admin, '/help/contacts', { message: now.message, userIds: [u1, u2, u3] });
      ok('166: saving the same again changes nothing (no extra log)', x.status === 200 && x.body.changed === false, x.body.changed);
      await root.query("UPDATE users SET status = 'inactive' WHERE id = ?", [u3]);
      require('../../backend/src/services/settings.service').clear();
      const after = (await G(T.pmt, '/help/contacts')).body;
      ok('166: a person who becomes inactive is no longer shown', after.contacts.length === 2 && !after.contacts.some((c) => c.id === u3), after.contacts.map((c) => c.id));
      await root.query("UPDATE users SET status = 'active' WHERE id = ?", [u3]);
    }

    console.log('\n-- item 213: "Report an issue" (screenshots, ticket, support team = Help required people + admins, My issues)');
    {
      const G = (tok, p) => call('GET', p, { token: tok }); const P = (tok, p, b1) => call('POST', p, { token: tok, body: b1 });
      const send = async (tok, fields, shots = []) => {
        const fd = new FormData();
        for (const [k, v] of Object.entries(fields)) fd.append(k, typeof v === 'string' ? v : JSON.stringify(v));
        for (const [name, bytes] of shots) fd.append('files', new Blob([bytes]), name);
        const res = await fetch(base + '/support/tickets', { method: 'POST', headers: { Authorization: `Bearer ${tok}` }, body: fd });
        let j = null; try { j = await res.json(); } catch (_) { /* empty */ }
        return { status: res.status, body: j };
      };
      const shot = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(300)]);
      const team = (await q("SELECT setting_value AS v FROM tenant_settings WHERE tenant_id = 1 AND setting_key = 'help.contacts'"))[0];
      const helpIds = (typeof team.v === 'string' ? JSON.parse(team.v) : team.v).userIds.map(Number);
      // user 2026-12-29: one email to the support team, To = the one with the Manager role (here the 2nd picked person), CC = the others
      const [mgrGrant] = await root.query(`INSERT INTO user_role_scopes (tenant_id, user_id, role_id, scope_type, scope_id)
        SELECT 1, ?, id, 'division', ? FROM roles WHERE tenant_id IS NULL AND code = 'MANAGER'`, [helpIds[1], reqDiv.id]);
      const helpMail = Object.fromEntries((await q(`SELECT id, email FROM users WHERE id IN (${helpIds.join(',')})`)).map((r) => [Number(r.id), r.email.toLowerCase()]));
      let x = await G(T.pmt, '/support/me'); const xa = await G(T.admin, '/support/me');
      const meA = await G(T.admin, '/auth/me');
      ok('213: a requester is not in the support team; the admin is (also in /auth/me)', x.body.isSupport === false && xa.body.isSupport === true && meA.body.isSupport === true
        && x.body.maxFiles === 3, [x.body, xa.body.isSupport, meA.body.isSupport]);
      x = await send(T.pmt, { description: 'short' });
      ok('213: "what goes wrong" needs 10+ characters (400)', x.status === 400, x.body);
      x = await send(T.pmt, { description: 'Not a picture attached here', urgency: 'normal' }, [['notes.pdf', Buffer.from('%PDF-1.4 hello')]]);
      ok('213: only pictures as screenshots (422 UPLOAD_BLOCKED, logged)', x.status === 422 && x.body.error.code === 'UPLOAD_BLOCKED', x.body);
      x = await send(T.pmt, { description: 'Fake picture attached here' }, [['fake.png', Buffer.from('this is plain text, not a png')]]);
      ok('213: a fake picture is refused (real content check)', x.status === 422 && /not a real/.test(x.body.error.message), x.body);
      x = await send(T.pmt, { description: 'Too many screenshots here' }, [['a.png', shot()], ['b.png', shot()], ['c.png', shot()], ['d.png', shot()]]);
      ok('213: at most 3 screenshots (400)', x.status === 400, x.body);
      const [left] = await q("SELECT COUNT(*) AS n FROM support_tickets");
      ok('213: refused reports save nothing', Number(left.n) === 0, left);

      const s1 = shot(); const s2 = shot();
      x = await send(T.pmt, { description: 'I pressed Approve on the task and got an error message.\nIt says something went wrong.', urgency: 'blocked',
        pagePath: '/tasks/abc', pageTitle: 'Task TSK-1', context: { url: 'https://dmap.test/digilabs/dmap/set-password?token=SECRET123&x=1', screen: '1920x1080',
          lastErrorId: 'req-77', lastErrorCode: 'INTERNAL', lastErrorStatus: '500', password: 'nope', accessToken: 'nope' } }, [['screen one.png', s1], ['two.png', s2]]);
      const tk = x.body;
      const [row] = await q('SELECT * FROM support_tickets WHERE public_id = ?', [tk && tk.publicId]);
      const ctx = row ? (typeof row.context === 'string' ? JSON.parse(row.context) : row.context) : {};
      const shotsDb = row ? await q('SELECT * FROM support_ticket_files WHERE ticket_id = ? ORDER BY id', [row.id]) : [];
      ok('213: report saved: ticket SUP-YYYY-NNNNNN, OPEN, blocked, the page', x.status === 201 && /^SUP-\d{4}-\d{6}$/.test(tk.ticketNo) && /support team will help you out/i.test(tk.message)
        && row.status === 'OPEN' && row.urgency === 'blocked' && row.page_path === '/tasks/abc' && Number(row.user_id) === U.pmt, { s: x.status, tk, row });
      ok('213: context added by D-Map: app version + roles; only the fixed keys; a token in the link is hidden', ctx.appVersion === require('../../package.json').version
        && Array.isArray(ctx.roles) && ctx.roles.includes('PMT') && ctx.lastErrorId === 'req-77' && !('password' in ctx) && !('accessToken' in ctx)
        && !JSON.stringify(ctx).includes('SECRET123') && /token=\*\*\*/.test(ctx.url), ctx);
      ok('213: 2 screenshots stored under t1/support with sha256', shotsDb.length === 2 && shotsDb[0].checksum_sha256 === sha(s1) && /^t1\/support\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.png$/.test(shotsDb[0].storage_key)
        && fs.existsSync(path.join(UPLOAD_DIR, shotsDb[0].storage_key)) && shotsDb[0].original_name === 'screen one.png', shotsDb.map((f) => f.storage_key));
      const [ae] = await q("SELECT after_data FROM audit_logs WHERE event_code = 'SUPPORT.TICKET_CREATED' AND entity_id = ?", [row.id]);
      const nt = await q("SELECT recipient_user_id, payload, link_path, title FROM notifications WHERE event_code = 'SUPPORT.TICKET_CREATED' ORDER BY recipient_user_id");
      const nr = await q("SELECT recipient_user_id, title FROM notifications WHERE event_code = 'SUPPORT.TICKET_RECEIVED'");
      const pay = nt[0] ? (typeof nt[0].payload === 'string' ? JSON.parse(nt[0].payload) : nt[0].payload) : {};
      ok('213: logged SUPPORT.TICKET_CREATED with the screenshots (name, size, sha256)', ae && JSON.stringify(ae.after_data).includes(sha(s1)), ae);
      ok('213: the Help required people get bell + email with the 2 screenshots attached; the person gets "our support team will help you out"',
        nt.map((n) => Number(n.recipient_user_id)).sort().join() === [...helpIds].sort((a, b) => a - b).join() && pay.attach && pay.attach.length === 2
        && nt[0].link_path === `/support/${tk.publicId}` && /Urgent issue/.test(nt[0].title)
        && nr.length === 1 && Number(nr[0].recipient_user_id) === U.pmt && /support team will help you out/.test(nr[0].title), { nt: nt.length, pay, nr });
      // the worker sends the mail with the screenshots
      const mailS = require('../../backend/src/services/mail.service'); const got = [];
      mailS.setTransport({ sendMail: async (m) => { got.push(m); return { messageId: `<sup${got.length}@test.invalid>` }; } });
      { const ob = require('../../backend/src/worker/outbox'); let k; do { k = await ob.drain(50); } while (k); }
      const toHelp = got.find((m) => /An issue was reported|Urgent issue/.test(m.subject + m.html));
      const att = toHelp ? (toHelp.attachments || []).filter((a) => a.path && /support/.test(a.path)) : [];
      ok('213: the support mail carries the 2 screenshots (Support sender name)', toHelp && att.length === 2 && att[0].filename === 'screen one.png' && /D-Map Support/.test(toHelp.from),
        got.map((m) => [m.subject, (m.attachments || []).length, m.from]));
      const teamMails = got.filter((m) => /An issue was reported|Urgent issue/.test(m.subject + m.html));
      const ccOf = (m) => [].concat(m.cc || []).map((a) => String(a).toLowerCase()).sort().join();
      const ntP = await q("SELECT recipient_user_id, status, skip_reason, payload FROM notifications WHERE event_code = 'SUPPORT.TICKET_CREATED' ORDER BY recipient_user_id");
      ok('213: ONE email to the support team: To = the person with the Manager role, CC = the other 2; everybody still gets the bell',
        teamMails.length === 1 && String(teamMails[0].to).toLowerCase() === helpMail[helpIds[1]]
        && ccOf(teamMails[0]) === [helpMail[helpIds[0]], helpMail[helpIds[2]]].sort().join() && ntP.length === 3
        && ntP.filter((n) => Number(n.recipient_user_id) !== helpIds[1]).every((n) => n.skip_reason === 'in_cc'),
      { mails: teamMails.map((m) => [m.to, m.cc]), ntP: ntP.map((n) => [n.recipient_user_id, n.status, n.skip_reason]) });
      await root.query('UPDATE user_role_scopes SET revoked_at = UTC_TIMESTAMP(3) WHERE id = ?', [mgrGrant.insertId]); // later blocks count managers

      x = await G(T.pmt, '/support/tickets');
      const x2 = await G(T.pmt2, '/support/tickets');
      ok('213: My issues = only my own', x.status === 200 && x.body.items.length === 1 && x.body.items[0].ticketNo === tk.ticketNo && x.body.items[0].files === 2
        && x2.body.items.length === 0, [x.body.total, x2.body.total]);
      x = await G(T.pmt2, '/support/tickets?scope=all');
      ok('213: someone outside the support team cannot list every issue (403)', x.status === 403, x.status);
      x = await G(T.pmt2, `/support/tickets/${tk.publicId}`);
      const [sv] = await q("SELECT COUNT(*) AS n FROM security_events WHERE event_code = 'SECURITY.SCOPE_VIOLATION' AND resource_type = 'support_ticket' AND resource_id = ?", [String(row.id)]);
      ok('213: another person\'s issue = 404, logged as a scope violation', x.status === 404 && Number(sv.n) === 1, [x.status, sv]);
      x = await G(T.admin, '/support/tickets?scope=all&status=not_resolved');
      const [dl] = await q("SELECT COUNT(*) AS n FROM data_access_logs WHERE resource_type = 'support_tickets'");
      ok('213: the support team lists every issue (counts per status), logged', x.status === 200 && x.body.items.some((i) => i.ticketNo === tk.ticketNo) && x.body.counts.OPEN === 1
        && x.body.isSupport === true && Number(dl.n) >= 1, x.body.counts);
      x = await G(T.pmt, `/support/tickets/${tk.publicId}`); const xs = await G(T.admin, `/support/tickets/${tk.publicId}`);
      ok('213: the person sees the issue (no technical details); the support team sees the details D-Map added', x.status === 200 && x.body.context === null && x.body.can.setStatus === false
        && x.body.can.reply === true && x.body.screenshots.length === 2 && xs.body.context && xs.body.context.lastErrorId === 'req-77' && xs.body.can.setStatus === true, [x.body.can, xs.body.can]);
      const shotPath = x.body.screenshots[0].downloadPath;
      let res = await fetch(base + shotPath + '?inline=1', { headers: { Authorization: `Bearer ${T.pmt}` } });
      const bytes = Buffer.from(await res.arrayBuffer());
      const res2 = await fetch(base + shotPath, { headers: { Authorization: `Bearer ${T.pmt2}` } });
      const res3 = await fetch(base + shotPath, { headers: { Authorization: `Bearer ${T.admin}` } });
      const [fl] = await q("SELECT COUNT(*) AS n FROM data_access_logs WHERE resource_type = 'support_file'");
      ok('213: screenshots open for the person + support team (logged), 404 for others', res.status === 200 && sha(bytes) === sha(s1) && res2.status === 404 && res3.status === 200 && Number(fl.n) >= 2,
        [res.status, res2.status, res3.status, fl]);

      x = await P(T.pmt, `/support/tickets/${tk.publicId}/status`, { status: 'RESOLVED', note: 'done' });
      ok('213: the person cannot set the status (403)', x.status === 403, x.body);
      x = await P(T.admin, `/support/tickets/${tk.publicId}/replies`, { body: 'Thanks, we are checking it. Which browser do you use?' });
      const [t1] = await q('SELECT status, last_reply_at FROM support_tickets WHERE id = ?', [row.id]);
      const [n1] = await q("SELECT recipient_user_id, title FROM notifications WHERE event_code = 'SUPPORT.REPLIED' ORDER BY id DESC LIMIT 1");
      ok('213: support reply -> issue In progress, the person gets bell + email', x.status === 201 && t1.status === 'IN_PROGRESS' && t1.last_reply_at && Number(n1.recipient_user_id) === U.pmt
        && /Support replied/.test(n1.title), { s: x.status, t1, n1 });
      x = await P(T.pmt, `/support/tickets/${tk.publicId}/replies`, { body: 'Chrome on Windows.' });
      const n2 = await q("SELECT recipient_user_id FROM notifications WHERE event_code = 'SUPPORT.REPLIED' AND recipient_user_id <> ? ORDER BY id DESC LIMIT 3", [U.pmt]);
      ok('213: the person adds details -> the support team is told', x.status === 201 && n2.map((n) => Number(n.recipient_user_id)).sort().join() === [...helpIds].sort((a, b) => a - b).join(), n2);
      x = await P(T.admin, `/support/tickets/${tk.publicId}/status`, { status: 'RESOLVED' });
      ok('213: resolving needs a note for the person (400)', x.status === 400, x.body);
      x = await P(T.admin, `/support/tickets/${tk.publicId}/status`, { status: 'RESOLVED', note: 'Fixed in 0.149.1, please try again.' });
      const [t2] = await q('SELECT status, resolved_at, resolved_by FROM support_tickets WHERE id = ?', [row.id]);
      const [ls] = await q("SELECT before_data, after_data FROM audit_logs WHERE event_code = 'SUPPORT.STATUS_CHANGED' ORDER BY id DESC LIMIT 1");
      ok('213: resolved (who + when), logged before / after, the person told', x.status === 200 && t2.status === 'RESOLVED' && t2.resolved_at && Number(t2.resolved_by) === U.admin
        && JSON.stringify(ls.after_data).includes('RESOLVED') && JSON.stringify(ls.before_data).includes('IN_PROGRESS'), { t2, ls });
      x = await G(T.pmt, `/support/tickets/${tk.publicId}`);
      ok('213: the person may open it again (within 7 days); the thread has the replies + status steps', x.body.can.reopen === true && x.body.replies.filter((r) => r.body && !r.statusTo).length === 2
        && x.body.replies.some((r) => r.statusTo === 'RESOLVED' && r.fromSupport), x.body.replies);
      x = await P(T.pmt, `/support/tickets/${tk.publicId}/status`, { status: 'OPEN' });
      ok('213: reopening needs a note (400)', x.status === 400, x.body);
      x = await P(T.pmt, `/support/tickets/${tk.publicId}/status`, { status: 'OPEN', note: 'Still the same error.' });
      const [t3] = await q('SELECT status, reopen_count, resolved_at FROM support_tickets WHERE id = ?', [row.id]);
      ok('213: the person opens it again: OPEN, count 1, support team told', x.status === 200 && t3.status === 'OPEN' && Number(t3.reopen_count) === 1 && t3.resolved_at === null, t3);
      await P(T.admin, `/support/tickets/${tk.publicId}/status`, { status: 'RESOLVED', note: 'Fixed now.' });
      await root.query('UPDATE support_tickets SET resolved_at = UTC_TIMESTAMP(3) - INTERVAL 8 DAY WHERE id = ?', [row.id]);
      x = await P(T.pmt, `/support/tickets/${tk.publicId}/status`, { status: 'OPEN', note: 'again' });
      ok('213: after 7 days it cannot be opened again (422: report a new issue)', x.status === 422 && x.body.error.code === 'REOPEN_TOO_LATE', x.body);
      x = await P(T.pmt2, `/support/tickets/${tk.publicId}/replies`, { body: 'not mine' });
      ok('213: another person cannot reply (404)', x.status === 404, x.status);

      for (let i = 0; i < 4; i += 1) await send(T.pmt, { description: `Issue number ${i} for the hourly limit` });
      x = await send(T.pmt, { description: 'One more issue in the same hour' });
      const [rl] = await q("SELECT COUNT(*) AS n FROM security_events WHERE event_code = 'SECURITY.RATE_LIMITED' AND resource_type = 'support_ticket'");
      ok('213: at most 5 reports an hour per person (429, logged)', x.status === 429 && x.body.error.code === 'TOO_MANY_ISSUES' && Number(rl.n) === 1, [x.status, rl]);
    }

    console.log('\n-- item 215: no two projects with the same name (whole company, all projects, capitals and spaces do not count)');
    {
      const used = 'Diwali campaign banner'; // the first project of this run
      const count = async () => Number((await q('SELECT COUNT(*) AS n FROM work_requests'))[0].n);
      let x = await call('GET', `/work-requests/name-check?title=${encodeURIComponent(used)}`, { token: T.pmt });
      const allNames = (await q('SELECT title FROM work_requests')).map((r) => r.title.trim().replace(/\s+/g, ' ').toLowerCase());
      ok('215: name check finds the used name, says which project, and gives up to 3 free names', x.status === 200 && x.body.free === false && /^WR-/.test(x.body.usedBy)
        && x.body.suggestions.length >= 1 && x.body.suggestions.length <= 3 && x.body.suggestions.every((s) => !allNames.includes(s.toLowerCase())), x.body);
      x = await call('GET', `/work-requests/name-check?title=${encodeURIComponent('  diwali   CAMPAIGN banner ')}&brand=Tata`, { token: T.pmt2 });
      ok('215: other capitals and extra spaces = the same name, also for another PMT; the brand is a suggestion', x.status === 200 && x.body.free === false
        && x.body.suggestions[0] === 'diwali CAMPAIGN banner – Tata', x.body);
      x = await call('GET', `/work-requests/name-check?title=${encodeURIComponent('A name nobody used 215')}`, { token: T.pmt });
      ok('215: a new name is free', x.status === 200 && x.body.free === true && x.body.suggestions.length === 0, x.body);
      x = await call('GET', `/work-requests/name-check?title=${encodeURIComponent(used)}`, { token: T.art });
      ok('215: an artist cannot use the name check (403)', x.status === 403, x.status);

      const n0 = await count();
      x = await call('POST', '/work-requests', { token: T.pmt2, raw: true, body: { ...wrBody, title: 'DIWALI campaign  banner', requesterDivisionId: reqDiv.id } });
      ok('215: saving a used name is refused (409 NAME_TAKEN, which project, free names), nothing saved', x.status === 409 && x.body.error.code === 'NAME_TAKEN'
        && /already used by WR-/.test(x.body.error.message) && x.body.error.details.suggestions.length >= 1 && await count() === n0, x.body);
      const idea = x.body.error.details.suggestions[0];
      x = await call('POST', '/work-requests', { token: T.pmt2, raw: true, body: { ...wrBody, title: idea, requesterDivisionId: reqDiv.id } });
      ok('215: a suggested name saves (201)', x.status === 201 && await count() === n0 + 1, x.body);
      const mine = x.body;
      x = await call('PUT', `/work-requests/${mine.id}`, { token: T.pmt2, raw: true, body: { rowVersion: mine.rowVersion, title: used } });
      ok('215: renaming a project to a used name is refused (409)', x.status === 409 && x.body.error.code === 'NAME_TAKEN', x.body);
      x = await call('PUT', `/work-requests/${mine.id}`, { token: T.pmt2, raw: true, body: { rowVersion: mine.rowVersion, title: idea.toUpperCase() } });
      ok('215: the same project may change the capitals of its own name', x.status === 200, x.body);
      x = await call('GET', `/work-requests/name-check?title=${encodeURIComponent(idea)}&except=${mine.id}`, { token: T.pmt2 });
      ok('215: the form leaves out the project being edited', x.status === 200 && x.body.free === true, x.body);
    }

    console.log('\n-- item 220: only OPEN projects (drafts too) block a name; completed / cancelled / rejected ones do not');
    {
      const nm = 'Item 220 shared name';
      const free = async () => (await call('GET', `/work-requests/name-check?title=${encodeURIComponent(nm)}`, { token: T.pmt })).body.free;
      let x = await call('POST', '/work-requests', { token: T.pmt, raw: true, body: { ...wrBody, title: nm } });
      const p1 = x.body;
      ok('220: setup: first project saved', x.status === 201, x.body);
      const seen = {};
      for (const s of ['REQUESTED', 'DRAFT', 'ON_HOLD', 'COMPLETED', 'CANCELLED', 'REJECTED']) {
        await root.query(`UPDATE ${DBNAME}.work_requests SET status = ? WHERE id = ?`, [s, p1.id]);
        seen[s] = await free();
      }
      ok('220: name blocked while the project is open (requested, draft, on hold); free once completed, cancelled or rejected',
        seen.REQUESTED === false && seen.DRAFT === false && seen.ON_HOLD === false && seen.COMPLETED === true && seen.CANCELLED === true && seen.REJECTED === true, seen);
      const age = (id) => root.query(`UPDATE ${DBNAME}.work_requests SET created_at = created_at - INTERVAL 1 MINUTE WHERE id = ?`, [id]); // past the 15-second double-click guard (B-18)
      await age(p1.id);
      x = await call('POST', '/work-requests', { token: T.pmt, raw: true, body: { ...wrBody, title: nm.toUpperCase() } });
      const p2 = x.body;
      ok('220: a new project may reuse the name of a closed one (201)', x.status === 201 && p2.id !== p1.id && p2.status === 'REQUESTED', x.body);
      await age(p2.id);
      x = await call('POST', '/work-requests', { token: T.pmt2, raw: true, body: { ...wrBody, title: nm } });
      ok('220: but not of an open one: 409 with the open project, "confusion in search" and free names', x.status === 409 && x.body.error.code === 'NAME_TAKEN'
        && x.body.error.details.usedBy === p2.requestNo && /still open/.test(x.body.error.message) && /confusion in search/.test(x.body.error.message)
        && x.body.error.details.suggestions.length >= 1, x.body);
    }

    console.log('\n-- item 218: a project open again only for a change (requester cancels the change, not the project) + 2 live data patches');
    {
      const [{ id: PA }] = await q("SELECT id FROM users WHERE name = 'pinartist'");
      T.pa = (await login('pinartist')).body.token;
      const runPatch = async (file) => {
        let chk = null;
        for (const s of require('../helpers/sql').split(require('fs').readFileSync(path.join(__dirname, `../../database/patches/${file}`), 'utf8'))) {
          const [res] = await root.query(s); if (Array.isArray(res) && res.length && !('affectedRows' in res)) chk = res[0];
        }
        return chk;
      };
      const tv = async (id) => (await q('SELECT row_version AS v FROM tasks WHERE id = ?', [id]))[0].v;
      const wv = async (id) => (await q('SELECT row_version AS v FROM work_requests WHERE id = ?', [id]))[0].v;
      const go = async (id, tok, code, b = {}) => call('POST', `/tasks/${id}/transitions/${code}`, { token: tok, body: { rowVersion: await tv(id), ...b } });
      const wgo = async (id, tok, code, b = {}) => call('POST', `/work-requests/${id}/transitions/${code}`, { token: tok, body: { rowVersion: await wv(id), ...b } });
      const st = async (id) => (await q(`SELECT t.status, t.current_revision_no AS rev, t.completed_at, t.cancelled_at, w.status AS wst, w.completed_at AS wdone, w.cancelled_at AS wcan
                                           FROM tasks t JOIN work_requests w ON w.id = t.work_request_id WHERE t.id = ?`, [id]))[0];
      const project = async (title) => {
        const w = (await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title } })).body;
        await wgo(w.id, T.pm, 'accept');
        const tk = (await call('POST', `/work-requests/${w.id}/tasks`, { token: T.pm, body: { title: `${title} task`, taskTypeId: tt.id, complexity: 'medium', assigneeUserId: PA, deadline: FAR } })).body;
        await go(tk.id, T.pa, 'artist_accept'); await go(tk.id, T.pa, 'start');
        await go(tk.id, T.pa, 'submit', { link: 'https://example.com/218', comment: 'ready' });
        await go(tk.id, T.pm, 'manager_approve');
        return { w, tk };
      };

      // --- the guard: completed project, a change asked after completion
      const { w, tk } = await project('Item 218 change only');
      let x = await go(tk.id, T.pmt, 'pmt_approve');
      let s = await st(tk.id);
      ok('218: setup: task and project completed', x.status === 200 && s.status === 'COMPLETED' && s.wst === 'COMPLETED', s);
      const doneAt = s.completed_at;
      await go(tk.id, T.pmt, 'post_completion_change', { reason: 'One more size' });
      s = await st(tk.id);
      const pp = (await call('GET', `/work-requests/${w.id}`, { token: T.pmt })).body;
      const pm = (await call('GET', `/work-requests/${w.id}`, { token: T.pm })).body;
      ok('218: project open again only for the change: the requester page says so (Cancel request hidden), the manager page not', s.wst === 'IN_PROGRESS'
        && pp.change_only_reopen === true && pm.change_only_reopen === false, { s, p: pp.change_only_reopen, m: pm.change_only_reopen });
      x = await wgo(w.id, T.pmt, 'cancel', { reason: 'Drop the change' });
      s = await st(tk.id);
      ok('218: the requester cannot cancel that project (422 CHANGE_ONLY_REOPEN), nothing changed', x.status === 422 && x.body.error.code === 'CHANGE_ONLY_REOPEN'
        && s.status === 'CHANGES_REQUESTED' && s.wst === 'IN_PROGRESS', { b: x.body, s });
      x = await go(tk.id, T.pmt, 'withdraw_change', { reason: 'Not needed' });
      s = await st(tk.id);
      ok('218: "Cancel this change" puts the task and the project back to Completed (old completion time)', x.status === 200 && s.status === 'COMPLETED' && s.rev === 1
        && s.wst === 'COMPLETED' && Math.abs(new Date(s.completed_at) - new Date(doneAt)) < 2000, s);

      // --- issue 2 patch: the project was cancelled to drop the change (live WR-LEG-2999 / TSK-LEG-3747)
      await go(tk.id, T.pmt, 'post_completion_change', { reason: 'Another size' });
      x = await wgo(w.id, T.pm, 'cancel', { reason: '.' });
      s = await st(tk.id);
      ok('218: setup: the manager may still cancel it: project + task Cancelled, the change too', x.status === 200 && s.status === 'CANCELLED' && s.wst === 'CANCELLED' && s.rev === 3, { b: x.body, s });
      const [tn] = await q('SELECT task_no, (SELECT request_no FROM work_requests WHERE id = ?) AS rn FROM tasks WHERE id = ?', [w.id, tk.id]);
      await root.query(`UPDATE ${DBNAME}.tasks SET task_no = 'TSK-LEG-3747' WHERE id = ?`, [tk.id]);
      await root.query(`UPDATE ${DBNAME}.work_requests SET request_no = 'WR-LEG-2999' WHERE id = ?`, [w.id]);
      let chk = await runPatch('2026-12-30_restore_WR-LEG-2999.sql');
      s = await st(tk.id);
      const [sub] = await q('SELECT current_submission_id AS cs, (SELECT MAX(s2.id) FROM submissions s2 JOIN task_revisions r ON r.id = s2.revision_id WHERE r.task_id = ? AND r.revision_no = 1) AS s1 FROM tasks WHERE id = ?', [tk.id, tk.id]);
      const [cr] = await q('SELECT status FROM change_requests WHERE task_id = ? ORDER BY change_no DESC LIMIT 1', [tk.id]);
      ok('218: restore patch: task + project Completed on V1 with the old dates, the change stays Cancelled, CHECK row as expected', s.status === 'COMPLETED' && s.rev === 1 && s.wst === 'COMPLETED'
        && s.cancelled_at === null && s.wcan === null && Math.abs(new Date(s.completed_at) - new Date(doneAt)) < 2000 && s.wdone !== null
        && Number(sub.cs) === Number(sub.s1) && cr.status === 'CANCELLED' && chk && chk.task_status === 'COMPLETED' && chk.change_4 === 'CANCELLED' && Number(chk.fixed_steps) === 2, { s, sub, cr, chk });
      chk = await runPatch('2026-12-30_restore_WR-LEG-2999.sql');
      ok('218: restore patch run again: nothing more (still 2 steps)', Number(chk.fixed_steps) === 2 && (await st(tk.id)).status === 'COMPLETED', chk);
      x = await call('GET', `/tasks/${tk.id}`, { token: T.pmt });
      ok('218: after the patch the requester may ask a change again', x.status === 200 && x.body.status === 'COMPLETED'
        && (await go(tk.id, T.pmt, 'post_completion_change', { reason: 'Now the real change' })).status === 200, x.body.status);
      await root.query(`UPDATE ${DBNAME}.tasks SET task_no = ? WHERE id = ?`, [tn.task_no, tk.id]);
      await root.query(`UPDATE ${DBNAME}.work_requests SET request_no = ? WHERE id = ?`, [tn.rn, w.id]);

      // --- issue 3: an old project cancelled while its task still waits for the requester (live WR-LEG-1536 / 1817)
      const b = await project('Item 218 old cancelled');
      const turn = async () => (await call('GET', '/me/summary', { token: T.pmt })).body.myTurn.tasks;
      const inList = async () => ((await call('GET', `/tasks?turn=mine&q=${encodeURIComponent('Item 218 old cancelled')}`, { token: T.pmt })).body.items || []).some((i) => Number(i.id) === Number(b.tk.id));
      const t0 = await turn(); const l0 = await inList();
      await root.query(`UPDATE ${DBNAME}.work_requests SET status = 'CANCELLED', cancelled_at = UTC_TIMESTAMP(3), cancel_reason = 'Client dropped it' WHERE id = ?`, [b.w.id]);
      const t1 = await turn(); const l1 = await inList();
      ok('218: a task of a cancelled project is not the requester\'s turn any more (Home count, "my turn" list)', l0 === true && l1 === false && t1 === t0 - 1, { t0, t1, l0, l1 });
      const waits = await require('../../backend/src/services/reviewWait.service').waits(1, 'tk.id = ?', [b.tk.id]).catch((e) => e.message);
      ok('218: ... and it is out of the 7-day answer window too', Array.isArray(waits) && waits.length === 0, waits);
      chk = await runPatch('2026-12-30_cancelled_project_tasks.sql');
      s = await st(b.tk.id);
      const [as] = await q("SELECT COUNT(*) AS n FROM task_assignments WHERE task_id = ? AND status IN ('PENDING','ACCEPTED')", [b.tk.id]);
      const hs = await q("SELECT from_status, to_status, reason FROM status_history WHERE entity_type = 'task' AND entity_id = ? AND transition_code = 'legacy_data_fix'", [b.tk.id]);
      const [tc] = await q('SELECT cancel_reason FROM tasks WHERE id = ?', [b.tk.id]);
      ok('218: patch: the task is Cancelled (project reason), artist released, one "Old data fix" step, CHECK = 0', s.status === 'CANCELLED' && Number(as.n) === 0
        && hs.length === 1 && hs[0].from_status === 'PMT_REVIEW' && /Client dropped it/.test(tc.cancel_reason) && chk && Number(chk.open_tasks_in_cancelled_projects) === 0, { s, as, hs, tc, chk });
      chk = await runPatch('2026-12-30_cancelled_project_tasks.sql');
      const hs2 = await q("SELECT id FROM status_history WHERE entity_type = 'task' AND entity_id = ? AND transition_code = 'legacy_data_fix'", [b.tk.id]);
      ok('218: patch run again: nothing more', hs2.length === 1 && Number(chk.open_tasks_in_cancelled_projects) === 0, { hs2, chk });
    }

    console.log('\n-- item 223: What\'s new at most once a day (on opening D-Map, or at 09:00 when it is open; kept on the server)');
    {
      const G = (tok, p) => call('GET', p, { token: tok }); const P = (tok, p, b1) => call('POST', p, { token: tok, body: b1 });
      const logs = async (code) => Number((await q('SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = ?', [code]))[0].n);
      // the server runs in this process: Date.now is moved to a fixed India time of today, then put back
      const realNow = Date.now;
      const today = new Date(realNow() + 330 * 60000).toISOString().slice(0, 10);
      const at = (hhmm) => { const t = Date.parse(`${today}T${hhmm}:00+05:30`); Date.now = () => t; };
      let s1;
      try {
        await q('UPDATE users SET whats_new_seen = ?, whats_new_shown_on = NULL WHERE email = ?', ['0.1.0', 'pmt@alembic.co.in']);
        at('08:30');
        s1 = await G(T.pmt, '/me/summary'); let wn = await G(T.pmt, '/me/whats-new');
        ok('223: What\'s new: before 09:00 not due in the summary, but the window may open on login (popup true)', s1.body.whatsNewDue === 0 && wn.body.popup === true, [s1.body.whatsNewDue, wn.body.popup]);
        at('09:10');
        s1 = await G(T.pmt, '/me/summary');
        const w0 = await logs('WHATS_NEW.SHOWN');
        const w1 = await P(T.pmt, '/me/whats-new/shown', { version: wn.body.current }); const w2 = await P(T.pmt, '/me/whats-new/shown', {});
        wn = await G(T.pmt, '/me/whats-new'); const s2 = await G(T.pmt, '/me/summary');
        ok('223: What\'s new: due at 09:10, shown once today (second time no change), then not again today; logged once', s1.body.whatsNewDue === 1 && w1.body.changed === true
          && w2.body.changed === false && wn.body.popup === false && wn.body.shownToday === true && s2.body.whatsNewDue === 0 && await logs('WHATS_NEW.SHOWN') === w0 + 1, [w1.body, w2.body, wn.body.popup]);
      } finally { Date.now = realNow; }
      const s3 = await G(T.pmt, '/me/summary');
      ok('223: the summary has no Showcase number any more (Showcase removed)', !('showcaseDue' in s3.body) && 'whatsNewDue' in s3.body, Object.keys(s3.body));
    }

    console.log('\n-- item 222: the "Acceptance pending" count = its rows (an accepted project without tasks is "your turn" but not pending)');
    {
      const pend = async () => Number((await call('GET', '/work-requests?phase=acceptance_pending,details_needed&limit=1', { token: T.pm })).body.total);
      const turn = async () => (await call('GET', '/me/summary', { token: T.pm })).body.myTurn.workRequests;
      const [p0, t0] = [await pend(), await turn()];
      const w = (await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Item 222 pending count' } })).body;
      const [p1, t1] = [await pend(), await turn()];
      ok('222: a new request: +1 in the pending tab and +1 in "your turn"', p1 === p0 + 1 && t1 === t0 + 1, { p0, p1, t0, t1 });
      await call('POST', `/work-requests/${w.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      const [p2, t2] = [await pend(), await turn()];
      ok('222: accepted, no task yet: gone from the pending tab (its count too), still "your turn" (add tasks)', p2 === p0 && t2 === t1, { p2, t2 });
      // the menu badge (summary.pendingRequests) = the tab rows, before and after
      const badge = async () => (await call('GET', '/me/summary', { token: T.pm })).body.pendingRequests;
      const w2 = (await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Item 222 badge count' } })).body;
      const [p3, b3] = [await pend(), await badge()];
      await call('POST', `/work-requests/${w2.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      const [p4, b4] = [await pend(), await badge()];
      ok('222: the Requests menu badge = the pending tab rows (new request: +1; accepted without tasks: back down)', b3 === p3 && b4 === p4 && b3 === b4 + 1, { p3, b3, p4, b4 });
    }

    console.log('\n-- item 226: a wrong file is deleted or changed (with a reason) by its uploader; an artist\'s file also by the task\'s manager');
    {
      const PNG3 = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(90)]);
      const A2 = Number((await q('SELECT id FROM users WHERE name = ?', ['art2']))[0].id);
      const PM = Number((await q('SELECT id FROM users WHERE name = ?', ['pinmgr']))[0].id);
      const [K2, K3] = [(await login('art2')).body.token, (await login('art3')).body.token];
      const rv = async (tid) => (await q('SELECT row_version AS v FROM tasks WHERE id = ?', [tid]))[0].v;
      const go = async (tid, tok, code, b = {}) => call('POST', `/tasks/${tid}/transitions/${code}`, { token: tok, body: { rowVersion: await rv(tid), ...b } });
      const logs = async (code) => Number((await q('SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = ?', [code]))[0].n);
      const pid = (r) => r.body.publicId || r.body.public_id;
      const w = (await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Item 226 wrong file' } })).body;
      await call('POST', `/work-requests/${w.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      const tk = (await call('POST', `/work-requests/${w.id}/tasks`, { token: T.pm, body: { title: '226 poster', taskTypeId: tt.id, complexity: 'medium', assigneeUserId: A2, deadline: FAR } })).body;
      await go(tk.id, K2, 'artist_accept'); await go(tk.id, K2, 'start');
      const up = await upload(`/tasks/${tk.id}/attachments`, K2, 'wrong poster.png', PNG3(), { purpose: 'submission' });
      const sub = await go(tk.id, K2, 'submit', { fileIds: [up.body.id], comment: 'v1' });
      ok('226: setup: art2 delivered one file', up.status === 201 && sub.status === 200, { up: up.status, sub: sub.body });
      let x = await call('GET', `/tasks/${tk.id}/attachments`, { token: K2 });
      const f0 = (x.body.items || []).find((f) => f.public_id === pid(up));
      ok('226: the uploader may edit it (can_edit true)', f0 && f0.can_edit === true, f0);
      x = await call('DELETE', `/attachments/${pid(up)}`, { token: K2, body: {} });
      ok('226: delete without a reason is refused (400)', x.status === 400, x.status);
      x = await call('DELETE', `/attachments/${pid(up)}`, { token: K2, body: { reason: 'wrong file' } });
      ok('226: the only file of a delivery (no link) cannot be deleted: 409 LAST_FILE (change it instead)', x.status === 409 && (x.body.code === 'LAST_FILE' || JSON.stringify(x.body).includes('LAST_FILE')), x.body);
      const [d0, u0] = [await logs('ATTACHMENT.DELETED'), await logs('ATTACHMENT.UPLOADED')];
      const b0 = Number((await q("SELECT COUNT(*) AS n FROM notifications WHERE event_code = 'ATTACHMENT.DELETED' AND recipient_user_id = ?", [PM]))[0].n);
      x = await upload(`/attachments/${pid(up)}/replace`, K2, 'right poster.png', PNG3());
      ok('226: change without a reason is refused (400)', x.status === 400, x.status);
      const rep = await upload(`/attachments/${pid(up)}/replace`, K2, 'right poster.png', PNG3(), { reason: 'uploaded the wrong poster' });
      const old = (await q('SELECT deleted_at, delete_reason FROM attachments WHERE public_id = ?', [pid(up)]))[0];
      const nw = (await q('SELECT submission_id, task_id, purpose, uploaded_by FROM attachments WHERE public_id = ?', [rep.body.publicId || 'x']))[0];
      const subId = (await q('SELECT submission_id FROM attachments WHERE public_id = ?', [pid(up)]))[0].submission_id;
      ok('226: art2 changes it: the new file takes the same delivery + task, the old one is soft-deleted with the reason',
        rep.status === 200 && old.deleted_at && /wrong poster/.test(old.delete_reason) && nw && Number(nw.submission_id) === Number(subId) && Number(nw.task_id) === Number(tk.id) && nw.purpose === 'submission', { rep: rep.body, old, nw });
      const b1 = Number((await q("SELECT COUNT(*) AS n FROM notifications WHERE event_code = 'ATTACHMENT.DELETED' AND recipient_user_id = ?", [PM]))[0].n);
      ok('226: logged (old file DELETED + new file UPLOADED) and the manager got a bell', await logs('ATTACHMENT.DELETED') === d0 + 1 && await logs('ATTACHMENT.UPLOADED') === u0 + 1 && b1 === b0 + 1, { b0, b1 });
      x = await call('GET', `/tasks/${tk.id}/attachments`, { token: K2 });
      ok('226: the list shows only the new file', (x.body.items || []).some((f) => f.original_name === 'right poster.png') && !(x.body.items || []).some((f) => f.public_id === pid(up)), (x.body.items || []).map((f) => f.original_name));
      // a second file on the task: the task's manager deletes it; another artist / the requester cannot
      const extra = await upload(`/tasks/${tk.id}/attachments`, K2, 'extra.png', PNG3(), { purpose: 'other' });
      x = await call('GET', `/tasks/${tk.id}/attachments`, { token: T.pm });
      ok('226: the task\'s manager may edit the artist\'s file (can_edit true)', ((x.body.items || []).find((f) => f.public_id === pid(extra)) || {}).can_edit === true, x.body.items);
      x = await call('DELETE', `/attachments/${pid(extra)}`, { token: K3, body: { reason: 'not mine' } });
      ok('226: another artist cannot delete it (403/404)', [403, 404].includes(x.status), x.status);
      x = await call('DELETE', `/attachments/${pid(extra)}`, { token: T.pmt, body: { reason: 'not mine' } });
      ok('226: the requester cannot delete a team file (403/404)', [403, 404].includes(x.status), x.status);
      x = await call('DELETE', `/attachments/${pid(extra)}`, { token: T.pm, body: { reason: 'artist uploaded it by mistake' } });
      ok('226: the task\'s manager deletes it with a reason', x.status === 200 && x.body.deleted === true, x.body);
      // the requester's own asset, also after the work is approved (always)
      const as = await upload(`/work-requests/${w.id}/attachments`, T.pmt, 'brief wrong.png', PNG3(), { purpose: 'pmt_upload' });
      x = await call('GET', `/work-requests/${w.id}/attachments`, { token: T.pmt });
      const mineA = (x.body.items || []).find((f) => f.public_id === pid(as));
      const theirs = (x.body.items || []).find((f) => f.original_name === 'right poster.png');
      ok('226: the requester may edit their own asset, not a team file they see', mineA && mineA.can_edit === true && (!theirs || theirs.can_edit === false), { mineA, theirs });
      const pr = await upload(`/attachments/${pid(as)}/replace`, T.pmt, 'brief right.png', PNG3(), { reason: 'old brief' });
      ok('226: the requester changes their asset', pr.status === 200, pr.body);
      x = await call('DELETE', `/attachments/${pr.body.publicId}`, { token: T.pmt, body: { reason: 'not needed' } });
      ok('226: ... and deletes it', x.status === 200, x.body);
    }

    console.log('\n-- item 221: every artist of a project sees, views and downloads the files of its other tasks (tasks still do not open)');
    {
      const PNG2 = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), crypto.randomBytes(120)]);
      const id = async (n) => Number((await q('SELECT id FROM users WHERE name = ?', [n]))[0].id);
      const [A2, A3] = [await id('art2'), await id('art3')];
      const [K2, K3, KX] = [(await login('art2')).body.token, (await login('art3')).body.token, (await login('notaskart')).body.token];
      const rv = async (tid) => (await q('SELECT row_version AS v FROM tasks WHERE id = ?', [tid]))[0].v;
      const go = async (tid, tok, code, b = {}) => call('POST', `/tasks/${tid}/transitions/${code}`, { token: tok, body: { rowVersion: await rv(tid), ...b } });
      const w = (await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Item 221 shared output' } })).body;
      await call('POST', `/work-requests/${w.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
      const mk = async (title, who) => (await call('POST', `/work-requests/${w.id}/tasks`, { token: T.pm, body: { title, taskTypeId: tt.id, complexity: 'medium', assigneeUserId: who, deadline: FAR } })).body;
      const tA = await mk('221 leaflet', A2); const tB = await mk('221 banner', A3);
      for (const [tid, tok] of [[tA.id, K2], [tB.id, K3]]) { await go(tid, tok, 'artist_accept'); await go(tid, tok, 'start'); }
      // art2 delivers a file + a link on task A; a second file is only in the "Submit work" window (not submitted)
      const up = await upload(`/tasks/${tA.id}/attachments`, K2, 'leaflet v1.png', PNG2, { purpose: 'submission' });
      let x = await go(tA.id, K2, 'submit', { fileIds: [up.body.id], link: 'https://example.com/leaflet-221', comment: 'v1' });
      const draft = await upload(`/tasks/${tA.id}/attachments`, K2, 'leaflet v2 draft.png', PNG2, { purpose: 'submission' });
      ok('221: setup: art2 delivered a file + link on their task', up.status === 201 && x.status === 200 && draft.status === 201, { up: up.body, x: x.body });
      x = await call('GET', `/work-requests/${w.id}/attachments`, { token: K3 });
      const mine = (x.body.items || []).find((f) => f.public_id === (up.body.publicId || up.body.public_id));
      ok('221: art3 (other task of the project) sees the delivered file of art2 with the uploader name, and the link', x.status === 200 && mine
        && mine.uploaded_by_name === 'art2' && Boolean(mine.downloadPath) && (x.body.links || []).some((l) => l.link === 'https://example.com/leaflet-221'), x.body);
      ok('221: ... but not the file art2 has not submitted yet', !(x.body.items || []).some((f) => f.original_name === 'leaflet v2 draft.png'), (x.body.items || []).map((f) => f.original_name));
      const dl0 = Number((await q("SELECT COUNT(*) AS n FROM data_access_logs WHERE user_id = ? AND resource_type = 'attachment'", [A3]))[0].n);
      const res = await fetch(`${base}${mine ? mine.downloadPath : '/attachments/x/download'}`, { headers: { Authorization: `Bearer ${K3}` } });
      const got = Buffer.from(await res.arrayBuffer());
      const dl1 = Number((await q("SELECT COUNT(*) AS n FROM data_access_logs WHERE user_id = ? AND resource_type = 'attachment'", [A3]))[0].n);
      ok('221: art3 downloads it (same bytes), and the download is logged', res.status === 200 && got.equals(PNG2) && dl1 === dl0 + 1, { st: res.status, dl0, dl1 });
      const draftDl = await fetch(`${base}/attachments/${draft.body.publicId || draft.body.public_id}/download`, { headers: { Authorization: `Bearer ${K3}` } });
      ok('221: the not-submitted file cannot be downloaded by art3', draftDl.status === 403 || draftDl.status === 404, draftDl.status);
      x = await call('GET', `/tasks/${tA.id}`, { token: K3 });
      const pj = (await call('GET', `/work-requests/${w.id}`, { token: K3 })).body;
      ok('221: art3 still cannot open art2\'s task (403/404; locked on the project page)', [403, 404].includes(x.status)
        && pj.tasks.find((t1) => Number(t1.id) === Number(tA.id)).can_open === false, { st: x.status });
      x = await upload(`/tasks/${tA.id}/attachments`, K3, 'mine.png', PNG2);
      ok('221: art3 cannot upload on art2\'s task', [403, 404].includes(x.status), x.status);
      x = await call('GET', `/work-requests/${w.id}/attachments`, { token: KX });
      const res2 = await fetch(`${base}${mine ? mine.downloadPath : '/attachments/x/download'}`, { headers: { Authorization: `Bearer ${KX}` } });
      const noDl = x.status !== 200 || ((x.body.links || []).length === 0 && (x.body.items || []).filter((f) => f.task_id).every((f) => f.name_only && !f.downloadPath));
      ok('221: an artist with no task in the project: no download (team view of item 207 = names only, no links)', noDl && [403, 404].includes(res2.status), { l: x.status, d: res2.status });
    }

    console.log('\n-- item 217 + 219: a manager who also did the task: ONE form with both sets of questions (old pages: manager first, then artist)');
    {
      const [mu] = await q("SELECT id FROM users WHERE name = 'mgr'");
      const TQ = (await login('mgr')).body.token;
      const [tk, tk2] = await q(`SELECT t.id, t.work_request_id, t.tenant_id FROM tasks t WHERE t.deleted_at IS NULL
                             AND NOT EXISTS (SELECT 1 FROM qc_feedback x WHERE x.task_id = t.id) ORDER BY t.id LIMIT 2`);
      for (const k of [tk, tk2]) {
        for (const role of ['cm', 'cu']) {
          await q('INSERT INTO qc_feedback (tenant_id, work_request_id, task_id, respondent_role, respondent_user_id) VALUES (?, ?, ?, ?, ?)', [k.tenant_id, k.work_request_id, k.id, role, mu.id]);
        }
      }
      const CM = { date_genuine: 'partly', one_decision_maker: 'yes', ease: 4 };
      const CU = { brief_complete: 4, inputs_on_time: 3, feedback_clear: 5, review_on_time: 4 };
      // item 219: one form
      let x = await call('GET', `/tasks/${tk2.id}/qc`, { token: TQ });
      ok('219: both forms open for one person -> one form (role both, manager + artist questions)', x.status === 200 && x.body.mine.role === 'both'
        && JSON.stringify(x.body.mine.roles) === '["cm","cu"]', x.body.mine);
      x = await call('GET', '/qc/pending', { token: TQ });
      const line = x.body.items.filter((i) => Number(i.task_id) === Number(tk2.id));
      ok('219: "questions waiting" shows the task once (role both)', line.length === 1 && line[0].role === 'both', line);
      x = await call('POST', `/tasks/${tk2.id}/qc`, { token: TQ, body: { role: 'both', answers: { cm: CM, cu: { brief_complete: 4 } } } });
      let rq = await q("SELECT COUNT(*) AS n FROM qc_feedback WHERE task_id = ? AND status = 'ANSWERED'", [tk2.id]);
      ok('219: one artist answer missing -> 400, nothing saved (not even the manager part)', x.status === 400 && Number(rq[0].n) === 0, x.body);
      const a0 = Number((await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'QC.ANSWERED' AND task_id = ?", [tk2.id]))[0].n);
      x = await call('POST', `/tasks/${tk2.id}/qc`, { token: TQ, body: { role: 'both', answers: { cm: CM, cu: CU }, comment: 'Smooth' } });
      rq = await q('SELECT respondent_role, status, comment FROM qc_feedback WHERE task_id = ? ORDER BY respondent_role', [tk2.id]);
      const a1 = Number((await q("SELECT COUNT(*) AS n FROM audit_logs WHERE event_code = 'QC.ANSWERED' AND task_id = ?", [tk2.id]))[0].n);
      ok('219: one Send saves both forms (each its own answers + the comment), 2 log rows', x.status === 200 && x.body.role === 'both'
        && rq.map((r) => `${r.respondent_role}:${r.status}:${r.comment}`).join() === 'cm:ANSWERED:Smooth,cu:ANSWERED:Smooth' && a1 - a0 === 2, { b: x.body, rq, a0, a1 });
      x = await call('POST', `/tasks/${tk2.id}/qc`, { token: TQ, body: { role: 'both', answers: { cm: CM, cu: CU } } });
      ok('219: sending again is refused (QC_ANSWERED)', x.status === 422 && x.body.error.code === 'QC_ANSWERED', x.body);

      // item 217: an old page that sends one form at a time still works
      x = await call('POST', `/tasks/${tk.id}/qc`, { token: TQ, body: { role: 'cm', answers: CM } });
      ok('217: old page: manager form answered on its own', x.status === 200 && x.body.role === 'cm', x.body);
      x = await call('GET', `/tasks/${tk.id}/qc`, { token: TQ });
      ok('217: then the artist form is open (before: the answered manager form, no form)', x.status === 200 && x.body.mine.role === 'cu' && x.body.mine.status === 'PENDING', x.body);
      x = await call('POST', `/tasks/${tk.id}/qc`, { token: TQ, body: { answers: { brief_complete: 4, inputs_on_time: 3, feedback_clear: 5, review_on_time: 4 } } });
      const rowsQ = await q('SELECT respondent_role, status FROM qc_feedback WHERE task_id = ? ORDER BY respondent_role', [tk.id]);
      ok('217: artist form answered too (no role sent = the open one); both ANSWERED', x.status === 200 && x.body.role === 'cu'
        && rowsQ.map((r) => `${r.respondent_role}:${r.status}`).join() === 'cm:ANSWERED,cu:ANSWERED', [x.body, rowsQ]);
      x = await call('POST', `/tasks/${tk.id}/qc`, { token: TQ, body: { role: 'cu', answers: { brief_complete: 4, inputs_on_time: 3, feedback_clear: 5, review_on_time: 4 } } });
      ok('217: answering again is refused (QC_ANSWERED)', x.status === 422 && x.body.error.code === 'QC_ANSWERED', x.body);
    }

    console.log('\n-- item 214: the D-Map helper (chat bot): rule-based answers from my own data, same visibility rules, logged, read only');
    {
      const A = (tok, qq) => call('POST', '/assistant/ask', { token: tok, body: { q: qq } });
      const logs = async () => Number((await q("SELECT COUNT(*) AS n FROM data_access_logs WHERE resource_type = 'assistant'"))[0].n);
      const rv = async () => (await q('SELECT COALESCE(SUM(row_version), 0) AS v, COUNT(*) AS n FROM tasks'))[0];
      const rw = async () => (await q('SELECT COALESCE(SUM(row_version), 0) AS v, COUNT(*) AS n FROM work_requests'))[0];
      const before = [await rv(), await rw()]; const log0 = await logs();
      // a manager who still has an active division grant at this point of the run (earlier blocks take roles away from some)
      const [bm] = await q(`SELECT u.id, u.name FROM users u JOIN user_role_scopes g ON g.user_id = u.id JOIN roles r ON r.id = g.role_id
          WHERE r.code = 'MANAGER' AND g.scope_type = 'division' AND g.revoked_at IS NULL AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3)) AND u.status = 'active'
            AND u.name IN ('mgr', 'webmgr', 'dashmgr', 'pinmgr', 'srchmgr') ORDER BY FIELD(u.name, 'mgr', 'webmgr', 'dashmgr', 'pinmgr', 'srchmgr') LIMIT 1`);
      const TM = (await login(bm.name)).body.token;
      const artistNames = (await q("SELECT DISTINCT u.name FROM users u JOIN user_role_scopes g ON g.user_id = u.id JOIN roles r ON r.id = g.role_id WHERE r.code = 'ARTIST'")).map((x) => x.name);
      const withArtist = (body) => (body.cards || []).some((c) => artistNames.some((n) => new RegExp(`With: [^·]*\\b${n}\\b`).test(c.meta || '')));

      let x = await call('GET', '/assistant/hello', { token: TM });
      ok('214: manager hello = first name, team numbers (requests / review / not assigned / team overdue), team buttons', x.status === 200 && x.body.name === bm.name && x.body.kind === 'manager'
        && ['waiting', 'overdue', 'dueToday', 'dueSoon'].every((k) => Number.isInteger(x.body.counts[k])) && /^(Today: |All clear)/.test(x.body.line)
        && x.body.stats.map((t) => t.label).join() === 'New requests,To review,Not assigned,Team overdue'
        && x.body.chips.some((c) => c.q === 'my team') && x.body.chips.some((c) => c.q === 'best projects') && x.body.cards.length <= 4, x.body);
      const turn = await call('GET', '/tasks?turn=mine&limit=200', { token: TM });
      const open = turn.body.items.filter((t) => !['COMPLETED', 'CANCELLED', 'ON_HOLD'].includes(t.status));
      ok('214: hello "waiting" = the Home "Waiting for you" tasks', x.body.counts.waiting === open.length, [x.body.counts, open.length]);
      x = await call('GET', '/assistant/hello', { token: T.pmt });
      ok('214: requester hello = To approve / Open projects / Overdue projects / Need details, requester buttons only', x.status === 200 && x.body.kind === 'pmt'
        && x.body.stats.map((t) => t.label).join() === 'To approve,Open projects,Overdue projects,Need details'
        && !x.body.chips.some((c) => ['who is on leave', 'my team', 'best projects', 'not assigned'].includes(c.q)) && x.body.chips.some((c) => c.q === 'to approve'), x.body);
      const TA = T.art2 || T.art;
      x = await call('GET', '/assistant/hello', { token: TA });
      ok('214: creative hello = Overdue / Due today / To start / Sent back to fix, own-work buttons only', x.status === 200 && x.body.kind === 'artist'
        && x.body.stats.map((t) => t.label).join() === 'Overdue,Due today,To start,Sent back to fix'
        && !x.body.chips.some((c) => ['who is on leave', 'my team', 'best projects', 'requests to accept', 'to approve'].includes(c.q)) && x.body.chips.some((c) => c.q === 'to start'), x.body);
      x = await call('GET', '/assistant/hello');
      ok('214: no sign-in -> 401', x.status === 401, x.status);

      x = await A(TM, '   ');
      const xl = await A(TM, 'a'.repeat(301));
      ok('214: empty / too long question -> 400', x.status === 400 && xl.status === 400, [x.status, xl.status]);

      x = await A(TM, 'Aaj ka kaam kya hai?');
      ok('214: "aaj ka kaam" -> today: the same tasks as Home (overdue first)', x.status === 200 && x.body.intent === 'today'
        && x.body.cards.every((c) => open.some((t) => c.link.includes(t.public_id))) && x.body.cards.length === Math.min(8, open.length), [x.body.intent, x.body.text, x.body.cards.length, open.length]);
      x = await A(TM, 'overdue kya hai');
      ok('214: "overdue" -> overdue list, red cards only', x.body.intent === 'overdue' && x.body.cards.every((c) => c.tone === 'red'), x.body);
      x = await A(TM, 'meri team ka haal');
      ok('214: "meri team" -> team numbers per division (no email / phone)', x.body.intent === 'team' && /open tasks/.test(x.body.text) && !/@alembic/.test(JSON.stringify(x.body)), x.body);
      x = await A(TM, 'kaun chutti par hai');
      ok('214: "chutti" -> who is on leave', x.body.intent === 'leave' && typeof x.body.text === 'string', x.body);
      x = await A(TA, 'how to start task');
      ok('214: "how to start" -> the real button name', x.body.intent === 'how' && /"Start work"/.test(x.body.text) && x.body.link.href === '/', x.body);
      // permission based (user 2026-12-29): no answer / button for what the person may not do
      x = await A(TA, 'how to start a new request');
      const ah = await A(TA, 'how');
      ok('214: no "new request" steps for someone without the permission (creative user)', x.body.intent === 'how' && /not part of your access/.test(x.body.text)
        && !ah.body.chips.some((c) => /new request|Give a task|Reports/.test(c.label)) && ah.body.chips.some((c) => c.label === 'Submit your work'), [x.body, ah.body.chips]);
      x = await A(TA, 'best projects');
      const ap = await A(T.pmt, 'who is free in my team');
      ok('214: a creative user / requester asking for manager things gets "that is for managers" (no data)', /That is for managers/.test(x.body.text) && !x.body.cards.length
        && /That is for managers/.test(ap.body.text) && !ap.body.cards.length, [x.body, ap.body]);
      x = await A(T.pmt, 'how to give a task to someone');
      ok('214: a requester gets no "assign" steps', /not part of your access/.test(x.body.text), x.body);
      x = await A(TA, 'ovredue');
      ok('214: a small typing mistake is understood ("ovredue" -> overdue)', x.body.intent === 'overdue' && /^I think you mean "overdue"/.test(x.body.text), x.body);
      x = await A(TA, 'next holiday');
      const am = await A(TA, 'who is my manager');
      ok('214: holidays and "who is my manager" are answered', x.body.intent === 'holidays' && am.body.intent === 'manager_of_me' && typeof am.body.text === 'string', [x.body, am.body]);
      x = await A(TA, 'how much work did i finish this month');
      ok('214: "how much did I finish" -> my done work this month', x.body.intent === 'done' && /(completed|No task of yours)/.test(x.body.text), x.body);
      x = await A(TM, 'dmap nahi chal raha');
      ok('214: a problem -> Report an issue', x.body.intent === 'issue' && x.body.action === 'report-issue', x.body);
      x = await A(TM, 'zzqx qqzz');
      ok('214: not understood -> sorry + quick buttons', x.body.intent === 'search' && /did not get that/.test(x.body.text) && x.body.chips.length > 3, x.body);

      // best projects: 4 equal parts, highest score first
      x = await A(T.admin, 'best projects');
      const sc = (x.body.cards || []).map((c) => Number((c.sub.match(/Score (\d+)\/100/) || [])[1]));
      ok('214: best projects: top 5, score 0..100, highest first, why it is best', x.body.intent === 'best' && x.body.cards.length > 0 && x.body.cards.length <= 5
        && sc.every((v) => v >= 0 && v <= 100) && sc.every((v, i) => i === 0 || sc[i - 1] >= v) && /on time/.test(x.body.cards[0].meta) && /25%/.test(x.body.text), x.body);
      const bp = await require('../../backend/src/services/assistant.service').bestProjects({ id: U.admin, tenantId: 1, name: 'admin' }, 200);
      const one1 = bp[0];
      const [chk] = await q(`SELECT COUNT(*) AS done, SUM(deadline IS NOT NULL) AS wd, SUM(deadline IS NOT NULL AND DATE(completed_at) <= deadline) AS ot, SUM(quantity) AS work
                               FROM tasks WHERE work_request_id = ? AND deleted_at IS NULL AND status = 'COMPLETED' AND completed_at >= UTC_TIMESTAMP() - INTERVAL 90 DAY`, [one1.id]);
      ok('214: best project numbers = the database (done, on time %, work count)', Number(chk.done) === one1.done && Number(chk.work || 0) === one1.work
        && (Number(chk.wd) ? Math.round(Number(chk.ot) / Number(chk.wd) * 100) : null) === one1.onTimePercent, [chk, one1]);

      // a project number: the requester's own project yes, another division no
      const [mine] = await q("SELECT id, request_no FROM work_requests WHERE requester_user_id = ? AND status <> 'DRAFT' AND deleted_at IS NULL ORDER BY id DESC LIMIT 1", [U.pmt]);
      x = await A(T.pmt, `${mine.request_no.toLowerCase()} kahan hai`);
      ok('214: "WR-… kahan hai" -> where the project is (own project)', x.body.intent === 'code' && x.body.cards[0].sub.startsWith(mine.request_no) && x.body.cards[0].link.startsWith('/work-requests/'), x.body);
      const [far] = await q(`SELECT wr.request_no FROM work_requests wr WHERE wr.deleted_at IS NULL AND wr.status <> 'DRAFT' AND wr.requester_division_id <> ? AND wr.handling_division_id <> ?
                               AND wr.requester_user_id <> ? ORDER BY wr.id DESC LIMIT 1`, [reqDiv.id, handling, U.pmt]);
      if (far) {
        x = await A(T.pmt, far.request_no);
        ok('214: a project of another division is not shown ("could not find")', x.body.intent === 'code' && x.body.cards.length === 0 && /could not find/.test(x.body.text), x.body);
      }
      const [tk] = await q('SELECT t.task_no FROM tasks t JOIN task_assignments a ON a.task_id = t.id WHERE a.assignee_user_id = ? AND t.deleted_at IS NULL ORDER BY t.id DESC LIMIT 1', [U.art2]);
      x = await A(T.art2 || T.art, tk.task_no);
      ok('214: a task number -> its status and deadline', x.body.intent === 'code' && x.body.cards.length === 1 && x.body.cards[0].sub.startsWith(tk.task_no), x.body);
      const [cr] = await q(`SELECT c.change_no, t.task_no FROM change_requests c JOIN tasks t ON t.id = c.task_id JOIN work_requests wr ON wr.id = c.work_request_id
                              WHERE wr.requester_user_id = ? AND c.deleted_at IS NULL AND t.deleted_at IS NULL ORDER BY c.id DESC LIMIT 1`, [U.pmt]);
      if (cr) {
        x = await A(T.pmt, `${cr.change_no} ka status`);
        ok('214: a change number (CR-…) -> the task it belongs to', x.body.intent === 'code' && x.body.text.startsWith(`${cr.change_no} is a change on ${cr.task_no}`) && x.body.cards.length === 1, x.body);
      }

      // the requester never sees artist names (same rule as the lists)
      const pmtAns = [];
      for (const qq of ['today', 'overdue', 'due soon', 'approvals', 'my projects', 'best projects', mine.request_no]) pmtAns.push((await A(T.pmt, qq)).body);
      ok('214: requester answers never show an artist name', pmtAns.every((b) => !withArtist(b)) && pmtAns.every((b) => b.intent), pmtAns.map((b) => [b.intent, (b.cards || []).map((c) => c.meta)]));
      x = await A(T.pmt, 'my team');
      ok('214: a requester\'s team = the requester side (no creative team people listed)', x.body.intent === 'team' && !(x.body.cards || []).some((c) => artistNames.includes(c.title)), x.body);

      // every hello / question is logged, nothing changes
      const [lg] = await q("SELECT user_id, filters FROM data_access_logs WHERE resource_type = 'assistant' ORDER BY id DESC LIMIT 1");
      const lf = typeof lg.filters === 'string' ? JSON.parse(lg.filters) : lg.filters;
      ok('214: every hello and question logged (DATA.REPORT_VIEWED, resource assistant, intent + question)', (await logs()) - log0 >= 30
        && Number(lg.user_id) === U.pmt && lf.intent === 'team' && lf.question === 'my team', [(await logs()) - log0, lf]);
      const after = [await rv(), await rw()];
      ok('214: the helper only reads (no task / project changed)', JSON.stringify(after) === JSON.stringify(before), [before, after]);
    }

    console.log('\n-- item 168: regional + optional holidays (yearly Excel), 3 optional leaves a year, backup on a leave');
    {
      const G = (tok, p) => call('GET', p, { token: tok }); const P = (tok, p, b1) => call('POST', p, { token: tok, body: b1 });
      const H = require('../../backend/src/services/holiday.service');
      const xlsx = async (rows) => Buffer.from(await H.build(2031, rows).xlsx.writeBuffer());
      const R = (date, name) => ({ date, name, kind: 'regional' }); const O = (date, name) => ({ date, name, kind: 'optional' });
      const list1 = [R('2031-01-01', 'New Year'), R('2031-03-03', 'Holi'), O('2031-02-10', 'Opt A'), O('2031-02-11', 'Opt B'), O('2031-02-12', 'Opt C'), O('2031-02-13', 'Opt D')];
      const n2031 = async () => Number((await q("SELECT COUNT(*) AS n FROM holidays WHERE holiday_date BETWEEN '2031-01-01' AND '2031-12-31'"))[0].n);
      let x = await upload('/holidays/import', T.mgr || T.pm, 'h.xlsx', await xlsx(list1));
      ok('168: only the Super Admin uploads the holiday list (403)', x.status === 403, x.status);
      x = await upload('/holidays/import', T.admin, 'h.xlsx', await xlsx(list1));
      ok('168: upload preview: 2 regional + 4 optional, 6 added, nothing saved yet', x.status === 200 && x.body.applied === false && x.body.regional.length === 2
        && x.body.optional.length === 4 && x.body.changes.added.length === 6 && x.body.errors.length === 0 && (await n2031()) === 0, x.body);
      x = await upload('/holidays/import?apply=1', T.admin, 'h.xlsx', await xlsx(list1));
      const [imp] = await q("SELECT JSON_EXTRACT(metadata, '$.added') a FROM audit_logs WHERE event_code = 'HOLIDAY.IMPORTED' ORDER BY id DESC LIMIT 1");
      ok('168: saved on confirm, HOLIDAY.IMPORTED logged', x.status === 200 && x.body.applied === true && (await n2031()) === 6 && imp && Number(imp.a) === 6, { b: x.body.applied, imp });
      H.clear();
      const regSet = await H.set(1);
      ok('168: a regional holiday is not a working day, an optional one is', regSet.has('2031-01-01') && !regSet.has('2031-02-10'));
      // a wrong file: bad date + the same day in both sheets -> listed, nothing saved
      const wb = H.build(2031, [R('2031-01-01', 'New Year'), O('2031-01-01', 'Twice')]); wb.getWorksheet('Regional').addRow({ sr: 9, date: '32-13-2031', day: '', name: 'Bad' });
      x = await upload('/holidays/import?apply=1', T.admin, 'bad.xlsx', Buffer.from(await wb.xlsx.writeBuffer()));
      ok('168: a file with mistakes is refused (400, every mistake listed), nothing changed', x.status === 400 && /not a date/.test(JSON.stringify(x.body)) && /only once/.test(JSON.stringify(x.body)) && (await n2031()) === 6, x.body);
      // replace: Opt D removed, Opt C renamed
      const list2 = list1.filter((h) => h.name !== 'Opt D').map((h) => (h.name === 'Opt C' ? { ...h, name: 'Opt C (new name)' } : h));
      x = await upload('/holidays/import?apply=1', T.admin, 'h2.xlsx', await xlsx(list2));
      ok('168: the upload replaces the year: 1 removed, 1 renamed', x.status === 200 && x.body.changes.removed.length === 1 && x.body.changes.changed.length === 1 && (await n2031()) === 5, x.body.changes);
      const tf = await fetch(`${base}/holidays/template?year=2031`, { headers: { Authorization: `Bearer ${T.admin}` } });
      const twb = new (require('exceljs').Workbook)(); await twb.xlsx.load(Buffer.from(await tf.arrayBuffer()));
      ok('168: "Download Excel format" gives the year in the upload format (Regional + Optional sheets)', tf.status === 200 && twb.getWorksheet('Regional').rowCount === 3 && twb.getWorksheet('Optional').rowCount === 4, tf.status);
      x = await G(T.pmt, '/holidays?year=2031&kind=optional');
      ok('168: everyone reads the list by kind', x.status === 200 && x.body.items.length === 3 && x.body.items.every((i) => i.kind === 'optional') && x.body.optionalPerYear === 3, x.body);

      // a team in its own division: h1, h2, h3 (same division), h4 in another one
      const [[dv]] = await root.query('SELECT department_id FROM divisions WHERE id = ?', [handling]);
      const div = (await root.query("INSERT INTO divisions (tenant_id, department_id, name, division_kind) VALUES (1, ?, 'Leave 168 team', 'creative')", [dv.department_id]))[0].insertId;
      const HU = {}; const HT = {};
      for (const k of ['h1', 'h2', 'h3', 'h4']) {
        HU[k] = await mk(`lv168${k}`, 'ARTIST', 'division', k === 'h4' ? handling : div);
        await root.query('INSERT INTO division_members (tenant_id, user_id, division_id, is_primary) VALUES (1, ?, ?, 1)', [HU[k], k === 'h4' ? handling : div]);
        HT[k] = (await login(`lv168${k}`)).body.token;
      }
      const L = (tok, b1) => P(tok, '/leaves', b1);
      x = await L(HT.h1, { fromDate: '2031-02-14', dayType: 'Full day', leaveReason: 'Personal' });
      ok('168: a Full day leave without a backup is refused', x.status === 400 && /Choose a backup/.test(JSON.stringify(x.body)), x.body);
      x = await G(HT.h1, '/leaves/backups?from=2031-02-14');
      const ids = (x.body.items || []).map((i) => i.id);
      ok('168: backup list = active people of the same division (not self, not other divisions)', x.status === 200 && ids.includes(HU.h2) && ids.includes(HU.h3) && !ids.includes(HU.h1) && !ids.includes(HU.h4), x.body);
      x = await L(HT.h1, { fromDate: '2031-03-03', dayType: 'Full day', leaveReason: 'Personal', backupUserId: HU.h2 });
      ok('168: a leave cannot start on a regional holiday', x.status === 400 && /company holiday \(Holi\)/.test(JSON.stringify(x.body)), x.body);
      x = await L(HT.h1, { fromDate: '2031-03-01', dayType: 'Half day', leaveReason: 'Personal', backupUserId: HU.h2 });
      ok('168: a leave cannot be on a Saturday', x.status === 400 && /Saturday/.test(JSON.stringify(x.body)), x.body);
      x = await L(HT.h1, { fromDate: '2031-02-14', dayType: 'Full day', leaveReason: 'Personal', backupUserId: HU.h4 });
      ok('168: a backup from another division is refused', x.status === 400 && /same division/.test(JSON.stringify(x.body)), x.body);
      x = await L(HT.h1, { fromDate: '2031-02-14', dayType: 'Full day', leaveReason: 'Personal', backupUserId: HU.h1 });
      ok('168: the person cannot be their own backup', x.status === 400 && /someone else/.test(JSON.stringify(x.body)), x.body);
      const mails168 = []; require('../../backend/src/services/mail.service').setTransport({ sendMail: async (m) => { mails168.push(m); return { messageId: `<l168-${mails168.length}@test.invalid>` }; } });
      const drain = async () => { const ob = require('../../backend/src/worker/outbox'); let k; do { k = await ob.drain(50); } while (k); };
      x = await L(HT.h1, { fromDate: '2031-02-28', toDate: '2031-03-04', dayType: 'Full day', leaveReason: 'Personal', backupUserId: HU.h2 });
      const lv1 = x.body;
      ok('168: Fri - Tue with Holi on Monday = 2 days (weekend + regional holiday not counted), backup saved', x.status === 201 && lv1.days_count === 2 && lv1.backup_user_id === HU.h2 && lv1.backup_name === 'lv168h2', x.body);
      await drain();
      const toEmp = mails168.find((m) => m.to === 'lv168h1@alembic.co.in'); const toBk = mails168.find((m) => m.to === 'lv168h2@alembic.co.in');
      ok('168: the leave mail names the backup; the backup gets a mail too', toEmp && /Backup: lv168h2/.test(toEmp.text) && toBk && /You are the backup for lv168h1/.test(toBk.subject), { e: toEmp && toEmp.text, b: toBk && toBk.subject });
      const [bell] = await q("SELECT COUNT(*) AS n FROM notifications WHERE recipient_user_id = ? AND title LIKE 'You are the backup%'", [HU.h2]);
      ok('168: the backup gets a bell', Number(bell.n) === 1, bell);
      x = await G(HT.h3, '/leaves/backups?from=2031-03-04');
      ok('168: a person on leave is marked in the backup list', (x.body.items || []).some((i) => i.id === HU.h1 && /Full day/.test(i.onLeave || '')), x.body);
      x = await L(HT.h3, { fromDate: '2031-03-04', dayType: 'Half day', leaveReason: 'Personal', backupUserId: HU.h1 });
      ok('168: a backup who is on leave those days is refused', x.status === 400 && /is on leave/.test(JSON.stringify(x.body)), x.body);
      x = await L(HT.h3, { fromDate: '2031-03-04', dayType: 'Short Hours', leaveReason: 'Going Early' });
      const x2 = await L(HT.h3, { fromDate: '2031-03-05', dayType: 'WFH', leaveReason: 'FWFH' });
      ok('168: Short Hours and WFH need no backup', x.status === 201 && x2.status === 201 && x.body.backup_user_id === null, [x.body, x2.body]);
      x = await call('PATCH', `/leaves/${lv1.id}`, { token: HT.h1, body: { backupUserId: HU.h3 } });
      const [chg] = await q("SELECT changed_fields FROM audit_logs WHERE event_code = 'LEAVE.UPDATED' AND entity_id = ? ORDER BY id DESC LIMIT 1", [lv1.id]);
      const [bell3] = await q("SELECT COUNT(*) AS n FROM notifications WHERE recipient_user_id = ? AND title LIKE 'You are the backup%'", [HU.h3]);
      ok('168: changing the backup is logged and the new backup is told', x.status === 200 && JSON.stringify(chg.changed_fields).includes('backup_user_id') && Number(bell3.n) === 1, { b: x.body, chg });
      x = await call('PATCH', `/leaves/${lv1.id}`, { token: HT.h1, body: { backupUserId: null } });
      ok('168: the backup cannot be taken away from a Full day leave', x.status === 400, x.body);
      // optional leave: only on the list, at most 3 in a year
      x = await L(HT.h1, { fromDate: '2031-02-14', dayType: 'Optional Leave', backupUserId: HU.h2 });
      ok('168: Optional Leave on a day that is not an optional holiday is refused (the list is shown)', x.status === 400 && /not an optional holiday/.test(JSON.stringify(x.body)) && /Opt A/.test(JSON.stringify(x.body)), x.body);
      for (const d of ['2031-02-10', '2031-02-11', '2031-02-12']) await L(HT.h1, { fromDate: d, dayType: 'Optional Leave', backupUserId: HU.h2 });
      x = await G(HT.h1, '/leaves/optional-days?year=2031');
      ok('168: 3 optional leaves taken: used 3, left 0', x.status === 200 && x.body.used === 3 && x.body.left === 0 && x.body.items.length === 3, x.body);
      await upload('/holidays/import?apply=1', T.admin, 'h3.xlsx', await xlsx(list1)); // Opt D back
      x = await L(HT.h1, { fromDate: '2031-02-13', dayType: 'Optional Leave', backupUserId: HU.h2 });
      ok('168: a 4th optional leave in the year is refused', x.status === 400 && /Only 3 optional leaves/.test(JSON.stringify(x.body)), x.body);
      x = await G(HT.h4, `/leaves/backups?userId=${HU.h1}`);
      ok('168: someone else\'s backup list is not open to an artist', x.status === 404 || x.status === 403, x.status);
      // an old leave (no backup) can still be edited (remark only)
      const old = (await root.query("INSERT INTO leaves (tenant_id, user_id, from_date, to_date, day_type, leave_reason, days_count) VALUES (1, ?, '2026-11-06', '2026-11-06', 'Full day', 'Personal', 1)", [HU.h1]))[0].insertId;
      x = await call('PATCH', `/leaves/${old}`, { token: HT.h1, body: { remark: 'old one' } });
      ok('168: an old leave without a backup can still get a remark', x.status === 200, x.body);
    }

    console.log('\n-- item 169: no weekend / holiday in work dates; "On leave" tags');
    {
      const day = (n) => new Date(Date.now() + 330 * 60000 + n * 864e5).toISOString().slice(0, 10);
      let sat = day(20); while (new Date(`${sat}T00:00:00Z`).getUTCDay() !== 6) sat = day(Math.round((Date.parse(`${sat}T00:00:00Z`) - Date.parse(`${day(0)}T00:00:00Z`)) / 864e5) + 1);
      const mon = new Date(Date.parse(`${sat}T00:00:00Z`) + 2 * 864e5).toISOString().slice(0, 10);
      let x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Item 169 go live', dueDate: undefined, executionDate: sat } });
      ok('169: a new request with the go live date on a Saturday -> 400', x.status === 400 && /Saturday/.test(JSON.stringify(x.body)), x.body);
      x = await call('POST', '/work-requests', { token: T.pmt, body: { ...wrBody, title: 'Item 169 go live', dueDate: undefined, executionDate: mon } });
      const w169 = x.body;
      ok('169: ... on the Monday it is saved', x.status === 201, x.body);
      await root.query('UPDATE work_requests SET execution_date = ? WHERE id = ?', [sat, w169.id]); // old data on a weekend
      const [{ rv }] = await q('SELECT row_version AS rv FROM work_requests WHERE id = ?', [w169.id]);
      x = await call('PUT', `/work-requests/${w169.id}`, { token: T.pmt, body: { title: 'Item 169 go live (renamed)', executionDate: sat, rowVersion: rv } });
      ok('169: an old weekend go live date that is not changed does not block other edits', x.status === 200, x.body);
      x = await call('PUT', `/work-requests/${w169.id}`, { token: T.pmt, body: { executionDate: new Date(Date.parse(`${sat}T00:00:00Z`) + 864e5).toISOString().slice(0, 10) } });
      ok('169: changing it to a Sunday -> 400', x.status === 400 && /Sunday/.test(JSON.stringify(x.body)), x.body);

      // who is on leave today: optional leave = away, WFH = shown but not away
      const today = day(0);
      const art1 = U.art; const art2 = U.art2;
      const l1 = (await root.query("INSERT INTO leaves (tenant_id, user_id, from_date, to_date, day_type, leave_reason, days_count) VALUES (1, ?, ?, ?, 'Optional Leave', 'Optional', 1)", [art1, today, today]))[0].insertId;
      const l2 = (await root.query("INSERT INTO leaves (tenant_id, user_id, from_date, to_date, day_type, leave_reason, days_count) VALUES (1, ?, ?, ?, 'WFH', 'Personal', 1)", [art2, today, today]))[0].insertId;
      x = await call('GET', '/leaves/today', { token: T.pmt });
      const i1 = (x.body.items || []).find((i) => i.userId === art1); const i2 = (x.body.items || []).find((i) => i.userId === art2);
      ok('169: GET /leaves/today (any signed-in person): optional leave = away, WFH = shown, not away', x.status === 200 && x.body.date === today
        && i1 && i1.dayType === 'Optional Leave' && i1.away === true && i2 && i2.dayType === 'WFH' && i2.away === false, x.body);
      ok('169: ... no reason or remark in the answer', !JSON.stringify(x.body).includes('leave_reason') && !JSON.stringify(x.body).includes('Personal'), x.body);
      x = await call('GET', '/team', { token: T.pm });
      const mem = (x.body.groups || []).flatMap((g) => g.members);
      const m1 = mem.find((m) => m.id === art1); const m2 = mem.find((m) => m.id === art2);
      ok('169: My Team: the day type of today; optional leave counts as on leave, WFH does not', m1 && m1.on_leave === true && m1.leave_today === 'Optional Leave'
        && m2 && m2.on_leave === false && m2.leave_today === 'WFH', [m1 && [m1.on_leave, m1.leave_today], m2 && [m2.on_leave, m2.leave_today]]);
      await root.query('DELETE FROM leaves WHERE id IN (?, ?)', [l1, l2]);
    }

    console.log('\n-- item 173: order of "What type of work do you need?"');
    {
      const x = await call('GET', '/reference/request-types', { token: T.pmt });
      const want = ['Design & Graphics', 'Video & Animation', 'Web & Digital Solutions', 'Photo, Video & Audio Shoot', 'Content Writing', 'Consulting & Advisory'];
      const got = (x.body.items || []).map((i) => i.name).filter((n) => want.includes(n));
      ok('173: request types come as Design, Video, Web, Shoot, Content, Consulting', x.status === 200 && JSON.stringify(got) === JSON.stringify(want), got);
    }

    console.log('\n-- item 176: brand report (done tasks + changes per brand, on time / late, changes per task)');
    {
      const BR = '/datatable/admin/brand-report/';
      const x = await call('GET', BR + 'data?page=1&limit=-1', { token: T.admin });
      const rows = (x.body && x.body.data) || []; const s = (x.body && x.body.summary) || {}; const by = s.by_brand || [];
      ok('176: one row per done task / change, each with an end date; late = end date after the deadline', x.status === 200 && rows.length > 0
        && rows.every((r) => r.end_date && (r.on_time === 'No deadline' ? !r.deadline : (r.on_time === 'Late') === (r.end_date > r.deadline)) && (r.on_time !== 'Late' || r.days_late > 0)),
        { status: x.status, n: rows.length, bad: rows.find((r) => !r.end_date || (r.deadline && (r.on_time === 'Late') !== (r.end_date > r.deadline))) });
      const [dn] = await q(`SELECT COUNT(*) AS n FROM task_revisions r JOIN tasks t ON t.id = r.task_id AND t.deleted_at IS NULL
                             WHERE r.status <> 'cancelled' AND COALESCE(r.end_date, IF(r.revision_no = 1, t.end_date, NULL)) IS NOT NULL
                               AND NOT (r.revision_no = 1 AND t.status = 'CANCELLED') AND NOT (r.revision_no > 1 AND t.status = 'CANCELLED' AND r.revision_no = t.current_revision_no)
                               AND EXISTS (SELECT 1 FROM work_requests w WHERE w.id = t.work_request_id AND w.deleted_at IS NULL)`);
      ok('176: admin sees every done round of the database (roughly: cancelled changes left out)', rows.length <= Number(dn.n) && rows.length > 0, { rows: rows.length, db: dn.n });
      ok('176: by brand adds up to the rows (tasks + changes, on time + late + no deadline)', by.reduce((a, b) => a + b.done, 0) === rows.length
        && by.every((b) => b.tasks + b.changes === b.done && b.on_time + b.late + b.no_deadline === b.done && b.on_time_pct >= 0 && b.on_time_pct <= 100)
        && by.reduce((a, b) => a + b.late, 0) === s.late, by.slice(0, 3));
      const one = rows.find((r) => r.kind === 'New task');
      if (one) {
        const mine = rows.filter((r) => r.brand === one.brand && r.kind === 'New task');
        const b = by.find((y) => y.brand === one.brand);
        ok('176: changes per task = changes asked on the done tasks of the brand / their number', b && b.avg_changes === Math.round((mine.reduce((a, r) => a + r.changes_asked, 0) / mine.length) * 10) / 10, { b, n: mine.length });
      }
      const d0 = rows.map((r) => r.end_date).sort()[Math.floor(rows.length / 2)];
      const f = await call('GET', BR + 'data?page=1&limit=-1&col_ranges=' + encodeURIComponent(JSON.stringify({ end_date: { from: d0, to: d0 } })), { token: T.admin });
      ok('176: filter by completed date (End Date) also filters the brand table', f.status === 200 && f.body.data.length > 0 && f.body.data.every((r) => r.end_date === d0)
        && f.body.summary.by_brand.reduce((a, b) => a + b.done, 0) === f.body.data.length, { d0, n: f.body && f.body.data && f.body.data.length });
      const mgTok = T.other || T.mgr; // a signed-in manager (the other division's)
      const mg = await call('GET', BR + 'data?page=1&limit=-1', { token: mgTok });
      ok('176: a manager sees only their team (a part of the admin rows)', mg.status === 200 && mg.body.data.length <= rows.length, { s: mg.status, b: mg.body && (mg.body.error || mg.body.code || mg.body.message) });
      const ar = await call('GET', BR + 'data?page=1&limit=5', { token: T.art });
      ok('176: an artist cannot open it (403)', ar.status === 403, ar.status);
      const ex = await fetch(`${base}${BR}export?col_ranges=${encodeURIComponent(JSON.stringify({ end_date: { from: d0, to: d0 } }))}`, { headers: { Authorization: `Bearer ${T.admin}` } });
      const buf = Buffer.from(await ex.arrayBuffer());
      const [lg] = await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code = 'DATA.REPORT_EXPORTED' AND resource_type = 'brand_report'");
      const [vw] = await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code = 'DATA.REPORT_VIEWED' AND resource_type = 'brand_report' AND record_count IS NOT NULL");
      ok('176: opening it is logged with the report name and rows (DATA.REPORT_VIEWED)', vw.n >= 1, vw);
      ok('176: Excel (By brand + Work), logged DATA.REPORT_EXPORTED', ex.status === 200 && buf.slice(0, 2).toString() === 'PK' && lg.n >= 1, { s: ex.status, lg });
    }

    console.log('\n-- item 177: change reasons report (done changes by type, brand, artist, division)');
    {
      const CR = '/datatable/admin/change-reasons/';
      const x = await call('GET', CR + 'data?page=1&limit=-1', { token: T.admin });
      const rows = (x.body && x.body.data) || []; const s = (x.body && x.body.summary) || {};
      const [dn] = await q(`SELECT COUNT(*) AS n FROM task_revisions r JOIN tasks t ON t.id = r.task_id AND t.deleted_at IS NULL
                             JOIN work_requests w ON w.id = t.work_request_id AND w.deleted_at IS NULL
                             WHERE r.revision_no > 1 AND r.end_date IS NOT NULL AND r.status <> 'cancelled'
                               AND NOT (r.status <> 'completed' AND r.revision_no >= t.current_revision_no AND t.status = 'CANCELLED')`);
      ok('177: one row per done change (end date, not cancelled) = the database', x.status === 200 && rows.length === Number(dn.n) && rows.length > 0
        && rows.every((r) => r.end_date && /^V\d+$/.test(r.version) && r.version !== 'V1'), { n: rows.length, db: dn.n });
      const typed = rows.reduce((a, r) => a + String(r.change_types).split(', ').length, 0);
      ok('177: by change type counts each type of a change; brand / division / asked by add up to the changes',
        s.by_type.reduce((a, b) => a + b.changes, 0) === typed && s.by_brand.reduce((a, b) => a + b.changes, 0) === rows.length
        && s.by_division.reduce((a, b) => a + b.changes, 0) === rows.length && s.by_asked.reduce((a, b) => a + b.changes, 0) === rows.length
        && rows.every((r) => ['Requester review', 'Requester after completion', 'Manager'].includes(r.asked_by)), { typed, by_type: s.by_type.slice(0, 3) });
      const [ty] = await q(`SELECT cr.change_no, GROUP_CONCAT(ct.name ORDER BY ct.name SEPARATOR ', ') AS names FROM change_request_types crt JOIN change_types ct ON ct.id = crt.change_type_id
                             JOIN change_requests cr ON cr.id = crt.change_request_id GROUP BY cr.id, cr.change_no LIMIT 1`);
      const tr = ty && rows.find((r) => r.change_no === ty.change_no);
      ok('177: change types come from the change (change_request_types)', !tr || tr.change_types === ty.names, { ty, tr: tr && tr.change_types });
      const asked = rows[0] && rows[0].asked_by;
      const f = await call('GET', CR + 'data?page=1&limit=-1&col_exact=' + encodeURIComponent(JSON.stringify({ asked_by: [asked] })), { token: T.admin });
      ok('177: filter "Asked by" also filters the tables', f.status === 200 && f.body.data.every((r) => r.asked_by === asked) && f.body.summary.changes === f.body.data.length, f.status);
      const mg = await call('GET', CR + 'data?page=1&limit=-1', { token: T.other || T.mgr });
      ok('177: a manager sees only their team; an artist 403', mg.status === 200 && mg.body.data.length <= rows.length
        && (await call('GET', CR + 'data?page=1&limit=5', { token: T.art })).status === 403, mg.status);
      const ex = await fetch(`${base}${CR}export`, { headers: { Authorization: `Bearer ${T.admin}` } });
      const buf = Buffer.from(await ex.arrayBuffer());
      const [lg] = await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code = 'DATA.REPORT_EXPORTED' AND resource_type = 'change_reasons'");
      ok('177: Excel (breakdowns + Changes), logged DATA.REPORT_EXPORTED', ex.status === 200 && buf.slice(0, 2).toString() === 'PK' && lg.n >= 1, { s: ex.status, lg });
    }

    console.log('\n-- item 178: My Team > Next 2 weeks (due work per day, leaves, days off)');
    {
      const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
      const day3 = new Date(Date.parse(`${today}T00:00:00Z`) + 3 * 864e5).toISOString().slice(0, 10);
      const [ins] = await root.query("INSERT INTO leaves (tenant_id, user_id, from_date, to_date, day_type, reason, created_at) VALUES (1, ?, ?, ?, 'Full day', 'item 178 test', UTC_TIMESTAMP(3))", [U.art2, day3, day3]).catch((e) => [{ err: e.message }]);
      const x = await call('GET', '/team/forecast', { token: T.admin }); // admin: every division (T.mgr gave its division away in the handover test)
      const b = x.body || {}; const people = (b.groups || []).flatMap((g) => g.members);
      ok('178: 14 days from today, weekends marked', x.status === 200 && b.days.length === 14 && b.days[0].date === today
        && b.days.every((d) => (['Sat', 'Sun'].includes(d.weekday) ? Boolean(d.off) : true)), { s: x.status, days: b.days && b.days.slice(0, 3), err: b.error });
      const [dueDb] = await q(`SELECT COUNT(*) AS n FROM task_assignments ta JOIN tasks t ON t.id = ta.task_id AND t.deleted_at IS NULL
                                WHERE ta.assignee_user_id = ? AND ta.status IN ('PENDING','ACCEPTED') AND t.status NOT IN ('COMPLETED','CANCELLED')
                                  AND ${require('../../backend/src/utils/phase').roundDeadlineSql('t')} BETWEEN ? AND ?`, [U.art, today, b.to]);
      const a1 = people.find((m) => m.id === U.art);
      ok('178: each person: 14 day cells, total = sum of the days, items listed per day', Boolean(a1) && people.every((m) => m.cells.length === 14 && m.total === m.cells.reduce((s2, c) => s2 + c.due, 0)
        && m.cells.every((c) => c.items.length === c.due)) && (!dueDb || a1.total === Number(dueDb.n)), { a1: a1 && a1.total, dueDb });
      const a2 = people.find((m) => m.id === U.art2);
      ok('178: a leave shows on its day ("Full day"), counted as a day away', ins && !ins.err && a2 && a2.cells[3].leave === 'Full day' && a2.daysAway >= 1, { ins, cell: a2 && a2.cells[3] });
      if (ins && ins.insertId) await root.query('DELETE FROM leaves WHERE id = ?', [ins.insertId]);
      const om = await call('GET', '/team/forecast', { token: T.other });
      const omIds = ((om.body && om.body.groups) || []).flatMap((g) => g.members.map((m) => m.id));
      ok('178: a manager sees only their own divisions', om.status === 200 && !omIds.includes(U.art2) && omIds.length <= people.length, { s: om.status, omIds });
      const ar = await call('GET', '/team/forecast', { token: T.art });
      ok('178: an artist does not get it (403)', ar.status === 403, ar.status);
      const [lg] = await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code = 'DATA.REPORT_VIEWED' AND resource_type = 'team_forecast' AND record_count > 0").catch(() => [{ n: -1 }]);
      ok('178: opening it is logged (DATA.REPORT_VIEWED)', lg.n >= 1, lg);
    }

    console.log('\n-- item 179: monthly summary email (Super Admin = company, manager = their division)');
    {
      const jobs = require('../../backend/src/worker/jobs');
      const { lastMonth } = require('../../backend/src/worker/jobs/alerts');
      const lm = lastMonth('2027-01-01'); const lm2 = lastMonth('2026-03-01');
      ok('179: "last month" = the whole previous month (also over the year end, February)', lm.from === '2026-12-01' && lm.to === '2026-12-31' && lm.label === 'December 2026'
        && lm2.from === '2026-02-01' && lm2.to === '2026-02-28', { lm, lm2 });
      const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
      const y = Number(today.slice(0, 4)); const mo = Number(today.slice(5, 7));
      const first = `${mo === 12 ? y + 1 : y}-${String(mo === 12 ? 1 : mo + 1).padStart(2, '0')}-01`; // the 1st after this month = this month is "last month"
      const job = { tenant_id: 1, timezone: 'Asia/Kolkata' };
      const r1 = await jobs.monthly_summary({ job, now: new Date(`${first}T09:00:00+05:30`) });
      await jobs.monthly_summary({ job, now: new Date(`${first}T09:05:00+05:30`) });
      const ms = await q("SELECT recipient_user_id AS u, title, body FROM notifications WHERE event_code = 'DIGEST.MONTHLY'");
      const adm = ms.filter((n) => n.u === U.admin);
      ok('179: Super Admin: one mail with the whole company + each division (no repeat on a second run)', adm.length === 1 && /Whole company/.test(adm[0].body) && /By division:/.test(adm[0].body)
        && /Projects: \d+ asked/.test(adm[0].body) && /Work done: /.test(adm[0].body) && /On time: /.test(adm[0].body) && !r1.failed, { adm, s: r1.summary });
      const [mgrRow] = await q(`SELECT DISTINCT g.user_id AS u FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code = 'MANAGER'
                                 JOIN users us ON us.id = g.user_id AND us.status = 'active' WHERE g.scope_type = 'division' AND g.revoked_at IS NULL AND g.scope_id = ?`, [handling]);
      const mm = mgrRow ? ms.filter((n) => n.u === mgrRow.u) : [];
      ok('179: the manager of a division with work gets one mail about their division only', !mgrRow || (mm.length === 1 && !/Whole company/.test(mm[0].body) && /Work done: /.test(mm[0].body)), { mgrRow, mm });
      ok('179: no mail for artists and requesters', !ms.some((n) => [U.art, U.art2, U.art3, U.pmt, U.pmt2].includes(n.u)), ms.map((n) => n.u));
      const [ev] = await q("SELECT COUNT(*) n FROM scheduled_jobs WHERE code = 'monthly_summary' AND cron_expression = '0 9 1 * *' AND is_enabled = 1");
      ok('179: the job is in the list (1st of the month, 09:00)', ev.n === 1, ev);
    }

    console.log('\n-- item 180: My Team > Team calendar (month: due / overdue / done / leaves / days off)');
    {
      const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10); const month = today.slice(0, 7);
      const [ins] = await root.query("INSERT INTO leaves (tenant_id, user_id, from_date, to_date, day_type, reason, created_at) VALUES (1, ?, ?, ?, 'Half day', 'item 180 test', UTC_TIMESTAMP(3))", [U.art2, today, today]);
      const x = await call('GET', '/team/calendar', { token: T.admin });
      const b = x.body || {}; const days = b.days || [];
      const wd = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
      ok('180: this month, whole weeks Monday to Sunday, today marked, weekends off', x.status === 200 && b.month === month && days.length % 7 === 0 && wd(days[0].date) === 1
        && wd(days[days.length - 1].date) === 0 && days.filter((d) => d.today).length === 1 && days.find((d) => d.today).date === today
        && days.every((d) => ([0, 6].includes(wd(d.date)) ? Boolean(d.off) : true)), { s: x.status, err: b.error, first: days[0], n: days.length });
      const td = days.find((d) => d.today) || { leaves: [], due: [] };
      ok('180: a leave shows on its day with its type', td.leaves.some((l) => l.user_id === U.art2 && l.type === 'Half day'), td.leaves);
      ok('180: open work on a passed day = overdue, on today / later = due', days.every((d) => d.due.every((i) => (d.date < today ? i.kind === 'overdue' : i.kind === 'due'))), null);
      const ROUND = require('../../backend/src/utils/phase').roundDeadlineSql('t');
      const [dueDb] = await q(`SELECT COUNT(*) AS n FROM task_assignments ta JOIN tasks t ON t.id = ta.task_id AND t.deleted_at IS NULL
                                JOIN work_requests w ON w.id = t.work_request_id AND w.deleted_at IS NULL
                                WHERE ta.assignee_user_id = ? AND ta.assignment_role = 'artist' AND ta.status IN ('PENDING','ACCEPTED') AND t.status NOT IN ('COMPLETED','CANCELLED')
                                  AND ${ROUND} BETWEEN ? AND ?`, [U.art, b.from, b.to]);
      const artDue = days.reduce((a, d) => a + d.due.filter((i) => i.user_id === U.art).length, 0);
      ok('180: open work per person = the database (current round deadline in the shown weeks)', artDue === Number(dueDb.n), { artDue, db: dueDb.n });
      const [doneDb] = await q(`SELECT COUNT(*) AS n FROM task_revisions r JOIN tasks t ON t.id = r.task_id AND t.deleted_at IS NULL
                                 JOIN work_requests w ON w.id = t.work_request_id AND w.deleted_at IS NULL
                                 WHERE r.status <> 'cancelled' AND NOT (r.revision_no = 1 AND t.status = 'CANCELLED')
                                   AND COALESCE(r.end_date, IF(r.revision_no = 1, t.end_date, NULL)) BETWEEN ? AND ?
                                   AND (SELECT ta.assignee_user_id FROM task_assignments ta WHERE ta.revision_id = r.id AND ta.assignment_role = 'artist' AND ta.status <> 'DECLINED'
                                        ORDER BY ta.assigned_at DESC, ta.id DESC LIMIT 1) = ?`, [b.from, b.to, U.art]);
      const artDone = days.reduce((a, d) => a + d.done.filter((i) => i.user_id === U.art).length, 0);
      ok('180: done work per person = the database (rounds that ended that day)', artDone === Number(doneDb.n), { artDone, db: doneDb.n });
      const prev = await call('GET', '/team/calendar?month=2026-02&user=' + U.art2, { token: T.admin });
      ok('180: another month + one person', prev.status === 200 && prev.body.month === '2026-02' && prev.body.days.some((d) => d.date === '2026-02-28' && d.in_month)
        && prev.body.days.every((d) => d.due.concat(d.done).every((i) => i.user_id === U.art2) && d.leaves.every((l) => l.user_id === U.art2)), prev.status);
      const bad = await call('GET', '/team/calendar?month=2026-13', { token: T.admin });
      ok('180: a wrong month falls back to this month', bad.status === 200 && bad.body.month === month, bad.body && bad.body.month);
      const om = await call('GET', '/team/calendar', { token: T.other });
      ok('180: a manager sees only their own team; an artist 403', om.status === 200 && !om.body.people.some((p) => p.id === U.art2)
        && (await call('GET', '/team/calendar', { token: T.art })).status === 403, { s: om.status });
      const [lg] = await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code = 'DATA.REPORT_VIEWED' AND resource_type = 'team_calendar'");
      ok('180: opening it is logged (DATA.REPORT_VIEWED)', lg.n >= 1, lg);
      await root.query('DELETE FROM leaves WHERE id = ?', [ins.insertId]);
    }

    console.log('\n-- item 175: brand suggestions on the request form (own brands only)');
    {
      const own = await q(`SELECT TRIM(brand) AS b, COUNT(*) AS n FROM work_requests WHERE tenant_id = 1 AND (requester_user_id = ? OR created_by = ?)
                             AND deleted_at IS NULL AND status <> 'DRAFT' AND brand IS NOT NULL AND TRIM(brand) <> '' GROUP BY TRIM(brand)`, [U.pmt, U.pmt]);
      const [theirs] = await q(`SELECT id, brand FROM work_requests WHERE requester_user_id = ? AND created_by <> ? AND deleted_at IS NULL AND status <> 'DRAFT' LIMIT 1`, [U.pmt2, U.pmt]);
      if (theirs) await root.query("UPDATE work_requests SET brand = 'Other person brand 175' WHERE id = ?", [theirs.id]);
      const x = await call('GET', '/work-requests/my-brands', { token: T.pmt });
      if (theirs) await root.query('UPDATE work_requests SET brand = ? WHERE id = ?', [theirs.brand, theirs.id]);
      const top = x.body.top || []; const recent = x.body.recent || [];
      const all = [...top, ...recent].map((b) => b.brand.toLowerCase());
      const maxN = Math.max(0, ...own.map((r) => Number(r.n)));
      ok('175: my brands: at most 5 most used + 10 recent, no brand twice', x.status === 200 && top.length <= 5 && recent.length <= 10
        && new Set(all).size === all.length && top.length + recent.length === Math.min(own.length, 15), { body: x.body, own: own.length });
      ok('175: most used first, with the number of requests', top.every((b, i) => i === 0 || top[i - 1].count >= b.count) && (!top.length || top[0].count === maxN), top);
      ok('175: only brands of my own requests (not another person\'s)', all.every((b) => own.some((r) => r.b.toLowerCase() === b)) && !all.includes('other person brand 175'), all);
      const z = await call('GET', '/work-requests/my-brands');
      ok('175: needs sign-in (401)', z.status === 401, z.status);
    }

    console.log('\n-- item 172: task types under a project type; Users list: Excel, more fields');
    {
      const [pt1] = await q("SELECT id FROM project_types WHERE tenant_id = 1 AND status = 'active' ORDER BY id LIMIT 1");
      const tts = await q("SELECT id, name FROM task_types WHERE tenant_id = 1 AND status = 'active' ORDER BY name LIMIT 2");
      for (const t of tts) await root.query('INSERT IGNORE INTO project_type_task_types (tenant_id, project_type_id, task_type_id) VALUES (1, ?, ?)', [pt1.id, t.id]);
      let x = await call('GET', '/reference/project-types', { token: T.pmt });
      const it = (x.body.items || []).find((i) => i.id === pt1.id);
      ok('172: each project type lists its task types (request form shows them instead of the description)', x.status === 200 && it && Array.isArray(it.taskTypes)
        && tts.every((t) => it.taskTypes.includes(t.name)), it);

      x = await fetch(`${base}/admin/users/export?status=active`, { headers: { Authorization: `Bearer ${T.admin}` } });
      const buf = Buffer.from(await x.arrayBuffer());
      ok('172: Users list as Excel (xlsx file)', x.status === 200 && /spreadsheetml/.test(x.headers.get('content-type') || '') && buf.slice(0, 2).toString() === 'PK', x.status);
      const [ex] = await q("SELECT COUNT(*) n FROM data_access_logs WHERE event_code = 'DATA.LIST_EXPORTED' AND resource_type = 'user'");
      ok('172: ... logged DATA.LIST_EXPORTED', ex.n >= 1, ex);
      x = await fetch(`${base}/admin/users/export`, { headers: { Authorization: `Bearer ${T.pmt}` } });
      ok('172: a requester cannot download the users (403)', x.status === 403, x.status);

      const [ds] = await q("SELECT id FROM designations WHERE tenant_id = 1 AND status = 'active' LIMIT 1");
      const [jr] = await q("SELECT id FROM job_roles WHERE tenant_id = 1 AND status = 'active' LIMIT 1");
      const KU = await mk('edit172', 'ARTIST', 'division', handling);
      x = await call('PATCH', `/admin/users/${KU}`, { token: T.admin, body: { designationId: ds ? ds.id : null, jobRoleId: jr ? jr.id : null, phone: '9000000172' } });
      const [after] = await q('SELECT designation_id, job_role_id, phone FROM users WHERE id = ?', [KU]);
      ok('172: the admin edits designation, job role and phone of a user (logged USER.UPDATED)', x.status === 200 && after.phone === '9000000172'
        && (!ds || after.designation_id === ds.id) && (!jr || after.job_role_id === jr.id)
        && (await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'USER.UPDATED' AND entity_id = ?", [KU]))[0].n >= 1, [x.body, after]);
      x = await call('GET', '/admin/users?q=edit172', { token: T.admin });
      const row = (x.body.items || [])[0];
      ok('172: the list gives phone, department, designation, job role', row && row.phone === '9000000172' && 'designation' in row && 'job_role' in row && 'department' in row, row);
    }

    console.log('\n-- item 170: "Keep me signed in" (refresh token in an HttpOnly cookie, 90 days without use)');
    {
      const KU = await mk('keep170', 'ARTIST', 'division', handling);
      const hsh = (s) => crypto.createHash('sha256').update(s).digest('hex');
      const cookies = (res) => (res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')]).filter(Boolean);
      const rtOf = (res) => { const c = cookies(res).find((x) => x.startsWith('dmap_rt=')); return c ? decodeURIComponent(c.split(';')[0].slice(8)) : null; };
      const kLogin = (extra = {}) => call('POST', '/auth/login', { body: { email: 'keep170@alembic.co.in', password: PW, ...extra } });
      const refresh = (rt) => call('POST', '/auth/refresh', { headers: rt === undefined ? {} : { Cookie: `dmap_rt=${encodeURIComponent(rt)}` } });
      const sess = async (id) => (await q('SELECT * FROM user_sessions WHERE id = ?', [id]))[0];
      const sidOf = async (tok) => (await q('SELECT id FROM user_sessions WHERE session_key_hash = ?', [hsh(tok)]))[0].id;
      const ev = async (code) => (await q('SELECT COUNT(*) n FROM auth_events WHERE event_code = ? AND user_id = ?', [code, KU]))[0].n;

      let x = await kLogin();
      ok('170: sign in without the tick: no cookie, not remembered', x.status === 200 && !rtOf(x) && x.body.remembered === false, cookies(x));
      const plainSid = await sidOf(x.body.token);
      ok('170: ... and the session has no refresh token', (await sess(plainSid)).refresh_expires_at === null);
      await root.query('UPDATE user_sessions SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE WHERE id = ?', [plainSid]);
      const plainTok = x.body.token;
      x = await call('GET', '/auth/me', { token: plainTok });
      ok('170: without the tick an ended session still closes as before (401 SESSION_EXPIRED)', x.status === 401 && x.body.error.code === 'SESSION_EXPIRED' && (await sess(plainSid)).revoke_reason === 'expired', x.body);

      x = await kLogin({ remember: true });
      const c1 = cookies(x).find((c) => c.startsWith('dmap_rt=')) || '';
      const rt1 = rtOf(x);
      ok('170: sign in with the tick: HttpOnly + SameSite=Strict cookie, 90 days, no Path (stays with <app>/api/auth)',
        x.status === 200 && x.body.remembered === true && /^dmr_/.test(rt1 || '') && /HttpOnly/.test(c1) && /SameSite=Strict/.test(c1)
        && /Max-Age=7776000/.test(c1) && !/Path=/i.test(c1), c1);
      ok('170: the refresh token is never in the JSON answer', !JSON.stringify(x.body).includes('dmr_') && x.body.refreshToken === undefined, x.body);
      const tok1 = x.body.token;
      const sid = await sidOf(tok1);
      let s = await sess(sid);
      ok('170: only the sha256 of the refresh token is stored, ends in 90 days', s.refresh_token_hash === hsh(rt1) && s.refresh_family
        && Math.abs(new Date(s.refresh_expires_at) - new Date(s.created_at) - 90 * 86400000) < 5000, s);
      const [lg] = await q("SELECT metadata FROM auth_events WHERE event_code = 'AUTH.LOGIN_SUCCEEDED' AND session_id = ?", [sid]);
      const lgm = typeof lg.metadata === 'string' ? JSON.parse(lg.metadata) : lg.metadata;
      ok('170: AUTH.LOGIN_SUCCEEDED says remember + 90 days', lgm && lgm.remember === true && lgm.remember_days === 90, lgm);

      // the access token ends (12 h or idle): the session is NOT closed
      await root.query('UPDATE user_sessions SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE, last_seen_at = UTC_TIMESTAMP(3) - INTERVAL 5 HOUR WHERE id = ?', [sid]);
      x = await call('GET', '/auth/me', { token: tok1 });
      ok('170: ended access token of a kept session: 401 ACCESS_EXPIRED, session stays open', x.status === 401 && x.body.error.code === 'ACCESS_EXPIRED'
        && (await sess(sid)).revoked_at === null, x.body);
      x = await call('GET', '/auth/sessions', { token: (await kLogin()).body.token });
      const kept = (x.body.items || []).find((i) => i.id === Number(sid));
      ok('170: the kept device stays in "My devices" (counted, marked remembered)', x.status === 200 && kept && kept.remembered === true && kept.keptUntil, x.body);

      x = await refresh();
      const nEv = await q('SELECT COUNT(*) n FROM auth_events');
      x = await refresh();
      ok('170: no cookie -> 401 NO_REFRESH (nothing to log)', x.status === 401 && x.body.error.code === 'NO_REFRESH'
        && (await q('SELECT COUNT(*) n FROM auth_events'))[0].n === nEv[0].n, x.body);

      x = await refresh(rt1);
      const rt2 = rtOf(x); const tok2 = x.body.token;
      ok('170: POST /auth/refresh: new access token + new refresh cookie', x.status === 200 && /^dms_/.test(tok2 || '') && tok2 !== tok1 && rt2 && rt2 !== rt1
        && !JSON.stringify(x.body).includes('dmr_'), x.body);
      s = await sess(sid);
      ok('170: rotation stored (new hash, previous hash kept, 90 days from now again)', s.refresh_token_hash === hsh(rt2) && s.refresh_prev_hash === hsh(rt1)
        && s.refresh_rotated_at && s.session_key_hash === hsh(tok2) && new Date(s.expires_at) > new Date(), s);
      ok('170: AUTH.TOKEN_REFRESHED logged (refresh_token)', (await q("SELECT COUNT(*) n FROM auth_events WHERE event_code = 'AUTH.TOKEN_REFRESHED' AND session_id = ? AND auth_method = 'refresh_token'", [sid]))[0].n === 1);
      x = await call('GET', '/auth/me', { token: tok2 });
      ok('170: the new access token works', x.status === 200 && x.body.id === KU, x.body);
      x = await call('GET', '/auth/me', { token: tok1 });
      ok('170: the old access token does not', x.status === 401, x.body);

      x = await refresh(rt1);
      const rt3 = rtOf(x);
      ok('170: the previous refresh token again within 60 s (two tabs / lost answer): served, not theft', x.status === 200 && rt3 && (await sess(sid)).revoked_at === null, x.body);
      ok('170: ... logged as a repeat', (await q("SELECT COUNT(*) n FROM auth_events WHERE event_code = 'AUTH.TOKEN_REFRESHED' AND session_id = ? AND JSON_EXTRACT(metadata, '$.repeat_within_grace') = true", [sid]))[0].n === 1);
      x = await refresh(rt2);
      ok('170: a token that was never current-or-previous is refused', x.status === 401 && x.body.error.code === 'REFRESH_INVALID', x.body);
      ok('170: ... logged as AUTH.TOKEN_INVALID', (await q("SELECT COUNT(*) n FROM auth_events WHERE event_code = 'AUTH.TOKEN_INVALID' AND auth_method = 'refresh_token'"))[0].n >= 1);
      x = await refresh(rt3);
      const rt4 = rtOf(x);
      await root.query('UPDATE user_sessions SET refresh_rotated_at = UTC_TIMESTAMP(3) - INTERVAL 2 MINUTE WHERE id = ?', [sid]);
      x = await refresh(rt3);
      s = await sess(sid);
      ok('170: an old refresh token used later = stolen: 401, session closed (refresh_reuse), cookie cleared', x.status === 401 && s.revoke_reason === 'refresh_reuse'
        && cookies(x).some((c) => /^dmap_rt=;/.test(c) && /Max-Age=0/.test(c)), [x.body, s.revoke_reason, cookies(x)]);
      ok('170: AUTH.REFRESH_REUSE_DETECTED logged (token_reused)', (await q("SELECT COUNT(*) n FROM auth_events WHERE event_code = 'AUTH.REFRESH_REUSE_DETECTED' AND session_id = ? AND failure_reason = 'token_reused' AND outcome = 'denied'", [sid]))[0].n === 1);
      x = await refresh(rt4);
      ok('170: ... and the newest token of that session is dead too', x.status === 401, x.body);

      // 90 days without use
      x = await kLogin({ remember: true });
      let rt = rtOf(x); let sid2 = await sidOf(x.body.token);
      await root.query('UPDATE user_sessions SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 DAY, refresh_expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE WHERE id = ?', [sid2]);
      x = await refresh(rt);
      ok('170: 90 days without opening D-Map: refresh refused, session closed (expired) + AUTH.SESSION_EXPIRED',
        x.status === 401 && (await sess(sid2)).revoke_reason === 'expired'
        && (await q("SELECT COUNT(*) n FROM auth_events WHERE event_code = 'AUTH.SESSION_EXPIRED' AND session_id = ?", [sid2]))[0].n === 1, x.body);

      // an inactive user
      x = await kLogin({ remember: true });
      rt = rtOf(x); sid2 = await sidOf(x.body.token);
      await root.query("UPDATE users SET status = 'inactive' WHERE id = ?", [KU]);
      x = await refresh(rt);
      await root.query("UPDATE users SET status = 'active' WHERE id = ?", [KU]);
      ok('170: a deactivated user cannot renew (user_disabled, logged)', x.status === 401 && (await sess(sid2)).revoke_reason === 'user_disabled', x.body);

      // sign out with only the cookie (the access token had ended)
      x = await kLogin({ remember: true });
      rt = rtOf(x); sid2 = await sidOf(x.body.token); const endTok = x.body.token;
      await root.query('UPDATE user_sessions SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE WHERE id = ?', [sid2]);
      x = await call('POST', '/auth/logout', { token: endTok, headers: { Cookie: `dmap_rt=${encodeURIComponent(rt)}` } });
      ok('170: sign out works with an ended access token (cookie) and clears the cookie', x.status === 200 && (await sess(sid2)).revoke_reason === 'logout'
        && cookies(x).some((c) => /^dmap_rt=;/.test(c)), x.body);
      ok('170: ... AUTH.LOGOUT logged (by refresh cookie)', (await q("SELECT COUNT(*) n FROM auth_events WHERE event_code = 'AUTH.LOGOUT' AND session_id = ? AND JSON_EXTRACT(metadata, '$.by') = 'refresh_cookie'", [sid2]))[0].n === 1);
      x = await refresh(rt);
      ok('170: after sign out the cookie cannot renew', x.status === 401, x.body);
      x = await call('POST', '/auth/logout', {});
      ok('170: sign out with neither token nor cookie -> 401', x.status === 401, x.body);

      // a password change signs the other kept devices out
      x = await kLogin({ remember: true });
      const phoneRt = rtOf(x); const phoneSid = await sidOf(x.body.token);
      x = await kLogin();
      const pcTok = x.body.token;
      x = await call('POST', '/auth/change-password', { token: pcTok, body: { currentPassword: PW, newPassword: 'Keep170-New-Pass-9' } });
      const pwOk = x.status === 200;
      x = await refresh(phoneRt);
      ok('170: password change: the other kept device cannot renew', pwOk && x.status === 401 && (await sess(phoneSid)).revoke_reason === 'password_changed', x.body);
      ok('170: ev counts sane', (await ev('AUTH.TOKEN_REFRESHED')) >= 3);
    }

    console.log('\n-- item 164: old D-Map work never shared with the requester ("Closed in old D-Map")');
    {
      const P = (tok, p, b1) => call('POST', p, { token: tok, body: b1 }); const U1 = (tok, p, b1) => call('PUT', p, { token: tok, body: b1 }); const G = (tok, p) => call('GET', p, { token: tok });
      const lt = require('../../backend/src/utils/leadTime'); const hol = await require('../../backend/src/services/holiday.service').set(1);
      const [{ id: PA }] = await q("SELECT id FROM users WHERE email = 'pinartist@alembic.co.in'");
      let start = lt.todayIndia(); while (!lt.isWorkingDay(start, hol)) start = lt.addDays(start, 1);
      let far = lt.addDays(start, 30); while (!lt.isWorkingDay(far, hol)) far = lt.addDays(far, 1); // item 169: a working day
      let x = await P(T.pmt, '/work-requests', { ...wrBody, title: 'Old D-Map closed project' }); const ow = x.body;
      await P(T.pm, `/work-requests/${ow.id}/transitions/accept`, { rowVersion: 1 });
      const mk = async (title) => (await P(T.pm, `/work-requests/${ow.id}/tasks`, { title, taskTypeId: tt.id, complexity: 'low', assigneeUserId: PA, deadline: far })).body;
      const work = async (id) => { let v = (await G(T.pa, `/tasks/${id}`)).body.row_version; for (const [c, b1] of [['artist_accept', { startDate: start }], ['start', {}], ['submit', { link: 'https://example.com/x', comment: 'ok', quantity: 1 }]]) { const res = await P(T.pa, `/tasks/${id}/transitions/${c}`, { rowVersion: v, ...b1 }); v = res.body.rowVersion; } return v; };
      // like the migration: old manager approval (source migration) + P07c "Closed in old D-Map"
      const fakeOld = async (id, legacyField) => {
        await root.query(`INSERT INTO status_history (tenant_id, entity_type, entity_id, work_request_id, task_id, from_status, to_status, transition_code, actor_type, reason, metadata, source, occurred_at)
                          VALUES (1, 'task', ?, ?, ?, 'MANAGER_REVIEW', 'PMT_REVIEW', 'manager_approve', 'migration', 'Migrated', ?, 'migration', UTC_TIMESTAMP(3))`,
        [id, ow.id, id, JSON.stringify(legacyField ? { legacy_field: legacyField } : { legacy_table: 'tasks' })]);
      };
      const a = await mk('Old closed banner'); const b2 = await mk('Old shared banner');
      let v = await work(a.id);
      await P(T.pm, `/tasks/${a.id}/transitions/manager_complete`, { rowVersion: v });
      await fakeOld(a.id, null);
      await root.query('UPDATE tasks SET legacy_closed = 1 WHERE id = ?', [a.id]);
      let md = await G(T.pm, `/tasks/${a.id}`);
      ok('164: a migrated manager approval that was never shared does not count as "sent" (switch "send", not locked)', md.body.internal_switch === 'send' && Number(md.body.legacy_closed) === 1, { sw: md.body.internal_switch, lc: md.body.legacy_closed });
      const pl = await G(T.pm, `/work-requests/${ow.id}`);
      const rows = pl.body.tasks || [];
      ok('164: project task list carries legacy_closed (for the "Closed in old D-Map" tag)', Array.isArray(rows) && rows.some((r) => Number(r.id) === Number(a.id) && Number(r.legacy_closed) === 1), pl.status);
      const se = await G(T.pm, `/search?q=${encodeURIComponent('Old closed banner')}`);
      ok('164: search result carries legacy_closed', se.status === 200 && JSON.stringify(se.body).includes('"legacy_closed":1'), se.status);
      await root.query('UPDATE work_requests SET legacy_closed = 1 WHERE id = ?', [ow.id]); // like P07e
      const lst = await G(T.pm, '/work-requests?sort=newest&limit=100');
      ok('164: project list carries legacy_closed (project "Closed in old D-Map" tag)', lst.status === 200 && (lst.body.items || []).some((r) => Number(r.id) === Number(ow.id) && Number(r.legacy_closed) === 1), lst.status);
      x = await U1(T.pm, `/tasks/${a.id}/details`, { internal: false, reason: 'Requester asked for it after all', rowVersion: md.body.row_version });
      const [rw] = await q('SELECT legacy_closed FROM work_requests WHERE id = ?', [ow.id]);
      const [ra] = await q('SELECT is_internal, legacy_closed, status FROM tasks WHERE id = ?', [a.id]);
      const [sh] = await q("SELECT metadata FROM status_history WHERE entity_type = 'task' AND entity_id = ? AND transition_code = 'send_to_requester' ORDER BY id DESC LIMIT 1", [a.id]);
      const meta = sh ? (typeof sh.metadata === 'string' ? JSON.parse(sh.metadata) : sh.metadata) : {};
      ok('164: send to requester clears "Closed in old D-Map" and logs was_closed_in_old_dmap', x.status === 200 && ra.status === 'PMT_REVIEW' && ra.is_internal === 0 && ra.legacy_closed === 0 && meta.was_closed_in_old_dmap === true, { s: x.status, ra, meta });
      ok('164: sending work to the requester also clears the project mark (logged project_was_closed_in_old_dmap)', rw.legacy_closed === 0 && meta.project_was_closed_in_old_dmap === true, { rw, meta });
      // the migrated share row (old shared_with_client_at) still counts as sent
      v = await work(b2.id);
      await P(T.pm, `/tasks/${b2.id}/transitions/manager_complete`, { rowVersion: v });
      await root.query('UPDATE tasks SET is_internal = 0 WHERE id = ?', [b2.id]);
      await fakeOld(b2.id, 'shared_with_client_at');
      md = await G(T.pm, `/tasks/${b2.id}`);
      x = await U1(T.pm, `/tasks/${b2.id}/details`, { internal: true, reason: 'x', rowVersion: md.body.row_version });
      ok('164: a task shared in the old D-Map stays "sent" (tick locked, 422 NOT_INTERNAL)', md.body.internal_switch === 'sent' && x.status === 422 && x.body.error.code === 'NOT_INTERNAL', { sw: md.body.internal_switch, s: x.status });
    }

    console.log('\n-- item 163: app (PWA) + push alerts on phone / computer');
    {
      const G = (tok, p) => call('GET', p, { token: tok }); const P = (tok, p, b1) => call('POST', p, { token: tok, body: b1 });
      const envp = require('../../backend/src/config/env');
      const pushSvc = require('../../backend/src/services/push.service');
      const ctxp = require('../../backend/src/utils/context'); const dbp = require('../../backend/src/utils/db');
      const notifyP = require('../../backend/src/services/notify.service'); const outboxP = require('../../backend/src/worker/outbox');
      const savedPush = { ...envp.push }; const savedSend = pushSvc.transport.send;
      const sentP = []; let pushFail = 0;
      pushSvc.transport.send = async (s, data, o) => {
        if (pushFail) { const e = new Error(`push service said ${pushFail}`); e.statusCode = pushFail; throw e; }
        sentP.push({ s, data: JSON.parse(data), o }); return { statusCode: 201 };
      };
      const drainP = async () => { let k; do { k = await outboxP.drain(50); } while (k); };
      let pseq = 0;
      const bell = async (uid) => {
        const id = 990000 + (++pseq);
        await ctxp.run({ correlationId: ctxp.newId(), tenantId: 1 }, () => dbp.tx((t) => notifyP.toUsers(t, { tenantId: 1, actorId: null, userIds: [uid],
          eventCode: 'COMMENT.CREATED', entityType: 'test', entityId: id, version: 1, title: `Push test ${id}`, body: 'A new <b>comment</b> on your task', linkPath: `/tasks/${id}` })));
        const [n] = await q('SELECT * FROM notifications WHERE dedupe_key = ?', [`COMMENT.CREATED:test:${id}:v1:u${uid}`]);
        const [o] = await q("SELECT * FROM outbox_jobs WHERE job_type = 'push.deliver' AND aggregate_id = ?", [n.id]);
        return { n, o };
      };
      const EP = 'https://fcm.googleapis.com/fcm/send/test-endpoint-abc123';
      const sub = (ep) => ({ endpoint: ep, keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' } });
      try {
        Object.assign(envp.push, { enabled: false, publicKey: '', privateKey: '', subject: '' });
        let x = await G(T.pmt, '/me/push');
        ok('163: push OFF in .env -> not available, no key given out', x.status === 200 && x.body.available === false && x.body.publicKey === null && x.body.devices.length === 0, x.body);
        x = await P(T.pmt, '/me/push/subscribe', { subscription: sub(EP) });
        ok('163: turning alerts on while push is OFF -> 422 PUSH_NOT_AVAILABLE', x.status === 422 && x.body.error.code === 'PUSH_NOT_AVAILABLE', x.body);
        let b0 = await bell(U.pmt);
        ok('163: push OFF -> no push job for a bell row', b0.n && !b0.o, b0.o);

        Object.assign(envp.push, { enabled: true, publicKey: 'BTestPublicKey_only-for-tests', privateKey: 'test-private-key', subject: 'mailto:it@example.test' });
        x = await G(T.pmt, '/me/push');
        ok('163: push ON -> available with the public key', x.body.available === true && x.body.publicKey === 'BTestPublicKey_only-for-tests', x.body);
        x = await P(T.pmt, '/me/push/subscribe', { subscription: sub('https://evil.example.com/collect') });
        const x1 = await P(T.pmt, '/me/push/subscribe', { subscription: sub('http://fcm.googleapis.com/fcm/send/x') });
        const x1b = await P(T.pmt, '/me/push/subscribe', { subscription: { endpoint: EP, keys: { p256dh: 'bad key!', auth: '' } } });
        ok('163: only https push services of the browsers are taken; bad keys -> 400', x.status === 400 && x1.status === 400 && x1b.status === 400, [x.body, x1.body]);
        x = await P(T.pmt, '/me/push/subscribe', { subscription: sub(EP), label: 'Chrome on Windows<script>' });
        const [ps] = await q('SELECT * FROM push_subscriptions WHERE user_id = ?', [U.pmt]);
        const [pa] = await q("SELECT after_data FROM audit_logs WHERE event_code = 'PUSH.SUBSCRIBED' AND actor_user_id = ? ORDER BY id DESC LIMIT 1", [U.pmt]);
        ok('163: device saved (label cleaned, host kept), PUSH.SUBSCRIBED logged without the push address',
          x.status === 200 && x.body.changed === true && ps && ps.device_label === 'Chrome on Windowsscript' && ps.push_host === 'fcm.googleapis.com' && !ps.revoked_at
          && pa && !JSON.stringify(pa.after_data).includes('test-endpoint'), { b: x.body, ps, pa });
        x = await P(T.pmt, '/me/push/subscribe', { subscription: sub(EP), label: 'Chrome on Windows' });
        ok('163: the same device again -> no second row', x.body.changed === false && (await q('SELECT COUNT(*) n FROM push_subscriptions WHERE user_id = ?', [U.pmt]))[0].n === 1, x.body);

        b0 = await bell(U.pmt);
        const bNo = await bell(U.art3);
        ok('163: bell row -> push job for the person with a device, none for a person without', b0.o && b0.o.status === 'PENDING' && !bNo.o, { o: b0.o, no: bNo.o });
        // a worker without push keys (local copy on the same database) must leave the job to the server
        envp.push.enabled = false; await drainP(); envp.push.enabled = true;
        const [lj] = await q('SELECT status, attempts FROM outbox_jobs WHERE id = ?', [b0.o.id]);
        ok('163: a worker with push OFF does not take push jobs (left for the server)', lj.status === 'PENDING' && Number(lj.attempts) === 0 && sentP.length === 0, lj);
        await drainP();
        const sp = sentP[sentP.length - 1];
        const [pd] = await q("SELECT * FROM notification_deliveries WHERE notification_id = ? AND channel = 'push'", [b0.n.id]);
        const [pl] = await q("SELECT metadata FROM audit_logs WHERE event_code = 'PUSH.SENT' AND entity_id = ? ORDER BY id DESC LIMIT 1", [b0.n.id]);
        ok('163: the alert went out with title, plain text, link + key; delivery logged (device, no address); PUSH.SENT logged',
          sentP.length === 1 && sp.s.endpoint === EP && sp.data.title === b0.n.title && sp.data.body === 'A new comment on your task' && sp.data.path === b0.n.link_path
          && sp.o.vapidDetails.subject === 'mailto:it@example.test' && pd && pd.status === 'SENT' && pd.provider === 'webpush'
          && pd.recipient_masked.includes('Chrome on Windows') && !pd.recipient_masked.includes('test-endpoint') && pl, { sp, pd, pl });
        const [ej] = await q("SELECT status FROM outbox_jobs WHERE id = ?", [b0.o.id]);
        ok('163: push job DONE', ej.status === 'DONE', ej);

        const bRead = await bell(U.pmt);
        await q('UPDATE notifications SET read_at = UTC_TIMESTAMP(3) WHERE id = ?', [bRead.n.id]);
        const before = sentP.length; await drainP();
        ok('163: already read in the bell -> no alert', sentP.length === before, sentP.length);

        x = await P(T.pmt, '/me/push/test', {});
        const [tl] = await q("SELECT after_data FROM audit_logs WHERE event_code = 'PUSH.TEST_SENT' AND actor_user_id = ? ORDER BY id DESC LIMIT 1", [U.pmt]);
        ok('163: "Send a test alert" reaches my device (logged)', x.status === 200 && x.body.sent === 1 && sentP[sentP.length - 1].data.title === 'D-Map test alert' && tl, x.body);
        x = await P(T.pmt2, '/me/push/test', {});
        ok('163: test alert with no device -> 422 NO_DEVICE', x.status === 422 && x.body.error.code === 'NO_DEVICE', x.body);

        pushFail = 500;
        const bErr = await bell(U.pmt); await outboxP.drain(50);
        const [fj] = await q('SELECT status, attempts FROM outbox_jobs WHERE id = ?', [bErr.o.id]);
        const [fd] = await q("SELECT status, smtp_code FROM notification_deliveries WHERE notification_id = ? AND channel = 'push'", [bErr.n.id]);
        ok('163: push service error -> FAILED delivery row, job tried again later', fj.status === 'FAILED' && fd && fd.status === 'FAILED' && fd.smtp_code === '500', { fj, fd });
        await q("UPDATE outbox_jobs SET status = 'DONE' WHERE id = ?", [bErr.o.id]);

        pushFail = 410;
        const bGone = await bell(U.pmt); await drainP();
        const [gs] = await q('SELECT revoked_at, revoke_reason FROM push_subscriptions WHERE user_id = ?', [U.pmt]);
        const [gj] = await q('SELECT status FROM outbox_jobs WHERE id = ?', [bGone.o.id]);
        const [ge] = await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'PUSH.EXPIRED'");
        ok('163: push service says the device is gone (410) -> device removed, PUSH.EXPIRED, no retry', gs.revoked_at && gs.revoke_reason === 'expired' && gj.status === 'DONE' && Number(ge.n) === 1, { gs, gj, ge });
        pushFail = 0;
        ok('163: a removed device gets no push job', !(await bell(U.pmt)).o);

        x = await P(T.pmt, '/me/push/subscribe', { subscription: sub(EP), label: 'Chrome on Windows' });
        ok('163: turning alerts on again brings the device back', x.body.changed === true && !(await q('SELECT revoked_at FROM push_subscriptions WHERE user_id = ?', [U.pmt]))[0].revoked_at, x.body);

        // the alert shows the work first: task name, what happened, IDs + project, due date, priority, who did it
        const [tw] = await q(`SELECT t.id, t.task_no, t.title, w.id AS wr_id, w.request_no, w.title AS project, w.tenant_id, w.requester_user_id
                                FROM tasks t JOIN work_requests w ON w.id = t.work_request_id WHERE w.requester_user_id = ? ORDER BY t.id DESC LIMIT 1`, [U.pmt]);
        await q("UPDATE work_requests SET priority = 'high' WHERE id = ?", [tw.wr_id]);
        await q(`INSERT INTO push_subscriptions (tenant_id, user_id, endpoint, endpoint_hash, p256dh, auth_key, device_label, push_host)
                 VALUES (1, ?, 'https://fcm.googleapis.com/fcm/send/mgr-device', SHA2('https://fcm.googleapis.com/fcm/send/mgr-device', 256), 'BNcR', 'tBHI', 'Safari on iPhone (app)', 'web.push.apple.com')`, [U.mgr]);
        const cid = ctxp.newId(); const n0 = sentP.length;
        await ctxp.run({ correlationId: cid, tenantId: 1 }, async () => {
          await require('../../backend/src/services/audit.service').logEvent('COMMENT.CREATED', { actorType: 'user', actorUserId: U.art2, actorName: 'Artist Two', roleCode: 'ARTIST', entityType: 'task', entityId: tw.id });
          await dbp.tx((t) => notifyP.toUsers(t, { tenantId: 1, actorId: U.art2, userIds: [U.pmt, U.mgr], eventCode: 'COMMENT.CREATED', entityType: 'task', entityId: tw.id,
            version: 777, workRequest: { id: tw.wr_id, tenant_id: 1, requester_user_id: U.pmt }, task: { id: tw.id }, title: `New comment: ${tw.task_no} ${tw.title}`, linkPath: `/tasks/${tw.id}` }));
        });
        await drainP();
        const got = sentP.slice(n0).map((z) => ({ to: z.s.endpoint, ...z.data }));
        const toPmt = got.find((z) => z.to === EP); const toMgr = got.find((z) => z.to.endsWith('mgr-device'));
        ok('163: alert title = the task name; then project - task ID · project ID, what happened, High priority',
          toPmt && toPmt.title === tw.title && toPmt.body.split('\n')[0] === `${tw.project} - ${tw.task_no} · ${tw.request_no}` && toPmt.body.split('\n')[1] === 'New comment' && toPmt.body.includes('High priority'), got);
        ok('163: who did it: the manager sees the name, the requester never sees an artist name (D-016)',
          toMgr && toMgr.body.includes('by Artist Two') && toPmt.body.includes('by the creative team') && !toPmt.body.includes('Artist Two'), got);
        await q("UPDATE push_subscriptions SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = 'removed' WHERE user_id = ?", [U.mgr]);
        const bl = await G(T.pmt, '/notifications');
        const bc = bl.body.items.find((z) => z.card && z.card.heading === tw.title && z.card.what === 'New comment');
        ok('163: the bell has the same layout (task name / project - IDs / what / due · priority · by), no hidden fields',
          bl.status === 200 && bc && bc.card.sub === `${tw.project} - ${tw.task_no} · ${tw.request_no}` && bc.card.meta.includes('High priority') && bc.card.meta.includes('by the creative team')
          && !('correlation_id' in bc) && !('recipient_user_id' in bc), bc);
        x = await P(T.pmt2, '/me/push/subscribe', { subscription: sub(EP), label: 'Chrome on Windows' });
        const [mv] = await q('SELECT user_id FROM push_subscriptions WHERE endpoint_hash = SHA2(?, 256)', [EP]);
        const [ml] = await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'PUSH.UNSUBSCRIBED' AND JSON_UNQUOTE(JSON_EXTRACT(after_data, '$.reason')) = 'moved_to_other_user'");
        ok('163: another person signs in on the same browser -> the device moves to them (logged)', Number(mv.user_id) === U.pmt2 && Number(ml.n) === 1
          && (await G(T.pmt, '/me/push')).body.devices.length === 0, { mv, ml });
        x = await P(T.pmt2, '/me/push/unsubscribe', { endpoint: EP, reason: 'signed_out' });
        const [so] = await q('SELECT revoke_reason FROM push_subscriptions WHERE endpoint_hash = SHA2(?, 256)', [EP]);
        ok('163: sign out -> no more alerts on that device (logged signed_out)', x.body.removed === true && so.revoke_reason === 'signed_out' && (await G(T.pmt2, '/me/push')).body.devices.length === 0, so);

        await P(T.pmt, '/me/push/subscribe', { subscription: sub(EP) });
        const dev = (await G(T.pmt, '/me/push')).body.devices[0];
        const xo = await call('DELETE', `/me/push/devices/${dev.id}`, { token: T.pmt2 });
        x = await call('DELETE', `/me/push/devices/${dev.id}`, { token: T.pmt });
        ok('163: Remove a device: only my own (404 for others), logged', xo.status === 404 && x.status === 200 && (await G(T.pmt, '/me/push')).body.devices.length === 0, [xo.body, x.body]);

        await root.query("UPDATE tenant_settings SET setting_value = 'false' WHERE tenant_id = 1 AND setting_key = 'push.enabled'");
        require('../../backend/src/services/settings.service').clear();
        ok('163: tenant setting push.enabled = false -> not available', (await G(T.pmt, '/me/push')).body.available === false);
        await root.query("UPDATE tenant_settings SET setting_value = 'true' WHERE tenant_id = 1 AND setting_key = 'push.enabled'");
        require('../../backend/src/services/settings.service').clear();
      } finally {
        Object.assign(envp.push, savedPush); pushSvc.transport.send = savedSend;
      }
    }

    console.log('\n-- logout');
    r = await call('POST', '/auth/logout', { token: T.pmt });
    r = await call('GET', '/auth/me', { token: T.pmt });
    ok('token dead after logout', r.status === 401, r.body);
  } catch (e) {
    fail++; console.log('FATAL', e.stack);
  } finally {
    try {
      const [errs] = await root.query('SELECT error_class, message, http_route FROM error_logs ORDER BY id');
      for (const x of errs) console.log('  error_logs:', x.http_route, x.error_class, x.message);
    } catch (_) { /* db gone */ }
    if (server) server.close();
    fs.rmSync(UPLOAD_DIR, { recursive: true, force: true });
    if (sequelize) await sequelize.close().catch(() => {});
    await root.end(); await db.stop();
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
