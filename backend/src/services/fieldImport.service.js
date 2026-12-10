'use strict';
/*
 * Item 54 (user 2026-12-10): field-force imports for HO staff (field_activity.manage on the division).
 * Legacy: salesUsersController.uploadSalesUsers / uploadDoctors (CSV, same column names). Legacy deleted
 * every row of the division and inserted the file again, with the division name as a plain-text password.
 * Here (user decisions 2026-12-10):
 *   - match field users on emp_code, doctors on dr_pcode; update, add new, set the ones missing from
 *     the file inactive (users.status = inactive + sessions closed; doctors deleted_at = soft "inactive").
 *     A row that comes back is active again. Nothing is deleted.
 *   - no default password: every new field user gets a set-password link by email (30 min,
 *     "Send set-password links" re-sends; the user can also use "Forgot password").
 *   - dryRun = preview: the same summary, nothing written.
 *   - every changed row is logged (FIELD.USER_CHANGED / FIELD.DOCTOR_CHANGED, before / after);
 *     the import itself: data_imports row + FIELD.USERS_IMPORTED / FIELD.DOCTORS_IMPORTED (counts).
 */
const crypto = require('crypto');
const { one, select, exec, insert, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const { checker } = require('../utils/validate');
const { readRows } = require('../utils/sheet');
const rbac = require('./rbac.service');
const audit = require('./audit.service');
const auth = require('./auth.service');
const passwordLink = require('./passwordLink.service');

const LEVELS = ['MR', 'AM', 'RM', 'ZM', 'NSM', 'HO'];
const USER_HEAD = ['emp_code', 'emp_name', 'level', 'hq', 'region', 'zone', 'sap_code', 'am_sapcode', 'rm_sapcode', 'zm_sapcode', 'mobile_number', 'email_id'];
const USER_NEED = ['emp_code', 'emp_name', 'sap_code', 'email_id'];
const DOC_HEAD = ['dr_name', 'dr_pcode', 'sap_code', 'speciality', 'prescriber_status'];
const DOC_NEED = ['dr_name', 'dr_pcode'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_SHOWN = 300;

const str = (v, max) => { const s = v === undefined || v === null ? '' : String(v).trim(); return s ? s.slice(0, max) : null; };
// "123.0" from Excel numbers -> "123"; "0" (legacy empty manager code) -> null
const code = (v, max = 30) => { const s = str(v, max); if (!s) return null; const n = s.replace(/\.0+$/, ''); return n === '0' ? null : n; };
const deny = (perm) => E.forbidden(`You do not have permission: ${perm}`, { code: 'SECURITY.PERMISSION_DENIED', permissionCode: perm });

async function division(actor, divisionId) {
  checker('import').int(divisionId, 'divisionId', { required: true }).done();
  const perm = 'field_activity.manage';
  if (!(await rbac.grants(actor, perm)).length) throw deny(perm);
  const divs = await rbac.visibleDivisions(actor, perm);
  const id = Number(divisionId);
  if (divs !== null && !divs.includes(id)) {
    throw E.forbidden('You cannot manage field users of this division', { code: 'SECURITY.SCOPE_VIOLATION', permissionCode: perm, resourceType: 'division', resourceId: id });
  }
  const d = await one('SELECT id, name FROM divisions WHERE id = ? AND tenant_id = ?', [id, actor.tenantId]);
  if (!d) throw E.badRequest('Invalid import', ['divisionId: unknown division']);
  return d;
}

async function rowsOf(file, need) {
  if (!file) throw E.badRequest('No file uploaded (field "file" or "csv_file")');
  const rows = await readRows(file, { underscore: true });
  if (!rows.length) throw E.badRequest('The file has no rows');
  const missing = need.filter((k) => !(k in rows[0]));
  if (missing.length) throw E.badRequest('Missing columns', missing.map((k) => `column "${k}" is missing`));
  return rows;
}

async function startImport(actor, type, file, rowsTotal, t) {
  return insert('data_imports', {
    tenant_id: actor.tenantId, import_type: type, source_file: String(file.originalname || 'upload').slice(0, 255),
    file_type: String(file.originalname || '').toLowerCase().split('.').pop().slice(0, 20), file_size_bytes: file.size || (file.buffer ? file.buffer.length : null),
    checksum_sha256: crypto.createHash('sha256').update(file.buffer).digest('hex'), status: 'RUNNING', rows_total: rowsTotal,
    uploaded_by: actor.id, started_at: new Date(),
  }, t);
}
async function finishImport(id, s, t) {
  const failed = s.skipped.length;
  await exec(`UPDATE data_imports SET status = ?, rows_processed = ?, rows_failed = ?, error_summary = ?, finished_at = UTC_TIMESTAMP(3) WHERE id = ?`,
    [failed ? 'PARTIAL' : 'SUCCESS', s.rows - failed, failed, JSON.stringify(s.skipped.slice(0, 50)), id], t);
}
const summary = (rows) => ({ rows, added: 0, updated: 0, unchanged: 0, reactivated: 0, deactivated: 0, skipped: [], changes: [] });
const note = (s, kind, row) => { if (s.changes.length < MAX_SHOWN) s.changes.push({ action: kind, ...row }); };

// ---------------------------------------------------------------- field users
async function importUsers(actor, b = {}, file) {
  const div = await division(actor, b.divisionId ?? b.division_id);
  const dryRun = b.dryRun === true || b.dryRun === 'true' || b.dry_run === 'true';
  const rows = await rowsOf(file, USER_NEED);
  const s = summary(rows.length);

  // 1. clean + check every row
  const seenEmp = new Set(); const seenMail = new Set(); const good = [];
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i]; const line = i + 2; const errs = [];
    const lvl = String(r.level || '').trim().toUpperCase();
    const x = {
      line, emp_code: code(r.emp_code), name: str(r.emp_name, 150), sap_code: code(r.sap_code),
      field_level: LEVELS.includes(lvl) ? lvl : 'OTHER', hq: str(r.hq, 100), region: str(r.region, 100), zone: str(r.zone, 100),
      am_sap_code: code(r.am_sapcode), rm_sap_code: code(r.rm_sapcode), zm_sap_code: code(r.zm_sapcode),
      phone: str(r.mobile_number, 20), email: (str(r.email_id, 190) || '').toLowerCase() || null,
    };
    if (!x.emp_code) errs.push('emp_code is empty');
    if (!x.name) errs.push('emp_name is empty');
    if (!x.sap_code) errs.push('sap_code is empty');
    if (!x.email || !EMAIL.test(x.email)) errs.push('email_id is missing or not an email');
    else if (!(await auth.isEmailAllowed(actor.tenantId, x.email))) errs.push('email_id: this email domain may not sign in to D-Map');
    if (x.emp_code && seenEmp.has(x.emp_code)) errs.push('emp_code is twice in the file (first row kept)');
    if (x.email && seenMail.has(x.email)) errs.push('email_id is twice in the file (first row kept)');
    if (errs.length) { s.skipped.push({ line, emp_code: x.emp_code, reason: errs.join('; ') }); continue; }
    seenEmp.add(x.emp_code); seenMail.add(x.email); good.push(x);
  }

  // 2. what is in the DB now
  const t0 = actor.tenantId;
  const profiles = await select(`SELECT fp.*, u.name, u.email, u.phone, u.status, u.password_hash IS NOT NULL AS has_password
                                   FROM field_profiles fp JOIN users u ON u.id = fp.user_id WHERE fp.tenant_id = ? AND u.deleted_at IS NULL`, [t0]);
  const byEmp = new Map(profiles.map((p) => [String(p.emp_code), p]));
  const mails = good.map((x) => x.email);
  const users = mails.length ? await select(`SELECT u.id, u.email, u.user_type, fp.emp_code FROM users u LEFT JOIN field_profiles fp ON fp.user_id = u.id
                                              WHERE u.tenant_id = ? AND u.email IN (${mails.map(() => '?').join(',')})`, [t0, ...mails]) : [];
  const byMail = new Map(users.map((u) => [u.email, u]));

  const plan = [];
  for (const x of good) {
    const cur = byEmp.get(x.emp_code);
    const owner = byMail.get(x.email);
    if (owner && (!cur || Number(owner.id) !== Number(cur.user_id))) {
      s.skipped.push({ line: x.line, emp_code: x.emp_code, reason: owner.emp_code ? `email_id already belongs to field user ${owner.emp_code}` : 'email_id belongs to a D-Map staff user' });
      continue;
    }
    if (!cur) { plan.push({ kind: 'add', x }); continue; }
    const userChg = {}; const profChg = {};
    if (cur.name !== x.name) userChg.name = x.name;
    if (cur.email !== x.email) userChg.email = x.email;
    if ((cur.phone || null) !== x.phone) userChg.phone = x.phone;
    for (const k of ['sap_code', 'field_level', 'hq', 'region', 'zone', 'am_sap_code', 'rm_sap_code', 'zm_sap_code']) if ((cur[k] || null) !== (x[k] || null)) profChg[k] = x[k];
    if (Number(cur.division_id) !== Number(div.id)) profChg.division_id = div.id;
    const back = cur.status !== 'active';
    if (!Object.keys(userChg).length && !Object.keys(profChg).length && !back) { s.unchanged += 1; continue; }
    plan.push({ kind: back ? 'reactivate' : 'update', x, cur, userChg, profChg });
  }
  const inFile = new Set(good.map((x) => x.emp_code));
  const gone = profiles.filter((p) => Number(p.division_id) === Number(div.id) && p.status === 'active' && !inFile.has(String(p.emp_code)));

  // 3. write (or only count for a preview)
  const role = await one("SELECT id FROM roles WHERE tenant_id IS NULL AND code = 'FIELD_USER'");
  const invites = [];
  const apply = async (t) => {
    for (const p of plan) {
      const { x } = p;
      if (p.kind === 'add') {
        s.added += 1; note(s, 'added', { line: x.line, emp_code: x.emp_code, name: x.name, email: x.email });
        if (!t) continue;
        const row = { tenant_id: t0, public_id: crypto.randomUUID(), user_type: 'field', name: x.name, email: x.email, phone: x.phone,
          password_hash: null, status: 'active', must_change_password: 0, created_by: actor.id, updated_by: actor.id };
        const id = await insert('users', row, t);
        const prof = { user_id: id, tenant_id: t0, emp_code: x.emp_code, sap_code: x.sap_code, field_level: x.field_level, hq: x.hq, region: x.region,
          zone: x.zone, division_id: div.id, am_sap_code: x.am_sap_code, rm_sap_code: x.rm_sap_code, zm_sap_code: x.zm_sap_code };
        await insert('field_profiles', prof, t);
        if (role) await insert('user_role_scopes', { tenant_id: t0, user_id: id, role_id: role.id, scope_type: 'division', scope_id: div.id, valid_from: new Date(), grant_reason: 'field user import', granted_by: actor.id }, t);
        await audit.logEvent('FIELD.USER_CHANGED', { entityType: 'user', entityId: id, entityLabel: x.email, divisionId: div.id, action: 'created',
          after: { name: x.name, email: x.email, phone: x.phone, ...prof, user_id: undefined, tenant_id: undefined } }, t);
        invites.push({ id, name: x.name, email: x.email });
        continue;
      }
      const { cur, userChg, profChg } = p;
      if (p.kind === 'reactivate') { s.reactivated += 1; userChg.status = 'active'; } else s.updated += 1;
      note(s, p.kind === 'reactivate' ? 'active again' : 'updated', { line: x.line, emp_code: x.emp_code, name: x.name, fields: [...Object.keys(userChg), ...Object.keys(profChg)] });
      if (!t) continue;
      if (Object.keys(userChg).length) await exec(`UPDATE users SET ${Object.keys(userChg).map((k) => `${k} = ?`).join(', ')}, updated_by = ? WHERE id = ?`, [...Object.values(userChg), actor.id, cur.user_id], t);
      if (Object.keys(profChg).length) await exec(`UPDATE field_profiles SET ${Object.keys(profChg).map((k) => `${k} = ?`).join(', ')} WHERE user_id = ?`, [...Object.values(profChg), cur.user_id], t);
      if (role && profChg.division_id) {
        await exec("UPDATE user_role_scopes SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = 'moved to another division (field import)' WHERE user_id = ? AND role_id = ? AND revoked_at IS NULL", [cur.user_id, role.id], t);
      }
      if (role && (profChg.division_id || userChg.status)) {
        const has = await one('SELECT id FROM user_role_scopes WHERE user_id = ? AND role_id = ? AND scope_type = ? AND scope_id = ? AND revoked_at IS NULL', [cur.user_id, role.id, 'division', div.id], t);
        if (!has) await insert('user_role_scopes', { tenant_id: t0, user_id: cur.user_id, role_id: role.id, scope_type: 'division', scope_id: div.id, valid_from: new Date(), grant_reason: 'field user import', granted_by: actor.id }, t);
      }
      const keys = [...Object.keys(userChg), ...Object.keys(profChg)];
      await audit.logEvent('FIELD.USER_CHANGED', { entityType: 'user', entityId: cur.user_id, entityLabel: x.email, divisionId: div.id, action: p.kind === 'reactivate' ? 'reactivated' : 'updated',
        changedFields: keys, before: Object.fromEntries(keys.map((k) => [k, k in userChg ? cur[k] : cur[k]])), after: { ...userChg, ...profChg } }, t);
      if (p.kind === 'reactivate' && !cur.has_password) invites.push({ id: cur.user_id, name: x.name, email: x.email });
    }
    for (const g of gone) {
      s.deactivated += 1; note(s, 'set inactive', { emp_code: g.emp_code, name: g.name, email: g.email });
      if (!t) continue;
      await exec("UPDATE users SET status = 'inactive', updated_by = ? WHERE id = ?", [actor.id, g.user_id], t);
      await exec("UPDATE user_sessions SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = 'user_disabled' WHERE user_id = ? AND revoked_at IS NULL", [g.user_id], t);
      await audit.logEvent('FIELD.USER_CHANGED', { entityType: 'user', entityId: g.user_id, entityLabel: g.email, divisionId: div.id, action: 'deactivated',
        changedFields: ['status'], before: { status: g.status }, after: { status: 'inactive' }, reason: 'Not in the uploaded file' }, t);
    }
  };

  if (dryRun) { await apply(null); return { dryRun: true, division: div, ...s }; }
  const importId = await tx(async (t) => {
    const id = await startImport(actor, 'field_users', file, rows.length, t);
    await apply(t);
    await finishImport(id, s, t);
    await audit.logEvent('FIELD.USERS_IMPORTED', { entityType: 'data_import', entityId: id, entityLabel: String(file.originalname || '').slice(0, 255), divisionId: div.id,
      metadata: { rows: s.rows, added: s.added, updated: s.updated, reactivated: s.reactivated, deactivated: s.deactivated, unchanged: s.unchanged, skipped: s.skipped.length } }, t);
    return id;
  });
  const sent = await sendInvites(actor, invites);
  return { dryRun: false, importId, division: div, ...s, links: sent };
}

// set-password links (new users after an import, or on request from the page)
async function sendInvites(actor, list) {
  const out = { sent: 0, failed: 0, reasons: {} };
  for (const u of list) {
    const link = await tx((t) => passwordLink.issue(t, { tenantId: actor.tenantId, userId: u.id, purpose: 'invite' }));
    const r = await passwordLink.email({ tenantId: actor.tenantId, user: u, purpose: 'invite', token: link.token, expires: link.expires, actorFields: {} });
    if (r.sent) out.sent += 1; else { out.failed += 1; out.reasons[r.reason] = (out.reasons[r.reason] || 0) + 1; }
  }
  return out;
}

async function sendLinks(actor, b = {}) {
  const div = await division(actor, b.divisionId);
  const ids = Array.isArray(b.userIds) ? b.userIds.map(Number).filter((x) => x > 0).slice(0, 500) : null;
  const rows = await select(`SELECT u.id, u.name, u.email FROM field_profiles fp JOIN users u ON u.id = fp.user_id
                              WHERE fp.tenant_id = ? AND fp.division_id = ? AND u.status = 'active' AND u.deleted_at IS NULL
                                AND ${ids && ids.length ? `u.id IN (${ids.map(() => '?').join(',')})` : 'u.password_hash IS NULL'} ORDER BY u.id LIMIT 500`,
  [actor.tenantId, div.id, ...(ids && ids.length ? ids : [])]);
  if (!rows.length) return { division: div, users: 0, sent: 0, failed: 0, reasons: {} };
  return { division: div, users: rows.length, ...(await sendInvites(actor, rows)) };
}

// ---------------------------------------------------------------- doctors
async function importDoctors(actor, b = {}, file) {
  const div = await division(actor, b.divisionId ?? b.division_id);
  const dryRun = b.dryRun === true || b.dryRun === 'true' || b.dry_run === 'true';
  const rows = await rowsOf(file, DOC_NEED);
  const s = summary(rows.length);
  const seen = new Set(); const good = [];
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i]; const line = i + 2; const errs = [];
    const x = { line, name: str(r.dr_name, 255), pcode: code(r.dr_pcode, 100), sap_code: code(r.sap_code, 100), speciality: str(r.speciality, 255), prescriber_status: str(r.prescriber_status, 50) };
    if (!x.name) errs.push('dr_name is empty');
    if (!x.pcode) errs.push('dr_pcode is empty');
    if (x.pcode && seen.has(x.pcode)) errs.push('dr_pcode is twice in the file (first row kept)');
    if (errs.length) { s.skipped.push({ line, dr_pcode: x.pcode, reason: errs.join('; ') }); continue; }
    seen.add(x.pcode); good.push(x);
  }
  const cur = await select('SELECT * FROM doctors WHERE tenant_id = ? AND division_id = ?', [actor.tenantId, div.id]);
  const byCode = new Map(); for (const d of cur) if (d.pcode && !byCode.has(String(d.pcode))) byCode.set(String(d.pcode), d);
  const F = ['name', 'sap_code', 'speciality', 'prescriber_status'];
  const apply = async (t, importId) => {
    for (const x of good) {
      const d = byCode.get(x.pcode);
      if (!d) {
        s.added += 1; note(s, 'added', { line: x.line, dr_pcode: x.pcode, name: x.name });
        if (!t) continue;
        const id = await insert('doctors', { tenant_id: actor.tenantId, division_id: div.id, name: x.name, pcode: x.pcode, sap_code: x.sap_code, speciality: x.speciality, prescriber_status: x.prescriber_status, import_id: importId }, t);
        await audit.logEvent('FIELD.DOCTOR_CHANGED', { entityType: 'doctor', entityId: id, entityLabel: x.name, divisionId: div.id, action: 'created', after: { ...x, line: undefined } }, t);
        continue;
      }
      const chg = Object.fromEntries(F.filter((k) => (d[k] || null) !== (x[k] || null)).map((k) => [k, x[k]]));
      const back = Boolean(d.deleted_at);
      if (!Object.keys(chg).length && !back) { s.unchanged += 1; continue; }
      if (back) s.reactivated += 1; else s.updated += 1;
      note(s, back ? 'active again' : 'updated', { line: x.line, dr_pcode: x.pcode, name: x.name, fields: Object.keys(chg) });
      if (!t) continue;
      const set = { ...chg, import_id: importId }; if (back) set.deleted_at = null;
      await exec(`UPDATE doctors SET ${Object.keys(set).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...Object.values(set), d.id], t);
      await audit.logEvent('FIELD.DOCTOR_CHANGED', { entityType: 'doctor', entityId: d.id, entityLabel: x.name, divisionId: div.id, action: back ? 'reactivated' : 'updated',
        changedFields: Object.keys(set).filter((k) => k !== 'import_id'), before: Object.fromEntries(Object.keys(chg).map((k) => [k, d[k]])), after: chg }, t);
    }
    for (const d of cur) {
      if (d.deleted_at || (d.pcode && seen.has(String(d.pcode)))) continue;
      s.deactivated += 1; note(s, 'set inactive', { dr_pcode: d.pcode, name: d.name });
      if (!t) continue;
      await exec('UPDATE doctors SET deleted_at = UTC_TIMESTAMP(3) WHERE id = ?', [d.id], t);
      await audit.logEvent('FIELD.DOCTOR_CHANGED', { entityType: 'doctor', entityId: d.id, entityLabel: d.name, divisionId: div.id, action: 'deactivated',
        before: { active: true }, after: { active: false }, reason: 'Not in the uploaded file' }, t);
    }
  };
  if (dryRun) { await apply(null); return { dryRun: true, division: div, ...s }; }
  const importId = await tx(async (t) => {
    const id = await startImport(actor, 'doctors', file, rows.length, t);
    await apply(t, id);
    await finishImport(id, s, t);
    await audit.logEvent('FIELD.DOCTORS_IMPORTED', { entityType: 'data_import', entityId: id, entityLabel: String(file.originalname || '').slice(0, 255), divisionId: div.id,
      metadata: { rows: s.rows, added: s.added, updated: s.updated, reactivated: s.reactivated, deactivated: s.deactivated, unchanged: s.unchanged, skipped: s.skipped.length } }, t);
    return id;
  });
  return { dryRun: false, importId, division: div, ...s };
}

// recent imports of a division (page "Last uploads")
async function imports(actor, q = {}) {
  const div = await division(actor, q.divisionId);
  const items = await select(`SELECT di.id, di.import_type, di.source_file, di.status, di.rows_total, di.rows_processed, di.rows_failed, di.created_at, di.finished_at, u.name AS uploaded_by_name
                                FROM data_imports di LEFT JOIN users u ON u.id = di.uploaded_by
                               WHERE di.tenant_id = ? AND di.import_type IN ('field_users','doctors')
                                 AND di.id IN (SELECT entity_id FROM audit_logs WHERE tenant_id = ? AND entity_type = 'data_import' AND division_id = ?)
                               ORDER BY di.id DESC LIMIT 20`, [actor.tenantId, actor.tenantId, div.id]);
  return { division: div, items };
}

// divisions this HO person may manage (page division picker)
async function divisions(actor) {
  const perm = 'field_activity.manage';
  if (!(await rbac.grants(actor, perm)).length) throw deny(perm);
  const divs = await rbac.visibleDivisions(actor, perm);
  const items = await select(`SELECT d.id, d.name, (SELECT COUNT(*) FROM field_profiles fp JOIN users u ON u.id = fp.user_id
                                WHERE fp.division_id = d.id AND u.status = 'active') AS field_users
                                FROM divisions d WHERE d.tenant_id = ?${divs === null ? '' : divs.length ? ` AND d.id IN (${divs.map(() => '?').join(',')})` : ' AND 1 = 0'}
                               ORDER BY field_users DESC, d.name`, [actor.tenantId, ...(divs || [])]);
  return { items: items.map((d) => ({ ...d, field_users: Number(d.field_users) })) };
}

module.exports = { importUsers, importDoctors, sendLinks, imports, divisions, USER_HEAD, DOC_HEAD };
