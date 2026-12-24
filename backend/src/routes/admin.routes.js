'use strict';
// Admin API (docs/ADMIN_API.md). Every service call checks its own permission.
const router = require('express').Router();
const h = require('../utils/handler');
const users = require('../services/admin/users.service');
const access = require('../services/admin/access.service');
const master = require('../services/admin/masterData.service');
const handover = require('../services/admin/handover.service');
const jobs = require('../services/admin/jobs.service');
const logs = require('../services/admin/logs.service');

const created = (fn) => h(async (req, res) => { res.status(201); return fn(req); });
const body = (req) => req.body || {};
const { E } = require('../utils/errors');

// numeric ids only: /admin/users/abc -> 404 instead of a SQL error
for (const name of ['id', 'grantId', 'divisionId']) {
  router.param(name, (req, res, next, v) => (/^\d{1,10}$/.test(v) ? next() : next(E.notFound('Record'))));
}

// --- users ----------------------------------------------------------------
router.get('/admin/users', h((req) => users.list(req.user, req.query)));
router.get('/admin/users/export', h((req, res) => users.exportList(req.user, req.query, res))); // item 172: Excel
router.post('/admin/users', created((req) => users.create(req.user, body(req))));
router.get('/admin/users/:id', h((req) => users.get(req.user, Number(req.params.id))));
router.patch('/admin/users/:id', h((req) => users.update(req.user, Number(req.params.id), body(req))));
router.delete('/admin/users/:id', h((req) => users.remove(req.user, Number(req.params.id), body(req))));
router.post('/admin/users/:id/activate', h((req) => users.setStatus(req.user, Number(req.params.id), 'activate', body(req))));
router.post('/admin/users/:id/deactivate', h((req) => users.setStatus(req.user, Number(req.params.id), 'deactivate', body(req))));
router.post('/admin/users/:id/unlock', h((req) => users.unlock(req.user, Number(req.params.id))));
router.post('/admin/users/:id/reset-password', h((req) => users.resetPassword(req.user, Number(req.params.id), body(req))));
router.post('/admin/users/:id/send-password-link', h((req) => users.sendPasswordLink(req.user, Number(req.params.id), body(req))));
router.post('/admin/users/:id/revoke-sessions', h((req) => users.revokeAllSessions(req.user, Number(req.params.id), body(req))));
router.post('/admin/users/:id/divisions', created((req) => users.addDivision(req.user, Number(req.params.id), body(req))));
router.delete('/admin/users/:id/divisions/:divisionId', h((req) => users.removeDivision(req.user, Number(req.params.id), Number(req.params.divisionId), body(req))));

// --- roles + grants -------------------------------------------------------
router.get('/admin/roles', h((req) => access.listRoles(req.user)));
router.get('/admin/permissions', h((req) => access.listPermissions(req.user)));
router.get('/admin/users/:id/grants', h((req) => access.listGrants(req.user, Number(req.params.id), { history: req.query.history === 'true' })));
router.post('/admin/users/:id/grants', created((req) => access.grant(req.user, Number(req.params.id), body(req))));
router.post('/admin/grants/:grantId/revoke', h((req) => access.revoke(req.user, Number(req.params.grantId), body(req))));

// --- master data ----------------------------------------------------------
router.put('/admin/master/request-types/:id/divisions', h((req) => master.setRequestTypeDivisions(req.user, Number(req.params.id), body(req))));
router.get('/admin/master/:type', h((req) => master.list(req.user, req.params.type, req.query)));
router.post('/admin/master/:type', created((req) => master.create(req.user, req.params.type, body(req))));
router.patch('/admin/master/:type/:id', h((req) => master.update(req.user, req.params.type, Number(req.params.id), body(req))));
router.post('/admin/master/:type/:id/activate', h((req) => master.setStatus(req.user, req.params.type, Number(req.params.id), 'activate', body(req))));
router.post('/admin/master/:type/:id/deactivate', h((req) => master.setStatus(req.user, req.params.type, Number(req.params.id), 'deactivate', body(req))));
router.get('/reference/:type', h((req) => master.reference(req.user, req.params.type)));

// --- item 119 (A8): data check (rows that do not fit the new flow, mostly migrated) ---
router.get('/admin/data-check', h((req) => require('../services/admin/dataCheck.service').list(req.user)));
router.post('/admin/data-check/fix', h((req) => require('../services/admin/dataCheck.service').fix(req.user, body(req))));
// item 123: the Super Admin corrects any project / task / change directly (status, dates, work pages), with a reason, tracked
router.get('/admin/correct/:type/:id', h((req) => require('../services/admin/correct.service').get(req.user, req.params.type, req.params.id)));
router.put('/admin/correct/:type/:id', h((req) => require('../services/admin/correct.service').save(req.user, req.params.type, req.params.id, body(req))));

// --- handover -------------------------------------------------------------
router.get('/admin/handovers', h((req) => handover.list(req.user, req.query)));
// item 99: the Dashboard > Setup > Handover page
router.get('/admin/handovers/overview', h((req) => handover.overview(req.user)));
router.get('/admin/handovers/preview', h((req) => handover.preview(req.user, req.query)));
router.post('/admin/handovers/run', h((req) => handover.run(req.user, body(req))));
router.post('/admin/handovers', created((req) => handover.draft(req.user, body(req))));
router.get('/admin/handovers/:id', h((req) => handover.get(req.user, Number(req.params.id))));
router.post('/admin/handovers/:id/complete', h((req) => handover.complete(req.user, Number(req.params.id))));
router.post('/admin/handovers/:id/cancel', h((req) => handover.cancel(req.user, Number(req.params.id), body(req))));

// ---------------------------------------------------------------- background jobs (docs/WORKERS.md)
router.get('/admin/jobs/scheduled', h((req) => jobs.listScheduled(req.user)));
router.get('/admin/jobs/scheduled/:id/runs', h((req) => jobs.listRuns(req.user, Number(req.params.id), req.query)));
router.post('/admin/jobs/scheduled/:id/run', h((req) => jobs.runNow(req.user, Number(req.params.id), body(req))));
router.get('/admin/jobs/outbox', h((req) => jobs.listOutbox(req.user, req.query)));
router.get('/admin/jobs/outbox/:id', h((req) => jobs.getOutbox(req.user, Number(req.params.id))));
router.post('/admin/jobs/outbox/:id/retry', h((req) => jobs.retryOutbox(req.user, Number(req.params.id), body(req))));
router.get('/admin/jobs/deliveries', h((req) => jobs.listDeliveries(req.user, req.query)));

// ---------------------------------------------------------------- log viewer (docs/LOG_VIEWER.md)
// fixed paths first, then /admin/logs/:kind (audit, auth, security, api, errors, data-access, client)
// item 158: email log for the admin (every mail, its status, content, Excel, send a failed one again)
const emailLog = require('../services/admin/emailLog.service');
router.get('/admin/email-log', h((req) => emailLog.list(req.user, req.query)));
router.get('/admin/email-log/export', h((req, res) => emailLog.exportXlsx(req.user, req.query, res)));
router.get('/admin/email-log/:id', h((req) => emailLog.get(req.user, req.params.id)));
router.post('/admin/email-log/:id/resend', h((req) => emailLog.resend(req.user, req.params.id, req.body || {})));
router.get('/admin/logs/summary', h((req) => logs.summary(req.user, req.query)));
router.get('/admin/logs/event-types', h((req) => logs.eventTypes(req.user)));
router.get('/admin/logs/retention', h((req) => logs.retention(req.user)));
router.patch('/admin/logs/retention/:table', h((req) => logs.setRetention(req.user, req.params.table, body(req))));
router.get('/admin/logs/purge-runs', h((req) => logs.purgeRuns(req.user, req.query)));
router.get('/admin/logs/audit/export', h((req, res) => logs.exportAudit(req.user, req.query, res)));
router.get('/admin/logs/:kind', h((req) => logs.list(req.user, req.params.kind, req.query)));
router.get('/admin/logs/:kind/:id', h((req) => logs.get(req.user, req.params.kind, Number(req.params.id))));

module.exports = router;
