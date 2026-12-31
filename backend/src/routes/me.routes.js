'use strict';
// Personal things of the signed-in user: pins (D-031) and the menu badge numbers (D-032).
const router = require('express').Router();
const h = require('../utils/handler');
const pins = require('../services/pin.service');
const covers = require('../services/cover.service');
const team = require('../services/team.service');
const search = require('../services/search.service');
const commentFeed = require('../services/commentFeed.service');

// item 55: universal search (projects, tasks, files, people) with the list visibility rules
router.get('/search', h((req) => search.search(req.user, req.query)));
// item 56: newest comments on everything I can read (all / to_me / mine)
router.get('/me/comments', h((req) => commentFeed.feed(req.user, req.query)));
router.post('/me/comments/read', h((req) => commentFeed.markAll(req.user))); // item 58: mark all as read
router.get('/me/summary', h((req) => pins.summary(req.user)));
// item 101: What's new for my role (popup once per release + the full list)
router.get('/me/whats-new', h((req) => require('../services/whatsNew.service').get(req.user)));
router.get('/me/help', h((req) => require('../services/help.service').get(req.user))); // item 162
// item 166: "Help required" popup (everyone reads; settings.manage edits, logged)
router.get('/help/contacts', h((req) => require('../services/helpContacts.service').get(req.user)));
router.get('/help/contacts/people', h((req) => require('../services/helpContacts.service').options(req.user)));
router.put('/help/contacts', h((req) => require('../services/helpContacts.service').update(req.user, req.body || {})));
router.post('/me/help/seen', h((req) => require('../services/help.service').seen(req.user, req.body || {})));
router.post('/me/help/reset', h((req) => require('../services/help.service').reset(req.user)));
// item 163: push alerts on phone / computer (PWA)
router.get('/me/push', h((req) => require('../services/push.service').status(req.user)));
router.post('/me/push/subscribe', h((req) => require('../services/push.service').subscribe(req.user, req.body || {})));
router.post('/me/push/unsubscribe', h((req) => require('../services/push.service').unsubscribe(req.user, req.body || {})));
router.delete('/me/push/devices/:id', h((req) => require('../services/push.service').removeDevice(req.user, req.params.id)));
router.post('/me/push/test', h((req) => require('../services/push.service').test(req.user)));
router.post('/me/whats-new/seen', h((req) => require('../services/whatsNew.service').seen(req.user, req.body || {})));
router.post('/me/whats-new/shown', h((req) => require('../services/whatsNew.service').shown(req.user, req.body || {}))); // item 223: once a day
// polled by the app every ~30 s (D-035); not written to api_request_logs (see apiLogger)
router.get('/me/updates', h((req) => pins.updates(req.user, req.query)));
router.get('/pins', h((req) => pins.list(req.user)));
router.put('/pins/:type/:id', h((req) => pins.pin(req.user, req.params.type, req.params.id)));
router.delete('/pins/:type/:id', h((req) => pins.unpin(req.user, req.params.type, req.params.id)));
// profile + my team with workload (D-039)
router.get('/me/profile', h((req) => team.profile(req.user)));
router.get('/team', h((req) => team.team(req.user, req.query)));
router.get('/team/projects', h((req) => team.projects(req.user, req.query)));
router.get('/team/forecast', h((req) => team.forecast(req.user, req.query))); // item 178: next 2 weeks per person
router.get('/team/calendar', h((req) => team.calendar(req.user, req.query))); // item 180: month calendar of the team
router.get('/team/members/:id', h((req) => team.member(req.user, req.params.id)));
// leave backup (D-038)
router.get('/me/covers', h((req) => covers.mine(req.user)));
router.get('/me/cover-candidates', h((req) => covers.candidates(req.user)));
router.post('/me/covers', h(async (req, res) => { res.status(201); return covers.create(req.user, req.body || {}); }));
router.delete('/me/covers/:id', h((req) => covers.revoke(req.user, Number(req.params.id))));
// item 146: manager "Away": the chosen Creative Lead(s) act for them until the end (max 7 days); "I am back" ends it
router.get('/me/away', h((req) => covers.away(req.user)));
router.post('/me/away', h((req) => covers.setAway(req.user, req.body || {})));
router.post('/me/away/end', h((req) => covers.endAway(req.user)));

module.exports = router;
