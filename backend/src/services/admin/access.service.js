'use strict';
/*
 * Roles and scoped role grants (docs/RBAC.md, docs/ADMIN_API.md).
 * Grants are never deleted: revoking sets revoked_* so the history stays.
 * Events: ACCESS.GRANTED / ACCESS.REVOKED (audit_logs).
 * Guard: the last active TENANT_ADMIN grant of a tenant cannot be revoked,
 * so a tenant can never lock itself out.
 */
const { one, select, exec, insert, tx } = require('../../utils/db');
const { E } = require('../../utils/errors');
const { checker } = require('../../utils/validate');
const rbac = require('../rbac.service');
const audit = require('../audit.service');

const SCOPES = ['platform', 'tenant', 'department', 'division', 'project'];
const ACTIVE = 'g.revoked_at IS NULL AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))';

async function listRoles(actor) {
  await rbac.authorize(actor, 'role.view', null);
  const roles = await select(
    `SELECT id, code, name, description, is_system, allowed_scope_types, priority, status
       FROM roles WHERE (tenant_id IS NULL OR tenant_id = ?) ORDER BY priority, code`, [actor.tenantId]);
  const perms = await select(
    `SELECT rp.role_id, p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
      WHERE rp.role_id IN (SELECT id FROM roles WHERE tenant_id IS NULL OR tenant_id = ?) ORDER BY p.code`, [actor.tenantId]);
  return {
    items: roles.map((r) => ({ ...r, allowed_scope_types: String(r.allowed_scope_types || '').split(',').filter(Boolean),
      permissions: perms.filter((p) => p.role_id === r.id).map((p) => p.code) })),
  };
}

async function listPermissions(actor) {
  await rbac.authorize(actor, 'role.view', null);
  return { items: await select('SELECT code, module, name, is_sensitive FROM permissions ORDER BY module, code') };
}

async function scopeLabel(t, tenantId, scopeType, scopeId) {
  if (scopeType === 'tenant' || scopeType === 'platform') return scopeType;
  const table = { department: 'departments', division: 'divisions', project: 'projects' }[scopeType];
  const row = await one(`SELECT name FROM ${table} WHERE id = ? AND tenant_id = ?`, [scopeId, tenantId], t);
  return row ? row.name : null;
}

async function listGrants(actor, userId, { history } = {}) {
  await rbac.authorize(actor, 'role.view', null);
  const u = await one('SELECT id FROM users WHERE id = ? AND tenant_id = ?', [userId, actor.tenantId]);
  if (!u) throw E.notFound('User');
  return {
    items: await select(
      `SELECT g.id, r.code AS role, r.name AS role_name, g.scope_type, g.scope_id,
              COALESCE(dv.name, dp.name, pj.name) AS scope_name, g.valid_from, g.valid_to, g.grant_reason,
              g.granted_by, gb.name AS granted_by_name, g.revoked_at, g.revoked_by, g.revoke_reason, g.handover_id,
              (${ACTIVE} AND g.valid_from <= UTC_TIMESTAMP(3)) AS is_active
         FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
         LEFT JOIN divisions dv   ON g.scope_type = 'division'   AND dv.id = g.scope_id
         LEFT JOIN departments dp ON g.scope_type = 'department' AND dp.id = g.scope_id
         LEFT JOIN projects pj    ON g.scope_type = 'project'    AND pj.id = g.scope_id
         LEFT JOIN users gb ON gb.id = g.granted_by
        WHERE g.user_id = ? AND g.tenant_id = ? ${history ? '' : `AND ${ACTIVE}`}
        ORDER BY g.revoked_at IS NULL DESC, r.priority, g.id`, [userId, actor.tenantId]),
  };
}

function validateGrant(b) {
  const v = checker('grant');
  v.str(b.role, 'role', { required: true, max: 50 })
    .oneOf(b.scopeType, 'scopeType', SCOPES, { required: true })
    .date(b.validFrom, 'validFrom').date(b.validTo, 'validTo')
    .str(b.reason, 'reason', { max: 255 });
  if (b.scopeType && !['tenant', 'platform'].includes(b.scopeType)) v.int(b.scopeId, 'scopeId', { required: true });
  if (b.validFrom && b.validTo) v.need(Date.parse(b.validTo) > Date.parse(b.validFrom), 'validTo must be after validFrom');
  if (b.validTo) v.need(Date.parse(b.validTo) > Date.now(), 'validTo must be in the future');
  v.done();
}

/*
 * Grants a scoped role. `t` lets callers (create user, handover) run it in
 * their own transaction. Returns the new grant id.
 */
async function grantInTx(t, actor, actorGrant, userId, b) {
  validateGrant(b);
  const scopeType = b.scopeType;
  const scopeId = ['tenant', 'platform'].includes(scopeType) ? 0 : Number(b.scopeId);
  const target = await one(`SELECT id, name, email, status FROM users WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL`,
    [userId, actor.tenantId], t);
  if (!target) throw E.notFound('User');
  const role = await one(`SELECT id, code, allowed_scope_types, status FROM roles
                           WHERE code = ? AND (tenant_id IS NULL OR tenant_id = ?) ORDER BY tenant_id DESC LIMIT 1`,
  [String(b.role).toUpperCase(), actor.tenantId], t);
  if (!role || role.status !== 'active') throw E.badRequest(`Unknown or inactive role: ${b.role}`);
  if (scopeType === 'platform' || role.code === 'PLATFORM_ADMIN') {
    if (actorGrant.scope_type !== 'platform') {
      throw E.forbidden('Only a platform admin can grant platform access', { code: 'SECURITY.PERMISSION_DENIED',
        permissionCode: 'access.grant', resourceType: 'user', resourceId: userId, details: { role: role.code } });
    }
  }
  const allowed = String(role.allowed_scope_types || '').split(',');
  if (!allowed.includes(scopeType)) throw E.badRequest(`Role ${role.code} can only be granted at: ${allowed.join(', ')}`);
  const scopeName = await scopeLabel(t, actor.tenantId, scopeType, scopeId);
  if (!scopeName) throw E.badRequest(`Unknown ${scopeType}: ${scopeId}`);

  const exists = await one(`SELECT id FROM user_role_scopes g WHERE user_id = ? AND role_id = ? AND scope_type = ? AND scope_id = ?
                              AND revoked_at IS NULL`, [userId, role.id, scopeType, scopeId], t);
  if (exists) throw E.conflict(`${target.email} already has ${role.code} on this ${scopeType}`, 'DUPLICATE');

  const row = {
    tenant_id: actor.tenantId, user_id: userId, role_id: role.id, scope_type: scopeType, scope_id: scopeId,
    valid_from: b.validFrom ? new Date(b.validFrom) : new Date(), valid_to: b.validTo ? new Date(b.validTo) : null,
    grant_reason: b.reason ? String(b.reason).trim() : null, granted_by: actor.id, handover_id: b.handoverId || null,
  };
  const id = await insert('user_role_scopes', row, t);
  await audit.logEvent('ACCESS.GRANTED', {
    entityType: 'user', entityId: userId, entityLabel: target.email, roleCode: actorGrant.role_code,
    scopeType: actorGrant.scope_type, scopeId: actorGrant.scope_id, reason: row.grant_reason,
    divisionId: scopeType === 'division' ? scopeId : null,
    after: { grant_id: id, role: role.code, scope_type: scopeType, scope_id: scopeId, scope_name: scopeName,
      valid_from: row.valid_from, valid_to: row.valid_to },
  }, t);
  return id;
}

async function grant(actor, userId, b) {
  const g = await rbac.requireTenantScope(actor, 'access.grant', { resourceType: 'user', resourceId: userId });
  return tx(async (t) => ({ id: await grantInTx(t, actor, g, Number(userId), b || {}) }));
}

// true when `grantRow` is the only active TENANT_ADMIN grant left in the tenant
async function isLastAdminGrant(t, tenantId, grantRow) {
  if (grantRow.role_code !== 'TENANT_ADMIN') return false;
  const r = await one(`SELECT COUNT(*) AS n FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
                         JOIN users u ON u.id = g.user_id AND u.status = 'active' AND u.deleted_at IS NULL
                        WHERE r.code = 'TENANT_ADMIN' AND g.tenant_id = ? AND g.id <> ? AND ${ACTIVE}`, [tenantId, grantRow.id], t);
  return Number(r.n) === 0;
}

async function revokeInTx(t, actor, actorGrant, grantId, reason, { handoverId, force } = {}) {
  const g = await one(`SELECT g.*, r.code AS role_code, u.email FROM user_role_scopes g
                         JOIN roles r ON r.id = g.role_id JOIN users u ON u.id = g.user_id
                        WHERE g.id = ? AND g.tenant_id = ? FOR UPDATE`, [grantId, actor.tenantId], t);
  if (!g) throw E.notFound('Grant');
  if (g.revoked_at) throw E.conflict('Grant is already revoked', 'ALREADY_REVOKED');
  if (g.scope_type === 'platform' && actorGrant.scope_type !== 'platform') {
    throw E.forbidden('Only a platform admin can revoke platform access', { code: 'SECURITY.PERMISSION_DENIED',
      permissionCode: 'access.revoke', resourceType: 'user', resourceId: g.user_id });
  }
  if (!force && (await isLastAdminGrant(t, actor.tenantId, g))) {
    throw E.unprocessable('This is the last active Admin of the organization. Grant Admin to someone else first.', 'LAST_ADMIN');
  }
  await exec(`UPDATE user_role_scopes SET revoked_at = UTC_TIMESTAMP(3), revoked_by = ?, revoke_reason = ?,
                     handover_id = COALESCE(handover_id, ?) WHERE id = ?`, [actor.id, reason, handoverId || null, g.id], t);
  await audit.logEvent('ACCESS.REVOKED', {
    entityType: 'user', entityId: g.user_id, entityLabel: g.email, roleCode: actorGrant.role_code,
    scopeType: actorGrant.scope_type, scopeId: actorGrant.scope_id, reason,
    divisionId: g.scope_type === 'division' ? g.scope_id : null,
    before: { grant_id: g.id, role: g.role_code, scope_type: g.scope_type, scope_id: g.scope_id },
    metadata: handoverId ? { handover_id: handoverId } : undefined,
  }, t);
  return g;
}

async function revoke(actor, grantId, b = {}) {
  checker('revoke').str(b.reason, 'reason', { required: true, max: 255 }).done();
  const ag = await rbac.requireTenantScope(actor, 'access.revoke', { resourceType: 'grant', resourceId: grantId });
  await tx((t) => revokeInTx(t, actor, ag, Number(grantId), String(b.reason).trim()));
  return { ok: true };
}

module.exports = { listRoles, listPermissions, listGrants, grant, grantInTx, revoke, revokeInTx, isLastAdminGrant, ACTIVE };
