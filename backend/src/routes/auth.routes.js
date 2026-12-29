'use strict';
const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const env = require('../config/env');
const h = require('../utils/handler');
const auth = require('../services/auth.service');
const audit = require('../services/audit.service');
const authenticate = require('../middleware/authenticate');
const { select } = require('../utils/db');

const loginLimiter = rateLimit({
  windowMs: 60000, limit: env.auth.loginRateLimitPerMin, standardHeaders: 'draft-7', legacyHeaders: false,
  handler: async (req, res) => {
    await audit.logSafe('SECURITY.RATE_LIMITED', { details: { route: 'auth/login' } });
    res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many attempts. Wait a minute.', requestId: req.ctx && req.ctx.requestId } });
  },
});

// item 170: the refresh token lives only in an HttpOnly cookie (JavaScript cannot read it). No Path attribute: the browser
// keeps it for the folder of the request (<app>/api/auth), so it goes only to /auth/refresh and /auth/logout of THIS app
// (UAT and live on the same domain keep separate cookies), whether or not the server sees the app prefix.
const RT_COOKIE = 'dmap_rt';
function readCookie(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) { try { return decodeURIComponent(part.slice(i + 1).trim()); } catch (_) { return null; } }
  }
  return null;
}
function setRefreshCookie(req, res, value, days) {
  const secure = req.secure || String(req.get('x-forwarded-proto') || '').split(',')[0].trim() === 'https';
  const parts = [`${RT_COOKIE}=${value ? encodeURIComponent(value) : ''}`, 'HttpOnly', 'SameSite=Strict',
    value ? `Max-Age=${Math.round(days * 86400)}` : 'Max-Age=0'];
  if (secure) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}
const keepDays = async (tenantId) => Math.max(1, Number(await require('../services/settings.service').get(tenantId, 'auth.refresh_token_days', 90)) || 90);

router.post('/auth/login', loginLimiter, h(async (req, res) => {
  const b = req.body || {};
  const out = await auth.login({ tenantCode: b.tenant, email: b.email, password: b.password, logoutSessionId: b.logoutSessionId, remember: b.remember });
  const { refreshToken, ...body } = out;
  if (refreshToken) setRefreshCookie(req, res, refreshToken, await keepDays(req.ctx.tenantId));
  else if (readCookie(req, RT_COOKIE)) setRefreshCookie(req, res, null); // signed in without the tick: an old cookie goes
  return body;
}));

// item 170: a new access token from the refresh cookie (rate limited like login)
router.post('/auth/refresh', loginLimiter, h(async (req, res) => {
  try {
    const { refreshToken, ...body } = await auth.refresh(readCookie(req, RT_COOKIE));
    setRefreshCookie(req, res, refreshToken, await keepDays(req.ctx.tenantId));
    return body;
  } catch (e) {
    if (readCookie(req, RT_COOKIE)) setRefreshCookie(req, res, null);
    throw e;
  }
}));

// one-time invite / set-password links (D-029), no login needed; rate limited like login
const passwordLink = require('../services/passwordLink.service');
const signup = require('../services/signup.service');
router.post('/auth/password-link/check', loginLimiter, h((req) => passwordLink.check(req.body || {})));
router.post('/auth/password-link/use', loginLimiter, h((req) => passwordLink.use(req.body || {})));
// item 37: self sign-up + forgot password (public, rate limited like login)
router.get('/auth/signup/options', h(() => signup.options()));
router.post('/auth/signup/start', loginLimiter, h((req) => signup.start(req.body || {})));
router.post('/auth/signup/check', loginLimiter, h((req) => signup.check(req.body || {})));
router.post('/auth/signup/complete', loginLimiter, h((req) => signup.complete(req.body || {})));
router.post('/auth/forgot-password', loginLimiter, h((req) => signup.forgot(req.body || {})));

// item 170: also works when the access token had already ended (the refresh cookie says which session); both are cleared
router.post('/auth/logout', h(async (req, res) => {
  const hdr = req.get('Authorization') || '';
  const tok = hdr.startsWith('Bearer ') ? hdr.slice(7).trim() : null;
  let done = false;
  if (tok) {
    try {
      const user = await auth.authenticate(tok, { touch: false });
      Object.assign(req.ctx, { userId: user.id, tenantId: user.tenantId, sessionId: user.sessionId, userName: user.name });
      await auth.logout(user); done = true;
    } catch (e) { if (e.status !== 401) throw e; }
  }
  if (!done) done = await auth.logoutByRefresh(readCookie(req, RT_COOKIE));
  if (readCookie(req, RT_COOKIE)) setRefreshCookie(req, res, null);
  if (!done) throw require('../utils/errors').E.unauthorized();
  return { ok: true };
}));

// signed-in devices (max auth.max_sessions, D-030)
router.get('/auth/sessions', authenticate, h((req) => auth.listSessions(req.user)));
router.delete('/auth/sessions/:id', authenticate, h((req) => auth.revokeSessions(req.user, req.params.id)));

router.get('/auth/me', authenticate, h(async (req) => {
  const roles = await select(
    `SELECT r.code AS role, g.scope_type, g.scope_id, g.valid_from, g.valid_to
       FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
      WHERE g.user_id = ? AND g.revoked_at IS NULL AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))`, [req.user.id]);
  const perms = await select('SELECT DISTINCT permission_code FROM v_effective_permissions WHERE user_id = ?', [req.user.id]);
  const dept = await select('SELECT dp.name FROM users u JOIN departments dp ON dp.id = u.department_id WHERE u.id = ?', [req.user.id]);
  const { id, publicId, name, email, tenantId, mustChangePassword } = req.user;
  let permissions = perms.map((p) => p.permission_code);
  // item 146: a Creative Lead has the manager decisions only while covering an away manager (same rule as the checks)
  if (roles.some((r) => r.role === 'CREATIVE_LEAD')) permissions = await require('../services/rbac.service').effectivePermissions(req.user, permissions);
  // item 194: someone of another role with a task to do (e.g. a sister-vertical manager) gets the work buttons on that task
  if (!roles.some((r) => r.role === 'ARTIST')) permissions = await require('../services/rbac.service').assignmentPermissions(req.user, permissions);
  const isSupport = await require('../services/support.service').isSupport(req.user); // item 213: Support > Issues in the menus
  return { id, publicId, name, email, tenantId, mustChangePassword, department: dept[0] ? dept[0].name : null, roles, permissions, isSupport };
}));

router.post('/auth/change-password', authenticate, h(async (req) => {
  await auth.changePassword(req.user, req.body || {});
  return { ok: true };
}));

module.exports = router;
