'use strict';
/*
 * Item 36: the admin panel, an exact copy of the legacy one (D-033).
 * The legacy UI files live unchanged in frontend/admin/ (small adapter edits are marked [DMAP-NEW n]).
 * Like legacy, they are served at <api>/datatable/admin/<page>; admin-app.js finds the API from that URL.
 *   pages:  public HTML / CSS / JS (no data in them); the page script sends you to sign in
 *   data:   <api>/datatable/admin/... with a token, same JSON shape as legacy ({ success, data, ... })
 * Who: admins, managers, creative team. PMT-only users: "coming soon" (user 2026-12-09), 403 here.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const h = require('../utils/handler');
const { E } = require('../utils/errors');
const rbac = require('../services/rbac.service');
const legacy = require('../services/legacyAdmin');

const DIR = path.join(__dirname, '..', '..', '..', 'frontend', 'admin');
const PAGES = { projectsdetails: 'admin.html' };
['overview', 'powerbi', 'whats-new', 'clients', 'taskdetails', 'issuedetails', 'workrequesttasks', 'work-report', 'leaves',
  'reports', 'master-data', 'feedback', 'master-card'].forEach((p) => { PAGES[p] = `${p}.html`; });

// CSP: the legacy pages have inline <script> blocks: allow exactly those (sha256), nothing else inline
const sha = (s) => `'sha256-${crypto.createHash('sha256').update(s, 'utf8').digest('base64')}'`;
const cache = new Map();
function pageFile(file) {
  const full = path.join(DIR, file);
  const stat = fs.statSync(full);
  const hit = cache.get(file);
  if (hit && hit.mtime === stat.mtimeMs) return hit;
  const html = fs.readFileSync(full, 'utf8');
  const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => sha(m[1]));
  const csp = ["default-src 'self'", "base-uri 'self'", "object-src 'none'", "frame-ancestors 'self'", "form-action 'self'",
    `script-src 'self' ${hashes.join(' ')} 'unsafe-hashes' ${sha('event.stopPropagation()')}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net",
    "font-src 'self' data: https://fonts.gstatic.com https://cdn.jsdelivr.net",
    "img-src 'self' data: blob: https:", "connect-src 'self'", "frame-src 'self' https://app.powerbi.com"].join('; ');
  const out = { html, csp, mtime: stat.mtimeMs };
  cache.set(file, out);
  return out;
}

// ---- public: UI files ----
const pages = express.Router();
pages.get('/datatable/admin/admin-app.js', (req, res) => res.type('application/javascript').set('Cache-Control', 'no-cache').sendFile(path.join(DIR, 'admin-app.js')));
pages.get('/datatable/admin/dmap-theme.css', (req, res) => res.type('text/css').set('Cache-Control', 'no-cache').sendFile(path.join(DIR, 'dmap-theme.css')));
// sign in happens in the new app; it comes back to /admin, which opens the overview
pages.get('/datatable/admin/login', (req, res) => {
  const app = req.baseUrl.replace(/\/api$/, '').replace(/\/$/, '');
  res.redirect(302, `${app}/login?next=${encodeURIComponent('/admin')}`);
});
pages.get('/datatable/admin/:page', (req, res, next) => {
  const file = PAGES[req.params.page];
  if (!file) return next();
  const p = pageFile(file);
  return res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': p.csp }).send(p.html);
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
// phase C: work grids + linked work drawer
data.get('/datatable/admin/clients/data', h((req) => legacy.work.clients(req.user, req.query)));
data.get('/datatable/admin/projectsdetails/data', h((req) => legacy.work.projects(req.user, req.query)));
data.get('/datatable/admin/taskdetails/data', h((req) => legacy.work.tasks(req.user, req.query)));
data.get('/datatable/admin/issuedetails/data', h((req) => legacy.work.changes(req.user, req.query)));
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
data.post('/datatable/admin/leaves/upload', h(() => legacy.leaves.upload()));
data.get('/datatable/admin/leaves/:id/logs', h((req) => legacy.leaves.logs(req.user, req.params.id)));
data.get('/datatable/admin/leaves/:id', h((req) => legacy.leaves.get(req.user, req.params.id)));
data.post('/datatable/admin/leaves', h(async (req, res) => { res.status(201); return legacy.leaves.create(req.user, req.body || {}); }));
data.put('/datatable/admin/leaves/:id', h((req) => legacy.leaves.update(req.user, req.params.id, req.body || {})));
data.delete('/datatable/admin/leaves/:id', h((req) => legacy.leaves.remove(req.user, req.params.id)));
data.get('/datatable/admin/filter-options', h((req) => legacy.common.filterOptions(req.user)));
data.get('/datatable/admin/whats-new/data', h((req) => legacy.common.whatsNew(req.user)));
data.post('/datatable/admin/whats-new/seen', h((req) => legacy.common.whatsNewSeen(req.user, req.body)));
data.get('/datatable/admin/master/requests/alerts', h(() => ({ success: true, data: { items: [], latest_id: 0, unseen: 0 } })));
data.post('/datatable/admin/master/requests/alerts/seen', h(() => ({ success: true })));

module.exports = { pages, data };
