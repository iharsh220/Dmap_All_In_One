'use strict';
/*
 * Scheduled job handlers (scheduled_jobs.code -> function).
 * Each returns { processed, failed, summary } for scheduled_job_runs.
 * Platform-wide rows (tenant_id NULL) run for every active tenant.
 */
const { one, select, exec, tx } = require('../../utils/db');
const audit = require('../../services/audit.service');
const notify = require('../../services/notify.service');
const wf = require('../../services/workflow.service');
const outbox = require('../outbox');
const env = require('../../config/env');

// sp_purge_logs runs as DB_PURGE_USER when set (grants.TEMPLATE.sql: only that user has EXECUTE);
// without it (single cPanel user) the app connection is used.
let purgeDb = null;
async function callPurge(tenantId, table) {
  // sequelize returns CALL results in its own shape, so query() is used directly (not utils/db exec)
  if (!env.db.purgeUser || !env.db.purgePassword) {
    return require('../../config/database').query('CALL sp_purge_logs(?, ?, NULL)', { replacements: [tenantId, table] });
  }
  if (!purgeDb) {
    const { Sequelize } = require('sequelize');
    purgeDb = new Sequelize(env.db.name, env.db.purgeUser, env.db.purgePassword, { host: env.db.host, port: env.db.port,
      dialect: env.db.dialect, timezone: '+00:00', logging: false, pool: { max: 1, min: 0, idle: 5000 } });
  }
  return purgeDb.query('CALL sp_purge_logs(?, ?, NULL)', { replacements: [tenantId, table] });
}

const tenants = async (job) => (job.tenant_id ? [{ id: job.tenant_id }]
  : select("SELECT id FROM tenants WHERE status IN ('active','trial') AND deleted_at IS NULL ORDER BY id"));

// 'YYYY-MM-DD' of `now` in a time zone
const localDate = (now, timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

// legacy 00:01 job: ARTIST_ACCEPTED -> IN_PROGRESS when start_date <= today (IST)
async function taskAutoStart({ job, now }) {
  const today = localDate(now, job.timezone || 'Asia/Kolkata');
  let processed = 0; let failed = 0; const errors = [];
  for (const tn of await tenants(job)) {
    const due = await select(`SELECT id FROM tasks WHERE tenant_id = ? AND status = 'ARTIST_ACCEPTED' AND start_date IS NOT NULL
                                AND start_date <= ? AND deleted_at IS NULL ORDER BY id LIMIT 1000`, [tn.id, today]);
    for (const { id } of due) {
      try {
        await tx(async (t) => {
          const task = await one("SELECT * FROM tasks WHERE id = ? AND status = 'ARTIST_ACCEPTED' FOR UPDATE", [id], t);
          if (!task) return;
          const wr = await one('SELECT * FROM work_requests WHERE id = ?', [task.work_request_id], t);
          await wf.apply(t, { user: null, system: true, entityType: 'task', row: task, code: 'auto_start', workRequest: wr,
            entityLabel: `${task.task_no} ${task.title}`.slice(0, 255), divisionId: task.handling_division_id,
            handler: async () => ({ metadata: { job: 'task_auto_start', start_date: String(task.start_date) } }) });
        });
        processed++;
      } catch (e) { failed++; errors.push({ task_id: id, error: e.message.slice(0, 200) }); await audit.logError(e, { level: 'warn', source: 'scheduler' }); }
    }
  }
  return { processed, failed, summary: { today, errors: errors.slice(0, 20) } };
}

// daily reminder to PMT users with tasks waiting in PMT_REVIEW (legacy, disabled by default)
async function pmtReviewReminder({ job, now }) {
  let processed = 0;
  const day = localDate(now, job.timezone || 'Asia/Kolkata');
  for (const tn of await tenants(job)) {
    const rows = await select(`SELECT wr.requester_user_id AS uid, COUNT(*) AS n FROM tasks tk JOIN work_requests wr ON wr.id = tk.work_request_id
                                WHERE tk.tenant_id = ? AND tk.status = 'PMT_REVIEW' AND tk.deleted_at IS NULL GROUP BY wr.requester_user_id`, [tn.id]);
    for (const r of rows) {
      await tx((t) => notify.toUsers(t, { tenantId: tn.id, actorId: null, userIds: [r.uid], eventCode: 'PMT.REVIEW_PENDING_REMINDER',
        entityType: 'reminder', entityId: r.uid, version: day, title: `${r.n} item(s) are waiting for your review`,
        linkPath: '/tasks?status=PMT_REVIEW' }));
      processed++;
    }
  }
  return { processed, failed: 0, summary: { day } };
}

// grants past valid_to: close them (revoked_at = valid_to) and log ACCESS.GRANT_EXPIRED once
async function roleGrantExpiry() {
  const rows = await select(`SELECT g.id, g.tenant_id, g.user_id, g.scope_type, g.scope_id, g.valid_to, r.code AS role
                               FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
                              WHERE g.revoked_at IS NULL AND g.valid_to IS NOT NULL AND g.valid_to <= UTC_TIMESTAMP(3) LIMIT 1000`);
  for (const g of rows) {
    await tx(async (t) => {
      const res = await exec(`UPDATE user_role_scopes SET revoked_at = valid_to, revoke_reason = 'expired (valid_to reached)'
                               WHERE id = ? AND revoked_at IS NULL`, [g.id], t);
      if (!res.affectedRows) return;
      await audit.logEvent('ACCESS.GRANT_EXPIRED', { tenantId: g.tenant_id, actorType: 'scheduler', entityType: 'user', entityId: g.user_id,
        divisionId: g.scope_type === 'division' ? g.scope_id : null,
        before: { grant_id: g.id, role: g.role, scope_type: g.scope_type, scope_id: g.scope_id, valid_to: g.valid_to } }, t);
    });
  }
  return { processed: rows.length, failed: 0, summary: {} };
}

async function sessionCleanup() {
  const r = await exec(`UPDATE user_sessions SET revoked_at = expires_at, revoke_reason = 'expired'
                         WHERE revoked_at IS NULL AND expires_at <= UTC_TIMESTAMP(3)`);
  return { processed: r.affectedRows || 0, failed: 0, summary: {} };
}

async function idempotencyCleanup() {
  const r = await exec('DELETE FROM idempotency_keys WHERE expires_at < UTC_TIMESTAMP(3)');
  return { processed: r.affectedRows || 0, failed: 0, summary: {} };
}

// outbox needs no re-dispatch without Redis; the sweep frees rows of crashed workers and drains the backlog
async function outboxSweep() {
  const released = await outbox.releaseStale();
  let n = 0; let k;
  do { k = await outbox.drain(50); n += k; } while (k === 50 && n < 500);
  return { processed: n, failed: 0, summary: { released_stale: released } };
}

// CALL sp_purge_logs for every policy (append-only triggers allow deletes only inside the procedure)
async function logRetentionPurge({ job }) {
  const pols = await select(`SELECT tenant_id, log_table FROM log_retention_policies ${job.tenant_id ? 'WHERE tenant_id = ?' : ''} ORDER BY tenant_id, log_table`,
    job.tenant_id ? [job.tenant_id] : []);
  let processed = 0; let failed = 0; const errors = [];
  for (const p of pols) {
    try { await callPurge(p.tenant_id, p.log_table); processed++; } catch (e) {
      failed++; errors.push({ table: p.log_table, error: e.message.slice(0, 200) }); await audit.logError(e, { level: 'warn', source: 'scheduler' });
    }
  }
  const runs = await select(`SELECT log_table, rows_deleted, status FROM log_purge_runs WHERE started_at >= UTC_TIMESTAMP(3) - INTERVAL 1 HOUR ORDER BY id DESC LIMIT 50`);
  return { processed, failed, summary: { purged: runs.filter((r) => r.rows_deleted > 0), errors } };
}

module.exports = {
  task_auto_start: taskAutoStart,
  pmt_review_reminder: pmtReviewReminder,
  role_grant_expiry: roleGrantExpiry,
  session_cleanup: sessionCleanup,
  idempotency_cleanup: idempotencyCleanup,
  outbox_dispatch_sweep: outboxSweep,
  log_retention_purge: logRetentionPurge,
};
