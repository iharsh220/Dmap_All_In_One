'use strict';
/*
 * Field force (docs/FIELD.md). Legacy: salesUserActivityController/*.
 * Two kinds of callers:
 *   staff (HO)   field_activity.manage / doctor.view by grant scope (division / tenant):
 *                list, add, edit, delete activities of their divisions; see doctors / field users
 *   field user   a user with a field_profiles row (FIELD_USER role): sees the ACTIVE activities of
 *                their division whose visible_to contains their level, and their doctors:
 *                MR own sap_code, AM / RM / ZM also those of the people below them, NSM / HO the division.
 * Events: FIELD.ACTIVITY_CREATED / UPDATED / DELETED (before / after);
 * doctor and field-user lists write DATA.REPORT_VIEWED.
 * Item 54: login by SAP / employee code = routes/sales.routes.js; imports = services/fieldImport.service.js.
 * Activity SSO links dropped (D-028).
 */
const { one, select, exec, insert, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const { checker, paging } = require('../utils/validate');
const rbac = require('./rbac.service');
const audit = require('./audit.service');

const LEVELS = ['MR', 'AM', 'RM', 'ZM', 'NSM', 'HO'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const URL_RE = /^https?:\/\/[^\s]+$/i;
const FIELDS = ['division_id', 'name', 'visible_to', 'start_date', 'end_date', 'activity_link', 'data_link', 'description', 'comment', 'status'];
const day = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v == null ? v : String(v).slice(0, 10));
const validDate = (s) => DATE.test(String(s || '')) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const deny = (perm) => E.forbidden(`You do not have permission: ${perm}`, { code: 'SECURITY.PERMISSION_DENIED', permissionCode: perm });
const like = (s) => `%${String(s).trim().slice(0, 100).replace(/[\\%_]/g, '\\$&')}%`;

const profileOf = (actor) => one(`SELECT fp.*, d.name AS division_name FROM field_profiles fp LEFT JOIN divisions d ON d.id = fp.division_id
                                   WHERE fp.user_id = ? AND fp.tenant_id = ?`, [actor.id, actor.tenantId]);
// division ids for a permission: null = all; throws 403 without the permission
async function divisionsFor(actor, perm) {
  if (!(await rbac.grants(actor, perm)).length) throw deny(perm);
  return rbac.visibleDivisions(actor, perm);
}
const inDivs = (col, divs) => (divs === null ? { sql: '', p: [] } : divs.length
  ? { sql: ` AND ${col} IN (${divs.map(() => '?').join(',')})`, p: divs } : { sql: ' AND 1 = 0', p: [] });
const roleOf = async (actor, perm) => ((await rbac.grants(actor, perm))[0] || {}).role_code || null;
const shape = (r) => r && ({ ...r, visible_to: r.visible_to ? String(r.visible_to).split(',').filter(Boolean) : [], start_date: day(r.start_date), end_date: day(r.end_date) });

// ---------------------------------------------------------------- activities
async function listActivities(actor, q = {}) {
  const { limit, offset } = paging(q);
  const prof = await profileOf(actor);
  const staff = (await rbac.grants(actor, 'field_activity.manage')).length > 0;
  const w = ['a.tenant_id = ?', 'a.deleted_at IS NULL']; const p = [actor.tenantId];
  if (staff && q.mine !== 'true') {
    const f = inDivs('a.division_id', await divisionsFor(actor, 'field_activity.manage')); w.push(`1 = 1${f.sql}`); p.push(...f.p);
    if (q.status) { const v = checker('filter'); v.oneOf(q.status, 'status', ['active', 'inactive']).done(); w.push('a.status = ?'); p.push(q.status); }
    if (q.divisionId) { checker('filter').int(q.divisionId, 'divisionId').done(); w.push('a.division_id = ?'); p.push(Number(q.divisionId)); }
  } else {
    // field user: active activities of the own division for the own level
    if (!(await rbac.grants(actor, 'field_activity.view')).length) throw deny('field_activity.view');
    if (!prof || !prof.division_id) throw E.forbidden('No field profile (division / level) for this user', { code: 'SECURITY.PERMISSION_DENIED', permissionCode: 'field_activity.view' });
    w.push("a.status = 'active'", 'a.division_id = ?'); p.push(prof.division_id);
    if (prof.field_level !== 'OTHER') { w.push('FIND_IN_SET(?, a.visible_to) > 0'); p.push(prof.field_level); }
  }
  if (q.q) { w.push('a.name LIKE ?'); p.push(like(q.q)); }
  const [{ total }] = await select(`SELECT COUNT(*) total FROM field_activities a WHERE ${w.join(' AND ')}`, p);
  const items = (await select(`SELECT a.*, d.name AS division_name FROM field_activities a JOIN divisions d ON d.id = a.division_id
                                WHERE ${w.join(' AND ')} ORDER BY a.end_date IS NULL, a.end_date DESC, a.id DESC LIMIT ? OFFSET ?`, [...p, limit, offset])).map(shape);
  return { items, total: Number(total), limit, offset };
}

async function getActivity(actor, id) {
  const a = shape(await one(`SELECT a.*, d.name AS division_name FROM field_activities a JOIN divisions d ON d.id = a.division_id
                               WHERE a.id = ? AND a.tenant_id = ? AND a.deleted_at IS NULL`, [id, actor.tenantId]));
  if (!a) throw E.notFound('Activity');
  if ((await rbac.grants(actor, 'field_activity.manage')).length) {
    const divs = await divisionsFor(actor, 'field_activity.manage');
    if (divs === null || divs.includes(Number(a.division_id))) return a;
  }
  const prof = await profileOf(actor);
  const visible = prof && (await rbac.grants(actor, 'field_activity.view')).length && a.status === 'active' && Number(prof.division_id) === Number(a.division_id)
    && (prof.field_level === 'OTHER' || a.visible_to.includes(prof.field_level));
  if (!visible) throw E.notFound('Activity');
  return a;
}

async function toRow(actor, b, cur) {
  const v = checker('activity');
  const m = (k, col) => (b[k] !== undefined ? b[k] : cur ? cur[col] : undefined);
  const row = { division_id: m('divisionId', 'division_id'), name: m('name', 'name'), start_date: day(m('startDate', 'start_date')) || null,
    end_date: day(m('endDate', 'end_date')) || null, activity_link: m('activityLink', 'activity_link'), data_link: m('dataLink', 'data_link'),
    description: m('description', 'description'), comment: m('comment', 'comment'), status: m('status', 'status') || 'active' };
  let vis = b.visibleTo !== undefined ? b.visibleTo : cur ? String(cur.visible_to || '').split(',').filter(Boolean) : undefined;
  if (vis === 'ALL' || (Array.isArray(vis) && vis.includes('ALL'))) vis = [...LEVELS]; // legacy "ALL"
  v.int(row.division_id, 'divisionId', { required: true }).str(row.name, 'name', { required: true, max: 255 })
    .oneOf(row.status, 'status', ['active', 'inactive']).str(row.description, 'description', { max: 5000 }).str(row.comment, 'comment', { max: 5000 });
  v.need(Array.isArray(vis) && vis.length > 0 && vis.every((x) => LEVELS.includes(x)), `visibleTo must be a list of ${LEVELS.join(', ')} (or "ALL")`);
  for (const [k, val] of [['startDate', row.start_date], ['endDate', row.end_date]]) if (val) v.need(validDate(val), `${k} must be YYYY-MM-DD`);
  for (const [k, val] of [['activityLink', row.activity_link], ['dataLink', row.data_link]]) {
    if (val) v.need(typeof val === 'string' && val.length <= 500 && URL_RE.test(val.trim()), `${k} must be an http(s) link`);
  }
  v.done();
  if (row.start_date && row.end_date && row.end_date < row.start_date) throw E.badRequest('Invalid activity', ['endDate must not be before startDate']);
  const divs = await divisionsFor(actor, 'field_activity.manage');
  if (divs !== null && !divs.includes(Number(row.division_id))) throw E.forbidden('You cannot manage activities of this division',
    { code: 'SECURITY.SCOPE_VIOLATION', permissionCode: 'field_activity.manage', resourceType: 'division', resourceId: row.division_id });
  const d = await one('SELECT id FROM divisions WHERE id = ? AND tenant_id = ?', [row.division_id, actor.tenantId]);
  if (!d) throw E.badRequest('Invalid activity', ['divisionId: unknown division']);
  const t = (x) => (x === null || x === undefined || String(x).trim() === '' ? null : String(x).trim());
  return { ...row, division_id: Number(row.division_id), name: String(row.name).trim(), visible_to: LEVELS.filter((l) => vis.includes(l)).join(','),
    activity_link: t(row.activity_link), data_link: t(row.data_link), description: t(row.description), comment: t(row.comment) };
}
const pick = (r) => Object.fromEntries(FIELDS.filter((k) => k in r).map((k) => [k, k.endsWith('_date') ? day(r[k]) : r[k]]));

async function createActivity(actor, b = {}) {
  const row = await toRow(actor, b, null);
  return tx(async (t) => {
    const id = await insert('field_activities', { tenant_id: actor.tenantId, ...row, created_by: actor.id }, t);
    await audit.logEvent('FIELD.ACTIVITY_CREATED', { entityType: 'field_activity', entityId: id, entityLabel: row.name.slice(0, 255), divisionId: row.division_id,
      roleCode: await roleOf(actor, 'field_activity.manage'), after: pick(row) }, t);
    return shape({ id, ...row });
  });
}

async function updateActivity(actor, id, b = {}) {
  return tx(async (t) => {
    const cur = await one('SELECT * FROM field_activities WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL FOR UPDATE', [id, actor.tenantId], t);
    if (!cur) throw E.notFound('Activity');
    const divs = await divisionsFor(actor, 'field_activity.manage');
    if (divs !== null && !divs.includes(Number(cur.division_id))) throw E.notFound('Activity');
    const row = await toRow(actor, b, cur);
    const before = pick(cur); const after = pick({ ...cur, ...row });
    const changed = FIELDS.filter((k) => String(before[k] ?? '') !== String(after[k] ?? ''));
    if (!changed.length) throw E.conflict('Nothing to change', 'NO_CHANGE');
    await exec(`UPDATE field_activities SET ${Object.keys(row).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...Object.values(row), id], t);
    await audit.logEvent('FIELD.ACTIVITY_UPDATED', { entityType: 'field_activity', entityId: id, entityLabel: String(after.name).slice(0, 255), divisionId: after.division_id,
      roleCode: await roleOf(actor, 'field_activity.manage'), changedFields: changed, before: Object.fromEntries(changed.map((k) => [k, before[k]])),
      after: Object.fromEntries(changed.map((k) => [k, after[k]])), reason: b.reason ? String(b.reason).slice(0, 500) : null }, t);
    return { ...shape({ id, ...cur, ...row }), changed };
  });
}

async function deleteActivity(actor, id, b = {}) {
  return tx(async (t) => {
    const cur = await one('SELECT * FROM field_activities WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL FOR UPDATE', [id, actor.tenantId], t);
    if (!cur) throw E.notFound('Activity');
    const divs = await divisionsFor(actor, 'field_activity.manage');
    if (divs !== null && !divs.includes(Number(cur.division_id))) throw E.notFound('Activity');
    await exec('UPDATE field_activities SET deleted_at = UTC_TIMESTAMP(3) WHERE id = ?', [id], t);
    await audit.logEvent('FIELD.ACTIVITY_DELETED', { entityType: 'field_activity', entityId: id, entityLabel: String(cur.name).slice(0, 255), divisionId: cur.division_id,
      roleCode: await roleOf(actor, 'field_activity.manage'), before: pick(cur), reason: b.reason ? String(b.reason).slice(0, 500) : null }, t);
    return { id, deleted: true };
  });
}

// ---------------------------------------------------------------- doctors + field users
async function listDoctors(actor, q = {}) {
  if (!(await rbac.grants(actor, 'doctor.view')).length) throw deny('doctor.view');
  const { limit, offset } = paging(q);
  const w = ['dr.tenant_id = ?', 'dr.deleted_at IS NULL']; const p = [actor.tenantId];
  const prof = await profileOf(actor);
  if (prof && prof.division_id) {
    // field user: whole division for NSM / HO, otherwise own doctors + those of the people reporting to them
    w.push('dr.division_id = ?'); p.push(prof.division_id);
    if (!['NSM', 'HO'].includes(prof.field_level)) {
      w.push(`(dr.sap_code = ? OR dr.sap_code IN (SELECT fp.sap_code FROM field_profiles fp WHERE fp.tenant_id = ?
               AND (fp.am_sap_code = ? OR fp.rm_sap_code = ? OR fp.zm_sap_code = ?)))`);
      p.push(prof.sap_code, actor.tenantId, prof.sap_code, prof.sap_code, prof.sap_code);
    }
  } else {
    const f = inDivs('dr.division_id', await rbac.visibleDivisions(actor, 'doctor.view')); w.push(`1 = 1${f.sql}`); p.push(...f.p);
  }
  if (q.divisionId) { checker('filter').int(q.divisionId, 'divisionId').done(); w.push('dr.division_id = ?'); p.push(Number(q.divisionId)); }
  if (q.sapCode) { w.push('dr.sap_code = ?'); p.push(String(q.sapCode).slice(0, 100)); }
  if (q.q) { w.push('(dr.name LIKE ? OR dr.pcode LIKE ? OR dr.speciality LIKE ?)'); p.push(like(q.q), like(q.q), like(q.q)); }
  const [{ total }] = await select(`SELECT COUNT(*) total FROM doctors dr WHERE ${w.join(' AND ')}`, p);
  const items = await select(`SELECT dr.id, dr.division_id, d.name AS division_name, dr.name, dr.pcode, dr.sap_code, dr.speciality, dr.prescriber_status, dr.updated_at
                                FROM doctors dr JOIN divisions d ON d.id = dr.division_id WHERE ${w.join(' AND ')} ORDER BY dr.name, dr.id LIMIT ? OFFSET ?`, [...p, limit, offset]);
  await audit.logEvent('DATA.REPORT_VIEWED', { accessType: 'search', resourceType: 'doctor', recordCount: items.length,
    filters: Object.fromEntries(Object.entries(q).filter(([k]) => !['limit', 'offset'].includes(k))), roleCode: await roleOf(actor, 'doctor.view') });
  return { items, total: Number(total), limit, offset };
}

async function listFieldUsers(actor, q = {}) {
  const divs = await divisionsFor(actor, 'field_activity.manage');
  const { limit, offset } = paging(q);
  const f = inDivs('fp.division_id', divs);
  const w = [`fp.tenant_id = ?${f.sql}`]; const p = [actor.tenantId, ...f.p];
  if (q.level) { checker('filter').oneOf(q.level, 'level', [...LEVELS, 'OTHER']).done(); w.push('fp.field_level = ?'); p.push(q.level); }
  if (q.divisionId) { checker('filter').int(q.divisionId, 'divisionId').done(); w.push('fp.division_id = ?'); p.push(Number(q.divisionId)); }
  if (q.q) { w.push('(u.name LIKE ? OR fp.sap_code LIKE ? OR fp.emp_code LIKE ? OR fp.hq LIKE ?)'); p.push(like(q.q), like(q.q), like(q.q), like(q.q)); }
  const base = `FROM field_profiles fp JOIN users u ON u.id = fp.user_id LEFT JOIN divisions d ON d.id = fp.division_id WHERE ${w.join(' AND ')}`;
  const [{ total }] = await select(`SELECT COUNT(*) total ${base}`, p);
  const items = await select(`SELECT fp.user_id, u.name, u.email, u.status, u.password_hash IS NOT NULL AS has_password, u.last_login_at, fp.emp_code, fp.sap_code, fp.field_level, fp.hq, fp.region, fp.zone,
                                     fp.division_id, d.name AS division_name, fp.am_sap_code, fp.rm_sap_code, fp.zm_sap_code
                                ${base} ORDER BY d.name, fp.field_level, u.name LIMIT ? OFFSET ?`, [...p, limit, offset]);
  await audit.logEvent('DATA.REPORT_VIEWED', { accessType: 'search', resourceType: 'field_user', recordCount: items.length,
    filters: Object.fromEntries(Object.entries(q).filter(([k]) => !['limit', 'offset'].includes(k))), roleCode: await roleOf(actor, 'field_activity.manage') });
  return { items, total: Number(total), limit, offset };
}

async function me(actor) {
  const prof = await profileOf(actor);
  if (!prof) throw E.notFound('Field profile');
  return { userId: actor.id, empCode: prof.emp_code, sapCode: prof.sap_code, level: prof.field_level, hq: prof.hq, region: prof.region,
    zone: prof.zone, divisionId: prof.division_id, divisionName: prof.division_name };
}

module.exports = { listActivities, getActivity, createActivity, updateActivity, deleteActivity, listDoctors, listFieldUsers, me, LEVELS };
