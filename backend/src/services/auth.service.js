'use strict';
/*
 * Password login with per-tenant lockout, opaque bearer sessions and
 * password change with history. Tokens are random 256-bit values; only
 * their sha256 is stored (user_sessions.session_key_hash).
 * Every outcome is written to auth_events via the audit service.
 */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const env = require('../config/env');
const { one, exec, insert, select, tx } = require('../utils/db');
const { AppError, E } = require('../utils/errors');
const { parse, addMinutes, addDays } = require('../utils/time');
const ctx = require('../utils/context');
const audit = require('./audit.service');
const settings = require('./settings.service');

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
// used when the email is unknown, so timing does not reveal which emails exist
const DUMMY_HASH = bcrypt.hashSync('dmap-timing-equaliser', 10);
const GENERIC = 'Invalid email or password';

async function findTenant(code) {
  const t = await one("SELECT id, code, status FROM tenants WHERE code = ? AND deleted_at IS NULL", [code]);
  if (!t || !['active', 'trial'].includes(t.status)) throw E.unauthorized(GENERIC, 'INVALID_CREDENTIALS');
  return t;
}

// tenant_settings.auth.allowed_email_domains, e.g. ["alembic.co.in"]; empty/missing = any domain
async function isEmailAllowed(tenantId, email) {
  const domains = await settings.get(tenantId, 'auth.allowed_email_domains', []);
  if (!Array.isArray(domains) || !domains.length) return true;
  const domain = String(email || '').trim().toLowerCase().split('@')[1] || '';
  return domains.map((d) => String(d).toLowerCase()).includes(domain);
}
async function assertEmailAllowed(tenantId, email) {
  if (!(await isEmailAllowed(tenantId, email))) {
    const domains = await settings.get(tenantId, 'auth.allowed_email_domains', []);
    throw E.badRequest(`Only ${domains.map((d) => '@' + d).join(', ')} email addresses are allowed`);
  }
}

// "Chrome on Windows" from a user agent (shown in the "signed-in devices" list)
function deviceLabel(ua) {
  const s = String(ua || '');
  if (!s) return 'Unknown device';
  const browser = /Edg\//.test(s) ? 'Edge' : /OPR\/|Opera/.test(s) ? 'Opera' : /Firefox\//.test(s) ? 'Firefox'
    : /Chrome\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : /PostmanRuntime/.test(s) ? 'Postman' : /node|undici/i.test(s) ? 'App' : 'Browser';
  const os = /iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? 'Android' : /Windows/.test(s) ? 'Windows'
    : /Mac OS X|Macintosh/.test(s) ? 'Mac' : /Linux/.test(s) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}
const sessionView = (r, currentId) => ({
  id: Number(r.id), device: r.device_label || deviceLabel(r.user_agent), ip: r.ip_address || null,
  signedInAt: r.created_at, lastSeenAt: r.last_seen_at || r.created_at, current: Number(r.id) === Number(currentId),
});

// sessions that ended by time (expired / idle) are closed so they do not count against auth.max_sessions
async function closeDeadSessions(tenantId, userId, now) {
  const idleMin = Number(await settings.get(tenantId, 'auth.session_idle_minutes', 60));
  await exec(`UPDATE user_sessions SET revoked_at = ?, revoke_reason = 'expired'
               WHERE user_id = ? AND revoked_at IS NULL AND (expires_at <= ? OR COALESCE(last_seen_at, created_at) <= ?)`,
  [now, userId, now, addMinutes(now, -idleMin)]);
}
const ACTIVE_SESSIONS = `SELECT id, ip_address, user_agent, device_label, created_at, last_seen_at FROM user_sessions
                          WHERE user_id = ? AND revoked_at IS NULL ORDER BY COALESCE(last_seen_at, created_at) DESC, id DESC`;

async function login({ tenantCode, email, password, logoutSessionId }) {
  if (!email || !password) throw E.badRequest('email and password are required');
  const tenant = await findTenant(tenantCode || env.defaultTenantCode);
  const c = ctx.get(); c.tenantId = tenant.id;
  const emailLc = String(email).trim().toLowerCase().slice(0, 190);
  const now = new Date();

  const user = await one(
    `SELECT id, name, email, status, password_hash, failed_login_count, locked_until,
            must_change_password, password_expires_at
       FROM users WHERE tenant_id = ? AND email = ? AND deleted_at IS NULL`, [tenant.id, emailLc]);

  const fail = async (reason, userId, extra) => {
    await audit.logSafe('AUTH.LOGIN_FAILED', { outcome: 'failure', email: emailLc, userId: userId || null,
      failureReason: reason, authMethod: 'password', metadata: extra });
  };

  if (!(await isEmailAllowed(tenant.id, emailLc))) {
    await bcrypt.compare(String(password), DUMMY_HASH);
    await fail('other', user ? user.id : null, { reason: 'email_domain_not_allowed' });
    throw E.unauthorized(GENERIC, 'INVALID_CREDENTIALS');
  }
  if (!user || !user.password_hash) {
    await bcrypt.compare(String(password), DUMMY_HASH);
    await fail('unknown_user');
    throw E.unauthorized(GENERIC, 'INVALID_CREDENTIALS');
  }
  const lockedUntil = parse(user.locked_until);
  if (lockedUntil && lockedUntil > now) {
    await fail('locked', user.id);
    throw new AppError(401, 'ACCOUNT_LOCKED', 'Account is temporarily locked. Try again later.');
  }

  const ok = await bcrypt.compare(String(password), user.password_hash);
  if (!ok) {
    const max = Number(await settings.get(tenant.id, 'auth.max_failed_logins', 5));
    const lockMin = Number(await settings.get(tenant.id, 'auth.lock_minutes', 30));
    const count = (lockedUntil ? 0 : user.failed_login_count) + 1;   // lock expired -> start again
    if (count >= max) {
      await exec('UPDATE users SET failed_login_count = ?, locked_until = ? WHERE id = ?', [count, addMinutes(now, lockMin), user.id]);
      await fail('bad_password', user.id, { attempt: count });
      await audit.logSafe('AUTH.ACCOUNT_LOCKED', { outcome: 'denied', userId: user.id, email: emailLc,
        failureReason: 'locked', metadata: { attempts: count, lock_minutes: lockMin } });
    } else {
      await exec('UPDATE users SET failed_login_count = ?, locked_until = NULL WHERE id = ?', [count, user.id]);
      await fail('bad_password', user.id, { attempt: count });
    }
    throw E.unauthorized(GENERIC, 'INVALID_CREDENTIALS');
  }
  // password is right: now tell the truth about the account state
  if (user.status !== 'active') {
    await fail(user.status === 'pending' ? 'unverified' : 'inactive', user.id, { status: user.status });
    throw new AppError(403, 'ACCOUNT_INACTIVE', `Account is ${user.status}`);
  }

  // device limit (D-030): the next login is blocked until the user signs out one device.
  // The password was checked above, so the list of devices is only shown to the owner.
  await closeDeadSessions(tenant.id, user.id, now);
  if (logoutSessionId) {
    const n = (await exec(`UPDATE user_sessions SET revoked_at = ?, revoke_reason = 'logout'
                            WHERE id = ? AND user_id = ? AND revoked_at IS NULL`, [now, Number(logoutSessionId) || 0, user.id])).affectedRows;
    if (n) {
      await audit.logSafe('AUTH.SESSION_REVOKED', { userId: user.id, sessionId: Number(logoutSessionId), email: emailLc,
        metadata: { reason: 'signed_out_from_login', by_user: true } });
    }
  }
  const maxSessions = Number(await settings.get(tenant.id, 'auth.max_sessions', 5));
  const token = 'dms_' + crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + env.auth.sessionTtlHours * 3600000);
  // count + insert under a lock on the user row, so two logins at the same moment cannot both pass
  const made = await tx(async (t) => {
    await one('SELECT id FROM users WHERE id = ? FOR UPDATE', [user.id], t);
    const active = await select(ACTIVE_SESSIONS, [user.id], t);
    if (maxSessions > 0 && active.length >= maxSessions) return { blocked: active };
    return { id: await insert('user_sessions', {
      tenant_id: tenant.id, user_id: user.id, session_key_hash: sha256(token), ip_address: c.ip || null,
      user_agent: c.userAgent ? String(c.userAgent).slice(0, 500) : null, device_label: deviceLabel(c.userAgent),
      last_seen_at: now, expires_at: expiresAt,
    }, t) };
  });
  if (made.blocked) {
    await audit.logSafe('AUTH.SESSION_LIMIT_REACHED', { outcome: 'denied', userId: user.id, email: emailLc, failureReason: 'other',
      authMethod: 'password', metadata: { reason: 'session_limit', max_sessions: maxSessions, active: made.blocked.length } });
    throw new AppError(409, 'SESSION_LIMIT',
      `You are already signed in on ${made.blocked.length} devices (max ${maxSessions}). Sign out one device to continue.`,
      { details: { maxSessions, sessions: made.blocked.map((r) => sessionView(r)) } });
  }
  const sessionId = made.id;
  await exec(`UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = ?, last_login_ip = ?
               WHERE id = ?`, [now, c.ip || null, user.id]);

  const force = await forcePasswordChange(tenant.id);
  const expired = force && parse(user.password_expires_at) && parse(user.password_expires_at) < now;
  await audit.logSafe('AUTH.LOGIN_SUCCEEDED', { userId: user.id, email: emailLc, sessionId, authMethod: 'password' });
  if (expired) await audit.logSafe('AUTH.PASSWORD_EXPIRED', { outcome: 'denied', userId: user.id, sessionId, failureReason: 'expired_password' });

  return {
    token, expiresAt: expiresAt.toISOString(),
    mustChangePassword: force && (Boolean(user.must_change_password) || Boolean(expired)),
    user: { id: user.id, name: user.name, email: user.email },
  };
}

// D-036: forced password change (temporary password / password older than N days) is OFF
// unless the tenant turns on `auth.force_password_change`. Users change it from Profile when they want.
async function forcePasswordChange(tenantId) {
  const v = await settings.get(tenantId, 'auth.force_password_change', false);
  return v === true || v === 1 || v === 'true' || v === '1';
}

// Resolves a bearer token to { user, session }. Throws 401 when not valid.
async function authenticate(token, { touch = true } = {}) {
  if (!token || !token.startsWith('dms_')) {
    if (token) await audit.logSafe('AUTH.TOKEN_INVALID', { outcome: 'failure', failureReason: 'token_invalid' });
    throw E.unauthorized();
  }
  const s = await one(
    `SELECT s.id AS session_id, s.expires_at, s.last_seen_at, s.created_at, s.revoked_at,
            u.id, u.tenant_id, u.public_id, u.name, u.email, u.status, u.deleted_at,
            u.must_change_password, u.password_expires_at, t.status AS tenant_status
       FROM user_sessions s JOIN users u ON u.id = s.user_id JOIN tenants t ON t.id = s.tenant_id
      WHERE s.session_key_hash = ?`, [sha256(token)]);
  if (!s || s.revoked_at) {
    await audit.logSafe('AUTH.TOKEN_INVALID', { outcome: 'failure', failureReason: s ? 'token_expired' : 'token_invalid',
      tenantId: s ? s.tenant_id : null, userId: s ? s.id : null });
    throw E.unauthorized('Session is not valid. Sign in again.', 'SESSION_INVALID');
  }
  const now = new Date();
  const idleMin = Number(await settings.get(s.tenant_id, 'auth.session_idle_minutes', 60));
  const lastSeen = parse(s.last_seen_at) || parse(s.created_at);
  let why = null;
  if (parse(s.expires_at) <= now || addMinutes(lastSeen, idleMin) <= now) why = 'expired';
  else if (s.status !== 'active' || s.deleted_at || !['active', 'trial'].includes(s.tenant_status)) why = 'user_disabled';
  if (why) {
    await exec('UPDATE user_sessions SET revoked_at = ?, revoke_reason = ? WHERE id = ? AND revoked_at IS NULL', [now, why, s.session_id]);
    await audit.logSafe(why === 'expired' ? 'AUTH.SESSION_EXPIRED' : 'AUTH.SESSION_REVOKED',
      { tenantId: s.tenant_id, userId: s.id, sessionId: s.session_id, outcome: 'failure', metadata: { reason: why } });
    throw E.unauthorized('Session expired. Sign in again.', 'SESSION_EXPIRED');
  }
  if (touch && now - lastSeen > 60000) await exec('UPDATE user_sessions SET last_seen_at = ? WHERE id = ?', [now, s.session_id]);
  const force = await forcePasswordChange(s.tenant_id);
  const pwExpired = parse(s.password_expires_at) && parse(s.password_expires_at) < now;
  return {
    id: s.id, tenantId: s.tenant_id, publicId: s.public_id, name: s.name, email: s.email,
    sessionId: s.session_id, mustChangePassword: force && (Boolean(s.must_change_password) || Boolean(pwExpired)),
  };
}

// the signed-in devices of the current user (newest activity first)
async function listSessions(user) {
  await closeDeadSessions(user.tenantId, user.id, new Date());
  const rows = await select(ACTIVE_SESSIONS, [user.id]);
  const maxSessions = Number(await settings.get(user.tenantId, 'auth.max_sessions', 5));
  return { maxSessions, items: rows.map((r) => sessionView(r, user.sessionId)) };
}

// sign out one of my devices (id) or every other device (id = 'others')
async function revokeSessions(user, id) {
  const others = id === 'others';
  if (!others && !(Number(id) > 0)) throw E.badRequest('Invalid session id');
  const n = (await exec(`UPDATE user_sessions SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = 'logout'
                          WHERE user_id = ? AND revoked_at IS NULL AND ${others ? 'id <> ?' : 'id = ?'}`,
  [user.id, others ? user.sessionId : Number(id)])).affectedRows;
  if (!others && !n) throw E.notFound('Session');
  await audit.logSafe('AUTH.SESSION_REVOKED', { userId: user.id, sessionId: user.sessionId,
    metadata: { reason: others ? 'signed_out_other_devices' : 'signed_out_device', target_session_id: others ? null : Number(id), count: n, by_user: true } });
  return { signedOut: n, current: !others && Number(id) === Number(user.sessionId) };
}

async function logout(user) {
  await exec("UPDATE user_sessions SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = 'logout' WHERE id = ? AND revoked_at IS NULL", [user.sessionId]);
  await audit.logSafe('AUTH.LOGOUT', { userId: user.id, sessionId: user.sessionId });
}

function checkPolicy(pw) {
  const s = String(pw || '');
  if (s.length < 10 || !/[A-Za-z]/.test(s) || !/\d/.test(s)) {
    throw E.badRequest('Password must be at least 10 characters and contain letters and numbers');
  }
}
const hashPassword = (pw) => bcrypt.hash(String(pw), env.auth.bcryptRounds);

async function changePassword(user, { currentPassword, newPassword }) {
  checkPolicy(newPassword);
  const row = await one('SELECT password_hash FROM users WHERE id = ?', [user.id]);
  if (!row || !(await bcrypt.compare(String(currentPassword || ''), row.password_hash || DUMMY_HASH))) {
    await audit.logSafe('AUTH.PASSWORD_CHANGED', { outcome: 'failure', userId: user.id, failureReason: 'bad_password' });
    throw E.unauthorized('Current password is wrong', 'INVALID_CREDENTIALS');
  }
  const keep = Number(await settings.get(user.tenantId, 'auth.password_history_count', 5));
  const expiryDays = Number(await settings.get(user.tenantId, 'auth.password_expiry_days', 90));
  const history = await select('SELECT password_hash FROM password_history WHERE user_id = ? ORDER BY id DESC LIMIT ?', [user.id, keep]);
  for (const h of [row, ...history]) {
    if (h.password_hash && (await bcrypt.compare(String(newPassword), h.password_hash))) {
      throw E.badRequest(`New password must differ from the last ${keep} passwords`);
    }
  }
  const hash = await hashPassword(newPassword);
  const now = new Date();
  await tx(async (t) => {
    await exec(`UPDATE users SET password_hash = ?, password_algo = 'bcrypt', password_changed_at = ?,
                 password_expires_at = ?, must_change_password = 0, updated_by = ? WHERE id = ?`,
    [hash, now, expiryDays > 0 ? addDays(now, expiryDays) : null, user.id, user.id], t);
    await insert('password_history', { user_id: user.id, password_hash: hash }, t);
    // sign out every other device
    await exec(`UPDATE user_sessions SET revoked_at = ?, revoke_reason = 'password_changed'
                 WHERE user_id = ? AND id <> ? AND revoked_at IS NULL`, [now, user.id, user.sessionId], t);
    await audit.logEvent('AUTH.PASSWORD_CHANGED', { userId: user.id }, t);
  });
}

module.exports = { login, authenticate, logout, listSessions, revokeSessions, deviceLabel, changePassword, hashPassword, checkPolicy, sha256, isEmailAllowed, assertEmailAllowed };
