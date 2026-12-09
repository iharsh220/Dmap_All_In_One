'use strict';
/*
 * Invite / set-password links (D-029, replaces the returned temporary password of D-023).
 *   issue  -> random 32-byte token; ONLY its sha256 is stored (user_tokens); older unused
 *             links of the user are closed. Every link: auth.link_expiry_minutes (30) - user 2026-12-09.
 *   email  -> sent right away (not through the outbox), so the plain token is never written to
 *             the DB; a failed send is reported to the admin, who can send a new link.
 *             USER.INVITE_SENT records purpose, expiry, masked address and the result.
 *   check  -> /auth/password-link/check: is the link still valid (for the "set password" page)
 *   use    -> /auth/password-link/use: sets the password (policy + history), marks the link
 *             used, closes the user's other links + sessions. AUTH.PASSWORD_RESET_COMPLETED;
 *             bad / used / expired links -> 400 + AUTH.TOKEN_INVALID.
 */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const env = require('../config/env');
const { one, select, exec, insert, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const audit = require('./audit.service');
const auth = require('./auth.service');
const mail = require('./mail.service');
const settings = require('./settings.service');

// every emailed link expires after auth.link_expiry_minutes (default 30, user 2026-12-09)
const TTL_HOURS = { invite: 0.5, password_reset: 0.5 };
const linkMinutes = async (tenantId) => { const n = Number(await settings.get(tenantId, 'auth.link_expiry_minutes', 30)); return n > 0 ? n : 30; };
const mailQueue = () => require('./mailQueue.service');
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

async function issue(t, { tenantId, userId, purpose }) {
  const token = crypto.randomBytes(32).toString('base64url');
  await exec(`UPDATE user_tokens SET used_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND purpose IN ('invite','password_reset') AND used_at IS NULL`, [userId], t);
  const expires = new Date(Date.now() + (await linkMinutes(tenantId)) * 60000);
  await insert('user_tokens', { tenant_id: tenantId, user_id: userId, purpose, token_hash: sha(token), expires_at: expires }, t);
  return { token, expires };
}

// email the link now. Returns { sent, reason?, expiresAt }. Never throws for SMTP problems.
// selfRequested: the user asked on the "Forgot password" page (item 37), not an admin
async function email({ tenantId, user, purpose, token, expires, actorFields = {}, selfRequested = false }) {
  const link = `${env.frontendUrl}/set-password?token=${encodeURIComponent(token)}`;
  const to = String(user.email).toLowerCase();
  let sent = false; let reason = null; let via = null;
  if (!env.mail.enabled) reason = 'mail_disabled';
  else if (env.mail.allowList.length && !env.mail.allowList.includes(to)) reason = 'not_in_allow_list';
  else if (!env.frontendUrl) reason = 'frontend_url_missing';
  if (!reason) {
    const invite = purpose === 'invite';
    const subject = invite ? 'Your D-Map account is ready: set your password' : 'Set a new D-Map password';
    const lines = [invite ? 'An account was created for you in D-Map.' : selfRequested ? 'Someone (we hope you) asked for a new password for your D-Map account.' : 'An administrator asked for a new password for your D-Map account.',
      `Use the button below to set your password. The link works once and expires in ${Math.round((expires.getTime() - Date.now()) / 60000)} minutes.`,
      selfRequested ? 'If it was not you, ignore this email: your password stays the same.' : 'If you did not expect this email, ignore it and tell your D-Map administrator.'];
    const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#222;max-width:560px;margin:auto;padding:16px">
<p>Hi ${mail.esc(user.name || '')},</p><h2 style="font-size:18px">${mail.esc(subject)}</h2>${lines.map((l) => `<p>${mail.esc(l)}</p>`).join('\n')}
<p style="margin:24px 0"><a href="${mail.esc(link)}" style="background:#1f4fd8;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">Set password</a></p>
<p style="color:#888;font-size:12px">This is an automatic message from D-Map. Please do not reply.</p></body></html>`;
    try {
      // queued (BullMQ on Redis, else background): the page does not wait for the mail server
      const q = await mailQueue().enqueue(to, { subject, html, text: `${subject}\n\n${lines.join('\n')}\n\n${link}` },
        { topic: invite ? 'Account Invite' : selfRequested ? 'Forgot Password' : 'Password Reset' }, { tenantId, userId: user.id, kind: purpose });
      sent = true; via = q.via;
    } catch (e) { reason = `smtp_error${e.responseCode ? `_${e.responseCode}` : ''}`; await audit.logError(e, { level: 'warn', source: 'api' }); }
  }
  await audit.logEvent('USER.INVITE_SENT', { ...actorFields, tenantId, entityType: 'user', entityId: user.id, entityLabel: user.email,
    outcome: sent ? 'success' : 'failure', metadata: { purpose, self_requested: selfRequested, sent, queued_via: via, reason, expires_at: expires.toISOString(), to: mail.mask(to) } });
  return { sent, ...(reason ? { reason } : {}), purpose, expiresAt: expires.toISOString() };
}

// look up a presented token (no lock); null when unknown / used / expired
const find = (token, t) => one(`SELECT ut.id, ut.user_id, ut.tenant_id, ut.purpose, ut.expires_at, ut.used_at, u.name, u.email, u.status, u.deleted_at
                                  FROM user_tokens ut JOIN users u ON u.id = ut.user_id
                                 WHERE ut.token_hash = ? AND ut.purpose IN ('invite','password_reset')
                                   AND ut.used_at IS NULL AND ut.expires_at > UTC_TIMESTAMP(3)${t ? ' FOR UPDATE' : ''}`, [sha(token)], t);
async function invalid(reason, row, token) {
  // a used / expired link still tells whose it was (for the security log)
  if (!row && token) row = await one('SELECT user_id, tenant_id FROM user_tokens WHERE token_hash = ?', [sha(token)]);
  await audit.logSafe('AUTH.TOKEN_INVALID', { tenantId: row ? row.tenant_id : null, userId: row ? row.user_id : null, outcome: 'failure',
    failureReason: 'other', metadata: { kind: 'password_link', reason } });
  return E.badRequest('This link is not valid any more. Ask your administrator for a new one.', [`link_${reason}`]);
}

async function check(body = {}) {
  const token = String(body.token || '');
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw await invalid('malformed');
  const row = await find(token);
  if (!row || row.status !== 'active' || row.deleted_at) throw await invalid(row ? 'inactive_user' : 'unknown_used_or_expired', row, token);
  return { valid: true, purpose: row.purpose, name: row.name, email: mail.mask(row.email), expiresAt: row.expires_at };
}

async function use(body = {}) {
  const token = String(body.token || '');
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw await invalid('malformed');
  auth.checkPolicy(body.newPassword);
  const pre = await find(token);
  if (!pre || pre.status !== 'active' || pre.deleted_at) throw await invalid(pre ? 'inactive_user' : 'unknown_used_or_expired', pre, token);
  const keep = Number(await settings.get(pre.tenant_id, 'auth.password_history_count', 5));
  const expiryDays = Number(await settings.get(pre.tenant_id, 'auth.password_expiry_days', 90));
  const history = await select('SELECT password_hash FROM password_history WHERE user_id = ? ORDER BY id DESC LIMIT ?', [pre.user_id, keep]);
  for (const h of history) {
    if (await bcrypt.compare(String(body.newPassword), h.password_hash)) throw E.badRequest(`New password must differ from the last ${keep} passwords`);
  }
  const hash = await auth.hashPassword(body.newPassword);
  return tx(async (t) => {
    const row = await find(token, t); // locked: a second click at the same time finds it used
    if (!row) throw await invalid('unknown_used_or_expired', pre);
    const now = new Date();
    await exec('UPDATE user_tokens SET used_at = ? WHERE id = ?', [now, row.id], t);
    await exec(`UPDATE user_tokens SET used_at = ? WHERE user_id = ? AND purpose IN ('invite','password_reset') AND used_at IS NULL`, [now, row.user_id], t);
    await exec(`UPDATE users SET password_hash = ?, password_algo = 'bcrypt', password_changed_at = ?, password_expires_at = ?,
                       must_change_password = 0, failed_login_count = 0, locked_until = NULL, email_verified_at = COALESCE(email_verified_at, ?)
                 WHERE id = ?`, [hash, now, expiryDays > 0 ? new Date(now.getTime() + expiryDays * 864e5) : null, now, row.user_id], t);
    await insert('password_history', { user_id: row.user_id, password_hash: hash }, t);
    await exec(`UPDATE user_sessions SET revoked_at = ?, revoke_reason = 'password_changed' WHERE user_id = ? AND revoked_at IS NULL`, [now, row.user_id], t);
    await audit.logEvent('AUTH.PASSWORD_RESET_COMPLETED', { tenantId: row.tenant_id, userId: row.user_id, metadata: { via: row.purpose } }, t);
    return { ok: true, email: row.email };
  });
}

module.exports = { issue, email, check, use, sha, TTL_HOURS };
