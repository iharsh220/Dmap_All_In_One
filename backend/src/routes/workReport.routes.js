'use strict';
// Daily work report (docs/WORK_REPORTS.md). Access is checked in services/workReport.service.js.
const router = require('express').Router();
const h = require('../utils/handler');
const { E } = require('../utils/errors');
const wr = require('../services/workReport.service');

router.param('id', (req, res, next, v) => (/^\d{1,10}$/.test(v) ? next() : next(E.notFound('Work report'))));
const body = (req) => req.body || {};

router.get('/work-reports/options', h((req) => wr.options(req.user)));
router.get('/work-reports/export', h((req, res) => wr.exportReports(req.user, req.query, res)));
router.get('/work-reports', h((req) => wr.list(req.user, req.query)));
router.post('/work-reports', h(async (req, res) => { res.status(201); return wr.create(req.user, body(req)); }));
router.get('/work-reports/:id', h((req) => wr.get(req.user, Number(req.params.id))));
router.patch('/work-reports/:id', h((req) => wr.update(req.user, Number(req.params.id), body(req))));
router.delete('/work-reports/:id', h((req) => wr.remove(req.user, Number(req.params.id), body(req))));

module.exports = router;
