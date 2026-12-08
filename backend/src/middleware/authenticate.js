'use strict';
const auth = require('../services/auth.service');
const { AppError } = require('../utils/errors');

// paths a user with an expired / temporary password may still call
const ALLOWED_WHEN_PW_CHANGE = /\/auth\/(change-password|logout|me|sessions(\/[^/]+)?)$/;

const { routeOf } = require('../utils/handler');

module.exports = async function authenticate(req, res, next) {
  try {
    if (req.ctx && req.route) req.ctx.route = routeOf(req);
    const h = req.get('Authorization') || '';
    const token = h.startsWith('Bearer ') ? h.slice(7).trim() : null;
    // the background live-update poll must not count as activity (idle timeout still works, D-035)
    const user = await auth.authenticate(token, { touch: !req.path.endsWith('/me/updates') });
    req.user = user;
    Object.assign(req.ctx, { userId: user.id, tenantId: user.tenantId, sessionId: user.sessionId, userName: user.name });
    if (user.mustChangePassword && !ALLOWED_WHEN_PW_CHANGE.test(req.path)) {
      throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Change your password to continue');
    }
    next();
  } catch (e) { next(e); }
};
