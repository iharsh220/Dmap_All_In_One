'use strict';
/*
 * Item 105 (T1, C11): a creative manager starts a project FOR a requester.
 *  search   GET  /me/requesters?q=  active project requesters (PMT) by name or email + what the form needs
 *  resolve  in the transaction of workRequest.createFor: the person is found, or is new and gets an account
 *           (user + division + PMT role on that division), all logged; the "set your password" mail goes after the commit.
 * Only people with work_request.accept (manager, lead, Creative Head, admin). A manager can never give any other role.
 */
const crypto = require('crypto');
const { one, select, insert } = require('../utils/db');
const { E } = require('../utils/errors');
const rbac = require('./rbac.service');
const audit = require('./audit.service');
const auth = require('./auth.service');
const access = require('./admin/access.service');
const passwordLink = require('./passwordLink.service');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ASK_ADMIN = 'Please ask the admin.';
const PMT_GRANTS = `SELECT g.user_id, g.scope_id AS division_id, d.name AS division FROM user_role_scopes g
   JOIN roles r ON r.id = g.role_id AND r.code = 'PMT' JOIN divisions d ON d.id = g.scope_id AND d.status = 'active'
  WHERE g.scope_type = 'division' AND ${access.ACTIVE}`;

const divisionsOf = (userId, t) => select(`${PMT_GRANTS} AND g.user_id = ? ORDER BY d.name`, [userId], t);

async function search(user, q = {}) {
  const teams = await rbac.visibleDivisions(user, 'work_request.accept'); // null = every vertical; no right at all -> 403
  const text = String(q.q || '').trim().slice(0, 100);
  if (text.length < 2) return { items: [], teams };
  const like = `%${text.replace(/[\\%_]/g, '\\$&')}%`;
  const rows = await select(`SELECT u.id, u.name, u.email, x.division_id, x.division FROM users u JOIN (${PMT_GRANTS}) x ON x.user_id = u.id
     WHERE u.tenant_id = ? AND u.status = 'active' AND u.deleted_at IS NULL AND (u.name LIKE ? OR u.email LIKE ?)
     ORDER BY u.name, u.id, x.division LIMIT 100`, [user.tenantId, like, like]);
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.id)) by.set(r.id, { id: r.id, name: r.name, email: r.email, divisions: [] });
    by.get(r.id).divisions.push({ id: r.division_id, name: r.division });
  }
  return { items: [...by.values()].slice(0, 10), teams };
}

// body.requester = { userId, divisionId? } or { name, email, divisionId }
function validate(r) {
  if (!r || typeof r !== 'object') throw E.badRequest('Choose who this project is for', ['requester is required']);
  if (r.userId) return;
  const errors = [];
  const name = String(r.name || '').trim(); const email = String(r.email || '').trim().toLowerCase();
  if (!name || name.length > 150) errors.push('Write the full name of the person');
  if (!EMAIL_RE.test(email) || email.length > 190) errors.push('Write a correct work email');
  if (!(Number(r.divisionId) > 0)) errors.push('Choose the division of the person');
  if (errors.length) throw E.badRequest('Some details of the person are missing', errors);
}

async function resolve(t, user, grant, r) {
  validate(r);
  const email = String(r.email || '').trim().toLowerCase();
  const found = r.userId
    ? await one('SELECT id, name, email, status, deleted_at FROM users WHERE id = ? AND tenant_id = ? FOR UPDATE', [Number(r.userId), user.tenantId], t)
    : await one('SELECT id, name, email, status, deleted_at FROM users WHERE email = ? AND tenant_id = ? FOR UPDATE', [email, user.tenantId], t);
  if (r.userId && !found) throw E.badRequest('This person is not in D-Map', ['requester.userId is unknown']);
  if (found) {
    if (Number(found.id) === Number(user.id)) throw E.badRequest('Choose another person', ['The project must be for someone else, not for you']);
    if (found.deleted_at) throw E.unprocessable(`This person was removed from D-Map. ${ASK_ADMIN}`, 'REQUESTER_REMOVED');
    if (found.status === 'pending') throw E.unprocessable('This person started to join D-Map but did not finish. Ask them to finish, then try again.', 'REQUESTER_PENDING');
    if (found.status !== 'active') throw E.unprocessable(`This person's account is switched off. ${ASK_ADMIN}`, 'REQUESTER_INACTIVE');
    const divs = await divisionsOf(found.id, t);
    if (!divs.length) throw E.unprocessable(`${found.name} is in D-Map but is not a project requester. ${ASK_ADMIN}`, 'NOT_A_REQUESTER');
    const div = divs.find((d) => Number(d.division_id) === Number(r.divisionId)) || divs[0];
    return { id: found.id, name: found.name, email: found.email, divisionId: Number(div.division_id), division: div.division, isNew: false };
  }

  await auth.assertEmailAllowed(user.tenantId, email);
  const div = await one("SELECT id, name, department_id, division_kind FROM divisions WHERE id = ? AND tenant_id = ? AND status = 'active'", [Number(r.divisionId), user.tenantId], t);
  if (!div) throw E.badRequest('Choose the division of the person', ['requester.divisionId is unknown']);
  if (div.division_kind === 'creative') throw E.badRequest('This is a creative team. Choose the division of the requester', ['requester.divisionId is a creative team']);
  const name = String(r.name).trim();
  const log = { roleCode: grant.role_code, scopeType: grant.scope_type, scopeId: grant.scope_id };
  const reason = 'Added by a creative manager while starting a project';
  // nobody knows this password: the person sets their own with the link in the mail
  const hash = await auth.hashPassword(`${crypto.randomBytes(24).toString('base64url')}a1`);
  const row = { tenant_id: user.tenantId, public_id: crypto.randomUUID(), user_type: 'staff', name, email, password_hash: hash, password_algo: 'bcrypt',
    department_id: div.department_id, status: 'active', must_change_password: 1, password_changed_at: new Date(), created_by: user.id, updated_by: user.id };
  const id = await insert('users', row, t);
  await insert('password_history', { user_id: id, password_hash: hash }, t);
  await audit.logEvent('USER.CREATED', { ...log, entityType: 'user', entityId: id, entityPublicId: row.public_id, entityLabel: email, reason,
    after: { name, email, department_id: div.department_id, status: 'active' }, metadata: { onboarded_by_manager: true } }, t);
  await insert('division_members', { tenant_id: user.tenantId, user_id: id, division_id: div.id, is_primary: 1, added_by: user.id }, t);
  await audit.logEvent('USER.DIVISION_MEMBER_ADDED', { ...log, entityType: 'user', entityId: id, divisionId: div.id, reason,
    after: { division_id: div.id, division: div.name, is_primary: true } }, t);
  await access.grantInTx(t, user, grant, id, { role: 'PMT', scopeType: 'division', scopeId: div.id, reason });
  const link = await passwordLink.issue(t, { tenantId: user.tenantId, userId: id, purpose: 'invite' });
  return { id, name, email, divisionId: Number(div.id), division: div.name, isNew: true, link };
}

// after the commit: the new person gets the "set your password" mail. Never throws for mail problems
async function invite(user, grant, r) {
  if (!r.isNew) return null;
  return passwordLink.email({ tenantId: user.tenantId, user: { id: r.id, name: r.name, email: r.email }, purpose: 'invite', token: r.link.token, expires: r.link.expires,
    actorFields: { roleCode: grant.role_code, scopeType: grant.scope_type, scopeId: grant.scope_id } });
}

module.exports = { search, validate, resolve, invite };
