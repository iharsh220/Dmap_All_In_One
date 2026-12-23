'use strict';
/*
 * Item 59 (user 2026-12-10): legacy data -> new DB in ONE command (docs/MIGRATION-RUN.md).
 *
 *   npm run migrate:legacy                       DRY RUN (default): checks + what a run would do. Changes nothing.
 *   npm run migrate:legacy -- --gaps             READ-ONLY: only the Excel of tasks / changes without start, end or work pages (item 122)
 *   npm run migrate:legacy -- --apply            FULL FRESH LOAD:
 *                                                  1. clears the work data of the new DB (same list as the reset patch:
 *                                                     projects, tasks, files rows, comments, leaves, reports, logs, sessions ...;
 *                                                     users, roles, master data and settings are KEPT)
 *                                                  2. runs parts 01-09 (database/legacy-migration/sql) in order
 *                                                  3. copies the legacy files (if a folder is given) and checks every file record
 *                                                  4. runs 99_validate and writes a report
 *   options:  --files <folder>   the OLD API's "uploads" folder (or LEGACY_UPLOAD_DIR). Copied, never moved, to <UPLOAD_DIR>/legacy/
 *             --yes              do not ask "type YES" (for a scheduled / scripted run)
 *             --from YYYY-MM-DD  item 165: start of the financial year to migrate (default 1 Apr of the current one);
 *                                last year's closed projects are left out (see part 02)
 *   npm run migrate:legacy -- --free-lock        closes a STALE connection of this DB user that still holds the run lock
 *                                                (left by a run that died on a network drop). Changes no data.
 *
 * Rules: the legacy DB is only read (SELECT). The tool connects as DB_USER (.env) and needs SELECT on LEGACY_DB_NAME.
 * Every run and step is logged (migration_runs per part, audit MIGRATION.*, a report in storage/migration-reports/).
 * Nothing secret is printed: no passwords, no .env values, only DB names, counts and times.
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const crypto = require('crypto');
const mysql = require('mysql2/promise');
const env = require('../backend/src/config/env');
const { split } = require('./lib/sql');
const { gapsWorkbook } = require('./lib/migration-gaps');

const ROOT = path.join(__dirname, '..');
const SQL_DIR = path.join(ROOT, 'database/legacy-migration/sql');
const RESET_FILE = path.join(ROOT, 'database/patches/2026-12-10_reset_test_data.sql');
const PARTS = ['01_setup_and_users', '02_work_requests', '03_tasks', '04_changes', '05_reviews', '06_files', '07_history', '08_others', '09_data_fixes'];
const DEF_NEW = 'alembicdigilabs_Digi_dmap_revamp';
const DEF_OLD = 'alembicdigilabs_Digi_dmap';

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const APPLY = args.includes('--apply');
const YES = args.includes('--yes');
const FREE_LOCK = args.includes('--free-lock');
const GAPS = args.includes('--gaps');
const FILES = opt('--files') || env.legacy.uploadDir || '';
// item 165: only this financial year's work (part 02 works out the default 1 Apr when this is empty)
const FY_FROM = opt('--from') || '';
if (FY_FROM && !/^\d{4}-\d{2}-\d{2}$/.test(FY_FROM)) { console.error('--from must be a date like 2026-04-01'); process.exit(1); }
const NEW_DB = env.db.name;
const OLD_DB = env.legacy.dbName;

const t0 = Date.now();
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
const log = (...a) => console.log(...a);
const report = { tool: 'migrate-legacy 1.0', mode: APPLY ? 'apply' : 'dry_run', started_at: new Date().toISOString(), new_db: NEW_DB, legacy_db: OLD_DB,
  files_folder: FILES ? path.resolve(FILES) : null, preflight: {}, steps: [], files: null, validate: null, verdict: null };

// the SQL files name both DBs in full; other names (different cPanel prefix) are swapped in
function names(sql) {
  if (NEW_DB === DEF_NEW && OLD_DB === DEF_OLD) return sql;
  return sql.replace(new RegExp(DEF_NEW, 'g'), '\u0000NEW\u0000').replace(new RegExp(`\\b${DEF_OLD}\\b`, 'g'), OLD_DB).replace(/\u0000NEW\u0000/g, NEW_DB);
}

async function runSql(conn, file, label) {
  const stmts = split(names(fs.readFileSync(file, 'utf8')));
  const started = Date.now(); let last = null;
  for (const s of stmts) {
    try {
      const [res] = await conn.query(s);
      if (Array.isArray(res) && res.length && res[0] && typeof res[0] === 'object' && !Array.isArray(res[0])) last = res;
    } catch (e) {
      const err = new Error(`${label}: ${e.message}`); err.statement = s.slice(0, 300); throw err;
    }
  }
  return { ms: Date.now() - started, statements: stmts.length, last };
}

// all result sets of one file (99_validate)
async function resultSets(conn, file) {
  const out = [];
  for (const s of split(names(fs.readFileSync(file, 'utf8')))) {
    const [res] = await conn.query(s);
    if (Array.isArray(res) && res.length && typeof res[0] === 'object' && !Array.isArray(res[0])) out.push(res);
  }
  return out;
}

const audit = async (code, d) => {
  try { await require('../backend/src/services/audit.service').logEvent(code, { tenantId: 1, actorType: 'migration', entityType: 'migration', ...d }); } catch (e) {
    log(`  (log ${code} not written: ${e.message})`);
  }
};

function walk(dir) {
  let n = 0; let bytes = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p); else if (e.isFile()) { n++; bytes += fs.statSync(p).size; }
    }
  }
  return { files: n, mb: Math.round(bytes / 1048576) };
}

async function ask(q) {
  if (YES) return true;
  if (!process.stdin.isTTY) { log('Not a terminal: add --yes to run without the question.'); return false; }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const a = await new Promise((res) => rl.question(q, res)); rl.close();
  return a.trim() === 'YES';
}

async function preflight(conn) {
  const p = report.preflight;
  // 1. new DB is up to date (every migration file is in schema_migrations)
  const files = fs.readdirSync(path.join(ROOT, 'database/migrations')).filter((f) => /^\d{3}_.*\.sql$/.test(f)).sort();
  const [rows] = await conn.query(`SELECT version FROM \`${NEW_DB}\`.schema_migrations`);
  const have = new Set(rows.map((r) => r.version));
  p.migrations_missing = files.filter((f) => !have.has(`migrations/${f}`));
  // 2. legacy DB readable
  try {
    const [[c]] = await conn.query(`SELECT COUNT(*) AS n FROM \`${OLD_DB}\`.users`);
    p.legacy_readable = true; p.legacy_users = Number(c.n);
  } catch (e) { p.legacy_readable = false; p.legacy_error = e.code || e.message; }
  // 3. what the legacy DB has (what a run loads)
  if (p.legacy_readable) {
    const count = async (t) => { try { const [[r]] = await conn.query(`SELECT COUNT(*) AS n FROM \`${OLD_DB}\`.\`${t}\``); return Number(r.n); } catch (_) { return null; } };
    p.legacy_rows = {};
    for (const t of ['users', 'sales', 'work_requests', 'tasks', 'task_assignments', 'issue_assignments', 'documents', 'work_request_history', 'task_history', 'feedbacks', 'leaves', 'work_reports'])
      p.legacy_rows[t] = await count(t);
  }
  // 4. what the new DB has now (cleared by --apply: work data; kept: users + master data)
  const [[n]] = await conn.query(`SELECT (SELECT COUNT(*) FROM \`${NEW_DB}\`.work_requests) AS projects,
      (SELECT COUNT(*) FROM \`${NEW_DB}\`.work_requests WHERE id NOT IN (SELECT target_id FROM \`${NEW_DB}\`.legacy_id_mappings WHERE target_table = 'work_requests')) AS projects_made_in_new_app,
      (SELECT COUNT(*) FROM \`${NEW_DB}\`.tasks) AS tasks, (SELECT COUNT(*) FROM \`${NEW_DB}\`.attachments) AS file_rows, (SELECT COUNT(*) FROM \`${NEW_DB}\`.comments) AS comments,
      (SELECT COUNT(*) FROM \`${NEW_DB}\`.leaves) AS leaves, (SELECT COUNT(*) FROM \`${NEW_DB}\`.users) AS users_kept,
      (SELECT COUNT(*) FROM \`${NEW_DB}\`.divisions) AS divisions_kept,
      (SELECT COUNT(*) FROM \`${NEW_DB}\`.migration_runs WHERE status = 'RUNNING') AS running_rows,
      (IS_USED_LOCK('dmap_migrate_legacy') IS NOT NULL) AS running_now`);
  p.new_db_now = Object.fromEntries(Object.entries(n).map(([k, v]) => [k, Number(v)]));
  // 5. legacy files folder
  if (FILES) {
    const dir = path.resolve(FILES);
    p.files_folder_ok = fs.existsSync(dir) && fs.statSync(dir).isDirectory();
    if (p.files_folder_ok) p.files_in_folder = walk(dir);
    const dest = path.join(env.uploadDir, 'legacy');
    p.files_target = dest;
    p.files_target_inside_folder = p.files_folder_ok && (path.resolve(dest) + path.sep).startsWith(dir + path.sep);
  }
  const problems = [];
  if (p.migrations_missing.length) problems.push(`the new DB misses ${p.migrations_missing.length} migration(s): ${p.migrations_missing.join(', ')}. Run the DB patches first.`);
  if (!p.legacy_readable) problems.push(`cannot read the legacy DB ${OLD_DB} (${p.legacy_error}). Give DB_USER SELECT on it.`);
  // a run really in progress holds the DB lock; RUNNING rows without the lock are left over from a run that stopped
  // (2026-12-15: a failed part kept its row RUNNING and blocked the next run): --apply marks them ABORTED
  if (p.new_db_now.running_now) problems.push('another migrate:legacy is running right now (it holds the DB lock). Wait for it to finish; if no run is going on (the last one died, e.g. EHOSTUNREACH): npm run migrate:legacy -- --free-lock');
  if (FILES && !p.files_folder_ok) problems.push(`files folder not found: ${path.resolve(FILES)}`);
  if (p.files_target_inside_folder) problems.push('the target folder is inside the legacy folder: pick the OLD "uploads" folder, not the new one.');
  p.problems = problems;
  return problems;
}

function printPreflight() {
  const p = report.preflight;
  log(`New DB:    ${NEW_DB}  (migrations up to date: ${p.migrations_missing.length ? 'NO' : 'yes'})`);
  log(`Legacy DB: ${OLD_DB}  (readable: ${p.legacy_readable ? 'yes' : 'NO'}${p.legacy_readable ? `, users ${p.legacy_users}` : ''})`);
  if (p.legacy_rows) log(`Legacy rows to load: ${Object.entries(p.legacy_rows).map(([k, v]) => `${k} ${v === null ? '-' : v}`).join(', ')}`);
  const n = p.new_db_now;
  log(`New DB now: projects ${n.projects} (made in the new app: ${n.projects_made_in_new_app}), tasks ${n.tasks}, file rows ${n.file_rows}, comments ${n.comments}, leaves ${n.leaves}`);
  log(`  --apply CLEARS these (work data, logs, sessions) and KEEPS users (${n.users_kept}), roles, master data (${n.divisions_kept} divisions), settings.`);
  if (FILES) log(`Legacy files: ${p.files_folder_ok ? `${p.files_in_folder.files} files, ${p.files_in_folder.mb} MB` : 'folder NOT found'} -> copied to ${p.files_target}`);
  else log('Legacy files: no folder given (--files or LEGACY_UPLOAD_DIR): file records are loaded, the files themselves are not copied.');
  for (const x of p.problems) log(`PROBLEM: ${x}`);
}

async function copyFiles(conn) {
  const out = { copied: 0, kept_existing: 0 };
  if (FILES) {
    const src = path.resolve(FILES); const dest = path.join(env.uploadDir, 'legacy');
    const stack = [''];
    while (stack.length) {
      const rel = stack.pop();
      for (const e of fs.readdirSync(path.join(src, rel), { withFileTypes: true })) {
        const r = path.join(rel, e.name);
        if (e.isDirectory()) { stack.push(r); continue; }
        if (!e.isFile()) continue;
        const to = path.join(dest, r);
        if (fs.existsSync(to)) { out.kept_existing++; continue; }
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(src + path.sep + r, to, fs.constants.COPYFILE_EXCL);
        out.copied++;
      }
    }
  }
  // check every migrated file record (same as npm run migrate:check-files -- --record)
  const root = path.resolve(env.uploadDir);
  const [rows] = await conn.query(`SELECT a.id, a.storage_key, m.legacy_table, m.legacy_id FROM \`${NEW_DB}\`.attachments a
    LEFT JOIN \`${NEW_DB}\`.legacy_id_mappings m ON m.target_table = 'attachments' AND m.target_id = a.id WHERE a.source = 'migration' AND a.deleted_at IS NULL`);
  const missing = rows.filter((r) => { const f = path.resolve(root, r.storage_key); return !f.startsWith(root + path.sep) || !fs.existsSync(f); });
  out.records = rows.length; out.found = rows.length - missing.length; out.missing = missing.length;
  out.missing_examples = missing.slice(0, 20).map((r) => r.storage_key);
  if (missing.length) {
    const [[run]] = await conn.query(`SELECT id FROM \`${NEW_DB}\`.migration_runs ORDER BY id DESC LIMIT 1`);
    // 500 rows per INSERT (2026-12-15: one INSERT per file took minutes from a laptop over the internet)
    const msg = FILES ? 'File not found in the copied legacy folder' : 'Old file not brought over: the PMT / manager can use "Upload again" in the app';
    const seen = new Set();
    const list = missing.filter((r) => { const k = `${r.legacy_table || 'attachments'}:${r.legacy_id || r.id}`; if (seen.has(k)) return false; seen.add(k); return true; });
    for (let i = 0; i < list.length; i += 500) {
      const part = list.slice(i, i + 500);
      await conn.query(`INSERT INTO \`${NEW_DB}\`.migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
        VALUES ${part.map(() => "(?, ?, ?, 'missing_file', 'warning', 'document_path', ?, ?, 'pending')").join(', ')}`,
      part.flatMap((r) => [run.id, r.legacy_table || 'attachments', r.legacy_id || r.id, String(r.storage_key).slice(0, 500), msg]));
    }
  }
  return out;
}

function verdict(v) {
  const [counts = [], issues = [], checks = []] = v;
  // a difference is explained when the rows left out are in the issue list (skipped, or duplicate / orphan / unmappable)
  const reported = (label) => issues.filter((i) => i.legacy_table === String(label).split(' ')[0] && ['duplicate', 'orphan', 'unmappable'].includes(i.issue_type))
    .reduce((n, i) => n + Number(i.how_many || 0), 0);
  const off = counts.filter((c) => Number(c.difference) !== 0 && Number(c.difference) > Math.max(Number(c.skipped_reported || 0), reported(c.legacy_table)));
  const bad = checks.filter((c) => !/^OK$/.test(String(Object.values(c)[1])));
  return { ok: !off.length && !bad.length, counts_not_matching: off, checks_failed: bad, issue_groups: issues.length };
}

// item 122: Excel of tasks / changes without start, end or work pages (+ the part 09 fixes). Read-only.
async function writeGaps(conn) {
  const dir = path.join(ROOT, 'storage', 'migration-reports');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const file = path.join(dir, `missing-dates-count-${stamp}.xlsx`);
  const { wb, summary } = await gapsWorkbook(conn);
  await wb.xlsx.writeFile(file);
  report.gaps = { file: path.relative(ROOT, file), ...summary };
  log(`[gaps] tasks: ${summary.tasks.rows} rows (old ${summary.tasks.old}, gap now ${summary.tasks.gap_now}); changes: ${summary.changes.rows} rows (old ${summary.changes.old}, gap now ${summary.changes.gap_now}); fixes listed: ${summary.fixes}`);
  log(`[gaps] Excel: ${path.relative(ROOT, file)}`);
  return file;
}

function writeReport() {
  const dir = path.join(ROOT, 'storage', 'migration-reports');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = report.started_at.replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const base = path.join(dir, `migrate-legacy-${report.mode}-${stamp}`);
  fs.writeFileSync(`${base}.json`, JSON.stringify(report, null, 2));
  const md = [`# Legacy migration ${report.mode} ${report.started_at}`, '', `- New DB: ${NEW_DB}`, `- Legacy DB: ${OLD_DB}`, `- Took: ${secs(report.took_ms || 0)}`,
    `- Result: **${report.verdict}**`, ''];
  if (report.steps.length) { md.push('| Step | Time | Result |', '|---|---|---|'); for (const s of report.steps) md.push(`| ${s.step} | ${secs(s.ms)} | ${s.error ? `FAILED: ${s.error}` : (s.result || 'ok')} |`); md.push(''); }
  if (report.files) md.push(`Files: copied ${report.files.copied}, already there ${report.files.kept_existing}, records ${report.files.records}, found ${report.files.found}, missing ${report.files.missing}`, '');
  if (report.gaps) md.push(`Missing dates / work pages Excel: ${report.gaps.file} (tasks ${report.gaps.tasks.rows}, changes ${report.gaps.changes.rows}, fixes ${report.gaps.fixes})`, '');
  if (report.validate) {
    md.push('## 99 validate: counts', '', '| Table | Legacy | Migrated | Difference | Skipped (reported) |', '|---|---|---|---|---|');
    for (const c of report.validate.counts) md.push(`| ${c.legacy_table} | ${c.legacy_rows} | ${c.migrated} | ${c.difference} | ${c.skipped_reported} |`);
    md.push('', '## Issues for the admin', '', '| Table | Type | Field | How many | Example |', '|---|---|---|---|---|');
    for (const i of report.validate.issues) md.push(`| ${i.legacy_table} | ${i.issue_type} | ${i.field_name || ''} | ${i.how_many} | ${String(i.example_message || '').replace(/\|/g, '/')} |`);
    md.push('', '## Sanity checks', '');
    for (const c of report.validate.checks) { const v = Object.values(c); md.push(`- ${v[0]}: **${v[1]}**`); }
  }
  fs.writeFileSync(`${base}.md`, md.join('\n') + '\n');
  return `${base}.md`;
}

/*
 * --free-lock: a run that died on a network drop (EHOSTUNREACH) can leave its DB connection alive on the server,
 * still holding the lock. This closes ONLY that connection, and only when it is safe:
 * it belongs to the same DB user as this tool, it is idle (Sleep), and has been idle for over 60 s.
 */
async function freeLock(conn) {
  const [[l]] = await conn.query("SELECT IS_USED_LOCK('dmap_migrate_legacy') AS id, CONNECTION_ID() AS me, SUBSTRING_INDEX(CURRENT_USER(), '@', 1) AS who");
  if (l.id === null) { log('[free-lock] the lock is free. Nothing to do: run  npm run migrate:legacy -- --apply'); return; }
  const id = Number(l.id);
  if (id === Number(l.me)) { log('[free-lock] the lock is held by this connection. Nothing to do.'); return; }
  const [rows] = await conn.query('SELECT USER AS user, COMMAND AS cmd, TIME AS secs FROM information_schema.PROCESSLIST WHERE ID = ?', [id]);
  if (!rows.length) {
    log(`[free-lock] connection ${id} holds the lock but is not visible to this DB user. Ask hosting support to close connection ${id}, or wait for the server timeout.`);
    process.exitCode = 1; return;
  }
  const p = rows[0];
  log(`[free-lock] lock held by connection ${id}: same user=${p.user === l.who ? 'yes' : 'no'}, state=${p.cmd} for ${p.secs} s`);
  if (p.user !== l.who) { log('[free-lock] NOT closed: it belongs to another DB user.'); process.exitCode = 1; return; }
  if (p.cmd !== 'Sleep' || Number(p.secs) <= 60) {
    log('[free-lock] NOT closed: it is still working (or idle under 60 s). A migration may really be running; wait and try again.');
    process.exitCode = 1; return;
  }
  try {
    await conn.query(`KILL ${id}`);
  } catch (e) {
    log(`[free-lock] FAILED to close connection ${id}: ${e.code || e.message}. Ask hosting support to close it, or wait for the server timeout.`);
    process.exitCode = 1; return;
  }
  const [[after]] = await conn.query("SELECT IS_USED_LOCK('dmap_migrate_legacy') AS id");
  log(after.id === null ? `[free-lock] closed stale connection ${id}. The lock is free now: run  npm run migrate:legacy -- --apply`
    : `[free-lock] closed ${id}, but the lock is still held by connection ${after.id}. Run --free-lock again.`);
}

async function main() {
  if (FREE_LOCK) log('DMap legacy migration (item 59): FREE LOCK (closes only a stale, idle connection of this DB user)');
  else if (GAPS) log('DMap legacy migration: GAPS REPORT (read-only Excel of missing start / end / work pages)');
  else log(`DMap legacy migration (item 59): ${APPLY ? 'APPLY = full fresh load' : 'DRY RUN (nothing changes; add -- --apply to run it)'}`);
  const conn = await mysql.createConnection({ host: env.db.host, port: env.db.port, user: env.db.user, password: env.db.password,
    database: NEW_DB, timezone: 'Z', dateStrings: true, multipleStatements: false, connectTimeout: 20000 });
  if (FREE_LOCK) { try { await freeLock(conn); } finally { await conn.end().catch(() => {}); } return; }
  if (GAPS) { // read-only: only the Excel of missing dates / work pages
    try { await conn.query("SET SESSION time_zone = '+00:00'"); await writeGaps(conn); } catch (e) { log(`FAILED: ${e.message}`); process.exitCode = 1; } finally { await conn.end().catch(() => {}); }
    return;
  }
  let lock = false;
  try {
    await conn.query("SET SESSION time_zone = '+00:00'");
    const problems = await preflight(conn);
    printPreflight();
    if (!APPLY || problems.length) {
      report.verdict = problems.length ? 'NOT READY' : 'DRY RUN OK';
      report.took_ms = Date.now() - t0;
      log(`\n${report.verdict}. Report: ${path.relative(ROOT, writeReport())}`);
      process.exitCode = problems.length ? 1 : 0;
      return;
    }
    if (!(await ask(`\nThis CLEARS the work data in ${NEW_DB} and loads ${OLD_DB} again. Stop the app first. Type YES to go on: `))) {
      log('Stopped: nothing changed.'); report.verdict = 'CANCELLED'; return;
    }
    const [[l]] = await conn.query("SELECT GET_LOCK('dmap_migrate_legacy', 0) AS got");
    if (!Number(l.got)) throw new Error('another migrate:legacy is running right now');
    lock = true;
    const runId = crypto.randomUUID();
    const [ab] = await conn.query(`UPDATE \`${NEW_DB}\`.migration_runs SET status = 'ABORTED', finished_at = UTC_TIMESTAMP(3) WHERE status = 'RUNNING'`);
    await conn.query(`UPDATE \`${NEW_DB}\`.migration_steps SET status = 'FAILED', finished_at = UTC_TIMESTAMP(3) WHERE status = 'RUNNING'`);
    if (ab.affectedRows) log(`[start] ${ab.affectedRows} part(s) left RUNNING by an earlier run that stopped: marked ABORTED`);

    // 0. clear the work data (same as the reset patch), plus the issue list of earlier runs
    let s = Date.now();
    log('\n[reset] clearing work data, logs, sessions (users + master data kept) ...');
    const resetSql = fs.readFileSync(RESET_FILE, 'utf8').replace(/'phpMyAdmin patch'/g, "'npm run migrate:legacy'")
      .replace('Reset for testing:', 'Before a full legacy load (item 59):');
    const tmp = path.join(ROOT, 'storage', `.reset-${runId}.sql`);
    fs.mkdirSync(path.dirname(tmp), { recursive: true }); fs.writeFileSync(tmp, resetSql);
    try { await runSql(conn, tmp, 'reset'); } finally { fs.rmSync(tmp, { force: true }); }
    await conn.query(`TRUNCATE TABLE \`${NEW_DB}\`.migration_issues`);
    report.steps.push({ step: 'reset', ms: Date.now() - s, result: 'work data cleared' });
    log(`[reset] done in ${secs(Date.now() - s)}`);
    await audit('MIGRATION.RUN_STARTED', { entityLabel: `migrate:legacy ${runId}`, metadata: { run: runId, legacy_db: OLD_DB, files: Boolean(FILES), legacy_rows: report.preflight.legacy_rows } });

    // 1-8. the parts (item 165: the financial year start is a session variable for part 02 and 99)
    await conn.query('SET @fy_start = ?', [FY_FROM || null]);
    log(`[scope] financial year from ${FY_FROM || '1 Apr of the current year (default)'}: last year's closed projects are not migrated`);
    for (const part of PARTS) {
      s = Date.now();
      log(`[${part}] running ...`);
      try {
        const r = await runSql(conn, path.join(SQL_DIR, `${part}.sql`), part);
        const row = r.last && r.last[0];
        const result = row ? (row.summary ? (typeof row.summary === 'string' ? row.summary : JSON.stringify(row.summary)) : JSON.stringify(row)) : 'ok';
        report.steps.push({ step: part, ms: r.ms, statements: r.statements, result });
        log(`[${part}] done in ${secs(r.ms)}: ${result}`);
        await audit('MIGRATION.STEP_FINISHED', { entityLabel: part, metadata: { run: runId, ms: r.ms, result: result.slice(0, 1000) } });
      } catch (e) {
        report.steps.push({ step: part, ms: Date.now() - s, error: e.message.slice(0, 500) });
        throw e;
      }
    }

    // files
    s = Date.now();
    log(`[files] ${FILES ? 'copying the legacy files (copy, never move) + ' : ''}checking every file record ...`);
    report.files = await copyFiles(conn);
    report.steps.push({ step: 'files', ms: Date.now() - s, result: `copied ${report.files.copied}, found ${report.files.found} of ${report.files.records}, missing ${report.files.missing}` });
    log(`[files] done in ${secs(Date.now() - s)}: copied ${report.files.copied} (already there ${report.files.kept_existing}); records ${report.files.records}, found ${report.files.found}, missing ${report.files.missing}`);

    // 99 validate
    s = Date.now();
    const v = await resultSets(conn, path.join(SQL_DIR, '99_validate.sql'));
    report.validate = { counts: v[0] || [], issues: v[1] || [], checks: v[2] || [] };
    const vd = verdict(v);
    report.validate.summary = vd;
    report.steps.push({ step: '99_validate', ms: Date.now() - s, result: vd.ok ? 'all OK' : `${vd.counts_not_matching.length} count(s) off, ${vd.checks_failed.length} check(s) failed` });
    log(`\n[99_validate] counts (legacy -> migrated, difference):`);
    for (const c of report.validate.counts) log(`  ${String(c.legacy_table).padEnd(32)} ${String(c.legacy_rows).padStart(7)} -> ${String(c.migrated).padStart(7)}  diff ${c.difference}${Number(c.skipped_reported) ? ` (skipped + reported ${c.skipped_reported})` : ''}`);
    log('[99_validate] sanity checks:');
    for (const c of report.validate.checks) { const x = Object.values(c); log(`  ${x[1] === 'OK' ? 'OK   ' : 'CHECK'} ${x[0]}`); }
    log(`[99_validate] issues for the admin: ${report.validate.issues.reduce((n, i) => n + Number(i.how_many || 0), 0)} rows in ${report.validate.issues.length} groups (see the report)`);
    try { await writeGaps(conn); } catch (e) { log(`[gaps] could not write the Excel: ${e.message} (run again with -- --gaps)`); }
    report.verdict = vd.ok ? 'SUCCEEDED' : 'SUCCEEDED WITH CHECKS';
    report.took_ms = Date.now() - t0;
    await audit('MIGRATION.RUN_FINISHED', { entityLabel: `migrate:legacy ${runId}`, metadata: { run: runId, verdict: report.verdict, ms: report.took_ms,
      steps: report.steps.map((x) => ({ step: x.step, ms: x.ms })), files: report.files && { copied: report.files.copied, missing: report.files.missing } } });
    log(`\n${report.verdict} in ${secs(report.took_ms)}. Report: ${path.relative(ROOT, writeReport())}`);
    log('Next: start the app, sign in, open 2-3 old projects. Users without a password: Admin > Users > Send password link.');
  } catch (e) {
    report.verdict = 'FAILED'; report.error = e.message.slice(0, 500); report.took_ms = Date.now() - t0;
    log(`\nFAILED: ${e.message}`);
    if (e.statement) log(`  statement: ${e.statement.replace(/\s+/g, ' ').slice(0, 200)} ...`);
    log('  Fix the cause and run it again: every --apply run starts from a clean state.');
    if (APPLY) await audit('MIGRATION.RUN_FAILED', { outcome: 'failure', metadata: { error: report.error, steps: report.steps.map((x) => x.step) } });
    try { log(`Report: ${path.relative(ROOT, writeReport())}`); } catch (_) { /* */ }
    process.exitCode = 1;
  } finally {
    if (lock) await conn.query("SELECT RELEASE_LOCK('dmap_migrate_legacy')").catch(() => {});
    await conn.end().catch(() => {});
    try { await require('../backend/src/config/database').close(); } catch (_) { /* */ }
  }
}

main();
