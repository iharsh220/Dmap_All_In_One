'use strict';
// Last middleware: turns any error into { error: { code, message, details, requestId } }.
// Writes the SECURITY.* event carried by the error (after rollback) and
// every 5xx to error_logs. Internal messages never reach the client.
const { AppError, fromDbError } = require('../utils/errors');
const audit = require('../services/audit.service');

// eslint-disable-next-line no-unused-vars
module.exports = async function errorHandler(err, req, res, next) {
  let e = err instanceof AppError ? err : fromDbError(err);
  if (!e && err && err.type === 'entity.parse.failed') e = new AppError(400, 'BAD_JSON', 'Request body is not valid JSON');
  if (!e && err && err.type === 'entity.too.large') e = new AppError(413, 'TOO_LARGE', 'Request body too large');
  if (!e) e = new AppError(500, 'INTERNAL', 'Something went wrong. The error was logged.');
  if (req.ctx) req.ctx.errorCode = e.code;

  if (e.securityEvent) {
    const { code, ...rest } = e.securityEvent;
    await audit.logSafe(code, rest);
  }
  if (e.status >= 500) await audit.logError(err, { level: 'error', source: 'api' });

  if (res.headersSent) return;
  res.status(e.status).json({ error: { code: e.code, message: e.message, details: e.details, requestId: req.ctx && req.ctx.requestId } });
};
