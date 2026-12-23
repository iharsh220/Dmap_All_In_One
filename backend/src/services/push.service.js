'use strict';
/*
 * Item 163 (user 2026-12-23): D-Map as an app (PWA) + push alerts on phone and computer.
 * Every bell notification is also sent as a push alert to each device where the person turned alerts on.
 *
 *   GET    /me/push                 -> { available, publicKey, devices }
 *   POST   /me/push/subscribe       { subscription: { endpoint, keys: { p256dh, auth } }, label }
 *   POST   /me/push/unsubscribe     { endpoint, reason: 'turned_off' | 'signed_out' }
 *   DELETE /me/push/devices/:id     (Profile: remove a device from the list)
 *   POST   /me/push/test            (Profile: send a test alert to my devices)
 *   outbox job 'push.deliver'       (worker: one bell notification -> every device of the person)
 *
 * Push is sent only when PUSH_DELIVERY_ENABLED=true + VAPID keys in .env AND tenant setting push.enabled is not false.
 * Safety: the push address must belong to a known push service (Google, Mozilla, Apple, Microsoft), so the server never
 * calls any other address. The address itself is never logged (only the device name and the push service host).
 * Logged: PUSH.SUBSCRIBED / UNSUBSCRIBED / SENT / FAILED / EXPIRED / TEST_SENT, and every device attempt in
 * notification_deliveries (channel 'push').
 */
const crypto = require('crypto');
const env = require('../config/env');
const { one, select, exec, insert } = require('../utils/db');
const { E } = require('../utils/errors');
const audit = require('./audit.service');
const settings = require('./settings.service');

// push services of the browsers (Chrome / Edge / Firefox / Safari incl. iPhone)
const HOSTS = [/(^|\.)googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];
const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;
const MAX_AGE_HOURS = 24; // an alert older than this is not sent any more (the bell has it)

// the worker / tests can swap the transport (tests never reach a real push service)
const transport = { send: (sub, data, opts) => require('web-push').sendNotification(sub, data, opts) };

const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const subject = () => env.push.subject || env.frontendUrl || '';
const configured = () => Boolean(env.push.enabled && env.push.publicKey && env.push.privateKey && subject());
async function ready(tenantId) {
  if (!configured()) return false;
  const v = await settings.get(tenantId, 'push.enabled', true);
  return v !== false && v !== 'false';
}

function hostOf(endpoint) {
  try {
    const u = new URL(endpoint);
    if (u.protocol !== 'https:') return null;
    const h = u.hostname.toLowerCase();
    return HOSTS.some((re) => re.test(h)) ? h : null;
  } catch (_) { return null; }
}
const label = (v) => String(v || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 120) || 'Browser';

// GET /me/push
async function status(user) {
  const available = await ready(user.tenantId);
  const devices = await select(`SELECT id, device_label AS label, push_host AS host, endpoint_hash, created_at, last_success_at
                                  FROM push_subscriptions WHERE user_id = ? AND revoked_at IS NULL ORDER BY id DESC`, [user.id]);
  return { available, publicKey: available ? env.push.publicKey : null, devices };
}

// POST /me/push/subscribe
async function subscribe(user, b = {}) {
  if (!(await ready(user.tenantId))) throw E.unprocessable('Push alerts are not switched on for D-Map yet.', 'PUSH_NOT_AVAILABLE');
  const s = b.subscription || {};
  const endpoint = String(s.endpoint || '');
  const keys = s.keys || {};
  const p256dh = String(keys.p256dh || ''); const auth = String(keys.auth || '');
  const host = hostOf(endpoint);
  const bad = [];
  if (!endpoint || endpoint.length > 1000 || !host) bad.push('subscription.endpoint must be the push address of a browser push service');
  if (!B64URL.test(p256dh) || p256dh.length > 255) bad.push('subscription.keys.p256dh is not valid');
  if (!B64URL.test(auth) || auth.length > 100) bad.push('subscription.keys.auth is not valid');
  if (bad.length) throw E.badRequest('Invalid request', bad);
  const h = hash(endpoint); const name = label(b.label);
  const old = await one('SELECT id, user_id, revoked_at FROM push_subscriptions WHERE endpoint_hash = ?', [h]);
  let id;
  if (old) {
    id = old.id;
    await exec(`UPDATE push_subscriptions SET tenant_id = ?, user_id = ?, endpoint = ?, p256dh = ?, auth_key = ?, device_label = ?, push_host = ?,
                       revoked_at = NULL, revoke_reason = NULL, fail_count = 0, last_error = NULL WHERE id = ?`,
    [user.tenantId, user.id, endpoint, p256dh, auth, name, host, id]);
    if (Number(old.user_id) === Number(user.id) && !old.revoked_at) return { id, changed: false };
    if (Number(old.user_id) !== Number(user.id) && !old.revoked_at) { // the same browser, now another person signed in
      await audit.logEvent('PUSH.UNSUBSCRIBED', { entityType: 'push_subscription', entityId: id, actorType: 'system',
        before: { user_id: Number(old.user_id) }, after: { reason: 'moved_to_other_user', device: name, host } });
    }
  } else {
    id = await insert('push_subscriptions', { tenant_id: user.tenantId, user_id: user.id, endpoint, endpoint_hash: h, p256dh, auth_key: auth,
      device_label: name, push_host: host });
  }
  await audit.logEvent('PUSH.SUBSCRIBED', { entityType: 'push_subscription', entityId: id, after: { device: name, host } });
  return { id, changed: true };
}

async function revoke(user, row, reason) {
  await exec('UPDATE push_subscriptions SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = ? WHERE id = ? AND revoked_at IS NULL', [reason, row.id]);
  await audit.logEvent('PUSH.UNSUBSCRIBED', { entityType: 'push_subscription', entityId: row.id,
    after: { reason, device: row.device_label, host: row.push_host } });
}

// POST /me/push/unsubscribe { endpoint, reason }
async function unsubscribe(user, b = {}) {
  const endpoint = String(b.endpoint || '');
  if (!endpoint) throw E.badRequest('Invalid request', ['endpoint is required']);
  const reason = b.reason === 'signed_out' ? 'signed_out' : 'turned_off';
  const row = await one('SELECT id, device_label, push_host FROM push_subscriptions WHERE endpoint_hash = ? AND user_id = ? AND revoked_at IS NULL', [hash(endpoint), user.id]);
  if (!row) return { removed: false };
  await revoke(user, row, reason);
  return { removed: true };
}

// DELETE /me/push/devices/:id
async function removeDevice(user, id) {
  const row = await one('SELECT id, device_label, push_host FROM push_subscriptions WHERE id = ? AND user_id = ? AND revoked_at IS NULL', [Number(id) || 0, user.id]);
  if (!row) throw E.notFound('Device');
  await revoke(user, row, 'removed');
  return { removed: true };
}

// one device; returns { ok, code, error, ms, gone }
async function sendTo(sub, data, tenantId) {
  const started = Date.now();
  try {
    await transport.send({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth_key } }, JSON.stringify(data), {
      TTL: MAX_AGE_HOURS * 3600, urgency: 'normal', timeout: 15000,
      vapidDetails: { subject: subject(), publicKey: env.push.publicKey, privateKey: env.push.privateKey } });
    await exec('UPDATE push_subscriptions SET last_success_at = UTC_TIMESTAMP(3), fail_count = 0, last_error = NULL WHERE id = ?', [sub.id]);
    return { ok: true, ms: Date.now() - started };
  } catch (e) {
    const code = e && e.statusCode ? Number(e.statusCode) : null;
    const error = String((e && (e.body || e.message)) || e).replace(/\s+/g, ' ').slice(0, 250);
    const gone = code === 404 || code === 410;
    if (gone) {
      await exec("UPDATE push_subscriptions SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = 'expired', last_error = ? WHERE id = ? AND revoked_at IS NULL", [error, sub.id]);
      await audit.logSafe('PUSH.EXPIRED', { tenantId, actorType: 'system', entityType: 'push_subscription', entityId: sub.id,
        metadata: { device: sub.device_label, host: sub.push_host, status: code } });
    } else {
      await exec('UPDATE push_subscriptions SET fail_count = fail_count + 1, last_error = ? WHERE id = ?', [error, sub.id]);
    }
    return { ok: false, code, error, gone, ms: Date.now() - started };
  }
}

const activeSubs = (userId) => select(`SELECT id, endpoint, p256dh, auth_key, device_label, push_host FROM push_subscriptions
                                         WHERE user_id = ? AND revoked_at IS NULL ORDER BY id`, [userId]);

// POST /me/push/test
async function test(user) {
  if (!(await ready(user.tenantId))) throw E.unprocessable('Push alerts are not switched on for D-Map yet.', 'PUSH_NOT_AVAILABLE');
  const subs = await activeSubs(user.id);
  if (!subs.length) throw E.unprocessable('Turn on alerts on this device first.', 'NO_DEVICE');
  let sent = 0; let failed = 0;
  for (const s of subs) { const r = await sendTo(s, { title: 'D-Map test alert', body: 'Alerts work on this device.', path: '/profile#alerts', tag: 'dmap-test' }, user.tenantId); if (r.ok) sent += 1; else failed += 1; }
  await audit.logEvent('PUSH.TEST_SENT', { entityType: 'user', entityId: user.id, after: { devices: subs.length, sent, failed } });
  return { devices: subs.length, sent, failed };
}

// notify.service: queue a push for this bell row? (only when push is on and the person has a device)
async function wanted(t, tenantId, userId) {
  if (!(await ready(tenantId))) return false;
  const r = await select('SELECT id FROM push_subscriptions WHERE user_id = ? AND revoked_at IS NULL LIMIT 1', [userId], t);
  return r.length > 0;
}

const plain = (s) => String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

// item 163 (user 2026-12-23): the alert shows WHAT work came first, then what happened, the IDs, the date, priority and who did it.
//   title: task name (or project name)
//   body : what happened / TK-… · WR-… project / Due … · High priority · by … / extra text of the bell row
// The requester side never sees an artist's name (D-016): "by the creative team".
const BOSS = ['MANAGER', 'CREATIVE_LEAD', 'CREATIVE_HEAD', 'TENANT_ADMIN', 'SUPER_ADMIN', 'PMT'];
async function details(n) {
  const v = await one(`SELECT wr.request_no, wr.title AS project, wr.priority, wr.requester_user_id, tk.task_no, tk.title AS task, cr.change_no,
                              DATE_FORMAT(COALESCE(${require('./deadline.service').ROUND_SQL('tk')}, IF(tk.id IS NULL, ${require('../utils/phase').wrDeadlineSql('wr')}, NULL)), '%d %b %Y') AS due
                         FROM notifications x LEFT JOIN work_requests wr ON wr.id = x.work_request_id LEFT JOIN tasks tk ON tk.id = x.task_id
                         LEFT JOIN change_requests cr ON cr.id = x.change_request_id WHERE x.id = ?`, [n.id]);
  const title = plain(n.title); const extra = plain(n.body);
  if (!v || (!v.task && !v.project)) return { title: title.slice(0, 120) || 'D-Map', body: extra.slice(0, 300) };
  const name = plain(v.task || v.project);
  // "New task for you: TK-0012 Banner" -> "New task for you"; a full sentence stays as it is
  const cut = title.indexOf(': ');
  const tail = cut > 0 ? title.slice(cut + 2) : '';
  const what = cut > 0 && [v.task_no, v.request_no, name].some((x) => x && tail.includes(x)) ? title.slice(0, cut) : title;
  const ids = [v.task_no ? `${v.task_no}${v.change_no ? ` · Change ${v.change_no}` : ''}` : null,
    v.request_no ? `${v.request_no}${v.task ? ` ${plain(v.project)}` : ''}` : null].filter(Boolean).join(' · ');
  let by = null;
  const a = n.correlation_id ? await one(`SELECT actor_user_id, actor_name, actor_role_code FROM audit_logs
                                            WHERE correlation_id = ? AND actor_type = 'user' AND actor_user_id IS NOT NULL ORDER BY id LIMIT 1`, [n.correlation_id]) : null;
  if (a && Number(a.actor_user_id) !== Number(n.recipient_user_id)) {
    let requesterSide = Number(v.requester_user_id) === Number(n.recipient_user_id);
    if (!requesterSide && v.requester_user_id) requesterSide = (await require('./cover.service').backupsOf(v.requester_user_id)).map(Number).includes(Number(n.recipient_user_id));
    by = requesterSide && !BOSS.includes(String(a.actor_role_code || '').toUpperCase()) ? 'by the creative team' : (a.actor_name ? `by ${plain(a.actor_name)}` : null);
  }
  const meta = [v.due ? `Due ${v.due}` : null, ['high', 'critical'].includes(v.priority) ? `${v.priority === 'high' ? 'High' : 'Critical'} priority` : null, by].filter(Boolean).join(' · ');
  const lines = [what.slice(0, 160), ids.slice(0, 160), meta, extra && extra !== what ? extra.slice(0, 200) : null].filter(Boolean);
  return { title: name.slice(0, 120), body: lines.join('\n').slice(0, 600) };
}

// outbox handler 'push.deliver'
async function deliver(job) {
  const p = typeof job.payload === 'string' ? JSON.parse(job.payload) : job.payload;
  const n = await one(`SELECT id, tenant_id, recipient_user_id, event_code, title, body, link_path, work_request_id, task_id, read_at, cleared_at, correlation_id,
                              TIMESTAMPDIFF(HOUR, created_at, UTC_TIMESTAMP(3)) AS age_h FROM notifications WHERE id = ?`, [p.notification_id]);
  if (!n) return { skipped: 'notification_missing' };
  if (!(await ready(n.tenant_id))) return { skipped: 'push_off' };
  if (n.read_at || n.cleared_at) return { skipped: 'already_read' };
  if (Number(n.age_h) >= MAX_AGE_HOURS) return { skipped: 'too_old' };
  const u = await one('SELECT status, deleted_at FROM users WHERE id = ?', [n.recipient_user_id]);
  if (!u || u.status !== 'active' || u.deleted_at) return { skipped: 'inactive_user' };
  const subs = await activeSubs(n.recipient_user_id);
  if (!subs.length) return { skipped: 'no_device' };
  const d = await details(n);
  const data = { id: Number(n.id), title: d.title || 'D-Map', body: d.body, path: n.link_path || '/', tag: `dmap-${n.id}` };
  const ev = { tenantId: n.tenant_id, actorType: 'worker', entityType: 'notification', entityId: n.id, workRequestId: n.work_request_id, taskId: n.task_id };
  const { c } = await one("SELECT COUNT(*) AS c FROM notification_deliveries WHERE notification_id = ? AND channel = 'push'", [n.id]);
  let attempt = Number(c); let sent = 0; let retry = 0; const failedOn = [];
  for (const s of subs) {
    const r = await sendTo(s, data, n.tenant_id);
    attempt += 1;
    await insert('notification_deliveries', { tenant_id: n.tenant_id, notification_id: n.id, attempt_no: attempt, channel: 'push',
      recipient_masked: `${s.device_label || 'Browser'} (${s.push_host || '?'})`.slice(0, 190), provider: 'webpush', status: r.ok ? 'SENT' : 'FAILED',
      smtp_code: r.code ? String(r.code).slice(0, 10) : null, error_message: r.ok ? null : r.error, duration_ms: r.ms });
    if (r.ok) sent += 1;
    else { failedOn.push({ device: s.device_label, host: s.push_host, status: r.code || null, gone: Boolean(r.gone) }); if (!r.gone) retry += 1; }
  }
  if (sent) await audit.logSafe('PUSH.SENT', { ...ev, metadata: { event_code: n.event_code, devices: subs.length, sent } });
  if (failedOn.length) await audit.logSafe('PUSH.FAILED', { ...ev, outcome: 'failure', metadata: { event_code: n.event_code, failed: failedOn } });
  if (!sent && retry) throw new Error(`push failed on ${retry} device(s)`); // the outbox tries again later
  return { sent, failed: failedOn.length };
}

module.exports = { status, subscribe, unsubscribe, removeDevice, test, wanted, deliver, ready, configured, hostOf, transport, MAX_AGE_HOURS };
