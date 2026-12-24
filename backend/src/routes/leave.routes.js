'use strict';
// Leaves (docs/LEAVES.md). Access is checked in services/leave.service.js.
const router = require('express').Router();
const h = require('../utils/handler');
const { E } = require('../utils/errors');
const leaves = require('../services/leave.service');

router.param('id', (req, res, next, v) => (/^\d{1,10}$/.test(v) ? next() : next(E.notFound('Leave'))));
const body = (req) => req.body || {};

router.get('/leaves/options', h(() => leaves.options()));
router.get('/leaves/users', h((req) => leaves.users(req.user, req.query)));
router.get('/leaves/today', h((req) => leaves.today(req.user))); // item 169: "On leave" tags in the app
router.get('/leaves/backups', h((req) => leaves.backups(req.user, req.query))); // item 168
router.get('/leaves/optional-days', h((req) => leaves.optionalDays(req.user, req.query))); // item 168
router.get('/leaves/kpis', h((req) => leaves.kpis(req.user, req.query)));
router.get('/leaves/export', h((req, res) => leaves.exportLeaves(req.user, req.query, res)));
router.get('/leaves', h((req) => leaves.list(req.user, req.query)));
router.post('/leaves', h(async (req, res) => { res.status(201); return leaves.create(req.user, body(req)); }));
router.get('/leaves/:id', h((req) => leaves.get(req.user, Number(req.params.id))));
router.patch('/leaves/:id', h((req) => leaves.update(req.user, Number(req.params.id), body(req))));
router.delete('/leaves/:id', h((req) => leaves.remove(req.user, Number(req.params.id), body(req))));

module.exports = router;
