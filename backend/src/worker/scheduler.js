'use strict';
/*
 * Runs scheduled_jobs (cron rows) - D-026.
 * - next_run_at is computed from cron_expression + timezone (utils/cron).
 * - When due: one scheduled_job_runs row with run_key = code + slot. The key
 *   is UNIQUE, so if two processes (API + cron worker) see the same slot,
 *   only one runs it. next_run_at moves on before the work starts.
 * - Missed slots (process was down) run once on the next tick, not N times.
 * - A new row (next_run_at NULL) is only scheduled, not run immediately.
 */
const os = require('os');
const crypto = require('crypto');
const { select, one, exec, insert, utc } = require('../utils/db');
const ctx = require('../utils/context');
const cron = require('../utils/cron');
const { parse } = require('../utils/time');
const audit = require('../services/audit.service');
const JOBS = require('./jobs');

const HOST = os.hostname().slice(0, 100);
const isDup = (e) => { const o = e.original || e.parent || e; return o.code === 'ER_DUP_ENTRY' || e.name === 'SequelizeUniqueConstraintError'; };

async function runJob(job, { slot, manual = false, byUserId = null, now = new Date() } = {}) {
  const fn = JOBS[job.code];
  if (!fn) return { skipped: 'no_handler' };
  const runKey = `${job.code}:${job.tenant_key}:${manual ? `manual:${crypto.randomUUID()}` : utc(slot)}`.slice(0, 100);
  let runId;
  try { runId = await insert('scheduled_job_runs', { scheduled_job_id: job.id, run_key: runKey, status: 'RUNNING', host: HOST }); } catch (e) {
    if (isDup(e)) return { skipped: 'already_running_elsewhere' };
    throw e;
  }
  await exec('UPDATE scheduled_jobs SET last_run_at = UTC_TIMESTAMP(3) WHERE id = ?', [job.id]);
  const started = Date.now();
  return ctx.run({ correlationId: ctx.newId(), tenantId: job.tenant_id || null, method: 'SCHEDULER', route: job.code, userId: byUserId }, async () => {
    try {
      const r = (await fn({ job, now })) || {};
      await exec(`UPDATE scheduled_job_runs SET status = ?, items_processed = ?, items_failed = ?, summary = ?, finished_at = UTC_TIMESTAMP(3),
                         duration_ms = ? WHERE id = ?`,
      [r.failed ? 'FAILED' : 'SUCCEEDED', r.processed || 0, r.failed || 0, JSON.stringify({ ...(r.summary || {}), manual, by_user_id: byUserId }),
        Date.now() - started, runId]);
      if (r.failed) await audit.logSafe('JOB.FAILED', { tenantId: job.tenant_id, actorType: 'scheduler', entityType: 'scheduled_job', entityId: job.id,
        outcome: 'failure', metadata: { code: job.code, failed: r.failed, processed: r.processed } });
      return { runId, ...r };
    } catch (e) {
      await exec(`UPDATE scheduled_job_runs SET status = 'FAILED', error_message = ?, finished_at = UTC_TIMESTAMP(3), duration_ms = ? WHERE id = ?`,
        [String(e.message).slice(0, 2000), Date.now() - started, runId]);
      await audit.logSafe('JOB.FAILED', { tenantId: job.tenant_id, actorType: 'scheduler', entityType: 'scheduled_job', entityId: job.id,
        outcome: 'failure', metadata: { code: job.code, error: String(e.message).slice(0, 300) } });
      await audit.logError(e, { level: 'error', source: 'scheduler' });
      return { runId, error: e.message };
    }
  });
}

async function tick(now = new Date()) {
  const jobs = await select('SELECT * FROM scheduled_jobs WHERE is_enabled = 1 ORDER BY id');
  const ran = [];
  for (const j of jobs) {
    if (!JOBS[j.code]) continue;
    const due = parse(j.next_run_at);
    if (!due) {
      await exec('UPDATE scheduled_jobs SET next_run_at = ? WHERE id = ? AND next_run_at IS NULL', [cron.next(j.cron_expression, now, j.timezone), j.id]);
      continue;
    }
    if (due > now) continue;
    // claim the slot: only the process that moves next_run_at runs it
    const claim = await exec('UPDATE scheduled_jobs SET next_run_at = ? WHERE id = ? AND next_run_at = ?',
      [cron.next(j.cron_expression, now, j.timezone), j.id, j.next_run_at]);
    if (!claim.affectedRows) continue;
    ran.push({ code: j.code, ...(await runJob(j, { slot: due, now })) });
  }
  return ran;
}

async function runNow(code, { tenantId = null, byUserId = null } = {}) {
  const job = await one('SELECT * FROM scheduled_jobs WHERE code = ? AND (tenant_id = ? OR tenant_id IS NULL) ORDER BY tenant_id IS NULL LIMIT 1', [code, tenantId]);
  if (!job) return null;
  return runJob(job, { manual: true, byUserId });
}

module.exports = { tick, runJob, runNow, JOBS };
