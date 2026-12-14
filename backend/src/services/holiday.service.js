'use strict';
/*
 * Item 88: the company holiday calendar (table holidays, migration 020).
 * A holiday is not a working day: lead times (utils/leadTime) skip it, a task start date cannot be on it,
 * and the daily reminder / alert / digest jobs skip the day. Super Admin manages the list (Dashboard > Setup > Holidays).
 * Logged: HOLIDAY.ADDED / HOLIDAY.REMOVED. Cached 60 s per tenant.
 */
const { select, insert, exec, one } = require('../utils/db');
const { E } = require('../utils/errors');
const audit = require('./audit.service');

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const cache = new Map(); // tenantId -> { at, set }
async function set(tenantId) {
  const hit = cache.get(tenantId);
  if (hit && Date.now() - hit.at < 60000) return hit.set;
  const rows = await select("SELECT DATE_FORMAT(holiday_date, '%Y-%m-%d') AS d FROM holidays WHERE tenant_id = ?", [tenantId]).catch(() => []);
  const s = new Set(rows.map((r) => r.d));
  cache.set(tenantId, { at: Date.now(), set: s });
  return s;
}
const isHoliday = async (tenantId, ymd) => (await set(tenantId)).has(ymd);

async function adminOnly(user) {
  if ((await require('./legacyAdmin/common.service').jobRoleId(user)) !== 1) throw E.forbidden('Only the Super Admin manages holidays', { code: 'SECURITY.PERMISSION_DENIED' });
}

async function list(user, q = {}) {
  const year = /^\d{4}$/.test(String(q.year || '')) ? Number(q.year) : null;
  const items = await select(`SELECT h.id, DATE_FORMAT(h.holiday_date, '%Y-%m-%d') AS date, h.name, u.name AS added_by, h.created_at
                                FROM holidays h LEFT JOIN users u ON u.id = h.created_by
                               WHERE h.tenant_id = ? ${year ? 'AND YEAR(h.holiday_date) = ?' : ''} ORDER BY h.holiday_date`, [user.tenantId, ...(year ? [year] : [])]);
  return { items };
}

async function add(user, b = {}) {
  await adminOnly(user);
  const date = String(b.date || '').trim(); const name = String(b.name || '').trim().slice(0, 120);
  const errors = [];
  if (!DATE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) errors.push('date must be YYYY-MM-DD');
  if (!name) errors.push('name is required');
  if (errors.length) throw E.badRequest('Invalid holiday', errors);
  if (await one('SELECT id FROM holidays WHERE tenant_id = ? AND holiday_date = ?', [user.tenantId, date])) throw E.conflict('That date is already a holiday', 'HOLIDAY_EXISTS');
  const id = await insert('holidays', { tenant_id: user.tenantId, holiday_date: date, name, created_by: user.id });
  cache.delete(user.tenantId);
  await audit.logEvent('HOLIDAY.ADDED', { entityType: 'holiday', entityId: id, entityLabel: `${date} ${name}`, after: { date, name } });
  return { id, date, name };
}

async function remove(user, id) {
  await adminOnly(user);
  const h = await one("SELECT id, DATE_FORMAT(holiday_date, '%Y-%m-%d') AS date, name FROM holidays WHERE id = ? AND tenant_id = ?", [Number(id), user.tenantId]);
  if (!h) throw E.notFound('Holiday');
  await exec('DELETE FROM holidays WHERE id = ?', [h.id]);
  cache.delete(user.tenantId);
  await audit.logEvent('HOLIDAY.REMOVED', { entityType: 'holiday', entityId: h.id, entityLabel: `${h.date} ${h.name}`, before: { date: h.date, name: h.name } });
  return { removed: true };
}

module.exports = { set, isHoliday, list, add, remove, clear: () => cache.clear() };
