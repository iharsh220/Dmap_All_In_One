'use strict';
/*
 * Item 162 (user 2026-12-23): help tips per page for people new to D-Map. The texts live in the app
 * (frontend/components/helpTips.js, per role); here only who has seen which page's tips (users.help_seen, JSON list).
 * Tenant setting help.auto_show = false: the tips open only with the "?" button.
 * Logged: HELP.TIPS_SEEN (page, finished or skipped) and a reset from the profile.
 */
const { one, exec } = require('../utils/db');
const { E } = require('../utils/errors');
const audit = require('./audit.service');
const settings = require('./settings.service');

const KEY = /^[a-z][a-z0-9-]{1,40}$/;
const MAX = 60;
const parse = (v) => { try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a.filter((k) => KEY.test(k)) : []; } catch (_) { return []; } };

// GET /me/help
async function get(user) {
  const me = await one('SELECT help_seen FROM users WHERE id = ?', [user.id]);
  const auto = await settings.get(user.tenantId, 'help.auto_show', true);
  return { seen: parse(me && me.help_seen), autoShow: auto !== false && auto !== 'false' };
}

// POST /me/help/seen { page, how: 'shown' | 'finished' | 'skipped' }
// item 196 (user 2026-12-28 "ek baar if kar liya khatam"): the app saves the page as seen the moment its tips OPEN
// ('shown'), so a reload, a server restart or leaving the page in the middle does not bring them back. The end
// (finished / skipped) is still logged, without a second change of the user.
async function seen(user, b = {}) {
  const page = String(b.page || '');
  if (!KEY.test(page)) throw E.badRequest('Invalid request', ['page must be a short key like "project"']);
  const how = ['shown', 'skipped'].includes(b.how) ? b.how : 'finished';
  const me = await one('SELECT help_seen FROM users WHERE id = ?', [user.id]);
  const list = parse(me && me.help_seen);
  if (list.includes(page)) {
    if (how !== 'shown') await audit.logEvent('HELP.TIPS_SEEN', { entityType: 'user', entityId: user.id, before: { seen: list.length }, after: { page, how, seen: list.length } });
    return { seen: list, changed: false };
  }
  const next = [...list, page].slice(-MAX);
  await exec('UPDATE users SET help_seen = ? WHERE id = ?', [JSON.stringify(next), user.id]);
  await audit.logEvent('HELP.TIPS_SEEN', { entityType: 'user', entityId: user.id, before: { seen: list.length }, after: { page, how, seen: next.length } });
  return { seen: next, changed: true };
}

// POST /me/help/reset: show every page's tips again (Profile)
async function reset(user) {
  const me = await one('SELECT help_seen FROM users WHERE id = ?', [user.id]);
  const list = parse(me && me.help_seen);
  await exec('UPDATE users SET help_seen = NULL WHERE id = ?', [user.id]);
  await audit.logEvent('HELP.TIPS_SEEN', { action: 'reset', entityType: 'user', entityId: user.id, before: { seen: list }, after: { seen: [] } });
  return { seen: [] };
}

module.exports = { get, seen, reset };
