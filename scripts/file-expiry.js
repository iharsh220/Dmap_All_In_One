'use strict';
/*
 * Item 60: project file expiry by hand.
 *   npm run files:expiry              dry run: lists what WOULD be deleted / warned (nothing changes)
 *   npm run files:expiry -- --apply   does it now (same as the daily job with files.expire_mode = 'on')
 *   ... -- --project <id>             only that project (work_requests.id)
 * Prints only counts, project numbers, file names and sizes (no secrets).
 */
const apply = process.argv.includes('--apply');
const pi = process.argv.indexOf('--project');
const workRequestId = pi > 0 ? Number(process.argv[pi + 1]) || undefined : undefined;
const svc = require('../backend/src/services/fileExpiry.service');
const db = require('../backend/src/config/database');
(async () => {
  const r = await svc.run({ mode: apply ? 'on' : 'dry_run', workRequestId });
  for (const t of r.summary.tenants) {
    console.log(`tenant ${t.tenant_id}: mode=${t.mode} (setting days=${t.days}, warn ${t.warn_days} days before)`);
    console.log(`  files past the limit: ${t.files_due} (${(t.bytes_due / 1048576).toFixed(1)} MB)${apply ? `, deleted now: ${t.expired}` : ''}`);
    for (const f of t.files) console.log(`    ${f.project}  ${f.name}  ${Math.round(Number(f.size || 0) / 1024)} KB`);
    if (t.files_due > t.files.length) console.log(`    ... and ${t.files_due - t.files.length} more`);
    console.log(`  projects to warn (expire within ${t.warn_days} days): ${t.projects_to_warn}${apply ? `, warned now: ${t.warned}` : ''} ${t.warn.join(', ')}`);
  }
  if (r.failed) console.log(`errors: ${JSON.stringify(r.summary.errors)}`);
  if (!apply) console.log('Dry run: nothing was changed. Add -- --apply to do it.');
  await db.close();
})().catch(async (e) => { console.error('FAILED:', e.message); try { await db.close(); } catch (_) { /* */ } process.exit(1); });
