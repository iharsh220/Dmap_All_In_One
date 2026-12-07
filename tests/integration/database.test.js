'use strict';
const fs = require('fs');
const path = require('path');
const { createDB } = require('mysql-memory-server');
const mysql = require('mysql2/promise');

const ROOT = process.argv[2] || path.join(__dirname, '..', '..');
const BUILD = path.join(ROOT, 'database/build/alembicdigilabs_Digi_dmap_revamp.sql');
const SEEDERS = path.join(ROOT, 'database/seeders');
const VALIDATION = path.join(ROOT, 'database/validation/001_schema_checks.sql');

const { split, runFile } = require('../helpers/sql');

let pass = 0, fail = 0;
async function expectOk(conn, name, sql, params) {
  try { await conn.query(sql, params); pass++; console.log(`  PASS ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name}: ${e.message}`); }
}
async function expectErr(conn, name, sql, params, pattern) {
  try { await conn.query(sql, params); fail++; console.log(`  FAIL ${name}: expected an error, got success`); }
  catch (e) {
    if (pattern && !pattern.test(e.message)) { fail++; console.log(`  FAIL ${name}: wrong error: ${e.message}`); }
    else { pass++; console.log(`  PASS ${name} -> refused: ${e.message.slice(0, 90)}`); }
  }
}

(async () => {
  const db = await createDB({ version: process.env.MYSQL_VERSION || '8.4.x', logLevel: 'ERROR' });
  const conn = await mysql.createConnection({ host: '127.0.0.1', port: db.port, user: db.username, multipleStatements: false });
  try {
    const [[v]] = await conn.query('SELECT VERSION() AS v');
    console.log('server', v.v);

    // 1. full build
    await runFile(conn, BUILD, 'build file');
    await conn.query('USE alembicdigilabs_Digi_dmap_revamp');

    // 2. seeders are idempotent: run all of them a second time
    for (const f of fs.readdirSync(SEEDERS).filter(f => /^\d{3}_.*\.sql$/.test(f) && !f.includes('TEMPLATE')).sort())
      await runFile(conn, path.join(SEEDERS, f), `re-run seeder ${f}`);

    // 3. validation queries
    console.log('\nVALIDATION');
    for (const s of split(fs.readFileSync(VALIDATION, 'utf8'))) {
      const [rows] = await conn.query(s);
      console.log('  ' + s.split('\n').find(l => !l.startsWith('--')).slice(0, 70).trim(), '=>', JSON.stringify(rows).slice(0, 400));
    }

    // 4. bootstrap admin template (with a dummy hash)
    let tpl = fs.readFileSync(path.join(SEEDERS, '900_bootstrap_admin.TEMPLATE.sql'), 'utf8')
      .replace('admin@your-company.example', 'admin@test.local');
    for (const s of split(tpl)) await conn.query(s);
    console.log('OK  bootstrap admin template');

    // 5. behaviour tests
    console.log('\nBEHAVIOUR TESTS');
    const id = async (sql, p) => (await conn.query(sql, p))[0].insertId;
    const one = async (sql, p) => (await conn.query(sql, p))[0][0];
    const role = async c => (await one('SELECT id FROM roles WHERE code=? AND tenant_id IS NULL', [c])).id;

    const mkUser = (email) => id(`INSERT INTO users (tenant_id, public_id, name, email, status) VALUES (1, UUID(), ?, ?, 'active')`, [email, email]);
    const pmt = await mkUser('pmt@test.local'), mgr1 = await mkUser('mgr1@test.local'), mgr2 = await mkUser('mgr2@test.local'), art = await mkUser('artist@test.local');

    await expectOk(conn, 'grant PMT on business division 14', `INSERT INTO user_role_scopes (tenant_id,user_id,role_id,scope_type,scope_id) VALUES (1,?,?, 'division',14)`, [pmt, await role('PMT')]);
    await expectOk(conn, 'grant MANAGER #1 on Graphic (1)', `INSERT INTO user_role_scopes (tenant_id,user_id,role_id,scope_type,scope_id) VALUES (1,?,?, 'division',1)`, [mgr1, await role('MANAGER')]);
    await expectOk(conn, 'grant MANAGER #2 on same division (multiple managers)', `INSERT INTO user_role_scopes (tenant_id,user_id,role_id,scope_type,scope_id) VALUES (1,?,?, 'division',1)`, [mgr2, await role('MANAGER')]);
    await expectErr(conn, 'duplicate active grant blocked', `INSERT INTO user_role_scopes (tenant_id,user_id,role_id,scope_type,scope_id) VALUES (1,?,?, 'division',1)`, [mgr1, await role('MANAGER')], /Duplicate/);
    await expectErr(conn, 'tenant scope must use scope_id 0', `INSERT INTO user_role_scopes (tenant_id,user_id,role_id,scope_type,scope_id) VALUES (1,?,?, 'tenant',5)`, [mgr1, await role('MANAGER')], /ck_urs_scope|Check constraint/i);
    await expectErr(conn, 'hard delete of a grant blocked', `DELETE FROM user_role_scopes WHERE user_id=?`, [mgr1], /revoked, not deleted/);
    await expectOk(conn, 'revoke grant (soft)', `UPDATE user_role_scopes SET revoked_at=UTC_TIMESTAMP(3), revoked_by=?, revoke_reason='left team' WHERE user_id=?`, [mgr2, mgr1]);
    await expectOk(conn, 're-grant after revoke allowed (history kept)', `INSERT INTO user_role_scopes (tenant_id,user_id,role_id,scope_type,scope_id) VALUES (1,?,?, 'division',1)`, [mgr1, await role('MANAGER')]);
    const perms = await one(`SELECT COUNT(*) n FROM v_effective_permissions WHERE user_id=? AND permission_code='review.manager_decide'`, [mgr1]);
    if (perms.n === 1) { pass++; console.log('  PASS v_effective_permissions shows re-granted manager permission once'); } else { fail++; console.log('  FAIL effective perms', perms); }

    const wr = await id(`INSERT INTO work_requests (tenant_id, public_id, request_no, requester_user_id, requester_division_id, handling_division_id, request_type_id, project_type_id, title, description, status, requested_at)
                         VALUES (1, UUID(), 'WR-2026-000001', ?, 14, 1, 1, 1, 'Alcare VA', 'Need a visual aid', 'REQUESTED', UTC_TIMESTAMP(3))`, [pmt]);
    await expectOk(conn, 'two managers on one request', `INSERT INTO work_request_managers (tenant_id, work_request_id, manager_user_id, division_id) VALUES (1,?,?,1),(1,?,?,1)`, [wr, mgr1, wr, mgr2]);
    const task = await id(`INSERT INTO tasks (tenant_id, public_id, task_no, work_request_id, handling_division_id, request_type_id, task_type_id, title, status, responsible_manager_id)
                           VALUES (1, UUID(), 'TSK-2026-000001', ?, 1, 1, 1, 'VA page 1-4', 'ASSIGNED', ?)`, [wr, mgr1]);
    const r1 = await id(`INSERT INTO task_revisions (tenant_id, task_id, revision_no, origin, opened_by) VALUES (1,?,1,'original',?)`, [task, mgr1]);
    await expectErr(conn, 'revision 2 cannot be "original"', `INSERT INTO task_revisions (tenant_id, task_id, revision_no, origin) VALUES (1,?,2,'original')`, [task], /ck_task_revisions_origin|Check constraint/i);
    await conn.query('UPDATE tasks SET current_revision_id=? WHERE id=?', [r1, task]);
    await expectOk(conn, 'assign artist', `INSERT INTO task_assignments (tenant_id, task_id, revision_id, assignee_user_id, assigned_by) VALUES (1,?,?,?,?)`, [task, r1, art, mgr1]);
    await expectErr(conn, 'same artist twice active on revision blocked', `INSERT INTO task_assignments (tenant_id, task_id, revision_id, assignee_user_id) VALUES (1,?,?,?)`, [task, r1, art], /Duplicate/);

    const s1 = await id(`INSERT INTO submissions (tenant_id, public_id, task_id, revision_id, work_request_id, submission_no, version_label, submitted_by, comments) VALUES (1,UUID(),?,?,?,1,'R1.S1',?,'first cut')`, [task, r1, wr, art]);
    await conn.query(`UPDATE tasks SET status='MANAGER_REVIEW', current_submission_id=? WHERE id=?`, [s1, task]);
    await expectErr(conn, 'submission is immutable', `UPDATE submissions SET comments='changed' WHERE id=?`, [s1], /immutable/);
    await expectErr(conn, 'PMT cannot review before manager', `INSERT INTO review_decisions (tenant_id, task_id, revision_id, submission_id, work_request_id, stage, decision, reviewer_user_id) VALUES (1,?,?,?,?,'pmt','approved',?)`, [task, r1, s1, wr, pmt], /not waiting for PMT|before manager/);
    await expectErr(conn, 'manager reject needs reason', `INSERT INTO review_decisions (tenant_id, task_id, revision_id, submission_id, work_request_id, stage, decision, reviewer_user_id) VALUES (1,?,?,?,?,'manager','rejected',?)`, [task, r1, s1, wr, mgr1], /ck_rd_reason|Check constraint/i);
    await expectOk(conn, 'manager rejects with reason', `INSERT INTO review_decisions (tenant_id, task_id, revision_id, submission_id, work_request_id, stage, decision, reason, reviewer_user_id) VALUES (1,?,?,?,?,'manager','rejected','logo too small',?)`, [task, r1, s1, wr, mgr1]);
    await expectErr(conn, 'second manager decision on same submission blocked (duplicate approval)', `INSERT INTO review_decisions (tenant_id, task_id, revision_id, submission_id, work_request_id, stage, decision, reviewer_user_id) VALUES (1,?,?,?,?,'manager','approved',?)`, [task, r1, s1, wr, mgr2], /Duplicate/);
    await conn.query(`UPDATE tasks SET status='MANAGER_REWORK' WHERE id=?`, [task]);

    const s2 = await id(`INSERT INTO submissions (tenant_id, public_id, task_id, revision_id, work_request_id, submission_no, version_label, submitted_by) VALUES (1,UUID(),?,?,?,2,'R1.S2',?)`, [task, r1, wr, art]);
    await conn.query(`UPDATE tasks SET status='MANAGER_REVIEW', current_submission_id=? WHERE id=?`, [s2, task]);
    await expectErr(conn, 'stale submission (S1) cannot be approved', `INSERT INTO review_decisions (tenant_id, task_id, revision_id, submission_id, work_request_id, stage, decision, reviewer_user_id) VALUES (1,?,?,?,?,'pmt','approved',?)`, [task, r1, s1, wr, pmt], /stale|Duplicate/);
    await expectOk(conn, 'manager approves S2', `INSERT INTO review_decisions (tenant_id, task_id, revision_id, submission_id, work_request_id, stage, decision, reviewer_user_id) VALUES (1,?,?,?,?,'manager','approved',?)`, [task, r1, s2, wr, mgr2]);
    await conn.query(`UPDATE tasks SET status='PMT_REVIEW' WHERE id=?`, [task]);
    await expectErr(conn, 'PMT change request needs reason', `INSERT INTO review_decisions (tenant_id, task_id, revision_id, submission_id, work_request_id, stage, decision, reviewer_user_id) VALUES (1,?,?,?,?,'pmt','changes_requested',?)`, [task, r1, s2, wr, pmt], /ck_rd_reason|Check constraint/i);
    await expectErr(conn, 'PMT cannot "reject" (only approve / changes_requested)', `INSERT INTO review_decisions (tenant_id, task_id, revision_id, submission_id, work_request_id, stage, decision, reason, reviewer_user_id) VALUES (1,?,?,?,?,'pmt','rejected','x',?)`, [task, r1, s2, wr, pmt], /ck_rd_stage_decision|Check constraint/i);
    await expectOk(conn, 'PMT requests changes with reason', `INSERT INTO review_decisions (tenant_id, task_id, revision_id, submission_id, work_request_id, stage, decision, reason, reviewer_user_id) VALUES (1,?,?,?,?,'pmt','changes_requested','change tagline',?)`, [task, r1, s2, wr, pmt]);

    const r2 = await id(`INSERT INTO task_revisions (tenant_id, task_id, revision_no, origin, opened_by) VALUES (1,?,2,'change_request',?)`, [task, pmt]);
    await expectErr(conn, 'change request without reason blocked', `INSERT INTO change_requests (tenant_id, public_id, change_no, task_id, work_request_id, revision_id, requested_by, reason) VALUES (1,UUID(),'CR-1',?,?,?,?,'  ')`, [task, wr, r2, pmt], /ck_cr_reason|Check constraint/i);
    await expectOk(conn, 'change request opens revision 2 (same task id)', `INSERT INTO change_requests (tenant_id, public_id, change_no, task_id, work_request_id, revision_id, requested_by, reason) VALUES (1,UUID(),'CR-2026-000001',?,?,?,?,'change tagline')`, [task, wr, r2, pmt]);
    const cnt = await one(`SELECT COUNT(*) n FROM v_task_revision_timeline WHERE task_id=?`, [task]);
    if (cnt.n === 2) { pass++; console.log('  PASS revision timeline keeps both submissions'); } else { fail++; console.log('  FAIL timeline', cnt); }

    await expectOk(conn, 'status_history insert', `INSERT INTO status_history (tenant_id, entity_type, entity_id, work_request_id, task_id, from_status, to_status, transition_code, actor_user_id) VALUES (1,'task',?,?,?,'PMT_REVIEW','CHANGES_REQUESTED','pmt_request_changes',?)`, [task, wr, task, pmt]);
    await expectErr(conn, 'status_history cannot be edited', `UPDATE status_history SET reason='x'`, [], /immutable/);
    await expectErr(conn, 'status_history cannot be deleted', `DELETE FROM status_history`, [], /immutable/);
    await expectErr(conn, 'tasks cannot be hard deleted', `DELETE FROM tasks WHERE id=?`, [task], /soft-deleted/);

    // comments
    const c = await id(`INSERT INTO comments (tenant_id, public_id, work_request_id, task_id, author_user_id, body) VALUES (1,UUID(),?,?,?,'v1 text')`, [wr, task, art]);
    await expectErr(conn, 'comment edit without saving old version blocked', `UPDATE comments SET body='v2' WHERE id=?`, [c], /comment_versions/);
    await conn.query(`INSERT INTO comment_versions (comment_id, version_no, body, edited_by) VALUES (?,1,'v1 text',?)`, [c, art]);
    await expectOk(conn, 'comment edit after version row', `UPDATE comments SET body='v2', edit_count=1, edited_at=UTC_TIMESTAMP(3) WHERE id=?`, [c]);

    // attachments
    const a = await id(`INSERT INTO attachments (tenant_id, public_id, work_request_id, task_id, submission_id, purpose, original_name, storage_key, upload_status, uploaded_by) VALUES (1,UUID(),?,?,?,'submission','va.pdf','t/1/va.pdf','UPLOADED',?)`, [wr, task, s2, art]);
    await expectOk(conn, 'share attachment with PMT (flag change allowed)', `UPDATE attachments SET shared_with_pmt=1, shared_with_pmt_at=UTC_TIMESTAMP(3), shared_by=? WHERE id=?`, [mgr1, a]);
    await expectErr(conn, 'uploaded file path cannot be swapped', `UPDATE attachments SET storage_key='evil.pdf' WHERE id=?`, [a], /immutable/);

    // logs
    await expectOk(conn, 'audit log insert', `INSERT INTO audit_logs (tenant_id, event_code, category, action, actor_user_id, entity_type, entity_id, work_request_id, division_id, occurred_at) VALUES (1,'TASK.ASSIGNED','TASK','assign',?,'task',?,?,1, UTC_TIMESTAMP(3) - INTERVAL 3000 DAY)`, [mgr1, task, wr]);
    await expectErr(conn, 'audit log update blocked', `UPDATE audit_logs SET outcome='failure'`, [], /append-only/);
    await expectErr(conn, 'audit log delete blocked outside purge', `DELETE FROM audit_logs`, [], /sp_purge_logs/);
    await expectOk(conn, 'auth event (failed login) insert', `INSERT INTO auth_events (tenant_id, event_code, outcome, email_attempted, failure_reason, ip_address) VALUES (1,'AUTH.LOGIN_FAILED','failure','pmt@test.local','bad_password','10.0.0.5')`);
    await expectOk(conn, 'api request log insert (old)', `INSERT INTO api_request_logs (tenant_id, occurred_at, request_id, http_method, http_path, status_code, duration_ms) VALUES (1, UTC_TIMESTAMP(3) - INTERVAL 200 DAY, UUID(), 'GET', '/api/tasks', 200, 12)`);
    await expectOk(conn, 'api request log insert (new)', `INSERT INTO api_request_logs (tenant_id, request_id, http_method, http_path, status_code, duration_ms) VALUES (1, UUID(), 'GET', '/api/tasks', 200, 9)`);
    await expectOk(conn, 'CALL sp_purge_logs(api_request_logs)', `CALL sp_purge_logs(1,'api_request_logs',NULL)`);
    const left = await one(`SELECT COUNT(*) n FROM api_request_logs`);
    const run = await one(`SELECT rows_deleted, status FROM log_purge_runs ORDER BY id DESC LIMIT 1`);
    if (left.n === 1 && run.rows_deleted === 1 && run.status === 'SUCCEEDED') { pass++; console.log('  PASS purge removed only the 200-day-old row and logged itself'); }
    else { fail++; console.log('  FAIL purge result', left, run); }
    const purgedAudit = await one(`SELECT COUNT(*) n FROM audit_logs WHERE event_code='AUDIT.LOGS_PURGED'`);
    if (purgedAudit.n === 1) { pass++; console.log('  PASS purge wrote AUDIT.LOGS_PURGED'); } else { fail++; console.log('  FAIL purge audit', purgedAudit); }
    await expectOk(conn, 'legal hold on audit_logs', `UPDATE log_retention_policies SET legal_hold=1 WHERE tenant_id=1 AND log_table='audit_logs'`);
    await expectOk(conn, 'CALL sp_purge_logs(audit_logs) under legal hold', `CALL sp_purge_logs(1,'audit_logs',NULL)`);
    const held = await one(`SELECT COUNT(*) n FROM audit_logs WHERE event_code='TASK.ASSIGNED'`);
    if (held.n === 1) { pass++; console.log('  PASS legal hold kept 3000-day-old audit row'); } else { fail++; console.log('  FAIL legal hold', held); }
    await expectErr(conn, 'purge refuses unknown table', `CALL sp_purge_logs(1,'users',NULL)`, [], /no retention policy|not purgeable/);
    await expectErr(conn, 'retention below 30 days refused', `UPDATE log_retention_policies SET retain_days=7 WHERE log_table='client_events'`, [], /ck_lrp_days|Check constraint/i);

    // outbox dedupe
    await expectOk(conn, 'outbox job', `INSERT INTO outbox_jobs (tenant_id, job_type, payload, dedupe_key) VALUES (1,'send_notification', JSON_OBJECT('notification_id', 1), 'notif:task:1:assigned')`);
    await expectErr(conn, 'outbox duplicate blocked', `INSERT INTO outbox_jobs (tenant_id, job_type, payload, dedupe_key) VALUES (1,'send_notification', JSON_OBJECT('notification_id', 1), 'notif:task:1:assigned')`, [], /Duplicate/);

    // handover + views
    await expectErr(conn, 'handover to self blocked', `INSERT INTO handovers (tenant_id, public_id, from_user_id, to_user_id, scope_type, scope_id, reason, initiated_by) VALUES (1,UUID(),?,?,'division',1,'x',?)`, [mgr1, mgr1, mgr1], /ck_handovers_users|Check constraint/i);
    await expectOk(conn, 'handover mgr1 -> mgr2', `INSERT INTO handovers (tenant_id, public_id, from_user_id, to_user_id, scope_type, scope_id, reason, initiated_by) VALUES (1,UUID(),?,?,'division',1,'mgr1 moved team',?)`, [mgr1, mgr2, mgr2]);
    const board = await one(`SELECT task_no, status, waiting_on, current_assignees FROM v_task_board WHERE task_id=?`, [task]);
    console.log('  INFO v_task_board =>', JSON.stringify(board));
    const feed = await one(`SELECT COUNT(*) n FROM v_work_request_activity WHERE work_request_id=?`, [wr]);
    console.log('  INFO v_work_request_activity rows =>', feed.n);
  } finally {
    await conn.end();
    await db.stop();
    console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
  }
})().catch(e => { console.error('ABORTED:', e.message); process.exitCode = 1; });
