'use strict';
// Gives every request a request id + correlation id and opens the
// AsyncLocalStorage context that all log writers read.
const ctx = require('../utils/context');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

module.exports = function requestContext(req, res, next) {
  const incoming = req.get('X-Correlation-Id');
  const store = {
    requestId: ctx.newId(),
    correlationId: incoming && UUID.test(incoming) ? incoming.toLowerCase() : ctx.newId(),
    ip: req.ip, userAgent: (req.get('User-Agent') || '').slice(0, 500) || null,
    method: req.method, route: null, startedAt: process.hrtime.bigint(),
  };
  req.ctx = store;
  res.set('X-Request-Id', store.requestId);
  res.set('X-Correlation-Id', store.correlationId);
  ctx.run(store, next);
};
