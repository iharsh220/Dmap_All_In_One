'use strict';
// Field force (docs/FIELD.md). Access is checked in services/field.service.js.
const router = require('express').Router();
const h = require('../utils/handler');
const { E } = require('../utils/errors');
const field = require('../services/field.service');

router.param('id', (req, res, next, v) => (/^\d{1,10}$/.test(v) ? next() : next(E.notFound('Activity'))));
const body = (req) => req.body || {};

router.get('/field/me', h((req) => field.me(req.user)));
router.get('/field/activities', h((req) => field.listActivities(req.user, req.query)));
router.post('/field/activities', h(async (req, res) => { res.status(201); return field.createActivity(req.user, body(req)); }));
router.get('/field/activities/:id', h((req) => field.getActivity(req.user, Number(req.params.id))));
router.patch('/field/activities/:id', h((req) => field.updateActivity(req.user, Number(req.params.id), body(req))));
router.delete('/field/activities/:id', h((req) => field.deleteActivity(req.user, Number(req.params.id), body(req))));
router.get('/field/doctors', h((req) => field.listDoctors(req.user, req.query)));
router.get('/field/users', h((req) => field.listFieldUsers(req.user, req.query)));

// item 54: imports for HO staff (field_activity.manage on the division); dryRun=true = preview only
const fieldImport = require('../services/fieldImport.service');
const { upload } = require('./sales.routes');
router.post('/field/import/users', upload, h((req) => fieldImport.importUsers(req.user, req.body || {}, req.file)));
router.post('/field/import/doctors', upload, h((req) => fieldImport.importDoctors(req.user, req.body || {}, req.file)));
router.get('/field/imports', h((req) => fieldImport.imports(req.user, req.query)));
router.get('/field/divisions', h((req) => fieldImport.divisions(req.user)));
router.post('/field/users/send-links', h((req) => fieldImport.sendLinks(req.user, body(req))));
// empty CSV with the legacy column names, to fill in
router.get('/field/import/template/:kind', (req, res, next) => {
  const head = { users: fieldImport.USER_HEAD, doctors: fieldImport.DOC_HEAD }[req.params.kind];
  if (!head) return next(E.notFound('Template'));
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="field-${req.params.kind}-template.csv"` });
  return res.send(head.join(',') + '\r\n');
});

module.exports = router;
