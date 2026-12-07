'use strict';
/*
 * After the legacy "uploads" folder was copied to <UPLOAD_DIR>/legacy/ (docs/MIGRATION-RUN.md):
 * checks that every migrated attachment (source = 'migration') has its file on disk.
 *
 *   npm run migrate:check-files            report only (nothing is written)
 *   npm run migrate:check-files -- --record  also writes one migration_issues row (missing_file)
 *                                            per missing file (skips rows already reported)
 *
 * Prints counts and up to 20 example paths. Never prints secrets.
 */
const fs = require('fs');
const path = require('path');
const env = require('../backend/src/config/env');
const { select, exec, sequelize } = require('../backend/src/utils/db');

async function main() {
  const record = process.argv.includes('--record');
  const root = path.resolve(env.uploadDir);
  const rows = await select(`SELECT a.id, a.storage_key, m.legacy_table, m.legacy_id
                               FROM attachments a
                               LEFT JOIN legacy_id_mappings m ON m.target_table = 'attachments' AND m.target_id = a.id
                              WHERE a.source = 'migration' AND a.deleted_at IS NULL`);
  const missing = [];
  for (const r of rows) {
    const file = path.resolve(root, r.storage_key);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) missing.push(r);
  }
  console.log(`Upload folder: ${root}`);
  console.log(`Migrated file records: ${rows.length}, found: ${rows.length - missing.length}, missing: ${missing.length}`);
  missing.slice(0, 20).forEach((r) => console.log(`  missing: ${r.storage_key}`));

  if (record && missing.length) {
    const run = await select('SELECT id FROM migration_runs ORDER BY id DESC LIMIT 1');
    if (!run.length) throw new Error('No migration_runs row: run the migration SQL first');
    let added = 0;
    for (const r of missing) {
      const res = await exec(`INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
                              SELECT ?, ?, ?, 'missing_file', 'warning', 'document_path', ?, 'File not found in the upload folder after the copy', 'pending'
                               WHERE NOT EXISTS (SELECT 1 FROM migration_issues x WHERE x.legacy_table = ? AND x.legacy_id = ? AND x.issue_type = 'missing_file')`,
      [run[0].id, r.legacy_table || 'attachments', r.legacy_id || r.id, String(r.storage_key).slice(0, 500), r.legacy_table || 'attachments', r.legacy_id || r.id]);
      added += res.affectedRows || 0;
    }
    console.log(`migration_issues rows added: ${added}`);
  }
  await sequelize.close();
  process.exitCode = missing.length ? 2 : 0;
}

main().catch(async (e) => {
  console.error(`check-legacy-files failed: ${e.message}`);
  try { await sequelize.close(); } catch (_) { /* ignore */ }
  process.exitCode = 1;
});
