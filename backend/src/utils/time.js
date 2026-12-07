'use strict';
// DB returns DATETIME as UTC strings ('2026-12-04 10:00:00.000').
const parse = (s) => (s ? (s instanceof Date ? s : new Date(String(s).replace(' ', 'T') + 'Z')) : null);
const addMinutes = (d, m) => new Date(d.getTime() + m * 60000);
const addDays = (d, n) => new Date(d.getTime() + n * 86400000);
module.exports = { parse, addMinutes, addDays };
