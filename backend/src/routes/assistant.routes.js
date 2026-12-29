'use strict';
// Item 214: the D-Map helper (chat bot, bottom right). Read only; same visibility rules as the lists.
// See services/assistant.service.js.
const router = require('express').Router();
const h = require('../utils/handler');
const assistant = require('../services/assistant.service');

router.get('/assistant/hello', h((req) => assistant.hello(req.user)));
router.post('/assistant/ask', h((req) => assistant.ask(req.user, req.body || {})));

module.exports = router;
