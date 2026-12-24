'use strict';
/*
 * Leave cover (D-038).
 * 1. PMT backup: a PMT going on leave picks a backup (access_covers). From starts_on to
 *    ends_on (IST dates) the backup sees and acts on the work requests that PMT raised,
 *    with that PMT's rights (rbac adds a "requester" scoped grant). Notifications for the
 *    PMT also go to the backup.
 * 2. Manager away (item 146, user 2026-12-21, replaces "every manager on leave"):
 *    A Creative Lead has NO decision rights of the manager by default (sees everything, comments, does own tasks).
 *    The lead covers a vertical (LEAD_COVER rights + the manager notifications) when
 *      a. a manager of that vertical tapped "Away" and chose this lead (access_covers 'manager_away', until ends_at, max 7 days), or
 *      b. a manager of that vertical is on leave today in D-Map (leaves, Full day / Half day): switched on by itself.
 *    Covering never allows delete, cancel or reject (not in LEAD_COVER).
 *    A vertical without any active manager keeps the old rule: its lead has every right of its role (nobody else could act).
 * The query helpers below take only db access so rbac / notify can use them without loops.
 */
const { one, select, exec, insert, tx } = require('../utils/db');
const { E } = require('../utils/errors');

const TODAY = 'DATE(UTC_TIMESTAMP() + INTERVAL 330 MINUTE)'; // India date
const ON_LEAVE = (userCol) => `EXISTS (SELECT 1 FROM leaves l WHERE l.user_id = ${userCol} AND l.deleted_at IS NULL
  AND l.day_type IN ('Full day','Half day','Optional Leave') AND ${TODAY} BETWEEN l.from_date AND l.to_date)`; // item 169: an optional leave is a day off too
// item 169: today's day type of a person ('Full day', 'Optional Leave', 'Half day', 'Short Hours', 'WFH') or NULL
const LEAVE_TODAY = (userCol) => `(SELECT l.day_type FROM leaves l WHERE l.user_id = ${userCol} AND l.deleted_at IS NULL AND ${TODAY} BETWEEN l.from_date AND l.to_date
  ORDER BY FIELD(l.day_type, 'Full day', 'Optional Leave', 'Half day', 'Short Hours', 'WFH') LIMIT 1)`;
const ACTIVE_GRANT = `g.revoked_at IS NULL AND g.valid_from <= UTC_TIMESTAMP(3) AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))`;

// ---- helpers used by rbac / notify / myTurn ----------------------------------------
// people whose PMT backup I am today
async function absentsCoveredBy(userId, t) {
  const rows = await select(`SELECT DISTINCT absent_user_id FROM access_covers
                              WHERE cover_user_id = ? AND cover_type = 'pmt_backup' AND revoked_at IS NULL AND ${TODAY} BETWEEN starts_on AND ends_on`, [userId], t);
  return rows.map((r) => Number(r.absent_user_id));
}
// today's backups of a PMT
async function backupsOf(userId, t) {
  const rows = await select(`SELECT DISTINCT cover_user_id FROM access_covers
                              WHERE absent_user_id = ? AND cover_type = 'pmt_backup' AND revoked_at IS NULL AND ${TODAY} BETWEEN starts_on AND ends_on`, [userId], t);
  return rows.map((r) => Number(r.cover_user_id));
}
// ---- item 146: Creative Lead covering an away manager --------------------------------------
// rights a covering lead gets (manager rights of that vertical, nothing more): accept / send back requests, send work to
// another vertical (task.assign / work_request.accept), make + assign tasks, deadlines, hold, approve / send back outputs, accept changes
const LEAD_COVER = new Set(['work_request.accept', 'work_request.defer', 'task.create', 'task.update', 'task.assign', 'task.reassign', 'task.hold',
  'review.manager_decide', 'change_request.accept', 'attachment.share_with_pmt']);
// rights of the lead role that need a covered (or manager-less) vertical; delete / cancel / reject are never part of covering
const LEAD_BLOCKED = new Set([...LEAD_COVER, 'work_request.reject', 'work_request.cancel', 'work_request.delete', 'work_request.assign_manager',
  'task.cancel', 'task.delete', 'change_request.cancel', 'attachment.delete']);
const AWAY_NOW = "c.cover_type = 'manager_away' AND c.revoked_at IS NULL AND c.starts_at <= UTC_TIMESTAMP(3) AND c.ends_at > UTC_TIMESTAMP(3)";
const marks = (a) => a.map(() => '?').join(',');

// active managers of these verticals, with "on leave today"
async function managersOf(divIds, t) {
  if (!divIds.length) return [];
  return select(`SELECT DISTINCT mg.scope_id AS division_id, mg.user_id, mu.name, ${ON_LEAVE('mg.user_id')} AS on_leave
                   FROM user_role_scopes mg JOIN roles mr ON mr.id = mg.role_id AND mr.code = 'MANAGER'
                   JOIN users mu ON mu.id = mg.user_id AND mu.status = 'active' AND mu.deleted_at IS NULL
                  WHERE mg.scope_type = 'division' AND mg.scope_id IN (${marks(divIds)})
                    AND mg.revoked_at IS NULL AND mg.valid_from <= UTC_TIMESTAMP(3) AND (mg.valid_to IS NULL OR mg.valid_to > UTC_TIMESTAMP(3))`, divIds, t);
}
// verticals where I am Creative Lead
async function leadDivisions(userId, t) {
  const rows = await select(`SELECT DISTINCT g.scope_id AS division_id FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code = 'CREATIVE_LEAD'
                              WHERE g.user_id = ? AND g.scope_type = 'division' AND ${ACTIVE_GRANT}`, [userId], t);
  return rows.map((r) => Number(r.division_id));
}

// what a lead covers now: cover = [{ division_id, absent: [{ id, name, until, why }] }], full = verticals without any manager
async function leadState(userId, t) {
  const divs = await leadDivisions(userId, t);
  if (!divs.length) return { cover: [], full: [] };
  const [mgrs, aways] = await Promise.all([managersOf(divs, t),
    select(`SELECT c.absent_user_id, c.ends_at FROM access_covers c WHERE c.cover_user_id = ? AND ${AWAY_NOW}`, [userId], t)]);
  const awayUntil = new Map(aways.map((a) => [Number(a.absent_user_id), a.ends_at]));
  const cover = []; const full = [];
  for (const d of divs) {
    const m = mgrs.filter((x) => Number(x.division_id) === d);
    if (!m.length) { full.push(d); continue; }
    const absent = m.filter((x) => awayUntil.has(Number(x.user_id)) || Number(x.on_leave))
      .map((x) => ({ id: Number(x.user_id), name: x.name, until: awayUntil.get(Number(x.user_id)) || null, why: awayUntil.has(Number(x.user_id)) ? 'away' : 'leave' }));
    if (absent.length) cover.push({ division_id: d, absent });
  }
  return { cover, full };
}
// old name, used by rbac: the verticals I cover now
async function leadCoverDivisions(userId, t) { return (await leadState(userId, t)).cover.map((c) => c.division_id); }

// the Creative Leads who get the manager notifications of a vertical now (covering, or no manager at all)
async function leadsCovering(tenantId, divisionId, t) {
  if (!divisionId) return [];
  const leads = (await select(`SELECT DISTINCT g.user_id FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code = 'CREATIVE_LEAD'
                              JOIN users u ON u.id = g.user_id AND u.status = 'active' AND u.deleted_at IS NULL
                              WHERE g.tenant_id = ? AND g.scope_type = 'division' AND g.scope_id = ? AND ${ACTIVE_GRANT}`, [tenantId, divisionId], t)).map((r) => Number(r.user_id));
  if (!leads.length) return [];
  const mgrs = await managersOf([Number(divisionId)], t);
  if (!mgrs.length || mgrs.some((m) => Number(m.on_leave))) return leads;
  const aways = await select(`SELECT DISTINCT c.cover_user_id FROM access_covers c WHERE ${AWAY_NOW} AND c.absent_user_id IN (${marks(mgrs)}) AND c.cover_user_id IN (${marks(leads)})`,
    [...mgrs.map((m) => m.user_id), ...leads], t);
  return aways.map((r) => Number(r.cover_user_id));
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
    select(`${VIEW} WHERE c.absent_user_id = ? AND c.cover_type = 'pmt_backup' AND c.revoked_at IS NULL AND c.ends_on >= ${TODAY} ORDER BY c.starts_on`, [user.id]),
    select(`${VIEW} WHERE c.cover_user_id = ? AND c.cover_type = 'pmt_backup' AND c.revoked_at IS NULL AND c.ends_on >= ${TODAY} ORDER BY c.starts_on`, [user.id]),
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
    const overlap = "absent_user_id = ? AND cover_type = 'pmt_backup' AND revoked_at IS NULL AND starts_on <= ? AND ends_on >= ?";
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
    if (!c || c.revoked_at || c.cover_type !== 'pmt_backup') throw E.notFound('Backup'); // item 146: "Away" rows end with "I am back"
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

// ---- item 146: API for the manager's "Away" button ------------------------------------------
const MAX_AWAY_HOURS = 7 * 24;
// verticals where I am a manager
async function managerDivisions(userId, t) {
  const rows = await select(`SELECT DISTINCT g.scope_id AS division_id, d.name FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code = 'MANAGER'
                              JOIN divisions d ON d.id = g.scope_id WHERE g.user_id = ? AND g.scope_type = 'division' AND ${ACTIVE_GRANT} ORDER BY d.name`, [userId], t);
  return rows.map((r) => ({ id: Number(r.division_id), name: r.name }));
}
// Creative Leads of my verticals (who can act for me)
async function awayLeads(user, divs, t) {
  if (!divs.length) return [];
  const rows = await select(`SELECT u.id, u.name, ${ON_LEAVE('u.id')} AS on_leave, GROUP_CONCAT(DISTINCT d.name ORDER BY d.name SEPARATOR ', ') AS divisions,
                                    GROUP_CONCAT(DISTINCT d.id) AS division_ids
                               FROM users u JOIN user_role_scopes g ON g.user_id = u.id JOIN roles r ON r.id = g.role_id AND r.code = 'CREATIVE_LEAD'
                               JOIN divisions d ON d.id = g.scope_id
                              WHERE u.tenant_id = ? AND u.id <> ? AND u.status = 'active' AND u.deleted_at IS NULL AND g.scope_type = 'division' AND ${ACTIVE_GRANT}
                                AND g.scope_id IN (${marks(divs)})
                              GROUP BY u.id, u.name ORDER BY on_leave, u.name`, [user.tenantId, user.id, ...divs.map((d) => d.id)], t);
  return rows.map((x) => ({ id: Number(x.id), name: x.name, divisions: x.divisions, division_ids: String(x.division_ids).split(',').map(Number), on_leave: Boolean(Number(x.on_leave)) }));
}
const AWAY_VIEW = `SELECT c.id, c.cover_user_id, b.name AS cover_name, c.starts_at, c.ends_at, c.note FROM access_covers c JOIN users b ON b.id = c.cover_user_id`;
async function myAway(userId, t) {
  return select(`${AWAY_VIEW} WHERE c.absent_user_id = ? AND ${AWAY_NOW} ORDER BY b.name`, [userId], t);
}
// what I did for an away manager, or what was done for me (status_history on_behalf_of, last 7 days)
async function doneFor(userId) {
  return select(`SELECT sh.id, sh.occurred_at, sh.transition_code, sh.entity_type, sh.to_status, au.name AS actor_name,
                        w.public_id AS wr_public_id, w.request_no, w.title AS wr_title, tk.public_id AS task_public_id, tk.task_no, tk.title AS task_title
                   FROM status_history sh JOIN users au ON au.id = sh.actor_user_id
                   LEFT JOIN work_requests w ON w.id = sh.work_request_id LEFT JOIN tasks tk ON tk.id = sh.task_id
                  WHERE sh.occurred_at > UTC_TIMESTAMP(3) - INTERVAL 7 DAY
                    AND JSON_UNQUOTE(JSON_EXTRACT(sh.metadata, '$.on_behalf_of.type')) = 'manager_leave'
                    AND JSON_CONTAINS(JSON_EXTRACT(sh.metadata, '$.on_behalf_of.user_ids'), ?)
                  ORDER BY sh.occurred_at DESC, sh.id DESC LIMIT 100`, [String(Number(userId))]);
}

// GET /me/away: my away state (manager), the leads I can choose, what was done for me; for a lead: whom I cover now
async function away(user) {
  const divs = await managerDivisions(user.id);
  const [leads, current, state, done] = await Promise.all([awayLeads(user, divs), myAway(user.id), leadState(user.id), divs.length ? doneFor(user.id) : []]);
  const names = await divisionNames(state.cover.map((c) => c.division_id));
  return { canSet: divs.length > 0, divisions: divs, leads, current, maxHours: MAX_AWAY_HOURS,
    covering: state.cover.map((c) => ({ division_id: c.division_id, division: names[c.division_id] || null, absent: c.absent })), done };
}
async function divisionNames(ids) {
  if (!ids.length) return {};
  const rows = await select(`SELECT id, name FROM divisions WHERE id IN (${marks(ids)})`, ids);
  return Object.fromEntries(rows.map((r) => [Number(r.id), r.name]));
}

// small part of /me/summary: banners on every page (and the app reloads its rights when "covering" changes)
async function awaySummary(user) {
  const [mine, state] = await Promise.all([myAway(user.id), leadState(user.id)]);
  const names = await divisionNames(state.cover.map((c) => c.division_id));
  const covering = state.cover.map((c) => ({ division: names[c.division_id] || null, absent: c.absent.map((a) => ({ name: a.name, until: a.until, why: a.why })) }));
  return { away: mine.length ? { until: mine[0].ends_at, leads: mine.map((m) => m.cover_name) } : null, covering,
    coverKey: state.cover.map((c) => c.division_id).sort().join(',') };
}

const DAY_RX = /^\d{4}-\d{2}-\d{2}$/;
const istDate = (d) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);
const sqlTime = (d) => d.toISOString().replace('T', ' ').replace('Z', ''); // UTC, like every DATETIME here
// POST /me/away { leadUserIds: [..], hours?: n, untilDate?: 'YYYY-MM-DD', note? }: away from now until then (max 7 days)
async function setAway(user, b = {}) {
  const ids = [...new Set([].concat(b.leadUserIds || []).map(Number).filter(Boolean))];
  const errors = [];
  if (!ids.length) errors.push('Choose at least one Creative Lead');
  const now = new Date();
  let end = null;
  if (b.untilDate !== undefined && b.untilDate !== null && b.untilDate !== '') {
    if (!DAY_RX.test(String(b.untilDate))) errors.push('untilDate must be YYYY-MM-DD');
    else end = new Date(Date.parse(`${b.untilDate}T00:00:00+05:30`) + 86400000); // end of that India day
  } else if (b.hours !== undefined) {
    const hrs = Number(b.hours);
    if (!(hrs > 0)) errors.push('hours must be more than 0'); else end = new Date(now.getTime() + hrs * 3600000);
  } else errors.push('Choose until when you are away');
  if (end && end <= now) errors.push('The end is in the past');
  if (end && end.getTime() - now.getTime() > MAX_AWAY_HOURS * 3600000 + 86400000) errors.push('At most 7 days');
  if (b.note && String(b.note).length > 255) errors.push('note is too long (max 255)');
  if (errors.length) throw E.badRequest('Invalid away', errors);
  if (end.getTime() - now.getTime() > MAX_AWAY_HOURS * 3600000) end = new Date(now.getTime() + MAX_AWAY_HOURS * 3600000);
  const res = await tx(async (t) => {
    const divs = await managerDivisions(user.id, t);
    if (!divs.length) throw E.forbidden('Only a manager of a vertical can set "Away"', { code: 'SECURITY.PERMISSION_DENIED', permissionCode: 'access.away' });
    const leads = await awayLeads(user, divs, t);
    const chosen = ids.map((id) => leads.find((l) => l.id === id));
    if (chosen.some((x) => !x)) throw E.badRequest('Invalid away', ['Choose a Creative Lead of your own vertical']);
    // a new "Away" replaces the running one
    const old = await select(`SELECT c.* FROM access_covers c WHERE c.absent_user_id = ? AND ${AWAY_NOW} FOR UPDATE`, [user.id], t);
    if (old.length) await exec(`UPDATE access_covers SET revoked_at = UTC_TIMESTAMP(3), revoked_by = ? WHERE id IN (${marks(old)})`, [user.id, ...old.map((o) => o.id)], t);
    const rows = [];
    for (const l of chosen) {
      rows.push(await insert('access_covers', { tenant_id: user.tenantId, cover_type: 'manager_away', absent_user_id: user.id, cover_user_id: l.id,
        starts_on: istDate(now), ends_on: istDate(new Date(end.getTime() - 1)), starts_at: sqlTime(now), ends_at: sqlTime(end),
        note: b.note ? String(b.note).trim() : null, created_by: user.id }, t));
    }
    const uncovered = divs.filter((d) => !chosen.some((l) => l.division_ids.includes(d.id))).map((d) => d.name);
    const audit = require('./audit.service');
    await audit.logEvent('ACCESS.AWAY_SET', { action: 'away_set', entityType: 'user', entityId: user.id, entityLabel: user.name,
      before: old.length ? { cover_ids: old.map((o) => o.id) } : null,
      after: { lead_user_ids: ids, until: end.toISOString(), uncovered_divisions: uncovered }, metadata: { cover_ids: rows } }, t);
    const when = end.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
    await require('./notify.service').toUsers(t, { tenantId: user.tenantId, actorId: user.id, userIds: ids, eventCode: 'ACCESS.AWAY_SET', entityType: 'user', entityId: user.id,
      version: `away${rows[0]}`, title: `${user.name} is away until ${when}. You act for them: accept requests, make and assign tasks, review work.`, linkPath: '/' });
    return { uncovered };
  });
  return { ...(await away(user)), ...res }; // read after the commit
}

// POST /me/away/end: "I am back"
async function endAway(user) {
  await tx(async (t) => {
    const rows = await select(`SELECT c.* FROM access_covers c WHERE c.absent_user_id = ? AND ${AWAY_NOW} FOR UPDATE`, [user.id], t);
    if (!rows.length) throw E.conflict('You are not away', 'NOT_AWAY');
    await exec(`UPDATE access_covers SET revoked_at = UTC_TIMESTAMP(3), revoked_by = ? WHERE id IN (${marks(rows)})`, [user.id, ...rows.map((r) => r.id)], t);
    const audit = require('./audit.service');
    await audit.logEvent('ACCESS.AWAY_ENDED', { action: 'away_ended', entityType: 'user', entityId: user.id, entityLabel: user.name,
      before: { lead_user_ids: rows.map((r) => Number(r.cover_user_id)), until: rows[0].ends_at }, metadata: { cover_ids: rows.map((r) => r.id) } }, t);
    await require('./notify.service').toUsers(t, { tenantId: user.tenantId, actorId: user.id, userIds: rows.map((r) => Number(r.cover_user_id)), eventCode: 'ACCESS.AWAY_ENDED',
      entityType: 'user', entityId: user.id, version: `back${rows[0].id}`, title: `${user.name} is back. Thank you for covering.`, linkPath: '/' });
  });
  return away(user); // read after the commit
}

module.exports = { LEAD_COVER, LEAD_BLOCKED, leadState, away, awaySummary, setAway, endAway, absentsCoveredBy, backupsOf, leadCoverDivisions, leadsCovering, isOnLeaveToday, ON_LEAVE, LEAVE_TODAY, TODAY, mine, candidates, create, revoke };
