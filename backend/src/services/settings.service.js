'use strict';
// tenant_settings reader with a 60 s in-process cache.
const { select } = require('../utils/db');
const cache = new Map(); // tenantId -> { at, map }
const TTL = 60000;

async function all(tenantId) {
  const hit = cache.get(tenantId);
  if (hit && Date.now() - hit.at < TTL) return hit.map;
  const rows = await select('SELECT setting_key, setting_value FROM tenant_settings WHERE tenant_id = ?', [tenantId]);
  const map = {};
  for (const r of rows) {
    let v = r.setting_value;
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch (_) { /* keep string */ } }
    map[r.setting_key] = v;
  }
  cache.set(tenantId, { at: Date.now(), map });
  return map;
}
async function get(tenantId, key, fallback) {
  const m = await all(tenantId);
  return m[key] === undefined ? fallback : m[key];
}
const clear = (tenantId) => (tenantId ? cache.delete(tenantId) : cache.clear());

module.exports = { get, all, clear };
