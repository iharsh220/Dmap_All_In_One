'use strict';
// Small body validator: collects every problem, then throws one 400 with details[].
const { E } = require('./errors');

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z?)?$/;

function checker(what) {
  const errors = [];
  const v = {
    errors,
    need: (cond, msg) => { if (!cond) errors.push(msg); return v; },
    str: (val, name, { required = false, max = 255 } = {}) => {
      if (val === undefined || val === null || String(val).trim() === '') { if (required) errors.push(`${name} is required`); return v; }
      if (typeof val !== 'string') errors.push(`${name} must be text`);
      else if (val.trim().length > max) errors.push(`${name} must be at most ${max} characters`);
      return v;
    },
    int: (val, name, { required = false } = {}) => {
      if (val === undefined || val === null || val === '') { if (required) errors.push(`${name} is required`); return v; }
      if (!Number.isInteger(Number(val)) || Number(val) <= 0) errors.push(`${name} must be a positive id`);
      return v;
    },
    oneOf: (val, name, list, { required = false } = {}) => {
      if (val === undefined || val === null || val === '') { if (required) errors.push(`${name} is required`); return v; }
      if (!list.includes(val)) errors.push(`${name} must be one of ${list.join(', ')}`);
      return v;
    },
    email: (val, name = 'email', { required = false } = {}) => {
      if (!val) { if (required) errors.push(`${name} is required`); return v; }
      if (typeof val !== 'string' || !EMAIL.test(val.trim()) || val.length > 190) errors.push(`${name} is not a valid email`);
      return v;
    },
    date: (val, name, { required = false } = {}) => {
      if (!val) { if (required) errors.push(`${name} is required`); return v; }
      if (typeof val !== 'string' || !DATE_TIME.test(val) || isNaN(Date.parse(val))) errors.push(`${name} must be an ISO date/time (UTC)`);
      return v;
    },
    done: () => { if (errors.length) throw E.badRequest(`Invalid ${what}`, errors); },
  };
  return v;
}
const trimOrNull = (s) => (s === undefined ? undefined : s === null || String(s).trim() === '' ? null : String(s).trim());
const idOrNull = (n) => (n === undefined ? undefined : n === null || n === '' ? null : Number(n));
const paging = (q) => ({ limit: Math.min(Math.max(Number(q.limit) || 50, 1), 200), offset: Math.max(Number(q.offset) || 0, 0) });

module.exports = { checker, trimOrNull, idOrNull, paging, EMAIL };
