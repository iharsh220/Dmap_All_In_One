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

module.exports = router;
