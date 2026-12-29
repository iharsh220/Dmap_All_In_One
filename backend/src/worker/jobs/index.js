'use strict';
/*
 * Scheduled job handlers (scheduled_jobs.code -> function).
 * Each returns { processed, failed, summary } for scheduled_job_runs.
 * Platform-wide rows (tenant_id NULL) run for every active tenant.
 */
const { one, select, exec, tx } = require('../../utils/db');
const audit = require('../../services/audit.service');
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

const { tenants, localDate } = require('./common');
const alerts = require('./alerts');

// item 212: auto start is OFF. The artist starts the task by hand ("Start work"), also after the planned start date.
// The 00:01 job still runs (and is logged in scheduled_job_runs) but moves no task. Set AUTO_START_ON = true to bring it back.
const AUTO_START_ON = false;

// legacy 00:01 job: ARTIST_ACCEPTED -> IN_PROGRESS when start_date <= today (IST)
async function taskAutoStart({ job, now }) {
  const today = localDate(now, job.timezone || 'Asia/Kolkata');
  if (!AUTO_START_ON) return { processed: 0, failed: 0, summary: { today, skipped: 'auto start is off: the artist starts the task by hand (item 212)' } };
  let processed = 0; let failed = 0; let skippedLinked = 0; const errors = [];
  for (const tn of await tenants(job)) {
    // item 68: a change round has its own planned start (task_revisions); round 1 uses the task's
    const due = await select(`SELECT t.id FROM tasks t LEFT JOIN task_revisions r ON r.id = t.current_revision_id
                               WHERE t.tenant_id = ? AND t.status = 'ARTIST_ACCEPTED' AND t.deleted_at IS NULL
                                 AND COALESCE(IF(t.current_revision_no > 1, r.start_date, t.start_date), '9999-12-31') <= ?
                               ORDER BY t.id LIMIT 1000`, [tn.id, today]);
    for (const { id } of due) {
      try {
        await tx(async (t) => {
          const task = await one("SELECT * FROM tasks WHERE id = ? AND status = 'ARTIST_ACCEPTED' FOR UPDATE", [id], t);
          if (!task) return;
          if ((await require('../../services/links.service').blocked(task.id, t)).length) { skippedLinked++; return; } // item 73: waits for linked work
          const wr = await one('SELECT * FROM work_requests WHERE id = ?', [task.work_request_id], t);
          await wf.apply(t, { user: null, system: true, entityType: 'task', row: task, code: 'auto_start', workRequest: wr,
            entityLabel: `${task.task_no} ${task.title}`.slice(0, 255), divisionId: task.handling_division_id,
            handler: async () => { const s = await require('../../services/task.service').roundStarted(t, task);
              return { patch: s.patch, metadata: { job: 'task_auto_start', ...s.metadata } }; } });
        });
        processed++;
      } catch (e) { failed++; errors.push({ task_id: id, error: e.message.slice(0, 200) }); await audit.logError(e, { level: 'warn', source: 'scheduler' }); }
    }
  }
  return { processed, failed, summary: { today, waiting_for_linked_work: skippedLinked, errors: errors.slice(0, 20) } };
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
  // item 170: a remembered session ends at refresh_expires_at (its access token is renewed by the app)
  const r = await exec(`UPDATE user_sessions SET revoked_at = GREATEST(expires_at, COALESCE(refresh_expires_at, expires_at)), revoke_reason = 'expired'
                         WHERE revoked_at IS NULL AND expires_at <= UTC_TIMESTAMP(3)
                           AND (refresh_expires_at IS NULL OR refresh_expires_at <= UTC_TIMESTAMP(3))`);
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
  pmt_review_reminder: alerts.pmtReviewReminder, // items 33-35: jobs/alerts.js
  deadline_alerts: alerts.deadlineAlerts,
  pending_reminders: alerts.pendingReminders,
  hold_check: alerts.holdCheck, // item 45
  artist_overdue_weekly: alerts.artistOverdueWeekly, // item 75
  daily_digest: alerts.dailyDigest, // item 80
  monthly_summary: alerts.monthlySummary, // item 179
  sla_alerts: alerts.slaAlerts, // item 82
  file_expiry: (a) => require('../../services/fileExpiry.service').run(a), // item 60
  scheduled_requests: (a) => require('./scheduledRequests')(a), // item 144
  role_grant_expiry: roleGrantExpiry,
  session_cleanup: sessionCleanup,
  idempotency_cleanup: idempotencyCleanup,
  upload_cleanup: () => require('../../services/chunkUpload.service').cleanup(), // item 191
  outbox_dispatch_sweep: outboxSweep,
  log_retention_purge: logRetentionPurge,
};
