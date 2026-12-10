'use strict';
/*
 * Item 54: legacy field-force paths (/salesusers/*), same request + response shape as legacy
 * (Dmap_Backend/routes/salesUserActivityRoutes). docs/FIELD.md.
 *   pub   sales_login + sales_activities (the Field Force app; no D-Map sign-in in front)
 *   data  HO staff, behind the normal sign-in: my_sales_users, my_doctors, upload_sales_users, upload_doctors
 *         (the uploads run the item 54 import: update + add + set missing inactive, set-password links)
 * Activity SSO (sso_check / open_activity) was dropped (D-028).
 */
const pub = require('express').Router();
const data = require('express').Router();
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const env = require('../config/env');
const sales = require('../services/salesApi.service');
const fieldImport = require('../services/fieldImport.service');
const rbac = require('../services/rbac.service');
const audit = require('../services/audit.service');
const { select } = require('../utils/db');
const { E } = require('../utils/errors');

// legacy shape for every error on these paths
const send = (res, r) => res.status(r.status).json(r.body);
const wrap = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (e) {
    if (!e.status || e.status >= 500) await audit.logError(e, { source: 'api' });
    res.status(e.status && e.status < 500 ? e.status : 500).json({ success: false, error: e.status && e.status < 500 ? e.message : 'Something went wrong', ...(e.details ? { details: e.details } : {}) });
  }
};

const loginLimiter = rateLimit({
  windowMs: 60000, limit: env.auth.loginRateLimitPerMin, standardHeaders: 'draft-7', legacyHeaders: false,
  handler: async (req, res) => {
    await audit.logSafe('SECURITY.RATE_LIMITED', { details: { route: 'salesusers/sales_login' } });
    res.status(429).json({ success: false, error: 'Too many attempts. Wait a minute.' });
  },
});

pub.post('/salesusers/sales_login', loginLimiter, wrap(async (req, res) => send(res, await sales.login(req.body || {}))));
pub.get('/salesusers/sales_activities', wrap(async (req, res) => send(res, await sales.activities(req.get('Authorization')))));
pub.all(['/salesusers/sso_check', '/salesusers/open_activity'], (req, res) => res.status(410).json({ success: false, error: 'Activity single sign-on is not used any more.' }));

// ---------------------------------------------------------------- HO (signed in)
async function hoDivisions(user) {
  const perm = 'field_activity.manage';
  if (!(await rbac.grants(user, perm)).length) throw E.forbidden(`You do not have permission: ${perm}`, { code: 'SECURITY.PERMISSION_DENIED', permissionCode: perm });
  return rbac.visibleDivisions(user, perm); // null = all
}
const inDivs = (col, divs) => (divs === null ? ['', []] : divs.length ? [` AND ${col} IN (${divs.map(() => '?').join(',')})`, divs] : [' AND 1 = 0', []]);

data.get('/salesusers/my_sales_users', wrap(async (req, res) => {
  const [w, p] = inDivs('fp.division_id', await hoDivisions(req.user));
  const rows = await select(`SELECT u.id, u.name, u.email, u.phone, u.status, u.created_at, u.updated_at, u.last_login_at, u.email_verified_at,
                                    fp.emp_code, fp.sap_code, fp.field_level, fp.hq, fp.region, fp.zone, fp.division_id, fp.am_sap_code, fp.rm_sap_code, fp.zm_sap_code,
                                    d.name AS division_title
                               FROM field_profiles fp JOIN users u ON u.id = fp.user_id LEFT JOIN divisions d ON d.id = fp.division_id
                              WHERE fp.tenant_id = ? AND u.deleted_at IS NULL${w} ORDER BY d.name, u.name LIMIT 20000`, [req.user.tenantId, ...p]);
  await audit.logEvent('DATA.REPORT_VIEWED', { accessType: 'search', resourceType: 'field_user', recordCount: rows.length, filters: { channel: 'legacy_api' } });
  res.json({ success: true, data: rows.map(sales.legacyRow) });
}));

data.get('/salesusers/my_doctors', wrap(async (req, res) => {
  const [w, p] = inDivs('dr.division_id', await hoDivisions(req.user));
  const sap = req.query.sap_code !== undefined ? String(req.query.sap_code).slice(0, 100) : null;
  const rows = await select(`SELECT dr.id, dr.name AS dr_name, dr.pcode AS dr_pcode, dr.sap_code, dr.speciality, dr.prescriber_status, dr.division_id,
                                    dr.created_at, dr.updated_at, d.name AS division_title
                               FROM doctors dr JOIN divisions d ON d.id = dr.division_id
                              WHERE dr.tenant_id = ? AND dr.deleted_at IS NULL${w}${sap !== null ? ' AND dr.sap_code = ?' : ''} ORDER BY dr.name LIMIT 50000`,
  [req.user.tenantId, ...p, ...(sap !== null ? [sap] : [])]);
  await audit.logEvent('DATA.REPORT_VIEWED', { accessType: 'search', resourceType: 'doctor', recordCount: rows.length, filters: { channel: 'legacy_api', sap_code: sap } });
  res.json({ success: true, data: rows });
}));

// one file: legacy field "csv_file", the new page sends "file"
const upload = (req, res, next) => multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 10, fieldSize: 200 } })
  .any()(req, res, (err) => {
    if (err) return res.status(400).json({ success: false, error: err.code === 'LIMIT_FILE_SIZE' ? 'The file is larger than 10 MB' : 'Upload one .csv or .xlsx file' });
    req.file = (req.files || []).find((f) => ['file', 'csv_file'].includes(f.fieldname)) || null;
    return next();
  });
data.post('/salesusers/upload_sales_users', upload, wrap(async (req, res) => {
  const r = await fieldImport.importUsers(req.user, req.body || {}, req.file);
  res.json({ success: true, message: 'File imported', file_name: req.file && req.file.originalname, ...r });
}));
data.post('/salesusers/upload_doctors', upload, wrap(async (req, res) => {
  const r = await fieldImport.importDoctors(req.user, req.body || {}, req.file);
  res.json({ success: true, message: 'File imported', file_name: req.file && req.file.originalname, ...r });
}));

module.exports = { pub, data, upload };
