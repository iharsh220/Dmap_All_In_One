'use strict';
/*
 * Item 104: local copy of the migrated database for the E2E tests.
 * Source (DB_* of .env) is only READ, inside one READ ONLY snapshot transaction.
 * Target = throwaway MySQL on 127.0.0.1; it lives as long as this process and is deleted when it stops.
 * Connection info -> storage/e2e/db.json (git-ignored).   Stop: kill the process (SIGTERM).
 */
const fs = require('fs'); const path = require('path');
const mysql = require('mysql2/promise');
const { createDB } = require('mysql-memory-server');
const { runFile } = require('../../helpers/sql');
const env = require('../../../backend/src/config/env');

const ROOT = path.join(__dirname, '..', '..', '..');
const DB = 'alembicdigilabs_Digi_dmap_revamp';
const INFO = path.join(ROOT, 'storage/e2e/db.json');
const id = (x) => '`' + x + '`';

(async () => {
  fs.rmSync(INFO, { force: true });
  const local = await createDB({ version: '8.4.x', logLevel: 'ERROR' });
  const to = await mysql.createConnection({ host: '127.0.0.1', port: local.port, user: local.username, dateStrings: true });
  await runFile(to, path.join(ROOT, 'database/build', `${DB}.sql`), 'build file');
  await to.query(`USE ${id(DB)}`);
  await to.query("SET SESSION sql_mode='', FOREIGN_KEY_CHECKS=0, UNIQUE_CHECKS=0, time_zone='+00:00', @dmap_migration=1");

  const from = await mysql.createConnection({ host: env.db.host, port: env.db.port, user: env.db.user, password: env.db.password, database: DB, dateStrings: true, compress: true });
  await from.query("SET SESSION time_zone='+00:00'");
  await from.query('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  await from.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
  const cols = async (c) => { const [r] = await c.query(`SELECT c.TABLE_NAME t, c.COLUMN_NAME n, c.EXTRA e FROM information_schema.COLUMNS c
    JOIN information_schema.TABLES b ON b.TABLE_SCHEMA=c.TABLE_SCHEMA AND b.TABLE_NAME=c.TABLE_NAME AND b.TABLE_TYPE='BASE TABLE'
    WHERE c.TABLE_SCHEMA='${DB}' ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION`);
  const m = {}; r.forEach((x) => { (m[x.t] = m[x.t] || []).push({ n: x.n, gen: /GENERATED|VIRTUAL|STORED/i.test(x.e) && !/DEFAULT_GENERATED/i.test(x.e) }); }); return m; };
  const A = await cols(from); const B = await cols(to);
  const diff = [];
  for (const t of new Set([...Object.keys(A), ...Object.keys(B)])) {
    const a = (A[t] || []).map((x) => x.n); const b = (B[t] || []).map((x) => x.n);
    if (a.filter((x) => !b.includes(x)).length || b.filter((x) => !a.includes(x)).length) diff.push({ table: t, onlySource: a.filter((x) => !b.includes(x)), onlyBuild: b.filter((x) => !a.includes(x)) });
  }
  console.log('schema differences source vs build file:', diff.length ? JSON.stringify(diff) : 'none');
  // triggers guard live edits; take them off for the load and put them back as they were
  const [trg] = await to.query('SHOW TRIGGERS'); const defs = [];
  for (const t of trg) { const [[d]] = await to.query(`SHOW CREATE TRIGGER ${id(t.Trigger)}`); defs.push(d['SQL Original Statement']); await to.query(`DROP TRIGGER ${id(t.Trigger)}`); }
  const counts = {}; const bad = [];
  for (const t of Object.keys(A).filter((x) => B[x])) {
    const list = A[t].filter((c) => !c.gen && B[t].some((b) => b.n === c.n && !b.gen)).map((c) => id(c.n)).join(',');
    await to.query(`TRUNCATE TABLE ${id(t)}`);
    const pk = A[t][0].n; let n = 0; const size = 2000;
    const [rows] = await from.query({ sql: `SELECT ${list} FROM ${id(t)} ORDER BY ${id(pk)}`, rowsAsArray: true, typeCast: (f, next) => (f.type === 'JSON' || f.type === 'BLOB' ? f.string('utf8') : next()) });
    for (let i = 0; i < rows.length; i += size) { const part = rows.slice(i, i + size); await to.query(`INSERT INTO ${id(t)} (${list}) VALUES ?`, [part.map((r) => r.map((v) => (v && typeof v === 'object' && !Buffer.isBuffer(v) && !(v instanceof Date) ? JSON.stringify(v) : v)))]); n += part.length; }
    if (rows.length > 5000) console.log(`  ${t}: ${rows.length}`);
    const [[c]] = await to.query(`SELECT COUNT(*) n FROM ${id(t)}`);
    counts[t] = n; if (Number(c.n) !== n) bad.push(t);
  }
  await from.query('COMMIT'); await from.end();
  await to.query('SET SESSION sql_mode=DEFAULT');
  for (const d of defs) await to.query(d);
  // the source may still be on the version before D-Map V03: bring the COPY up to date with the same patch the live database gets
  await runFile(to, path.join(ROOT, 'database/patches/2026-12-16_v03_flow.sql'), 'V03 patch (copy only)');
  await runFile(to, path.join(ROOT, 'database/patches/2026-12-17_notification_clear.sql'), '0.78.0 patch (copy only)');
  await to.query(`USE ${id(DB)}`);
  const [after] = await to.query('SHOW TRIGGERS');
  console.log(`tables ${Object.keys(counts).length}, rows ${Object.values(counts).reduce((a, b) => a + b, 0)}, count mismatches: ${bad.join(', ') || 'none'}, triggers ${after.length}/${defs.length}`);
  console.log('main:', ['users', 'work_requests', 'tasks', 'change_requests', 'task_revisions', 'attachments', 'status_history'].map((t) => `${t} ${counts[t]}`).join(', '));
  fs.writeFileSync(INFO, JSON.stringify({ host: '127.0.0.1', port: local.port, user: local.username, db: DB, pid: process.pid, copiedAt: new Date().toISOString() }));
  console.log('READY');
  const stop = async () => { fs.rmSync(INFO, { force: true }); await to.end().catch(() => {}); await local.stop(); process.exit(0); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
  setInterval(() => to.query('SELECT 1').catch(() => {}), 60000);
})().catch((e) => { console.error('COPY FAILED:', e.code || '', String(e.sqlMessage || e.message).slice(0, 400)); process.exit(1); });
