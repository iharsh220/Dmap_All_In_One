'use strict';
// Removes secrets before anything is written to a log table.
const SECRET_KEYS = /pass(word)?|secret|token|authorization|cookie|api[_-]?key|otp|hash|session[_-]?key/i;
const MAX_STR = 2000;

function redact(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 6) return '[depth]';
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => redact(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEYS.test(k) ? '[REDACTED]' : redact(v, depth + 1);
    return out;
  }
  if (typeof value === 'string' && value.length > MAX_STR) return value.slice(0, MAX_STR) + '…';
  return value;
}
// stack traces: drop absolute home paths
const redactStack = (s) => (s ? String(s).replace(/\/(Users|home)\/[^/]+/g, '/~').slice(0, 8000) : null);

module.exports = { redact, redactStack };
