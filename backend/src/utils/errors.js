'use strict';
// AppError carries the HTTP status, a stable error code and (optionally)
// a security event that the error handler writes AFTER the transaction
// rolled back (so the denial is never lost with the rollback).
class AppError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = extra.details;
    this.securityEvent = extra.securityEvent; // { code, ...fields }
    this.authEvent = extra.authEvent;
  }
}
const E = {
  badRequest: (msg, details) => new AppError(400, 'VALIDATION_FAILED', msg, { details }),
  unauthorized: (msg = 'Sign in required', code = 'UNAUTHENTICATED') => new AppError(401, code, msg),
  forbidden: (msg, securityEvent) => new AppError(403, 'FORBIDDEN', msg, { securityEvent }),
  notFound: (what = 'Record') => new AppError(404, 'NOT_FOUND', `${what} not found`),
  conflict: (msg, code = 'CONFLICT', securityEvent) => new AppError(409, code, msg, { securityEvent }),
  unprocessable: (msg, code = 'RULE_VIOLATION', securityEvent) => new AppError(422, code, msg, { securityEvent }),
};

// Map MariaDB/MySQL errors raised by our triggers / constraints to clean API errors.
function fromDbError(err) {
  const o = err && (err.original || err.parent || err);
  if (!o || !o.code) return null;
  const msg = o.sqlMessage || o.message || '';
  if (o.sqlState === '45000') return new AppError(422, 'RULE_VIOLATION', msg);           // SIGNAL in a trigger
  if (o.code === 'ER_DUP_ENTRY') return new AppError(409, 'DUPLICATE', 'Duplicate record');
  if (o.code === 'ER_CHECK_CONSTRAINT_VIOLATED' || o.errno === 4025) return new AppError(422, 'RULE_VIOLATION', msg);
  if (o.code === 'ER_NO_REFERENCED_ROW_2' || o.code === 'ER_NO_REFERENCED_ROW') return new AppError(422, 'BAD_REFERENCE', 'Referenced record does not exist');
  if (o.code === 'ER_LOCK_DEADLOCK' || o.code === 'ER_LOCK_WAIT_TIMEOUT') return new AppError(409, 'RETRY', 'Busy, please retry');
  return null;
}

module.exports = { AppError, E, fromDbError };
