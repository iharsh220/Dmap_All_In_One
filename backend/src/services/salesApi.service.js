'use strict';
/*
 * Item 54 (user 2026-12-10): the legacy field-force API kept with the SAME request / response shape, so the
 * separate "Alembic Field Force" app only changes its base URL (legacy: /salesusers/*).
 *   POST /salesusers/sales_login        { identifier, password, loginType: email | sapcode | empcode }
 *   GET  /salesusers/sales_activities   Bearer <token from sales_login>
 * Inside it is the normal D-Map sign-in (auth.login): hashed password, lockout, device limit, session token,
 * AUTH.* logs. Legacy compared plain-text passwords and its token was the SAP code in base64 (forgeable).
 * Only field users (a field_profiles row) may sign in here.
 */
const { one, select } = require('../utils/db');
const env = require('../config/env');
const audit = require('./audit.service');
const auth = require('./auth.service');
const field = require('./field.service');

const COLUMN = { email: 'u.email', sapcode: 'fp.sap_code', empcode: 'fp.emp_code' };
const PROFILE = `SELECT u.id, u.name, u.email, u.phone, u.status, u.created_at, u.updated_at, u.last_login_at, u.email_verified_at,
                        fp.emp_code, fp.sap_code, fp.field_level, fp.hq, fp.region, fp.zone, fp.division_id, fp.am_sap_code, fp.rm_sap_code, fp.zm_sap_code,
                        d.name AS division_title
                   FROM field_profiles fp JOIN users u ON u.id = fp.user_id LEFT JOIN divisions d ON d.id = fp.division_id`;

// one legacy `sales` row (password never returned)
const legacyRow = (p) => ({
  id: p.id, emp_code: p.emp_code, emp_name: p.name, level: p.field_level, hq: p.hq, region: p.region, zone: p.zone,
  division_id: p.division_id, sap_code: p.sap_code, am_sapcode: p.am_sap_code, rm_sapcode: p.rm_sap_code, zm_sapcode: p.zm_sap_code,
  mobile_number: p.phone, email_id: p.email, user_type: 'sales', email_verified_status: p.email_verified_at ? 1 : 0,
  account_status: p.status, last_login: p.last_login_at, created_at: p.created_at, updated_at: p.updated_at, division_title: p.division_title,
});

// answers in the legacy shape: { success, ... } / { success: false, error }
const fail = (status, error, extra = {}) => ({ status, body: { success: false, error, ...extra } });

async function login(b = {}) {
  const { identifier, password, loginType } = b;
  if (!password || !identifier || !loginType) return fail(400, 'Identifier, password, and loginType are required');
  const col = COLUMN[String(loginType).toLowerCase()];
  if (!col) return fail(400, 'Invalid loginType');
  const tenant = await one('SELECT id FROM tenants WHERE code = ?', [env.defaultTenantCode]);
  if (!tenant) return fail(401, 'Invalid login details.');
  const id = String(identifier).trim().slice(0, 190);
  const found = await select(`${PROFILE} WHERE fp.tenant_id = ? AND u.deleted_at IS NULL AND ${col} = ? LIMIT 2`,
    [tenant.id, col === 'u.email' ? id.toLowerCase() : id]);
  if (found.length !== 1) {
    // unknown code, or the same SAP code on two people: never guess
    await audit.logSafe('AUTH.LOGIN_FAILED', { tenantId: tenant.id, outcome: 'failure', email: col === 'u.email' ? id.toLowerCase() : null,
      failureReason: 'unknown_user', authMethod: 'password', metadata: { channel: 'field_app', login_type: loginType, matches: found.length } });
    return fail(401, 'Invalid login details.');
  }
  let out;
  try {
    out = await auth.login({ email: found[0].email, password: String(password), logoutSessionId: b.logoutSessionId });
  } catch (e) {
    if (e.code === 'SESSION_LIMIT') return fail(409, e.message, { code: e.code, sessions: e.details && e.details.sessions });
    if (e.code === 'ACCOUNT_LOCKED' || e.code === 'ACCOUNT_INACTIVE') return fail(e.status || 401, e.message, { code: e.code });
    if (e.status === 401 || e.status === 400) return fail(401, 'Invalid login details.');
    throw e;
  }
  const p = await one(`${PROFILE} WHERE u.id = ?`, [found[0].id]);
  return { status: 200, body: { success: true, token: out.token, expiresAt: out.expiresAt, data: [legacyRow(p)] } };
}

// activities of the signed-in field user (legacy keys); visible_to of the activity is applied
async function activities(authHeader) {
  const h = String(authHeader || '');
  const token = h.toLowerCase().startsWith('bearer ') ? h.slice(7).trim() : null;
  let user;
  try { user = await auth.authenticate(token); } catch (e) { return fail(401, 'Invalid login details.'); }
  const prof = await one('SELECT user_id FROM field_profiles WHERE user_id = ?', [user.id]);
  if (!prof) return fail(401, 'Invalid login details.');
  let list;
  try { list = await field.listActivities(user, { limit: 500, mine: 'true' }); } catch (e) { return fail(e.status || 403, e.message); }
  const data = list.items.map((a) => ({
    id: a.id, created_user_id: a.created_by, division_id: a.division_id, visible_to: a.visible_to.join(','), activity_name: a.name,
    start_date: a.start_date, end_date: a.end_date, activity_link: a.activity_link, data_link: a.data_link, description: a.description,
    comment: a.comment, activity_status: a.status === 'active' ? 1 : 0, created_at: a.created_at, updated_at: a.updated_at, division_title: a.division_name,
  }));
  await audit.logSafe('DATA.REPORT_VIEWED', { tenantId: user.tenantId, userId: user.id, accessType: 'view', resourceType: 'field_activity', recordCount: data.length, filters: { channel: 'field_app' } });
  return { status: 200, body: { success: true, data } };
}

module.exports = { login, activities, legacyRow };
