'use strict';
const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const env = require('../config/env');
const authenticate = require('../middleware/authenticate');
const idempotency = require('../middleware/idempotency');
const audit = require('../services/audit.service');
const { E } = require('../utils/errors');

router.use(require('./health.routes'));
router.use(require('./auth.routes'));
// item 36: legacy admin panel pages (public files; data below needs sign-in)
router.use(require('./legacyAdmin.routes').pages);
// item 54: legacy field-force app API (own sign-in, legacy response shape)
router.use(require('./sales.routes').pub);

// item 105: file preview by a short ticket (checked inside: file, user, session, time)
router.get('/file-view', (req, res, next) => require('../services/fileView.service').open(req, res, next));

// everything below needs a signed-in user
router.use(authenticate);
router.use(rateLimit({
  windowMs: 60000, limit: env.apiRateLimitPerMin, standardHeaders: 'draft-7', legacyHeaders: false,
  keyGenerator: (req) => `u${req.user.id}`,
  handler: async (req, res) => {
    await audit.logSafe('SECURITY.RATE_LIMITED', { details: { route: req.path } });
    res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many requests', requestId: req.ctx && req.ctx.requestId } });
  },
}));
router.use(idempotency);
router.use(require('./workflow.routes'));
router.use(require('./admin.routes'));
router.use(require('./legacyAdmin.routes').data);
router.use(require('./collab.routes'));
router.use(require('./leave.routes'));
router.use(require('./workReport.routes'));
router.use(require('./dashboard.routes'));
router.use(require('./field.routes'));
router.use(require('./sales.routes').data);
router.use(require('./support.routes')); // item 213
router.use(require('./assistant.routes')); // item 214: the D-Map helper (chat bot)
router.use(require('./me.routes'));
router.use((req, res, next) => next(E.notFound('API route')));

module.exports = router;
