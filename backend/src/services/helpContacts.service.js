'use strict';
/*
 * Item 166 (user 2026-12-23): "Help required" in the side menu, for everyone. A popup with a short message and the people
 * to contact for a D-Map issue (name, role, email, phone, WhatsApp).
 * Stored in tenant_settings 'help.contacts' (JSON). An admin with settings.manage edits it in the same popup
 * (no code change); every change is logged as CONFIG.SETTING_CHANGED with before / after.
 */
const { exec, one } = require('../utils/db');
const { E } = require('../utils/errors');
const audit = require('./audit.service');
const settings = require('./settings.service');
const rbac = require('./rbac.service');

const KEY = 'help.contacts';
const MAX_CONTACTS = 6;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,100}\.[^\s@]{2,20}$/;
const PHONE = /^\+?[0-9 ()-]{6,20}$/;
const DEFAULT = {
  message: 'Facing an issue with D-Map? Please contact us. We are happy to help.',
  contacts: [{ name: 'Kiran', role: 'Manager' }, { name: 'Gautam', role: '' }, { name: 'Harsh', role: '' }],
};

const text = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
function clean(v) {
  const src = v && typeof v === 'object' ? v : DEFAULT;
  const contacts = (Array.isArray(src.contacts) ? src.contacts : []).slice(0, MAX_CONTACTS).map((c) => ({
    name: text(c && c.name, 80), role: text(c && c.role, 80), email: text(c && c.email, 160),
    phone: text(c && c.phone, 20), whatsapp: text(c && c.whatsapp, 20),
  })).filter((c) => c.name);
  return { message: text(src.message, 300) || DEFAULT.message, contacts };
}

// GET /help/contacts (everyone signed in)
async function get(user) {
  const v = clean(await settings.get(user.tenantId, KEY, DEFAULT));
  const g = await rbac.grants(user, 'settings.manage'); // a plain check: nothing is logged for people who may not edit
  return { ...v, canEdit: g.some((x) => ['tenant', 'platform'].includes(x.scope_type)) };
}

// PUT /help/contacts { message, contacts: [{ name, role, email, phone, whatsapp }] } (settings.manage)
async function update(user, b = {}) {
  await rbac.requireTenantScope(user, 'settings.manage', { resourceType: 'tenant_setting', resourceId: KEY });
  const errors = [];
  const rows = Array.isArray(b.contacts) ? b.contacts : [];
  if (!rows.length) errors.push('Add at least one person');
  if (rows.length > MAX_CONTACTS) errors.push(`At most ${MAX_CONTACTS} people`);
  rows.forEach((c, i) => {
    const n = `Person ${i + 1}`;
    if (!text(c && c.name, 80)) errors.push(`${n}: name is required`);
    const email = text(c && c.email, 160); if (email && !EMAIL.test(email)) errors.push(`${n}: email is not valid`);
    for (const f of ['phone', 'whatsapp']) { const p = text(c && c[f], 30); if (p && !PHONE.test(p)) errors.push(`${n}: ${f === 'phone' ? 'phone' : 'WhatsApp'} number is not valid`); }
  });
  if (String(b.message || '').length > 300) errors.push('Message: at most 300 characters');
  if (errors.length) throw E.badRequest('Please check the help contacts', errors);
  const next = clean({ message: b.message, contacts: rows });
  const before = clean(await settings.get(user.tenantId, KEY, DEFAULT));
  if (JSON.stringify(before) === JSON.stringify(next)) return { ...next, canEdit: true, changed: false };
  const had = await one('SELECT id FROM tenant_settings WHERE tenant_id = ? AND setting_key = ?', [user.tenantId, KEY]);
  if (had) await exec('UPDATE tenant_settings SET setting_value = ?, updated_by = ? WHERE id = ?', [JSON.stringify(next), user.id, had.id]);
  else {
    await exec('INSERT INTO tenant_settings (tenant_id, setting_key, setting_value, description, updated_by) VALUES (?, ?, ?, ?, ?)',
      [user.tenantId, KEY, JSON.stringify(next), 'Item 166: "Help required" popup: message + people to contact for a D-Map issue', user.id]);
  }
  settings.clear(user.tenantId);
  await audit.logEvent('CONFIG.SETTING_CHANGED', { action: 'help_contacts', entityType: 'tenant_setting', entityLabel: KEY, before, after: next });
  return { ...next, canEdit: true, changed: true };
}

module.exports = { get, update, DEFAULT };
