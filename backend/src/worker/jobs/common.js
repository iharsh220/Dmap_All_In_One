'use strict';
// helpers shared by the scheduled job handlers
const { select } = require('../../utils/db');

// platform-wide job rows (tenant_id NULL) run for every active tenant
const tenants = async (job) => (job.tenant_id ? [{ id: job.tenant_id }]
  : select("SELECT id FROM tenants WHERE status IN ('active','trial') AND deleted_at IS NULL ORDER BY id"));

// 'YYYY-MM-DD' of `now` in a time zone
const localDate = (now, timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

// hour 0-23 of `now` in a time zone
const localHour = (now, timeZone) => Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(now));

// 'YYYY-MM-DD' + n days
const addDays = (ymd, n) => { const d = new Date(`${ymd}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// whole days from a to b ('YYYY-MM-DD')
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

// '14 Dec'
const shortDate = (ymd) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' });

module.exports = { tenants, localDate, localHour, addDays, daysBetween, shortDate };
