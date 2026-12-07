'use strict';
const router = require('express').Router();
const { one } = require('../utils/db');
const h = require('../utils/handler');
const pkg = require('../../../package.json');

router.get('/health', h(async (req, res) => {
  try {
    const r = await one('SELECT 1 AS ok, (SELECT COUNT(*) FROM schema_migrations) AS migrations');
    return { status: 'ok', db: r && r.ok === 1 ? 'ok' : 'down', migrations: Number(r.migrations), version: pkg.version };
  } catch (e) {
    res.status(503);
    return { status: 'degraded', db: 'down', version: pkg.version };
  }
}));
module.exports = router;
