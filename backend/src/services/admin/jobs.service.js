'use strict';
/*
 * Admin view of background work (docs/WORKERS.md):
 *   scheduled jobs + their runs, outbox rows + attempts, email deliveries,
 *   manual retry of a failed / dead outbox row, "run now" of a scheduled job.
 * Permissions: job.view / job.retry, tenant scope (D-022).
 * A tenant only ever sees and touches its own rows. Platform-wide jobs that
 * are not tenant-aware (session cleanup ...) can only be run by platform scope.
 */
const { one, select, exec } = require('../../utils/db');
const { E } = require('../../utils/errors');
const { checker, paging } = require('../../utils/validate');
const rbac = require('../rbac.service');
const audit = require('../audit.service');
const scheduler = require('../../worker/scheduler');

const TENANT_AWARE = new Set(['task_auto_start', 'pmt_review_reminder', 'deadline_alerts', 'pending_reminders', 'hold_check', 'log_retention_purge']);
const OUTBOX_STATUSES = ['PENDING', 'PROCESSING', 'DONE', 'FAILED', 'DEAD'];

const parseJson = (v) => { if (v == null) return null; if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch (_) { return v; } };

// ------------------------------------------------------------ scheduled jobs
async function listScheduled(actor) {
  await rbac.requireTenantScope(actor, 'job.view');
  const rows = await select(`SELECT j.id, j.tenant_id, j.code, j.description, j.cron_expression, j.timezone, j.is_enabled, j.last_run_at, j.next_run_at,
                                    r.status AS last_status, r.items_processed AS last_processed, r.items_failed AS last_failed,
                                    r.error_message AS last_error, r.duration_ms AS last_duration_ms
                               FROM scheduled_jobs j
                               LEFT JOIN scheduled_job_runs r ON r.id = (SELECT MAX(id) FROM scheduled_job_runs x WHERE x.scheduled_job_id = j.id)
                              WHERE j.tenant_id IS NULL OR j.tenant_id = ? ORDER BY j.id`, [actor.tenantId]);
  return { items: rows.map((j) => ({ ...j, is_enabled: Boolean(j.is_enabled), platformWide: j.tenant_id == null,
    tenantAware: TENANT_AWARE.has(j.code), hasHandler: Boolean(scheduler.JOBS[j.code]) })) };
}

async function scheduledJob(actor, id) {
  const j = await one('SELECT * FROM scheduled_jobs WHERE id = ? AND (tenant_id IS NULL OR tenant_id = ?)', [id, actor.tenantId]);
  if (!j) throw E.notFound('Scheduled job');
  return j;
}

async function listRuns(actor, id, q = {}) {
  await rbac.requireTenantScope(actor, 'job.view');
  await scheduledJob(actor, id);
  const { limit, offset } = paging(q);
  const [{ total }] = await select('SELECT COUNT(*) AS total FROM scheduled_job_runs WHERE scheduled_job_id = ?', [id]);
  const items = await select(`SELECT id, run_key, status, items_processed, items_failed, summary, error_message, host, started_at, finished_at, duration_ms
                                FROM scheduled_job_runs WHERE scheduled_job_id = ? ORDER BY id DESC LIMIT ? OFFSET ?`, [id, limit, offset]);
  return { items: items.map((r) => ({ ...r, summary: parseJson(r.summary) })), total, limit, offset };
}

async function runNow(actor, id, b = {}) {
  const grant = await rbac.requireTenantScope(actor, 'job.retry', { resourceType: 'scheduled_job', resourceId: id });
  const j = await scheduledJob(actor, id);
  if (!scheduler.JOBS[j.code]) throw E.unprocessable('This job has no handler', 'NO_HANDLER');
  const platform = grant.scope_type === 'platform';
  if (!TENANT_AWARE.has(j.code) && !platform) {
    throw E.forbidden('Only a platform admin can run this platform-wide job', { code: 'SECURITY.SCOPE_VIOLATION', permissionCode: 'job.retry',
      resourceType: 'scheduled_job', resourceId: id });
  }
  // a tenant admin runs a tenant-aware job for their own tenant only
  const job = TENANT_AWARE.has(j.code) && !j.tenant_id ? { ...j, tenant_id: actor.tenantId } : j;
  await audit.logEvent('JOB.RETRIED_MANUALLY', { roleCode: grant.role_code, scopeType: grant.scope_type, scopeId: grant.scope_id,
    entityType: 'scheduled_job', entityId: j.id, reason: b.reason ? String(b.reason).slice(0, 255) : null,
    metadata: { action: 'run_now', code: j.code, for_tenant: job.tenant_id || 'all' } });
  const r = await scheduler.runJob(job, { manual: true, byUserId: actor.id });
  return { code: j.code, runId: r.runId || null, processed: r.processed || 0, failed: r.failed || 0, error: r.error || null,
    skipped: r.skipped || null, summary: r.summary || null };
}

// ------------------------------------------------------------ outbox
function outboxShape(r) {
  return { id: r.id, jobType: r.job_type, aggregateType: r.aggregate_type, aggregateId: r.aggregate_id, payload: parseJson(r.payload),
    status: r.status, priority: r.priority, attempts: r.attempts, maxAttempts: r.max_attempts, availableAt: r.available_at,
    lockedBy: r.locked_by, lastError: r.last_error, correlationId: r.correlation_id, createdAt: r.created_at, processedAt: r.processed_at };
}

async function listOutbox(actor, q = {}) {
  await rbac.requireTenantScope(actor, 'job.view');
  const { limit, offset } = paging(q);
  const where = ['tenant_id = ?']; const p = [actor.tenantId];
  if (q.status) {
    const st = String(q.status).toUpperCase().split(',').filter((s) => OUTBOX_STATUSES.includes(s));
    if (!st.length) throw E.badRequest('Invalid filter', [`status: one of ${OUTBOX_STATUSES.join(', ')}`]);
    where.push(`status IN (${st.map(() => '?').join(',')})`); p.push(...st);
  }
  if (q.jobType) { where.push('job_type = ?'); p.push(String(q.jobType).slice(0, 80)); }
  const w = where.join(' AND ');
  const [{ total }] = await select(`SELECT COUNT(*) AS total FROM outbox_jobs WHERE ${w}`, p);
  const rows = await select(`SELECT * FROM outbox_jobs WHERE ${w} ORDER BY id DESC LIMIT ? OFFSET ?`, [...p, limit, offset]);
  const counts = await select('SELECT status, COUNT(*) AS n FROM outbox_jobs WHERE tenant_id = ? GROUP BY status', [actor.tenantId]);
  return { items: rows.map(outboxShape), total, limit, offset,
    counts: Object.fromEntries(OUTBOX_STATUSES.map((s) => [s, Number((counts.find((c) => c.status === s) || {}).n || 0)])) };
}

async function getOutbox(actor, id) {
  await rbac.requireTenantScope(actor, 'job.view');
  const r = await one('SELECT * FROM outbox_jobs WHERE id = ? AND tenant_id = ?', [id, actor.tenantId]);
  if (!r) throw E.notFound('Outbox job');
  const runs = await select(`SELECT id, attempt_no, worker_id, status, error_message, started_at, finished_at, duration_ms
                               FROM job_runs WHERE outbox_job_id = ? ORDER BY id`, [id]);
  let deliveries = [];
  if ((r.job_type === 'notification.deliver' || r.job_type === 'push.deliver') && r.aggregate_id) { // item 163: push attempts too
    deliveries = await select(`SELECT channel, attempt_no, recipient_masked, provider, provider_message_id, status, smtp_code, error_message, duration_ms, attempted_at
                                 FROM notification_deliveries WHERE notification_id = ? AND channel = ? ORDER BY attempt_no`,
    [r.aggregate_id, r.job_type === 'push.deliver' ? 'push' : 'email']);
  }
  return { ...outboxShape(r), runs, deliveries };
}

async function retryOutbox(actor, id, b = {}) {
  checker('request').str(b.reason, 'reason', { max: 255 }).done();
  const grant = await rbac.requireTenantScope(actor, 'job.retry', { resourceType: 'outbox_job', resourceId: id });
  const r = await one('SELECT * FROM outbox_jobs WHERE id = ? AND tenant_id = ?', [id, actor.tenantId]);
  if (!r) throw E.notFound('Outbox job');
  if (!['FAILED', 'DEAD'].includes(r.status)) throw E.conflict(`Only FAILED or DEAD jobs can be retried (this one is ${r.status})`, 'NOT_RETRYABLE');
  // fresh set of attempts, due now; the worker picks it up on its next pass
  const res = await exec(`UPDATE outbox_jobs SET status = 'PENDING', attempts = 0, available_at = UTC_TIMESTAMP(3), locked_by = NULL, locked_at = NULL
                           WHERE id = ? AND status IN ('FAILED','DEAD')`, [id]);
  if (!res.affectedRows) throw E.conflict('The job changed meanwhile, reload', 'STALE');
  if (r.job_type === 'notification.deliver' && r.aggregate_id) {
    await exec("UPDATE notifications SET status = 'QUEUED' WHERE id = ? AND status = 'FAILED'", [r.aggregate_id]);
  }
  await audit.logEvent('JOB.RETRIED_MANUALLY', { roleCode: grant.role_code, scopeType: grant.scope_type, scopeId: grant.scope_id,
    entityType: 'outbox_job', entityId: r.id, reason: b.reason ? String(b.reason).trim() : null,
    before: { status: r.status, attempts: r.attempts, last_error: r.last_error ? String(r.last_error).slice(0, 300) : null },
    after: { status: 'PENDING', attempts: 0 }, metadata: { action: 'retry', job_type: r.job_type } });
  return { id: r.id, status: 'PENDING' };
}

// ------------------------------------------------------------ email deliveries
async function listDeliveries(actor, q = {}) {
  await rbac.requireTenantScope(actor, 'job.view');
  const { limit, offset } = paging(q);
  const where = ['d.tenant_id = ?']; const p = [actor.tenantId];
  if (q.status) { where.push('d.status = ?'); p.push(String(q.status).toUpperCase()); }
  if (q.notificationId) { where.push('d.notification_id = ?'); p.push(Number(q.notificationId)); }
  const w = where.join(' AND ');
  const [{ total }] = await select(`SELECT COUNT(*) AS total FROM notification_deliveries d WHERE ${w}`, p);
  const items = await select(`SELECT d.id, d.notification_id, n.event_code, n.title, d.attempt_no, d.recipient_masked, d.provider, d.provider_message_id,
                                     d.status, d.smtp_code, d.error_message, d.duration_ms, d.attempted_at
                                FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id
                               WHERE ${w} ORDER BY d.id DESC LIMIT ? OFFSET ?`, [...p, limit, offset]);
  return { items, total, limit, offset };
}

module.exports = { listScheduled, listRuns, runNow, listOutbox, getOutbox, retryOutbox, listDeliveries, TENANT_AWARE };
