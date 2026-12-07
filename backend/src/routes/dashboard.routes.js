'use strict';
// Dashboard / overview (docs/DASHBOARD.md). Scope is applied in services/dashboard.service.js.
const router = require('express').Router();
const h = require('../utils/handler');
const dashboard = require('../services/dashboard.service');

router.get('/dashboard', h((req) => dashboard.overview(req.user, req.query)));

module.exports = router;
