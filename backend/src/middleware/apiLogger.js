'use strict';
// One api_request_logs row per API call (not health checks, not the app's 30-second
// live-update poll /me/updates (D-035), not frontend files / pages).
// Stores the route TEMPLATE and query parameter NAMES only - never values or bodies.
const os = require('os');
const { insert } = require('../utils/db');
const { routeOf } = require('../utils/handler');
const HOST = os.hostname().slice(0, 100);

module.exports = function apiLogger(req, res, next) {
  res.on('finish', () => {
    if (req.path.endsWith('/health') || (req.path.endsWith('/me/updates') && res.statusCode < 400) || !req.originalUrl.includes('/api/')) return;
    const c = req.ctx || {};
    const ms = Number((process.hrtime.bigint() - (c.startedAt || process.hrtime.bigint())) / 1000000n);
    insert('api_request_logs', {
      tenant_id: c.tenantId || null, request_id: c.requestId, correlation_id: c.correlationId || null,
      user_id: c.userId || null, session_id: c.sessionId || null, http_method: req.method,
      http_route: c.route || (req.route ? routeOf(req) : null),
      http_path: req.originalUrl.split('?')[0].slice(0, 500),
      query_keys: Object.keys(req.query || {}).join(',').slice(0, 500) || null,
      status_code: res.statusCode, duration_ms: ms,
      request_bytes: Number(req.get('Content-Length')) || null, response_bytes: Number(res.get('Content-Length')) || null,
      ip_address: c.ip || null, user_agent: c.userAgent || null, error_code: c.errorCode || null, server_host: HOST,
    }).catch((e) => console.error('[api_request_logs] write failed:', e.message));
  });
  next();
};
