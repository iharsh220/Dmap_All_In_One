'use strict';
/*
 * Item 36: the admin panel, an exact copy of the legacy one (D-033).
 * The legacy UI files live unchanged in frontend/admin/ (small adapter edits are marked [DMAP-NEW n]).
 * Item 124 (user 2026-12-18 "frontend par api acha nai lag raha"): the pages open at <app>/admin/<page> (e.g. /digilabs/dmap/admin/overview),
 * like the app's own pages; the old <api>/datatable/admin/<page> links redirect there (301). The DATA stays at <api>/datatable/admin/...
 * admin-app.js finds the app and the API from the page URL.
 *   pages:  public HTML / CSS / JS (no data in them); the page script sends you to sign in
 *   data:   <api>/datatable/admin/... with a token, same JSON shape as legacy ({ success, data, ... })
 * Who: admins, managers, creative team. PMT-only users: "coming soon" (user 2026-12-09), 403 here.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const h = require('../utils/handler');
const { E } = require('../utils/errors');
const rbac = require('../services/rbac.service');
const legacy = require('../services/legacyAdmin');
const env = require('../config/env');

const DIR = path.join(__dirname, '..', '..', '..', 'frontend', 'admin');
const PAGES = { projectsdetails: 'admin.html' };
['overview', 'whats-new', 'clients', 'taskdetails', 'issuedetails', 'workrequesttasks', 'work-report', 'leaves',
  'reports', 'master-data', 'feedback', 'feedback-manager', 'feedback-creative', 'master-card', 'cost-report', 'holidays', 'first-time-right', 'brand-report', 'change-reasons', 'handover', 'users', 'logs', 'emails', 'data-check', 'support'].forEach((p) => { PAGES[p] = `${p}.html`; });
// item 142: pages taken out (user 2026-12-21); an old bookmark opens the overview
const REMOVED = ['powerbi', 'main-report'];

// CSP: the legacy pages have inline <script> blocks: allow exactly those (sha256), nothing else inline
const sha = (s) => `'sha256-${crypto.createHash('sha256').update(s, 'utf8').digest('base64')}'`;
const cache = new Map();
function pageFile(file) {
  const full = path.join(DIR, file);
  const stat = fs.statSync(full);
  const hit = cache.get(file);
  if (hit && hit.mtime === stat.mtimeMs) return hit;
  // HTML parsers normalize CRLF and lone CR to LF before checking inline script hashes.
  const html = fs.readFileSync(full, 'utf8').replace(/\r\n?/g, '\n');
  const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => sha(m[1]));
  const csp = ["default-src 'self'", "base-uri 'self'", "object-src 'none'", "frame-ancestors 'self'", "form-action 'self'",
    `script-src 'self' ${hashes.join(' ')} 'unsafe-hashes' ${sha('event.stopPropagation()')}`,
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src 'self' data: blob: https:", "connect-src 'self'", "frame-src 'self'"].join('; ');
  const out = { html, csp, mtime: stat.mtimeMs };
  cache.set(file, out);
  return out;
}

// ---- public: UI files ----
const pages = express.Router();
pages.get('/datatable/admin/admin-app.js', (req, res) => res.type('application/javascript').set('Cache-Control', 'no-cache').sendFile(path.join(DIR, 'admin-app.js')));
pages.get('/datatable/admin/dmap-theme.css', (req, res) => res.type('text/css').set('Cache-Control', 'no-cache').sendFile(path.join(DIR, 'dmap-theme.css')));
// B-43: the font and the icons come from our own server (networks that block the internet showed empty squares)
pages.use('/datatable/admin/fonts', express.static(path.join(DIR, '..', 'assets', 'fonts'), { index: false, maxAge: '7d' }));
// item 105 (U20): zip helper of the Excel export, from our own server (admin-app.js loadZip); it comes with exceljs
pages.get('/datatable/admin/jszip.js', (req, res) => res.type('application/javascript').set('Cache-Control', 'public, max-age=86400').sendFile(require.resolve('jszip/dist/jszip.min.js')));
// sign in happens in the new app; it comes back to /admin, which opens the overview
pages.get('/datatable/admin/login', (req, res) => {
  const app = req.baseUrl.replace(/\/api$/, '').replace(/\/$/, '');
  res.redirect(302, `${app}/login?next=${encodeURIComponent('/admin')}`);
});
// item 124: old page links (bookmarks, mails) -> the new page URL, query kept (the hash stays in the browser)
const APP_BASE = env.appBasePath.replace(/\/$/, '');
pages.get('/datatable/admin/:page', (req, res, next) => {
  if (REMOVED.includes(req.params.page)) return res.redirect(302, `${APP_BASE}/admin/overview`);
  if (!PAGES[req.params.page]) return next();
  const qs = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
  return res.redirect(301, `${APP_BASE}/admin/${req.params.page}${qs}`);
});

// ---- item 124: the pages at <app>/admin/<page> (mounted by frontend.js, before the app's own pages) ----
const site = express.Router();
const sendPage = (file, res) => {
  const p = pageFile(file);
  return res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': p.csp }).send(p.html);
};
site.get('/admin-app.js', (req, res) => res.type('application/javascript').set('Cache-Control', 'no-cache').sendFile(path.join(DIR, 'admin-app.js')));
site.get('/dmap-theme.css', (req, res) => res.type('text/css').set('Cache-Control', 'no-cache').sendFile(path.join(DIR, 'dmap-theme.css')));
site.use('/fonts', express.static(path.join(DIR, '..', 'assets', 'fonts'), { index: false, maxAge: '7d' }));
site.get('/jszip.js', (req, res) => res.type('application/javascript').set('Cache-Control', 'public, max-age=86400').sendFile(require.resolve('jszip/dist/jszip.min.js')));
site.get('/login', (req, res) => res.redirect(302, `${APP_BASE}/login?next=${encodeURIComponent('/admin')}`));
site.get(REMOVED.map((p) => `/${p}`), (req, res) => res.redirect(302, `${APP_BASE}/admin/overview`));
site.get('/:page', (req, res, next) => (PAGES[req.params.page] ? sendPage(PAGES[req.params.page], res) : next()));

// upload progress for the page's EventSource (it cannot send a token): only a percentage + message, by the
// random job id the page made; unknown ids get nothing (the leave import is short and sends no steps).
pages.get(['/datatable/admin/master-card/upload/progress/:jobId', '/datatable/admin/leaves/upload/progress/:jobId'], (req, res) => {
  if (!/^job_\d{10,16}_[a-z0-9]{1,10}$/.test(req.params.jobId)) return res.status(404).end();
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
  res.flushHeaders();
  let last = null; const started = Date.now();
  const tick = setInterval(() => {
    const p = legacy.manage.progressOf(req.params.jobId);
    if (p && JSON.stringify(p) !== last) { last = JSON.stringify(p); res.write(`data: ${JSON.stringify({ progress: p.progress, message: p.message })}\n\n`); }
    if ((p && p.progress >= 100) || Date.now() - started > 120000) { clearInterval(tick); res.end(); }
  }, 400);
  req.on('close', () => clearInterval(tick));
  return undefined;
});

// ---- signed in: data ----
const data = express.Router();
data.use('/datatable/admin', async (req, res, next) => {
  try {
    if (await rbac.hidesArtists(req.user)) throw E.forbidden('The dashboard for PMT is coming soon', { code: 'SECURITY.SCOPE_VIOLATION', area: 'legacy_admin' });
    next();
  } catch (e) { next(e); }
});
data.get('/datatable/admin/overview/data', h((req) => legacy.overview.data(req.user, req.query)));
// item 142: the 4 breakdown tables under Status at a glance + their Excel
data.get('/datatable/admin/overview/breakdown', h((req) => legacy.breakdown.data(req.user, req.query)));
data.get('/datatable/admin/overview/breakdown/export', h((req, res) => legacy.breakdown.exportExcel(req.user, req.query, res)));
// phase C: work grids + linked work drawer
data.get('/datatable/admin/clients/data', h((req) => legacy.work.clients(req.user, req.query)));
data.get('/datatable/admin/projectsdetails/data', h((req) => legacy.work.projects(req.user, req.query)));
data.get('/datatable/admin/taskdetails/data', h((req) => legacy.work.tasks(req.user, req.query)));
data.get('/datatable/admin/issuedetails/data', h((req) => legacy.work.changes(req.user, req.query)));
data.get('/datatable/admin/cost-report/data', h((req) => legacy.costReport.data(req.user, req.query))); // item 79
data.get('/datatable/admin/first-time-right/data', h((req) => legacy.firstTimeRight.data(req.user, req.query))); // item 81
data.get('/datatable/admin/brand-report/data', h((req) => legacy.brandReport.data(req.user, req.query))); // item 176
data.get('/datatable/admin/brand-report/export', h((req, res) => legacy.brandReport.exportExcel(req.user, req.query, res)));
data.get('/datatable/admin/change-reasons/data', h((req) => legacy.changeReasons.data(req.user, req.query))); // item 177
data.get('/datatable/admin/change-reasons/export', h((req, res) => legacy.changeReasons.exportExcel(req.user, req.query, res)));
data.get('/datatable/admin/workrequesttasks/data', h((req) => legacy.raw.data(req.user, req.query)));
data.get('/datatable/admin/linked/:kind/:id', h((req) => legacy.work.linked(req.user, req.params.kind, req.params.id)));
// edit / delete / cancel buttons: through the app's own services (same rules + logs)
data.get('/datatable/admin/edit/:type/:id', h((req) => legacy.actions.editGet(req.user, req.params.type, req.params.id)));
data.put('/datatable/admin/edit/:type/:id', h((req) => legacy.actions.editPut(req.user, req.params.type, req.params.id, req.body || {})));
data.get('/datatable/admin/delete/preview/:type/:id', h((req) => legacy.actions.deletePreview(req.user, req.params.type, req.params.id)));
data.delete('/datatable/admin/delete/:type/:id', h((req) => legacy.actions.remove(req.user, req.params.type, req.params.id, (req.body && req.body.reason) || req.query.reason)));
data.get('/datatable/admin/projects/:id/cancel-preview', h((req) => legacy.actions.cancelPreview(req.user, req.params.id)));
data.post('/datatable/admin/projects/:id/cancel', h((req) => legacy.actions.cancel(req.user, req.params.id, req.body || {})));
// phase D: Leaves (through services/leave.service.js)
data.get('/datatable/admin/leaves/data', h((req) => legacy.leaves.data(req.user, req.query)));
data.get('/datatable/admin/leaves/users', h((req) => legacy.leaves.users(req.user)));
data.get('/datatable/admin/leaves/users/:id/division', h((req) => legacy.leaves.division(req.user, req.params.id)));
data.get('/datatable/admin/leaves/backups', h((req) => legacy.leaves.backups(req.user, req.query))); // item 168
data.get('/datatable/admin/leaves/optional-days', h((req) => legacy.leaves.optionalDays(req.user, req.query))); // item 168
data.post('/datatable/admin/leaves/upload', (req, res, next) => rateUpload(req, res, next), h((req) => legacy.leaves.upload(req.user, req.file)));
data.get('/datatable/admin/leaves/:id/logs', h((req) => legacy.leaves.logs(req.user, req.params.id)));
data.get('/datatable/admin/leaves/:id', h((req) => legacy.leaves.get(req.user, req.params.id)));
data.post('/datatable/admin/leaves', h(async (req, res) => { res.status(201); return legacy.leaves.create(req.user, req.body || {}); }));
data.put('/datatable/admin/leaves/:id', h((req) => legacy.leaves.update(req.user, req.params.id, req.body || {})));
data.delete('/datatable/admin/leaves/:id', h((req) => legacy.leaves.remove(req.user, req.params.id)));
// phase E: Daily report (through services/workReport.service.js)
data.get('/datatable/admin/work-report/options', h((req) => legacy.workReport.options(req.user)));
data.get('/datatable/admin/work-report/data', h((req) => legacy.workReport.data(req.user, req.query)));
data.get('/datatable/admin/work-report/export', h((req, res) => legacy.workReport.exportExcel(req.user, req.query, res)));
data.get('/datatable/admin/work-report/export-pivot', h((req, res) => legacy.workReport.exportPivot(req.user, req.query, res)));
data.post('/datatable/admin/work-report/data', h(async (req, res) => { res.status(201); return legacy.workReport.create(req.user, req.body || {}); }));
data.put('/datatable/admin/work-report/data/:id', h((req) => legacy.workReport.update(req.user, req.params.id, req.body || {})));
data.delete('/datatable/admin/work-report/data/:id', h((req) => legacy.workReport.remove(req.user, req.params.id)));
// phase G: Weekly report (PowerPoint), legacy weeklyReportController port
const highlightUpload = (req, res, next) => multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 6, fields: 10, fieldSize: 1000 } })
  .array('files', 6)(req, res, (err) => next(err ? E.badRequest(err.code === 'LIMIT_FILE_SIZE' ? 'An image is larger than 10 MB' : 'Upload at most 6 images') : undefined));
data.get('/datatable/admin/reports/data', h((req) => legacy.weekly.data(req.user, req.query)));
data.post('/datatable/admin/reports/action/:action', h((req) => legacy.weekly.action(req.user, req.params.action, req.query, req.body || {})));
data.post('/datatable/admin/reports/highlight/upload', highlightUpload, h((req) => legacy.weekly.upload(req.user, req.query, req.body || {}, req.files)));
data.post('/datatable/admin/reports/generate', h((req) => legacy.weekly.generate(req.user, req.query, req.body || {})));
data.get('/datatable/admin/reports/download', h((req, res) => legacy.weekly.download(req.user, req.query, res)));
data.get('/datatable/admin/reports/img', h((req, res) => legacy.weekly.image(req.user, req.query, res)));
// phase H: Feedback + Rate card (Super Admin only)
const rateUpload = (req, res, next) => multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 5, fieldSize: 200 } })
  .single('file')(req, res, (err) => next(err ? E.badRequest(err.code === 'LIMIT_FILE_SIZE' ? 'The file is larger than 10 MB' : 'Upload one .xlsx or .csv file') : undefined));
data.get('/datatable/admin/feedback/data', h((req) => legacy.manage.feedback(req.user, req.query)));
// item 142: what the manager / the creative user answered about working with the client (internal; never for PMT)
data.get('/datatable/admin/feedback-manager/data', h((req) => legacy.manage.teamFeedback(req.user, req.query, 'cm')));
data.get('/datatable/admin/feedback-creative/data', h((req) => legacy.manage.teamFeedback(req.user, req.query, 'cu')));
data.get('/datatable/admin/master-card/data', h((req) => legacy.manage.rates(req.user, req.query)));
data.get('/datatable/admin/master-card/financial-years', h((req) => legacy.manage.financialYears(req.user)));
data.post('/datatable/admin/master-card/upload', rateUpload, h((req) => legacy.manage.importRates(req.user, req.file, (req.body && req.body.jobId) || req.query.jobId)));
data.put('/datatable/admin/master-card/:id', h((req) => legacy.manage.updateRate(req.user, req.params.id, req.body || {})));
data.delete('/datatable/admin/master-card/:id', h((req) => legacy.manage.deleteRate(req.user, req.params.id)));
data.get('/datatable/admin/filter-options', h((req) => legacy.common.filterOptions(req.user)));
data.get('/datatable/admin/whats-new/data', h((req) => legacy.common.whatsNew(req.user)));
data.post('/datatable/admin/whats-new/seen', h((req) => legacy.common.whatsNewSeen(req.user, req.body)));
// phase F: Master data (Super Admin edits through services/admin/masterData.service.js; managers view + request a change)
data.get('/datatable/admin/master/requests/alerts', h((req) => legacy.master.alerts(req.user)));
data.post('/datatable/admin/master/requests/alerts/seen', h(() => ({ success: true })));
data.get('/datatable/admin/master/requests', h((req) => legacy.master.requests(req.user)));
data.post('/datatable/admin/master/requests', h(async (req, res) => { res.status(201); return legacy.master.createRequest(req.user, req.body || {}); }));
data.get('/datatable/admin/master/requests/:id', h((req) => legacy.master.request(req.user, req.params.id)));
data.put('/datatable/admin/master/requests/:id', h((req) => legacy.master.updateRequest(req.user, req.params.id, req.body || {})));
data.get('/datatable/admin/master/meta', h((req) => legacy.master.meta(req.user)));
data.get('/datatable/admin/master/:key', h((req) => legacy.master.list(req.user, req.params.key, req.query)));
data.post('/datatable/admin/master/:key', h(async (req, res) => { res.status(201); return legacy.master.save(req.user, req.params.key, null, req.body || {}); }));
data.get('/datatable/admin/master/:key/:id', h((req) => legacy.master.get(req.user, req.params.key, req.params.id)));
data.put('/datatable/admin/master/:key/:id', h((req) => legacy.master.save(req.user, req.params.key, req.params.id, req.body || {})));
data.delete('/datatable/admin/master/:key/:id', h((req) => legacy.master.remove(req.user, req.params.key)));

module.exports = { pages, data, site };
