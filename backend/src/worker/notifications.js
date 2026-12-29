'use strict';
/*
 * Outbox handler "notification.deliver": sends the email for one
 * notifications row. The in-app row (bell) already exists; this only decides
 * about email. Outcomes on notifications.status:
 *   SENT     - mail accepted by SMTP           (NOTIFICATION.SENT)
 *   SKIPPED  - inactive user / opted out / PMT in-app only (item 62/94) / bell only (item 94) / mail disabled / not in allow list /
 *              template switched off            (NOTIFICATION.SKIPPED + skip_reason)
 *   FAILED   - SMTP error: thrown so the outbox retries with back-off
 *              (NOTIFICATION.FAILED; NOTIFICATION.DEAD after the last try)
 * Every SMTP attempt is one notification_deliveries row (append-only),
 * with the address masked.
 */
const env = require('../config/env');
const { one, exec, insert } = require('../utils/db');
const audit = require('../services/audit.service');
const mail = require('../services/mail.service');
const cover = require('../services/cover.service');

// item 62 (user 2026-12-10) + item 94 (user 2026-12-14): the requester side (PMT + their leave backup) gets an EMAIL
// only for the important steps; every other step reaches the PMT in the app (bell) only. Managers and artists get every
// step by email, except the small ones in BELL_ONLY_EVENTS. Both lists can be changed without code in tenant_settings
// ('mail.pmt_email_events', 'mail.bell_only_events': JSON arrays of event codes).
const PMT_EMAIL_EVENTS = [
  'WORK_REQUEST.ACCEPTED', 'WORK_REQUEST.REJECTED', 'WORK_REQUEST.DEFERRED', 'WORK_REQUEST.TRANSFERRED', // request taken / returned / moved
  'REVIEW.MANAGER_APPROVED',                       // work (task or change) is ready for the PMT's review
  'CHANGE_REQUEST.REJECTED',                       // the manager did not take the asked change
  'ATTACHMENT.SHARED_WITH_PMT',                    // the manager shared files with the PMT
  'WORK_REQUEST.COMPLETED', 'WORK_REQUEST.CANCELLED', 'WORK_REQUEST.FILES_EXPIRING',
  'WORK_REQUEST.REOPENED', // a manager added work to a finished project: the window says that the requester gets an email
  'WORK_REQUEST.MANAGER_CHANGED', // item 99: the admin handed the project to a new manager
  'TASK.DEADLINE_CHANGED', 'RAW_FILE.SHARED', // item 105 (C9): a new delivery date, the raw file they asked for
  'WORK_REQUEST.DETAILS_CORRECTED', // item 152: the manager corrected the details of their request (what changed + why)
  'CHANGE_REQUEST.RAISED_BY_MANAGER', 'CHANGE_REQUEST.DISPUTE_DECIDED', 'REVIEW.EXTRA_DAYS_GIVEN']; // item 160: confirm a change the manager raised; the manager's decision after "not genuine"
// artist accepted the task: the manager sees it in the bell, no email (item 94); a pin on an image: bell only (item 84)
// item 105 (C9, user 2026-12-16): the bell for every action, an email only when someone has to act or a plan changes
const BELL_ONLY_EVENTS = ['TASK.ACCEPTED', 'ANNOTATION.CREATED', 'TASK.STARTED', 'TASK.ADDED', 'TASK.COMPLEXITY_CHANGED', 'TASK.UPDATED', 'TASK.DELETED', 'TASK.RESUMED', 'TASK.HOLD_EXTENDED',
  'WORK_REQUEST.UPDATED', 'WORK_REQUEST.RESUMED', 'WORK_REQUEST.HOLD_EXTENDED', 'CHANGE_REQUEST.ACCEPTED', 'ATTACHMENT.UPLOADED', 'SUBMISSION.CORRECTED', 'FEEDBACK.SUBMITTED',
  'RAW_FILE.OFFERED', 'RAW_FILE.OPENED', 'QC.ASKED', 'CHANGE_REQUEST.REQUESTER_CONFIRMED'];
const settings = require('../services/settings.service');
const listSetting = async (tenantId, key, fallback) => {
  const v = await settings.get(tenantId, key, null);
  return Array.isArray(v) ? v.map((x) => String(x).toUpperCase()) : fallback;
};
async function pmtInAppOnly(n, userId) {
  if (!n.work_request_id) return false;
  if ((await listSetting(n.tenant_id, 'mail.pmt_email_events', PMT_EMAIL_EVENTS)).includes(n.event_code)) return false;
  const w = await one('SELECT requester_user_id FROM work_requests WHERE id = ?', [n.work_request_id]);
  if (!w) return false;
  if (Number(w.requester_user_id) === Number(userId)) return true;
  return (await cover.backupsOf(w.requester_user_id)).map(Number).includes(Number(userId));
}
const bellOnly = async (n) => (await listSetting(n.tenant_id, 'mail.bell_only_events', BELL_ONLY_EVENTS)).includes(n.event_code);

async function deliver(job) {
  const p = typeof job.payload === 'string' ? JSON.parse(job.payload) : job.payload;
  const n = await one('SELECT * FROM notifications WHERE id = ?', [p.notification_id]);
  if (!n) return { skipped: 'notification_missing' };
  if (['SENT', 'SKIPPED'].includes(n.status)) return { skipped: 'already_done' };
  const u = await one('SELECT id, name, email, status, deleted_at FROM users WHERE id = ?', [n.recipient_user_id]);
  const ev = { tenantId: n.tenant_id, actorType: 'worker', entityType: 'notification', entityId: n.id,
    workRequestId: n.work_request_id, taskId: n.task_id };

  const skip = async (reason) => {
    await exec("UPDATE notifications SET status = 'SKIPPED', skip_reason = ? WHERE id = ?", [reason, n.id]);
    await audit.logSafe('NOTIFICATION.SKIPPED', { ...ev, metadata: { reason, event_code: n.event_code } });
    return { skipped: reason };
  };
  if (!u || u.status !== 'active' || u.deleted_at) return skip('inactive_user');
  const pref = await one("SELECT is_enabled FROM notification_preferences WHERE user_id = ? AND event_code = ? AND channel = 'email'", [u.id, n.event_code]);
  if (pref && !pref.is_enabled) return skip('opted_out');
  if (await pmtInAppOnly(n, u.id)) return skip('pmt_in_app_only');
  if (await bellOnly(n)) return skip('bell_only');
  { // item 91: this person is in the CC of the one email to the division team (no second email)
    const np0 = n.payload ? (typeof n.payload === 'string' ? JSON.parse(n.payload) : n.payload) : {};
    if (np0 && np0.email === 'in_cc') return skip('in_cc');
    if (np0 && np0.email === 'bell') return skip('bell_only'); // item 105 (C9): good to know, nothing to do
  }
  if (!env.mail.enabled) { require('../utils/startupStatus').mailSkipped(); return skip('mail_disabled'); }
  const to = String(u.email).toLowerCase();
  if (env.mail.allowList.length && !env.mail.allowList.includes(to)) return skip('not_in_allow_list');
  // optional CC (leave emails): the allow list applies to every address, the recipient is never repeated
  const np = n.payload ? (typeof n.payload === 'string' ? JSON.parse(n.payload) : n.payload) : {};
  const cc = [...new Set((np.cc || []).map((x) => String(x).trim().toLowerCase()))]
    .filter((x) => x && x !== to && (!env.mail.allowList.length || env.mail.allowList.includes(x)));

  // details shown in the email card (no artist names: D-016)
  const vars = await one(`SELECT wr.request_no, wr.title AS project, wr.brand, wr.priority, tk.task_no, tk.title AS task,
                                 DATE_FORMAT(COALESCE(${require('../services/deadline.service').ROUND_SQL('tk')}, IF(tk.id IS NULL, ${require('../utils/phase').wrDeadlineSql('wr')}, NULL)), '%d %b %Y') AS deadline, cr.change_no FROM notifications x
                            LEFT JOIN work_requests wr ON wr.id = x.work_request_id LEFT JOIN tasks tk ON tk.id = x.task_id
                            LEFT JOIN change_requests cr ON cr.id = x.change_request_id WHERE x.id = ?`, [n.id]);
  const msg = await mail.render(n, u, vars || {});
  if (!msg) return skip('template_inactive');

  const { c } = await one("SELECT COUNT(*) AS c FROM notification_deliveries WHERE notification_id = ? AND channel = 'email'", [n.id]); // item 163: push attempts count apart
  const attempt = Number(c) + 1;
  try {
    // item 213: screenshots of a reported issue go with the mail to the support team (stored files, never a path from outside)
    const files = [];
    for (const a of Array.isArray(np.attach) ? np.attach.slice(0, 3) : []) {
      try {
        const file = require('../services/attachment.service').storedPath(String(a.key || ''), 'support_file', null);
        if (require('fs').existsSync(file)) files.push({ filename: String(a.name || 'screenshot').slice(0, 120), path: file, contentType: a.mime || undefined });
      } catch (_) { /* a bad key is refused by storedPath (logged); the mail goes without it */ }
    }
    const r = await mail.send(to, msg, { cc, topic: mail.topicFor(n.event_code), files });
    await insert('notification_deliveries', { tenant_id: n.tenant_id, notification_id: n.id, attempt_no: attempt, channel: 'email',
      recipient_masked: mail.mask(to), provider: 'smtp', provider_message_id: r.messageId, status: 'SENT', duration_ms: r.durationMs });
    await exec("UPDATE notifications SET status = 'SENT', sent_at = UTC_TIMESTAMP(3), skip_reason = NULL WHERE id = ?", [n.id]);
    await audit.logSafe('NOTIFICATION.SENT', { ...ev, metadata: { event_code: n.event_code, attempt, to: mail.mask(to),
      ...(cc.length ? { cc: cc.map(mail.mask) } : {}) } });
    return { sent: true };
  } catch (e) {
    await insert('notification_deliveries', { tenant_id: n.tenant_id, notification_id: n.id, attempt_no: attempt, channel: 'email',
      recipient_masked: mail.mask(to), provider: 'smtp', status: 'FAILED', smtp_code: e.responseCode ? String(e.responseCode).slice(0, 10) : null,
      error_message: String(e.message || e).slice(0, 1000) }).catch(() => {});
    await exec("UPDATE notifications SET status = 'FAILED' WHERE id = ?", [n.id]);
    await audit.logSafe('NOTIFICATION.FAILED', { ...ev, outcome: 'failure', metadata: { event_code: n.event_code, attempt, smtp_code: e.responseCode || null } });
    throw e;
  }
}

async function onDead(job) {
  const p = typeof job.payload === 'string' ? JSON.parse(job.payload) : job.payload;
  await audit.logSafe('NOTIFICATION.DEAD', { tenantId: job.tenant_id, actorType: 'worker', entityType: 'notification',
    entityId: p.notification_id, outcome: 'failure', metadata: { outbox_job_id: job.id, attempts: job.attempts } });
}

module.exports = { deliver, onDead, PMT_EMAIL_EVENTS, BELL_ONLY_EVENTS };
