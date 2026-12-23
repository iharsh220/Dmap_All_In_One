'use strict';
/*
 * Item 166 (user 2026-12-23): "Help required" in the side menu, for everyone. A popup with a short message and the people
 * to contact for a D-Map issue.
 * User 2026-12-23 (change): no typing of details. The admin only PICKS registered users of the Digilabs department from a
 * dropdown; name, designation, email and phone come from the user record (always current). WhatsApp uses the same phone.
 * Stored in tenant_settings 'help.contacts' = { message, userIds: [...] }. An admin with settings.manage edits it in the
 * same popup; every change is logged as CONFIG.SETTING_CHANGED with before / after.
 */
const { exec, one, select } = require('../utils/db');
const { E } = require('../utils/errors');
const audit = require('./audit.service');
const settings = require('./settings.service');
const rbac = require('./rbac.service');

const KEY = 'help.contacts';
const DEPARTMENT = 'Digilabs';
const MAX_PEOPLE = 6;
const DEFAULT = { message: 'Facing an issue with D-Map? Please contact us. We are happy to help.', userIds: [] };

const text = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const ids = (v) => [...new Set((Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
function clean(v) {
  const src = v && typeof v === 'object' ? v : DEFAULT;
  return { message: text(src.message, 300) || DEFAULT.message, userIds: ids(src.userIds).slice(0, MAX_PEOPLE) };
}

// active staff users of the Digilabs department (by their department, or a membership in one of its divisions)
const PEOPLE_SQL = `SELECT u.id, u.name, u.email, u.phone, dg.name AS designation
     FROM users u
     LEFT JOIN designations dg ON dg.id = u.designation_id
    WHERE u.tenant_id = ? AND u.deleted_at IS NULL AND u.status = 'active' AND u.user_type = 'staff'
      AND (EXISTS (SELECT 1 FROM departments d WHERE d.id = u.department_id AND d.tenant_id = u.tenant_id AND d.name = ?)
           OR EXISTS (SELECT 1 FROM division_members dm JOIN divisions v ON v.id = dm.division_id JOIN departments d ON d.id = v.department_id
                       WHERE dm.user_id = u.id AND dm.valid_to IS NULL AND d.tenant_id = u.tenant_id AND d.name = ?))`;
const person = (u) => ({ id: Number(u.id), name: u.name || u.email, role: u.designation || '', email: u.email || '', phone: u.phone || '', whatsapp: u.phone || '' });

async function people(tenantId, onlyIds) {
  if (onlyIds && !onlyIds.length) return [];
  const rows = await select(`${PEOPLE_SQL}${onlyIds ? ` AND u.id IN (${onlyIds.map(() => '?').join(',')})` : ''} ORDER BY u.name`,
    [tenantId, DEPARTMENT, DEPARTMENT, ...(onlyIds || [])]);
  return rows.map(person);
}

const mayEdit = async (user) => (await rbac.grants(user, 'settings.manage')).some((x) => ['tenant', 'platform'].includes(x.scope_type)); // no log for a plain check

// GET /help/contacts (everyone signed in): the picked people in the admin's order; a person who left / is inactive is not shown
async function get(user) {
  const v = clean(await settings.get(user.tenantId, KEY, DEFAULT));
  const found = await people(user.tenantId, v.userIds);
  const byId = new Map(found.map((p) => [p.id, p]));
  return { message: v.message, contacts: v.userIds.map((id) => byId.get(id)).filter(Boolean), userIds: v.userIds, canEdit: await mayEdit(user) };
}

// GET /help/contacts/people (settings.manage): the dropdown list (Digilabs department)
async function options(user) {
  await rbac.requireTenantScope(user, 'settings.manage', { resourceType: 'tenant_setting', resourceId: KEY });
  return { department: DEPARTMENT, items: await people(user.tenantId) };
}

// PUT /help/contacts { message, userIds: [...] } (settings.manage)
async function update(user, b = {}) {
  await rbac.requireTenantScope(user, 'settings.manage', { resourceType: 'tenant_setting', resourceId: KEY });
  const errors = [];
  const want = ids(b.userIds);
  if (!want.length) errors.push('Pick at least one person');
  if (want.length > MAX_PEOPLE) errors.push(`At most ${MAX_PEOPLE} people`);
  if (String(b.message || '').length > 300) errors.push('Message: at most 300 characters');
  if (want.length && want.length <= MAX_PEOPLE) {
    const ok = new Set((await people(user.tenantId, want)).map((p) => p.id));
    const bad = want.filter((id) => !ok.has(id));
    if (bad.length) errors.push(`Only active users of the ${DEPARTMENT} department can be picked (not allowed: ${bad.join(', ')})`);
  }
  if (errors.length) throw E.badRequest('Please check the help contacts', errors);
  const next = clean({ message: b.message, userIds: want });
  const raw = await settings.get(user.tenantId, KEY, DEFAULT);
  const before = clean(raw);
  if (JSON.stringify(before) === JSON.stringify(next) && raw && Array.isArray(raw.userIds)) return { ...(await get(user)), changed: false };
  const had = await one('SELECT id FROM tenant_settings WHERE tenant_id = ? AND setting_key = ?', [user.tenantId, KEY]);
  if (had) await exec('UPDATE tenant_settings SET setting_value = ?, updated_by = ? WHERE id = ?', [JSON.stringify(next), user.id, had.id]);
  else {
    await exec('INSERT INTO tenant_settings (tenant_id, setting_key, setting_value, description, updated_by) VALUES (?, ?, ?, ?, ?)',
      [user.tenantId, KEY, JSON.stringify(next), 'Item 166: "Help required" popup: message + the Digilabs users to contact (picked by the admin)', user.id]);
  }
  settings.clear(user.tenantId);
  const names = new Map((await people(user.tenantId, [...new Set([...before.userIds, ...next.userIds])])).map((p) => [p.id, p.name]));
  const show = (v) => ({ message: v.message, people: v.userIds.map((id) => ({ id, name: names.get(id) || null })) });
  await audit.logEvent('CONFIG.SETTING_CHANGED', { action: 'help_contacts', entityType: 'tenant_setting', entityLabel: KEY, before: show(before), after: show(next) });
  return { ...(await get(user)), changed: true };
}

module.exports = { get, options, update, DEFAULT };
