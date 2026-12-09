'use strict';
/*
 * Item 37: self sign-up + forgot password (legacy parity: Dmap_Backend authController
 * initiateRegistration / verifyEmail / completeRegistration / forgotPassword).
 *  start    POST /auth/signup/start {email}: allowed domain only; a 'pending' user row + one-time link
 *           (user_tokens purpose email_verification, 24 h, only the sha256 stored) emailed to /signup?token=
 *  check    POST /auth/signup/check {token}: link still valid? -> masked email (the page goes on to the form)
 *  options  GET  /auth/signup/options: departments, divisions, designations (per department), locations
 *  complete POST /auth/signup/complete {token, firstName, lastName, phone, password, departmentId, divisionIds[],
 *           designationId, locationId}: account ACTIVE at once (user's choice, like legacy), email verified,
 *           division member(s), role from designation -> job role -> default_role_code on each division.
 *           Admin roles (TENANT_ADMIN / PLATFORM_ADMIN) are never given by sign-up: the admin grants them.
 *  forgot   POST /auth/forgot-password {email}: always the same answer (no "this email exists" leak);
 *           an active user gets the normal set-password link (24 h).
 * Every step is logged (AUTH.EMAIL_VERIFICATION_SENT / AUTH.EMAIL_VERIFIED / USER.REGISTERED /
 * ACCESS.GRANTED / AUTH.PASSWORD_RESET_REQUESTED / AUTH.TOKEN_INVALID).
 */
const crypto = require('crypto');
const env = require('../config/env');
const { one, select, exec, insert, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const audit = require('./audit.service');
const auth = require('./auth.service');
const mail = require('./mail.service');
const passwordLink = require('./passwordLink.service');
const access = require('./admin/access.service');
const ctx = require('../utils/context');

const mailQueue = require('./mailQueue.service');
const settings = require('./settings.service');
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const NO_SELF_ROLES = new Set(['TENANT_ADMIN', 'PLATFORM_ADMIN']);

async function tenant() {
  const t = await one("SELECT id FROM tenants WHERE code = ? AND status IN ('active','trial') AND deleted_at IS NULL", [env.defaultTenantCode]);
  if (!t) throw E.notFound('Organisation');
  return t.id;
}
const cleanEmail = (v) => String(v || '').trim().toLowerCase();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---- 1. email -> link ------------------------------------------------------------------------
async function start(body = {}) {
  const tenantId = await tenant();
  const email = cleanEmail(body.email);
  if (!EMAIL_RE.test(email) || email.length > 190) throw E.badRequest('Enter a valid work email');
  await auth.assertEmailAllowed(tenantId, email);
  const token = crypto.randomBytes(32).toString('base64url');
  const minutes = Number(await settings.get(tenantId, 'auth.link_expiry_minutes', 30)) || 30; // user 2026-12-09: links expire in 30 min
  const expires = new Date(Date.now() + minutes * 60000);
  const user = await tx(async (t) => {
    let u = await one('SELECT id, status, deleted_at FROM users WHERE tenant_id = ? AND email = ? FOR UPDATE', [tenantId, email], t);
    if (u && (u.deleted_at || u.status !== 'pending')) {
      throw E.conflict('An account with this email already exists. Sign in, or use "Forgot password".', 'ACCOUNT_EXISTS');
    }
    if (!u) {
      const id = await insert('users', { tenant_id: tenantId, public_id: crypto.randomUUID(), user_type: 'staff', email, status: 'pending' }, t);
      u = { id };
    }
    await exec("UPDATE user_tokens SET used_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND purpose = 'email_verification' AND used_at IS NULL", [u.id], t);
    await insert('user_tokens', { tenant_id: tenantId, user_id: u.id, purpose: 'email_verification', token_hash: sha(token), expires_at: expires }, t);
    return u;
  });
  // email now (not through the outbox, so the plain token is never stored)
  const link = `${env.frontendUrl}/signup?token=${encodeURIComponent(token)}`;
  let sent = false; let reason = null;
  if (!env.mail.enabled) reason = 'mail_disabled';
  else if (env.mail.allowList.length && !env.mail.allowList.includes(email)) reason = 'not_in_allow_list';
  else if (!env.frontendUrl) reason = 'frontend_url_missing';
  if (!reason) {
    const subject = 'Verify your D-Map email';
    const lines = ['Use the button below to verify your work email and finish creating your D-Map account.',
      `The link works once and expires in ${minutes} minutes.`, 'If you did not ask for this, ignore this email.'];
    const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#222;max-width:560px;margin:auto;padding:16px">
<h2 style="font-size:18px">${mail.esc(subject)}</h2>${lines.map((l) => `<p>${mail.esc(l)}</p>`).join('\n')}
<p style="margin:24px 0"><a href="${mail.esc(link)}" style="background:#1f4fd8;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">Verify email</a></p>
<p style="color:#888;font-size:12px">This is an automatic message from D-Map. Please do not reply.</p></body></html>`;
    let via = null;
    try {
      ({ via } = await mailQueue.enqueue(email, { subject, html, text: `${subject}\n\n${lines.join('\n')}\n\n${link}` },
        { topic: 'Sign Up' }, { tenantId, userId: user.id, kind: 'email_verification' })); sent = true;
    } catch (e) {
      reason = `smtp_error${e.responseCode ? `_${e.responseCode}` : ''}`; await audit.logError(e, { level: 'warn', source: 'api' });
    }
  }
  await audit.logSafe('AUTH.EMAIL_VERIFICATION_SENT', { tenantId, userId: user.id, entityType: 'user', entityId: user.id, entityLabel: email,
    outcome: sent ? 'success' : 'failure', metadata: { sent, reason, to: mail.mask(email), expires_at: expires.toISOString(), minutes } });
  if (!sent) throw E.unprocessable('We could not send the email right now. Please try again in a few minutes.', 'MAIL_NOT_SENT');
  return { sent: true, email: mail.mask(email), expiresAt: expires.toISOString(), minutes };
}

// ---- 2. link check ---------------------------------------------------------------------------
const findToken = (token, t) => one(`SELECT ut.id, ut.user_id, ut.tenant_id, u.email, u.status, u.deleted_at FROM user_tokens ut JOIN users u ON u.id = ut.user_id
                                      WHERE ut.token_hash = ? AND ut.purpose = 'email_verification' AND ut.used_at IS NULL
                                        AND ut.expires_at > UTC_TIMESTAMP(3)${t ? ' FOR UPDATE' : ''}`, [sha(token)], t);
async function badLink(reason, token) {
  const row = token ? await one('SELECT user_id, tenant_id FROM user_tokens WHERE token_hash = ?', [sha(token)]) : null;
  await audit.logSafe('AUTH.TOKEN_INVALID', { tenantId: row ? row.tenant_id : null, userId: row ? row.user_id : null, outcome: 'failure',
    failureReason: 'other', metadata: { kind: 'signup_link', reason } });
  return E.badRequest('This link is not valid any more. Start the sign-up again to get a new one.', [`link_${reason}`]);
}
async function check(body = {}) {
  const token = String(body.token || '');
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw await badLink('malformed');
  const row = await findToken(token);
  if (!row || row.status !== 'pending' || row.deleted_at) throw await badLink('unknown_used_or_expired', token);
  return { valid: true, email: row.email };
}

// ---- 3. form options ---------------------------------------------------------------------------
async function options() {
  const tenantId = await tenant();
  const [departments, divisions, designations, locations] = await Promise.all([
    select("SELECT id, name FROM departments WHERE tenant_id = ? AND status = 'active' ORDER BY sort_order, name", [tenantId]),
    select("SELECT id, department_id, name FROM divisions WHERE tenant_id = ? AND status = 'active' ORDER BY name", [tenantId]),
    select(`SELECT d.id, d.name, dd.department_id FROM designations d JOIN designation_departments dd ON dd.designation_id = d.id
             WHERE d.tenant_id = ? AND d.status = 'active' ORDER BY d.name`, [tenantId]),
    select("SELECT id, name FROM locations WHERE tenant_id = ? AND status = 'active' ORDER BY name", [tenantId]),
  ]);
  return { departments, divisions, designations, locations };
}

// ---- 4. complete ---------------------------------------------------------------------------------
async function complete(body = {}) {
  const token = String(body.token || '');
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw await badLink('malformed');
  const errors = [];
  const first = String(body.firstName || '').trim(); const last = String(body.lastName || '').trim();
  const phone = String(body.phone || '').replace(/[\s-]/g, '');
  if (!first) errors.push('firstName is required');
  if (!last) errors.push('lastName is required');
  if (!/^\+?\d{10,13}$/.test(phone)) errors.push('phone must be a 10-digit mobile number');
  const departmentId = Number(body.departmentId); const designationId = Number(body.designationId); const locationId = Number(body.locationId);
  const divisionIds = [...new Set((Array.isArray(body.divisionIds) ? body.divisionIds : []).map(Number).filter(Boolean))];
  if (!departmentId) errors.push('departmentId is required');
  if (!divisionIds.length) errors.push('choose at least one division');
  if (!designationId) errors.push('designationId is required');
  if (!locationId) errors.push('locationId is required');
  if (errors.length) throw E.badRequest('Please check the form', errors);
  auth.checkPolicy(body.password);
  const hash = await auth.hashPassword(body.password);

  // audit rows inside (ACCESS.GRANTED) read the tenant from the request context: a public route has none yet
  const out = await ctx.run({ ...ctx.get(), tenantId: await tenant() }, () => tx(async (t) => {
    const row = await findToken(token, t);
    if (!row || row.status !== 'pending' || row.deleted_at) throw await badLink('unknown_used_or_expired', token);
    const tenantId = row.tenant_id;
    // the choices must exist and fit together
    const dep = await one("SELECT id FROM departments WHERE id = ? AND tenant_id = ? AND status = 'active'", [departmentId, tenantId], t);
    const divs = await select(`SELECT id, name FROM divisions WHERE id IN (${divisionIds.map(() => '?').join(',')}) AND tenant_id = ? AND department_id = ? AND status = 'active'`,
      [...divisionIds, tenantId, departmentId], t);
    const des = await one(`SELECT d.id FROM designations d JOIN designation_departments dd ON dd.designation_id = d.id AND dd.department_id = ?
                            WHERE d.id = ? AND d.tenant_id = ? AND d.status = 'active'`, [departmentId, designationId, tenantId], t);
    const loc = await one("SELECT id FROM locations WHERE id = ? AND tenant_id = ? AND status = 'active'", [locationId, tenantId], t);
    const bad = [!dep && 'department', divs.length !== divisionIds.length && 'division (must belong to the department)', !des && 'designation (must belong to the department)', !loc && 'location'].filter(Boolean);
    if (bad.length) throw E.badRequest('Please check the form', bad.map((b) => `unknown ${b}`));
    // role from the designation (legacy designation_job_roles)
    const jr = await one(`SELECT jr.id, jr.title, jr.default_role_code FROM designation_job_roles djr JOIN job_roles jr ON jr.id = djr.job_role_id AND jr.status = 'active'
                           WHERE djr.designation_id = ? AND djr.department_id = ? ORDER BY jr.id LIMIT 1`, [designationId, departmentId], t);
    const now = new Date();
    const expiryDays = Number(await require('./settings.service').get(tenantId, 'auth.password_expiry_days', 90));
    await exec(`UPDATE users SET name = ?, phone = ?, department_id = ?, designation_id = ?, job_role_id = ?, location_id = ?, password_hash = ?,
                       password_algo = 'bcrypt', password_changed_at = ?, password_expires_at = ?, must_change_password = 0, status = 'active',
                       email_verified_at = ? WHERE id = ?`,
    [`${first} ${last}`.slice(0, 150), phone, departmentId, designationId, jr ? jr.id : null, locationId, hash, now,
      expiryDays > 0 ? new Date(now.getTime() + expiryDays * 864e5) : null, now, row.user_id], t);
    await insert('password_history', { user_id: row.user_id, password_hash: hash }, t);
    await exec("UPDATE user_tokens SET used_at = UTC_TIMESTAMP(3) WHERE user_id = ? AND purpose = 'email_verification' AND used_at IS NULL", [row.user_id], t);
    await audit.logEvent('AUTH.EMAIL_VERIFIED', { tenantId, userId: row.user_id, entityType: 'user', entityId: row.user_id, entityLabel: row.email }, t);
    for (const d of divs) {
      await insert('division_members', { tenant_id: tenantId, user_id: row.user_id, division_id: d.id, is_primary: d.id === divisionIds[0] ? 1 : 0, added_by: row.user_id }, t);
    }
    // role on each chosen division (admin roles never by sign-up)
    const role = jr && jr.default_role_code && !NO_SELF_ROLES.has(jr.default_role_code) ? jr.default_role_code : null;
    const granted = [];
    if (role) {
      const self = { id: row.user_id, tenantId };
      const g = { scope_type: 'tenant', scope_id: 0, role_code: 'SELF_SIGNUP' };
      for (const d of divs) {
        await access.grantInTx(t, self, g, row.user_id, { role, scopeType: 'division', scopeId: d.id, reason: 'Self sign-up (designation)' });
        granted.push({ role, division: d.name });
      }
    }
    await audit.logEvent('USER.REGISTERED', { tenantId, userId: row.user_id, entityType: 'user', entityId: row.user_id, entityLabel: row.email,
      after: { name: `${first} ${last}`, department_id: departmentId, division_ids: divisionIds, designation_id: designationId, location_id: locationId,
        job_role: jr ? jr.title : null, granted, admin_role_skipped: Boolean(jr && NO_SELF_ROLES.has(jr.default_role_code)) } }, t);
    return { email: row.email, granted, needsAdmin: !role };
  }));
  return { ok: true, ...out };
}

// ---- forgot password -------------------------------------------------------------------------------
async function forgot(body = {}) {
  const tenantId = await tenant();
  const email = cleanEmail(body.email);
  const minutes = Number(await settings.get(tenantId, 'auth.link_expiry_minutes', 30)) || 30;
  const answer = { ok: true, minutes, message: 'If this email has a D-Map account, a link to set a new password is on its way.' };
  if (!EMAIL_RE.test(email)) return answer;
  const u = await one("SELECT id, name, email, status FROM users WHERE tenant_id = ? AND email = ? AND deleted_at IS NULL", [tenantId, email]);
  await audit.logSafe('AUTH.PASSWORD_RESET_REQUESTED', { tenantId, userId: u ? u.id : null, entityType: 'user', entityId: u ? u.id : null,
    outcome: u && u.status === 'active' ? 'success' : 'failure', metadata: { to: mail.mask(email), known: Boolean(u), status: u ? u.status : null } });
  if (!u || u.status !== 'active') return answer;
  const link = await tx((t) => passwordLink.issue(t, { tenantId, userId: u.id, purpose: 'password_reset' }));
  await passwordLink.email({ tenantId, user: u, purpose: 'password_reset', token: link.token, expires: link.expires, selfRequested: true });
  return answer;
}

module.exports = { start, check, options, complete, forgot };
