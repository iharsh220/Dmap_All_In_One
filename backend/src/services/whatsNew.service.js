'use strict';
/*
 * Item 101 (user 2026-12-15): after an update a "What's new" window shows the new features for the person's role
 * (PMT / Manager + Creative Lead / creative team / Super Admin), once per release. "Got it" = seen, kept on the user
 * (users.whats_new_seen) so it follows the person on every device. The full list stays under the profile menu.
 * First time (nothing seen yet): the last BACKFILL releases that have something for the person.
 * Tenant setting 'whats_new.popup' = false turns the window off (the page stays). Logged: WHATS_NEW.SEEN.
 * Item 223 (user 2026-12-31: "bar bar aayega to koi bhi irritate hoga ... ek hi baar dikhao login par or morning 9 baje ... uske baad
 * na dikhe jab tak new update na aaye"): the window comes at most ONCE A DAY (India day, users.whats_new_shown_on, kept on the
 * server: a restart or another device does not show it again): when D-Map is opened, or at 09:00 when it is already open.
 * Once seen it comes again only with a new release. Logged: WHATS_NEW.SHOWN.
 */
const { one, select, exec } = require('../utils/db');
const { E } = require('../utils/errors');
const audit = require('./audit.service');
const settings = require('./settings.service');
const NOTES = require('../config/releaseNotes');
const { todayIndia } = require('../utils/phase');

const BACKFILL = 3;
const ADMIN = ['PLATFORM_ADMIN', 'TENANT_ADMIN'];
const MANAGER = ['MANAGER', 'CREATIVE_LEAD', 'CREATIVE_HEAD'];

const cmp = (a, b) => {
  const x = String(a || '0').split('.').map(Number); const y = String(b || '0').split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
};

// which groups the person belongs to (a person can be in more than one)
async function audiences(user) {
  const rows = await select(`SELECT DISTINCT r.code FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.status = 'active'
                              WHERE g.user_id = ? AND g.revoked_at IS NULL AND g.valid_from <= UTC_TIMESTAMP(3)
                                AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))`, [user.id]);
  const codes = rows.map((r) => r.code);
  const out = new Set();
  if (codes.some((c) => ADMIN.includes(c))) out.add('admin');
  if (codes.some((c) => MANAGER.includes(c))) out.add('manager');
  if (codes.includes('ARTIST')) out.add('artist');
  if (codes.includes('PMT')) out.add('pmt');
  return out;
}

// the releases (up to the running version) with only the items for this person
function forPerson(aud, current) {
  return NOTES.filter((r) => cmp(r.version, current) <= 0)
    .map((r) => ({ version: r.version, date: r.date, title: r.title,
      items: r.items.filter((i) => i.for.some((f) => aud.has(f))).map(({ title, text, link }) => ({ title, text, link: link || null })) }))
    .filter((r) => r.items.length);
}

// GET /me/whats-new
async function get(user) {
  const current = require('../../../package.json').version;
  const [aud, me, popupOn] = await Promise.all([audiences(user), one('SELECT whats_new_seen, whats_new_shown_on FROM users WHERE id = ?', [user.id]),
    settings.get(user.tenantId, 'whats_new.popup', true)]);
  const releases = forPerson(aud, current);
  const seen = me ? me.whats_new_seen : null;
  const unseen = seen ? releases.filter((r) => cmp(r.version, seen) > 0) : releases.slice(0, BACKFILL);
  const shownToday = Boolean(me && me.whats_new_shown_on && String(me.whats_new_shown_on).slice(0, 10) === todayIndia()); // item 223
  return { current, seen, popup: popupOn !== false && unseen.length > 0 && !shownToday, shownToday, unseen, releases };
}

// item 223: for the menu summary: the window is due at 09:00 (India) or later when D-Map is already open (not shown today)
async function due(user) {
  if (new Date(Date.now() + 330 * 60000).getUTCHours() < 9) return 0;
  const d = await get(user);
  return d.popup ? 1 : 0;
}

// POST /me/whats-new/shown { version }: the window was shown now (at most once a day)
async function shown(user, b = {}) {
  const day = todayIndia();
  const res = await exec('UPDATE users SET whats_new_shown_on = ? WHERE id = ? AND (whats_new_shown_on IS NULL OR whats_new_shown_on <> ?)', [day, user.id, day]);
  if (!res.affectedRows) return { shownOn: day, changed: false };
  await audit.logEvent('WHATS_NEW.SHOWN', { entityType: 'user', entityId: user.id, after: { day, version: String(b.version || '').slice(0, 20) || null } });
  return { shownOn: day, changed: true };
}

// POST /me/whats-new/seen { version } : "Got it" (never goes back to an older version)
async function seen(user, b = {}) {
  const current = require('../../../package.json').version;
  const v = String(b.version || current).trim();
  if (!/^\d+\.\d+\.\d+$/.test(v)) throw E.badRequest('Invalid request', ['version must look like 1.2.3']);
  const to = cmp(v, current) > 0 ? current : v;
  const me = await one('SELECT whats_new_seen FROM users WHERE id = ?', [user.id]);
  if (me && me.whats_new_seen && cmp(me.whats_new_seen, to) >= 0) return { seen: me.whats_new_seen, changed: false };
  await exec('UPDATE users SET whats_new_seen = ? WHERE id = ?', [to, user.id]);
  await audit.logEvent('WHATS_NEW.SEEN', { entityType: 'user', entityId: user.id, before: { seen: me ? me.whats_new_seen : null }, after: { seen: to } });
  return { seen: to, changed: true };
}

module.exports = { get, seen, shown, due, audiences, forPerson, cmp };
