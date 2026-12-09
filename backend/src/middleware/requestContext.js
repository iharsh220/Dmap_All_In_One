'use strict';
// Gives every request a request id + correlation id and opens the
// AsyncLocalStorage context that all log writers read.
const ctx = require('../utils/context');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// "https://host[:port]" the browser used: X-Forwarded-Host only from a trusted proxy, else Host
function originOf(req) {
  const xf = req.get('X-Forwarded-Host');
  const trustFn = req.app && req.app.get('trust proxy fn');
  const useXf = xf && trustFn && trustFn(req.socket && req.socket.remoteAddress, 0);
  const host = String((useXf ? xf.split(',')[0] : req.get('host')) || '').trim();
  return host ? `${req.protocol}://${host}` : null;
}

module.exports = function requestContext(req, res, next) {
  const incoming = req.get('X-Correlation-Id');
  const store = {
    requestId: ctx.newId(),
    correlationId: incoming && UUID.test(incoming) ? incoming.toLowerCase() : ctx.newId(),
    ip: req.ip, userAgent: (req.get('User-Agent') || '').slice(0, 500) || null,
    appOrigin: originOf(req), // email links (utils/appUrl.js checks the host is trusted)
    method: req.method, route: null, startedAt: process.hrtime.bigint(),
  };
  req.ctx = store;
  res.set('X-Request-Id', store.requestId);
  res.set('X-Correlation-Id', store.correlationId);
  ctx.run(store, next);
};
