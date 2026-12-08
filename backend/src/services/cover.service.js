'use strict';
/*
 * Leave cover (D-038).
 * 1. PMT backup: a PMT going on leave picks a backup (access_covers). From starts_on to
 *    ends_on (IST dates) the backup sees and acts on the work requests that PMT raised,
 *    with that PMT's rights (rbac adds a "requester" scoped grant). Notifications for the
 *    PMT also go to the backup.
 * 2. Manager on leave: when every MANAGER of a division is on leave today (leaves table,
 *    Full day / Half day), the division's CREATIVE_LEAD gets the manager rights for that
 *    division and the manager notifications.
 * The query helpers below take only db access so rbac / notify can use them without loops.
 */
const { one, select, exec, insert, tx } = require('../utils/db');
const { E } = require('../utils/errors');

const TODAY = 'DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE)'; // India date
const ON_LEAVE = (userCol) => `EXISTS (SELECT 1 FROM leaves l WHERE l.user_id = ${userCol} AND l.deleted_at IS NULL
  AND l.day_type IN ('Full day','Half day') AND ${TODAY} BETWEEN l.from_date AND l.to_date)`;
const ACTIVE_GRANT = `g.revoked_at IS NULL AND g.valid_from <= UTC_TIMESTAMP(3) AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))`;

// ---- helpers used by rbac / notify / myTurn ----------------------------------------
// people whose PMT backup I am today
async function absentsCoveredBy(userId, t) {
  const rows = await select(`SELECT DISTINCT absent_user_id FROM access_covers
                              WHERE cover_user_id = ? AND revoked_at IS NULL AND ${TODAY} BETWEEN starts_on AND ends_on`, [userId], t);
  return rows.map((r) => Number(r.absent_user_id));
}
// today's backups of a PMT
async function backupsOf(userId, t) {
  const rows = await select(`SELECT DISTINCT cover_user_id FROM access_covers
                              WHERE absent_user_id = ? AND revoked_at IS NULL AND ${TODAY} BETWEEN starts_on AND ends_on`, [userId], t);
  return rows.map((r) => Number(r.cover_user_id));
}
// divisions where every manager is on leave today
const MG_ACTIVE = `mg.revoked_at IS NULL AND mg.valid_from <= UTC_TIMESTAMP(3) AND (mg.valid_to IS NULL OR mg.valid_to > UTC_TIMESTAMP(3))`;
// own alias (mg / mr / mu): the caller's query already uses g
const ALL_MANAGERS_AWAY = (divCol) => `(EXISTS (SELECT 1 FROM user_role_scopes mg JOIN roles mr ON mr.id = mg.role_id AND mr.code = 'MANAGER'
      WHERE mg.scope_type = 'division' AND mg.scope_id = ${divCol} AND ${MG_ACTIVE})
  AND NOT EXISTS (SELECT 1 FROM user_role_scopes mg JOIN roles mr ON mr.id = mg.role_id AND mr.code = 'MANAGER'
      JOIN users mu ON mu.id = mg.user_id AND mu.status = 'active' AND mu.deleted_at IS NULL
      WHERE mg.scope_type = 'division' AND mg.scope_id = ${divCol} AND ${MG_ACTIVE} AND NOT ${ON_LEAVE('mg.user_id')}))`;
// divisions where I am Creative Lead and I cover the absent manager(s) today
async function leadCoverDivisions(userId, t) {
  const rows = await select(`SELECT DISTINCT g.scope_id AS division_id FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code = 'CREATIVE_LEAD'
                              WHERE g.user_id = ? AND g.scope_type = 'division' AND ${ACTIVE_GRANT} AND ${ALL_MANAGERS_AWAY('g.scope_id')}`, [userId], t);
  return rows.map((r) => Number(r.division_id));
}
// the Creative Leads covering a division today (empty when a manager is in)
async function leadsCovering(tenantId, divisionId, t) {
  if (!divisionId) return [];
  const rows = await select(`SELECT DISTINCT g.user_id FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code = 'CREATIVE_LEAD'
                              JOIN users u ON u.id = g.user_id AND u.status = 'active' AND u.deleted_at IS NULL
                              WHERE g.tenant_id = ? AND g.scope_type = 'division' AND g.scope_id = ? AND ${ACTIVE_GRANT}
                                AND ${ALL_MANAGERS_AWAY('?')}`, [tenantId, divisionId, divisionId, divisionId], t);
  return rows.map((r) => Number(r.user_id));
}
const isOnLeaveToday = async (userId, t) => Boolean(await one(`SELECT 1 AS x FROM dual WHERE ${ON_LEAVE('?')}`, [userId], t));

// ---- API: my backups ------------------------------------------------------------------
const VIEW = `SELECT c.id, c.cover_type, c.absent_user_id, a.name AS absent_name, c.cover_user_id, b.name AS cover_name, b.email AS cover_email,
                     DATE_FORMAT(c.starts_on, '%Y-%m-%d') AS starts_on, DATE_FORMAT(c.ends_on, '%Y-%m-%d') AS ends_on, c.note, c.created_at,
                     (${TODAY} BETWEEN c.starts_on AND c.ends_on) AS active
                FROM access_covers c JOIN users a ON a.id = c.absent_user_id JOIN users b ON b.id = c.cover_user_id`;
const shape = (r) => ({ ...r, active: Boolean(Number(r.active)) });

async function isPmt(user, t) {
  return Boolean(await one(`SELECT 1 AS x FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code = 'PMT'
                             WHERE g.user_id = ? AND ${ACTIVE_GRANT} LIMIT 1`, [user.id], t));
}

// covers I set (as the absent PMT) and covers where I am the backup; past ones are left out
async function mine(user) {
  const [set, forMe] = await Promise.all([
    select(`${VIEW} WHERE c.absent_user_id = ? AND c.revoked_at IS NULL AND c.ends_on >= ${TODAY} ORDER BY c.starts_on`, [user.id]),
    select(`${VIEW} WHERE c.cover_user_id = ? AND c.revoked_at IS NULL AND c.ends_on >= ${TODAY} ORDER BY c.starts_on`, [user.id]),
  ]);
  return { canSet: await isPmt(user), mine: set.map(shape), forMe: forMe.map(shape) };
}

// who may be my backup: active PMT colleagues of MY OWN division only (user 2026-12-08), never myself
async function candidates(user) {
  const items = await select(`SELECT u.id, u.name, u.email, 1 AS same_division, ${ON_LEAVE('u.id')} AS on_leave,
        GROUP_CONCAT(DISTINCT d.name ORDER BY d.name SEPARATOR ', ') AS divisions
      FROM users u JOIN user_role_scopes g ON g.user_id = u.id JOIN roles r ON r.id = g.role_id AND r.code = 'PMT'
      JOIN divisions d ON d.id = g.scope_id
     WHERE u.tenant_id = ? AND u.id <> ? AND u.status = 'active' AND u.deleted_at IS NULL AND ${ACTIVE_GRANT}
       AND g.scope_type = 'division'
       AND g.scope_id IN (SELECT m.scope_id FROM user_role_scopes m JOIN roles mr ON mr.id = m.role_id AND mr.code = 'PMT'
                           WHERE m.user_id = ? AND m.scope_type = 'division' AND m.revoked_at IS NULL
                             AND m.valid_from <= UTC_TIMESTAMP(3) AND (m.valid_to IS NULL OR m.valid_to > UTC_TIMESTAMP(3)))
     GROUP BY u.id, u.name, u.email ORDER BY on_leave, u.name`, [user.tenantId, user.id, user.id]);
  return { items: items.map((x) => ({ ...x, same_division: Boolean(Number(x.same_division)), on_leave: Boolean(Number(x.on_leave)) })) };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_COVERS = 2; // backups at the same time (user 2026-12-08)

async function create(user, b = {}) {
  const errors = [];
  const coverId = Number(b.coverUserId);
  if (!coverId) errors.push('coverUserId is required');
  if (!DAY.test(b.startsOn || '')) errors.push('startsOn must be YYYY-MM-DD');
  if (!DAY.test(b.endsOn || '')) errors.push('endsOn must be YYYY-MM-DD');
  if (!errors.length && b.endsOn < b.startsOn) errors.push('endsOn is before startsOn');
  if (coverId && coverId === Number(user.id)) errors.push('You cannot be your own backup');
  if (b.note && String(b.note).length > 255) errors.push('note is too long (max 255)');
  if (errors.length) throw E.badRequest('Invalid backup', errors);
  const [{ today }] = await select(`SELECT DATE_FORMAT(${TODAY}, '%Y-%m-%d') AS today`);
  if (b.endsOn < today) throw E.badRequest('Invalid backup', ['The dates are in the past']);
  const days = Math.round((Date.parse(b.endsOn) - Date.parse(b.startsOn)) / 86400000) + 1;
  if (days > 90) throw E.badRequest('Invalid backup', ['At most 90 days at a time']);
  if (!(await isPmt(user))) throw E.forbidden('Only PMT users choose a leave backup');

  return tx(async (t) => {
    const who = (await candidates(user)).items.find((x) => Number(x.id) === coverId);
    if (!who) throw E.badRequest('Invalid backup', ['Choose an active PMT colleague of your own division as backup']);
    // user 2026-12-08: hand over to up to 2 colleagues at the same time (MAX_COVERS); the same colleague twice = overlap
    const overlap = 'absent_user_id = ? AND revoked_at IS NULL AND starts_on <= ? AND ends_on >= ?';
    const same = await one(`SELECT id FROM access_covers WHERE ${overlap} AND cover_user_id = ? FOR UPDATE`, [user.id, b.endsOn, b.startsOn, coverId], t);
    if (same) throw E.conflict(`${who.name} is already your backup on some of these days.`, 'COVER_OVERLAP');
    const [{ n }] = await select(`SELECT COUNT(DISTINCT cover_user_id) AS n FROM access_covers WHERE ${overlap} FOR UPDATE`, [user.id, b.endsOn, b.startsOn], t);
    if (Number(n) >= MAX_COVERS) {
      throw E.conflict(`You can hand over to at most ${MAX_COVERS} people at the same time. Remove one backup first.`, 'COVER_LIMIT');
    }
    const id = await insert('access_covers', { tenant_id: user.tenantId, cover_type: 'pmt_backup', absent_user_id: user.id, cover_user_id: coverId,
      starts_on: b.startsOn, ends_on: b.endsOn, note: b.note ? String(b.note).trim() : null, created_by: user.id }, t);
    const audit = require('./audit.service');
    await audit.logEvent('ACCESS.COVER_SET', { action: 'cover_set', entityType: 'user', entityId: coverId, entityLabel: who.name,
      after: { absent_user_id: user.id, cover_user_id: coverId, starts_on: b.startsOn, ends_on: b.endsOn }, metadata: { cover_id: id } }, t);
    await require('./notify.service').toUsers(t, { tenantId: user.tenantId, actorId: user.id, userIds: [coverId], eventCode: 'ACCESS.COVER_SET',
      entityType: 'user', entityId: coverId, version: id,
      title: `${user.name} chose you as leave backup: ${b.startsOn} to ${b.endsOn}. You will see and handle their projects on those days.`,
      linkPath: '/profile#cover' });
    return shape(await one(`${VIEW} WHERE c.id = ?`, [id], t));
  });
}

// the absent PMT (or an admin with user.manage) removes a backup
async function revoke(user, id) {
  return tx(async (t) => {
    const c = await one('SELECT * FROM access_covers WHERE id = ? AND tenant_id = ? FOR UPDATE', [id, user.tenantId], t);
    if (!c || c.revoked_at) throw E.notFound('Backup');
    if (Number(c.absent_user_id) !== Number(user.id)) {
      await require('./rbac.service').requireTenantScope(user, 'user.manage', { resourceType: 'access_cover', resourceId: c.id, t });
    }
    await exec('UPDATE access_covers SET revoked_at = UTC_TIMESTAMP(3), revoked_by = ? WHERE id = ?', [user.id, c.id], t);
    const audit = require('./audit.service');
    await audit.logEvent('ACCESS.COVER_REMOVED', { action: 'cover_removed', entityType: 'user', entityId: c.cover_user_id,
      before: { absent_user_id: c.absent_user_id, cover_user_id: c.cover_user_id }, metadata: { cover_id: c.id } }, t);
    await require('./notify.service').toUsers(t, { tenantId: user.tenantId, actorId: user.id, userIds: [c.cover_user_id], eventCode: 'ACCESS.COVER_REMOVED',
      entityType: 'user', entityId: c.cover_user_id, version: `${c.id}r`, title: `${user.name} removed you as leave backup.`, linkPath: '/profile#cover' });
    return { id: c.id, removed: true };
  });
}

module.exports = { absentsCoveredBy, backupsOf, leadCoverDivisions, leadsCovering, isOnLeaveToday, ON_LEAVE, TODAY, mine, candidates, create, revoke };
