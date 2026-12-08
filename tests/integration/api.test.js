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
      DB_USER: db.username, DB_PASSWORD: '', DB_NAME: DBNAME, BCRYPT_ROUNDS: '4', LOGIN_RATE_LIMIT_PER_MIN: '1000', UPLOAD_DIR,
      MAIL_DELIVERY_ENABLED: 'true', MAIL_FROM: 'D-Map <dmap@alembic.co.in>', MAIL_ALLOWED_RECIPIENTS: '', FRONTEND_URL: 'https://dmap.test/digilabs/dmap' });
    sequelize = require('../../backend/src/config/database');
    await require('../../backend/src/services/audit.service').loadCatalog();
    const app = require('../../backend/src/app').createApp();
    server = await new Promise((res) => { const s = app.listen(0, () => res(s)); });
    const base = `http://127.0.0.1:${server.address().port}/api`;

    const call = async (method, p, { token, body, headers = {} } = {}) => {
      const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined });
      let json = null; try { json = await r.json(); } catch (_) { /* empty */ }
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
    const wrBody = { title: 'Diwali campaign banner', description: 'Need 3 sizes', requestTypeId: rtd.request_type_id,
      requesterDivisionId: reqDiv.id, priority: 'high', dueDate: '2026-12-31' };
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
    r = await call('POST', `/work-requests/${wr.id}/transitions/accept`, { token: T.other, body: { rowVersion: 1 } });
    ok('manager of another division cannot accept (403)', r.status === 403, r.body);
    r = await call('POST', `/work-requests/${wr.id}/transitions/accept`, { token: T.mgr, body: { rowVersion: 7 } });
    ok('stale rowVersion -> 409 STALE_VERSION', r.status === 409 && r.body.error.code === 'STALE_VERSION', r.body);
    r = await call('POST', `/work-requests/${wr.id}/transitions/start`, { token: T.mgr, body: { rowVersion: 1 } });
    ok('system-only transition refused for users', r.status === 422 || r.status === 403, r.body);
    r = await call('POST', `/work-requests/${wr.id}/transitions/accept`, { token: T.mgr, body: { rowVersion: 1 } });
    ok('manager accepts -> MANAGER_ACCEPTED', r.status === 200 && r.body.to === 'MANAGER_ACCEPTED' && r.body.rowVersion === 2, r.body);

    console.log('\n-- tasks');
    r = await call('POST', `/work-requests/${wr.id}/tasks`, { token: T.mgr, body: { title: 'Banner 1080x1080', taskTypeId: tt.id, assigneeUserId: U.art, deadline: '2026-12-20' } });
    ok('task created + assigned -> ASSIGNED', r.status === 201 && r.body.status === 'ASSIGNED', r.body);
    const task = r.body;
    let [w] = await q('SELECT status FROM work_requests WHERE id = ?', [wr.id]);
    ok('request moved to IN_PROGRESS by system', w.status === 'IN_PROGRESS', w);

    r = await call('POST', `/work-requests/${wr.id}/tasks`, { token: T.mgr, body: { title: 'Spare task', taskTypeId: tt.id } });
    const t2 = r.body;
    ok('unassigned task -> UNASSIGNED', r.status === 201 && t2.status === 'UNASSIGNED', r.body);
    r = await call('POST', `/tasks/${t2.id}/transitions/hold`, { token: T.mgr, body: { rowVersion: 1 } });
    ok('hold without reason -> 400', r.status === 400, r.body);
    r = await call('POST', `/tasks/${t2.id}/transitions/hold`, { token: T.mgr, body: { rowVersion: 1, reason: 'Waiting for copy' } });
    ok('hold -> ON_HOLD', r.body && r.body.to === 'ON_HOLD', r.body);
    r = await call('POST', `/tasks/${t2.id}/transitions/resume`, { token: T.mgr, body: { rowVersion: 2 } });
    ok('resume -> back to UNASSIGNED (status_before_hold)', r.body && r.body.to === 'UNASSIGNED', r.body);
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
    r = await act('art', 'submit', { comment: 'Bigger logo' }); ok('rework submit -> R1.S2', r.body.versionLabel === 'R1.S2', r.body);
    r = await act('mgr', 'manager_approve'); ok('manager approves -> PMT_REVIEW', r.body.to === 'PMT_REVIEW', r.body);
    r = await act('pmt', 'pmt_request_changes'); ok('PMT changes without reason -> 400', r.status === 400, r.body);
    r = await act('pmt', 'pmt_request_changes', { reason: 'Change tagline', deadline: '2026-12-28' });
    ok('PMT requests changes -> CHANGES_REQUESTED, revision 2 + CR number', r.body.to === 'CHANGES_REQUESTED' && r.body.revisionNo === 2 && /^CR-/.test(r.body.changeNo), r.body);
    r = await act('mgr', 'accept_change'); ok('manager accepts change -> CHANGE_ACCEPTED', r.body.to === 'CHANGE_ACCEPTED', r.body);
    r = await act('mgr', 'assign_change', { assigneeUserId: U.art2 }); ok('change assigned to another artist -> ASSIGNED', r.body.to === 'ASSIGNED', r.body);
    T.art = T.art2;
    r = await act('art', 'artist_accept'); ok('new artist accepts', r.body.to === 'ARTIST_ACCEPTED', r.body);
    r = await act('art', 'start'); r = await act('art', 'submit', { comment: 'New tagline' });
    ok('R2 first submission -> R2.S1 (same task id)', r.body.versionLabel === 'R2.S1', r.body);
    r = await act('mgr', 'manager_approve'); r = await act('pmt', 'pmt_approve');
    ok('PMT final approval -> COMPLETED', r.body.to === 'COMPLETED', r.body);
    [w] = await q('SELECT status, row_version FROM work_requests WHERE id = ?', [wr.id]);
    ok('request COMPLETED automatically (1 done + 1 cancelled)', w.status === 'COMPLETED', w);
    const [cr] = await q('SELECT status FROM change_requests WHERE task_id = ?', [task.id]);
    ok('change request RESOLVED', cr.status === 'RESOLVED', cr);

    console.log('\n-- read APIs + history');
    r = await call('GET', `/tasks/${task.id}`, { token: T.pmt });
    ok('task detail: 2 revisions, 3 submissions, 5 decisions', r.status === 200 && r.body.revisions.length === 2 && r.body.submissions.length === 3 && r.body.decisions.length === 5,
      r.body && { rev: r.body.revisions && r.body.revisions.length, sub: r.body.submissions && r.body.submissions.length, dec: r.body.decisions && r.body.decisions.length });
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
    ok('workflow definitions for UI', r.status === 200 && r.body.states.length === 26, r.body && r.body.states && r.body.states.length);
    r = await call('GET', '/nope', { token: T.pmt });
    ok('unknown API route -> 404 JSON', r.status === 404 && r.body.error.code === 'NOT_FOUND', r.body);

    console.log('\n-- comments');
    r = await call('POST', `/work-requests/${wr.id}/comments`, { token: T.pmt, body: { body: 'Please use the new logo' } });
    ok('PMT comments on the request', r.status === 201 && r.body.visibility === 'all_parties', r.body);
    const c1 = r.body;
    const [cn] = await q("SELECT COUNT(*) n FROM notifications WHERE event_code = 'COMMENT.CREATED' AND recipient_user_id = ?", [U.mgr]);
    ok('manager notified about the comment', cn.n === 1, cn);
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
    ok('manager sees internal comments too', r.status === 200 && r.body.items.length === 2 && r.body.canModerate === true, r.body);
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
    await root.query("UPDATE tenant_settings SET setting_value = '500' WHERE tenant_id = 1 AND setting_key = 'upload.max_file_mb'");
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
    ok('files of a submission cannot be deleted by the artist (403)', r.status === 403, r.body);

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
    r = await call('POST', `/work-requests/${hwr.id}/tasks`, { token: T.mgr, body: { title: 'Handover task', taskTypeId: tt.id, assigneeUserId: U.art } });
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
    ok('subject from the template; html has escaped text + "Open in D-Map" link', tmail && tmail.html.includes('Open in D-Map') && tmail.html.includes('href="https://dmap.test/digilabs/dmap/tasks/') && !/<script/i.test(tmail.html),
      tmail && { s: tmail.subject });
    const [jr] = await q("SELECT COUNT(*) n FROM job_runs WHERE queue_name = 'outbox' AND status = 'SUCCEEDED'");
    const [aus] = await q("SELECT COUNT(*) n FROM audit_logs WHERE event_code = 'NOTIFICATION.SENT'");
    ok('job_runs row per attempt + NOTIFICATION.SENT audit per mail', jr.n === handled && aus.n === sent.length, { jr, aus });
    ok('draining again does nothing', (await drainAll()) === 0);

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
    r = await call('POST', `/work-requests/${awr.id}/tasks`, { token: tM2, body: { title: 'Starts by itself', taskTypeId: tt.id, assigneeUserId: U.art3, startDate: '2026-01-05' } });
    const atk = r.body;
    r = await call('POST', `/tasks/${atk.id}/transitions/artist_accept`, { token: T.art3, body: { rowVersion: 1 } });
    ok('setup: task ARTIST_ACCEPTED with start date in the past', r.status === 200 && r.body.to === 'ARTIST_ACCEPTED', r.body);
    await root.query("UPDATE scheduled_jobs SET next_run_at = UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE WHERE code = 'task_auto_start'");
    ran = await scheduler.tick(new Date());
    const [atr] = await q('SELECT status FROM tasks WHERE id = ?', [atk.id]);
    const [ash] = await q("SELECT actor_user_id, actor_type, transition_code FROM status_history WHERE entity_type = 'task' AND entity_id = ? ORDER BY id DESC LIMIT 1", [atk.id]);
    ok('due tick runs task_auto_start: task -> IN_PROGRESS by the system', ran.some((j) => j.code === 'task_auto_start' && j.processed >= 1) && atr.status === 'IN_PROGRESS'
      && ash.transition_code === 'auto_start' && ash.actor_user_id === null, { ran, atr, ash });
    const [sr] = await q(`SELECT r.status, r.items_processed, r.run_key, r.duration_ms FROM scheduled_job_runs r JOIN scheduled_jobs j ON j.id = r.scheduled_job_id
                           WHERE j.code = 'task_auto_start' ORDER BY r.id DESC LIMIT 1`);
    ok('scheduled_job_runs: SUCCEEDED, items, run key = code + slot', sr.status === 'SUCCEEDED' && sr.items_processed >= 1 && /^task_auto_start:0:/.test(sr.run_key), sr);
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
    r = await call('POST', '/leaves', { token: TL.a, body: { fromDate: '2026-12-14', toDate: '2026-12-21', dayType: 'Full day', leaveType: 'Planned', leaveReason: 'Personal', remark: 'Family trip' } });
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

    r = await call('POST', '/leaves', { token: TL.b, body: { fromDate: '2026-12-16', toDate: '2026-12-18', dayType: 'Half day', leaveReason: 'Medical' } });
    ok('Half day: one day only (to = from), 0.5 days', r.status === 201 && r.body.to_date === '2026-12-16' && r.body.days_count === 0.5, r.body);
    r = await call('POST', '/leaves', { token: TL.b, body: { fromDate: '2026-12-17', toDate: '2026-12-19', dayType: 'WFH', leaveReason: 'WFH' } });
    ok('WFH longer than 2 days -> 400', r.status === 400, r.body);
    r = await call('POST', '/leaves', { token: TL.b, body: { fromDate: '2026-12-19', dayType: 'Optional Leave', leaveReason: 'Optional' } });
    ok('Optional Leave on a Saturday -> 0 days', r.status === 201 && r.body.days_count === 0, r.body);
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
    r = await call('POST', '/leaves', { token: TL.m, body: { fromDate: '2026-12-24' } });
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
      && lcsv.includes('id,user_name,user_email,from_date') && lcsv.includes("'=cmd()") && Number(lx.headers.get('x-export-rows')) === 4, lcsv.slice(0, 300));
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

    console.log('\n-- invite / set-password links (D-029)');
    const tokenOf = (m) => decodeURIComponent((m.text.match(/token=([A-Za-z0-9_%-]+)/) || [])[1] || '');
    let mb = mails.length;
    r = await call('POST', '/admin/users', { token: T.admin, body: { name: 'Invited Person', email: 'invitee@alembic.co.in', sendInvite: true,
      grants: [{ role: 'ARTIST', scopeType: 'division', scopeId: handling }] } });
    const inv = r.body;
    const im = mails.slice(mb).find((m) => m.to === 'invitee@alembic.co.in');
    const tok1 = im ? tokenOf(im) : '';
    ok('create with sendInvite: no password in the answer, invite emailed with a one-time link', r.status === 201 && !('temporaryPassword' in inv)
      && inv.invite.sent === true && inv.invite.purpose === 'invite' && tok1.length >= 40 && im.text.includes('https://dmap.test/digilabs/dmap/set-password?token='), r.body);
    const [ut] = await q("SELECT token_hash, purpose, TIMESTAMPDIFF(HOUR, UTC_TIMESTAMP(3), expires_at) h FROM user_tokens WHERE user_id = ? ORDER BY id DESC LIMIT 1", [inv.id]);
    ok('only the sha256 of the token is stored, invite valid 7 days', ut.token_hash === require('crypto').createHash('sha256').update(tok1).digest('hex') && ut.token_hash !== tok1 && ut.h >= 167, ut);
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
      && r.body.items[0].pinned === false && r.body.items[0].status_label === 'Requested' && r.body.total >= 2, r.body.items && r.body.items[0]);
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
    r = await call('PUT', `/pins/work-requests/${wr.id}`, { token: T.other });
    ok('cannot pin what you cannot see -> 404', r.status === 404, r.body);
    r = await call('PUT', '/pins/projects/1', { token: T.pmt });
    ok('unknown pin type -> 400', r.status === 400, r.body);
    r = await call('POST', `/work-requests/${pw.id}/transitions/accept`, { token: T.pm, body: { rowVersion: 1 } });
    r = await call('GET', '/work-requests', { token: T.pm });
    ok('accepted request (tasks still to make) stays "my turn" for the manager', find(r, pw.id).my_turn === true, find(r, pw.id));
    r = await call('POST', `/work-requests/${pw.id}/tasks`, { token: T.pm, body: { title: 'Pin task', taskTypeId: tt.id, assigneeUserId: PA } });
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
    const [pe] = await q("SELECT SUM(event_code = 'USER.PIN_ADDED') a, SUM(event_code = 'USER.PIN_REMOVED') d FROM audit_logs WHERE event_code LIKE 'USER.PIN_%'");
    ok('USER.PIN_ADDED / USER.PIN_REMOVED logged (pin again is not logged twice)', Number(pe.a) === 2 && Number(pe.d) === 1, pe);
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
      && r.body.handling_division && r.body.pinned === false && r.body.tasks[0].assignee_name === 'pinartist' && r.body.history[0].actor_name === 'pmt', r.body);
    r = await call('GET', `/tasks/${pt.id}`, { token: T.pa });
    ok('task detail has names (task type, artist, request title)', r.status === 200 && r.body.task_type && r.body.request_title === 'Pin test request'
      && r.body.assignments[0].assignee_name === 'pinartist' && r.body.request_id === pw.id, r.body);
    r = await call('GET', '/reference/request-types', { token: T.pmt });
    ok('request types carry divisionIds + projectTypeIds', r.status === 200 && r.body.items.every((x) => Array.isArray(x.divisionIds) && Array.isArray(x.projectTypeIds)), r.body.items && r.body.items[0]);

    console.log('\n-- live updates (popups) + mark all read');
    r = await call('GET', '/me/updates', { token: T.pa });
    const first = r.body;
    ok('first /me/updates (no afterId): summary + latestId, no items (old news never pops up)', r.status === 200 && first.summary && first.summary.myTurn
      && first.latestId > 0 && Array.isArray(first.items) && first.items.length === 0, first);
    await root.query('UPDATE user_sessions SET last_seen_at = UTC_TIMESTAMP(3) - INTERVAL 10 MINUTE WHERE user_id = ? AND revoked_at IS NULL', [PA]);
    r = await call('POST', `/work-requests/${pw.id}/tasks`, { token: T.pm, body: { title: 'Live popup task', taskTypeId: tt.id, assigneeUserId: PA } });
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
    const [nt] = await q('SELECT COUNT(*) n FROM notifications');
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
