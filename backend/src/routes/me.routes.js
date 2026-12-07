'use strict';
// Personal things of the signed-in user: pins (D-031) and the menu badge numbers (D-032).
const router = require('express').Router();
const h = require('../utils/handler');
const pins = require('../services/pin.service');

router.get('/me/summary', h((req) => pins.summary(req.user)));
router.get('/pins', h((req) => pins.list(req.user)));
router.put('/pins/:type/:id', h((req) => pins.pin(req.user, req.params.type, req.params.id)));
router.delete('/pins/:type/:id', h((req) => pins.unpin(req.user, req.params.type, req.params.id)));

module.exports = router;
