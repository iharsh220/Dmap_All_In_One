'use strict';
/*
 * Outbox worker (DB polling, no Redis needed - D-026).
 * claim(): picks due rows with SELECT ... FOR UPDATE SKIP LOCKED, so several
 * processes (API + cron worker) never take the same row.
 * Each attempt -> one job_runs row. Failure -> FAILED with back-off
 * (1, 2, 4, 8 ... max 60 min) until max_attempts, then DEAD (JOB.DEAD).
 * Rows stuck in PROCESSING (process crashed) are released by releaseStale().
 */
const os = require('os');
const { select, exec, insert, tx } = require('../utils/db');
const ctx = require('../utils/context');
const audit = require('../services/audit.service');
const notifications = require('./notifications');

const WORKER_ID = `${os.hostname()}:${process.pid}`.slice(0, 100);
const HANDLERS = { 'notification.deliver': notifications.deliver, 'push.deliver': (job) => require('../services/push.service').deliver(job) }; // item 163
const ON_DEAD = { 'notification.deliver': notifications.onDead };
const STALE_MINUTES = 10;

async function claim(limit) {
  return tx(async (t) => {
    // item 163 (user 2026-12-23): a process without push keys (e.g. a local copy on the same database) leaves push jobs
    // to the server that can send them, instead of closing them as "push off"
    const skipPush = !require('../services/push.service').configured();
    const rows = await select(`SELECT id FROM outbox_jobs WHERE status IN ('PENDING','FAILED') AND available_at <= UTC_TIMESTAMP(3)
                                ${skipPush ? "AND job_type <> 'push.deliver'" : ''}
                                ORDER BY priority, id LIMIT ? FOR UPDATE SKIP LOCKED`, [limit], t);
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id); const ph = ids.map(() => '?').join(',');
    await exec(`UPDATE outbox_jobs SET status = 'PROCESSING', locked_by = ?, locked_at = UTC_TIMESTAMP(3), attempts = attempts + 1
                 WHERE id IN (${ph})`, [WORKER_ID, ...ids], t);
    return select(`SELECT * FROM outbox_jobs WHERE id IN (${ph}) ORDER BY priority, id`, ids, t);
  });
}

const backoffMinutes = (attempt) => Math.min(2 ** Math.max(attempt - 1, 0), 60);

async function processOne(job) {
  return ctx.run({ correlationId: job.correlation_id || ctx.newId(), tenantId: job.tenant_id, method: 'WORKER', route: job.job_type }, async () => {
    const started = new Date();
    const runRow = (status, err) => insert('job_runs', { tenant_id: job.tenant_id, outbox_job_id: job.id, queue_name: 'outbox',
      job_name: job.job_type, attempt_no: job.attempts, worker_id: WORKER_ID, status, error_message: err ? String(err).slice(0, 2000) : null,
      started_at: started, finished_at: new Date(), duration_ms: Date.now() - started.getTime(), correlation_id: job.correlation_id || null });
    const handler = HANDLERS[job.job_type];
    try {
      if (!handler) { const e = new Error(`unknown job type ${job.job_type}`); e.permanent = true; throw e; }
      const result = await handler(job);
      await exec("UPDATE outbox_jobs SET status = 'DONE', processed_at = UTC_TIMESTAMP(3), last_error = NULL, locked_by = NULL, locked_at = NULL WHERE id = ?", [job.id]);
      await runRow('SUCCEEDED');
      return { id: job.id, ok: true, result };
    } catch (e) {
      const dead = e.permanent || job.attempts >= job.max_attempts;
      const msg = String(e.message || e).slice(0, 2000);
      if (dead) {
        await exec("UPDATE outbox_jobs SET status = 'DEAD', last_error = ?, locked_by = NULL, locked_at = NULL WHERE id = ?", [msg, job.id]);
        await runRow('DEAD', msg);
        await audit.logSafe('JOB.DEAD', { tenantId: job.tenant_id, actorType: 'worker', entityType: 'outbox_job', entityId: job.id,
          outcome: 'failure', metadata: { job_type: job.job_type, attempts: job.attempts, error: msg.slice(0, 300) } });
        if (ON_DEAD[job.job_type]) await ON_DEAD[job.job_type](job);
      } else {
        const wait = backoffMinutes(job.attempts);
        await exec(`UPDATE outbox_jobs SET status = 'FAILED', last_error = ?, available_at = UTC_TIMESTAMP(3) + INTERVAL ? MINUTE,
                           locked_by = NULL, locked_at = NULL WHERE id = ?`, [msg, wait, job.id]);
        await runRow('RETRY_SCHEDULED', msg);
        await audit.logSafe('JOB.FAILED', { tenantId: job.tenant_id, actorType: 'worker', entityType: 'outbox_job', entityId: job.id,
          outcome: 'failure', metadata: { job_type: job.job_type, attempt: job.attempts, retry_in_minutes: wait, error: msg.slice(0, 300) } });
      }
      await audit.logError(e, { level: dead ? 'error' : 'warn', source: 'worker' });
      return { id: job.id, ok: false, dead };
    }
  });
}

// one pass: claim a batch and process it; returns how many were handled
async function drain(limit = 20) {
  const jobs = await claim(limit);
  for (const j of jobs) await processOne(j);
  return jobs.length;
}

async function releaseStale() {
  const r = await exec(`UPDATE outbox_jobs SET status = 'FAILED', locked_by = NULL, locked_at = NULL, last_error = 'released: worker stopped while processing'
                         WHERE status = 'PROCESSING' AND locked_at < UTC_TIMESTAMP(3) - INTERVAL ? MINUTE`, [STALE_MINUTES]);
  return r.affectedRows || 0;
}

module.exports = { drain, claim, processOne, releaseStale, HANDLERS, WORKER_ID };
