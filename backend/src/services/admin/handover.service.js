'use strict';
/*
 * Manager handover (docs/RBAC.md section 5, docs/ADMIN_API.md).
 *   draft    -> handovers row (DRAFT) + handover_items: every pending item of
 *               the old manager inside the scope (request manager rows, task
 *               responsibility, open change requests).    ACCESS.HANDOVER_STARTED
 *   complete -> one transaction: the item list is refreshed (new work added,
 *               finished work SKIPPED), every item moves to the successor
 *               (status_history + ACCESS.HANDOVER_ITEM_TRANSFERRED), optional
 *               revoke of the old manager's grant on that exact scope, the
 *               successor (and the old manager) get a notification.
 *                                                         ACCESS.HANDOVER_COMPLETED
 *   cancel   -> DRAFT only, reason required.              ACCESS.HANDOVER_CANCELLED
 * The successor must already hold a role with work_request.accept that covers
 * the scope (admin grants it first: ACCESS.GRANTED).
 */
const crypto = require('crypto');
const { one, select, exec, insert, tx } = require('../../utils/db');
const { E } = require('../../utils/errors');
const { checker, paging } = require('../../utils/validate');
const ctx = require('../../utils/context');
const rbac = require('../rbac.service');
const audit = require('../audit.service');
const notify = require('../notify.service');
const access = require('./access.service');

const SCOPES = ['tenant', 'department', 'division', 'project'];
const WR_OPEN = "wr.status NOT IN ('COMPLETED','REJECTED','CANCELLED') AND wr.deleted_at IS NULL";
const TASK_OPEN = "tk.status NOT IN ('COMPLETED','CANCELLED') AND tk.deleted_at IS NULL";

function scopeSql(h) {
  if (h.scope_type === 'tenant') return { sql: '1 = 1', p: [] };
  if (h.scope_type === 'department') return { sql: 'wr.handling_division_id IN (SELECT id FROM divisions WHERE department_id = ?)', p: [h.scope_id] };
  if (h.scope_type === 'division') return { sql: 'wr.handling_division_id = ?', p: [h.scope_id] };
  return { sql: 'wr.project_id = ?', p: [h.scope_id] };
}

// every pending item of h.from_user_id inside the scope
async function collect(t, h) {
  const s = scopeSql(h);
  const base = [h.from_user_id, h.tenant_id, ...s.p];
  const wrm = await select(`SELECT m.id AS source_row_id, m.work_request_id FROM work_request_managers m
                              JOIN work_requests wr ON wr.id = m.work_request_id
                             WHERE m.manager_user_id = ? AND m.released_at IS NULL AND wr.tenant_id = ? AND ${s.sql} AND ${WR_OPEN}
                             ORDER BY m.id`, base, t);
  const tasks = await select(`SELECT tk.id AS task_id, tk.work_request_id FROM tasks tk JOIN work_requests wr ON wr.id = tk.work_request_id
                               WHERE tk.responsible_manager_id = ? AND tk.tenant_id = ? AND ${s.sql} AND ${TASK_OPEN}
                               ORDER BY tk.id`, base, t);
  const crs = await select(`SELECT cr.id AS change_request_id, cr.task_id, cr.work_request_id FROM change_requests cr
                              JOIN tasks tk ON tk.id = cr.task_id JOIN work_requests wr ON wr.id = cr.work_request_id
                             WHERE tk.responsible_manager_id = ? AND cr.tenant_id = ? AND ${s.sql}
                               AND cr.status IN ('OPEN','ACCEPTED','IN_PROGRESS') AND cr.deleted_at IS NULL ORDER BY cr.id`, base, t);
  return [
    ...wrm.map((r) => ({ item_type: 'work_request_manager', work_request_id: r.work_request_id, source_row_id: r.source_row_id })),
    ...tasks.map((r) => ({ item_type: 'task_responsibility', work_request_id: r.work_request_id, task_id: r.task_id })),
    ...crs.map((r) => ({ item_type: 'change_request', work_request_id: r.work_request_id, task_id: r.task_id, change_request_id: r.change_request_id })),
  ];
}
const keyOf = (i) => `${i.item_type}:${i.source_row_id || ''}:${i.task_id || ''}:${i.change_request_id || ''}`;

// does the successor hold a manager-type role (work_request.accept) covering the scope?
async function successorCovers(t, h) {
  const rows = await select(
    `SELECT DISTINCT g.scope_type, g.scope_id FROM user_role_scopes g
       JOIN role_permissions rp ON rp.role_id = g.role_id JOIN permissions p ON p.id = rp.permission_id AND p.code = 'work_request.accept'
      WHERE g.user_id = ? AND g.tenant_id = ? AND ${access.ACTIVE} AND g.valid_from <= UTC_TIMESTAMP(3)`, [h.to_user_id, h.tenant_id], t);
  if (rows.some((g) => g.scope_type === 'tenant' || g.scope_type === 'platform')) return true;
  if (rows.some((g) => g.scope_type === h.scope_type && Number(g.scope_id) === Number(h.scope_id))) return true;
  if (h.scope_type === 'division') {
    const d = await one('SELECT department_id FROM divisions WHERE id = ?', [h.scope_id], t);
    return Boolean(d && rows.some((g) => g.scope_type === 'department' && Number(g.scope_id) === Number(d.department_id)));
  }
  return false;
}

const actorFields = (g) => ({ roleCode: g.role_code, scopeType: g.scope_type, scopeId: g.scope_id });

async function draft(actor, b = {}) {
  const g = await rbac.requireTenantScope(actor, 'handover.manage', { resourceType: 'handover' });
  const scopeType = b.scopeType || 'division';
  const v = checker('handover');
  v.int(b.fromUserId, 'fromUserId', { required: true }).int(b.toUserId, 'toUserId', { required: true })
    .oneOf(scopeType, 'scopeType', SCOPES).str(b.reason, 'reason', { required: true, max: 500 });
  if (scopeType !== 'tenant') v.int(b.scopeId, 'scopeId', { required: true });
  if (b.fromUserId && Number(b.fromUserId) === Number(b.toUserId)) v.errors.push('fromUserId and toUserId must differ');
  if (b.revokeSourceAccess !== undefined) v.need(typeof b.revokeSourceAccess === 'boolean', 'revokeSourceAccess must be true or false');
  v.done();

  return tx(async (t) => {
    const h = {
      tenant_id: actor.tenantId, public_id: crypto.randomUUID(), from_user_id: Number(b.fromUserId), to_user_id: Number(b.toUserId),
      scope_type: scopeType, scope_id: scopeType === 'tenant' ? 0 : Number(b.scopeId), reason: String(b.reason).trim(),
      revoke_source_access: b.revokeSourceAccess === false ? 0 : 1, status: 'DRAFT', initiated_by: actor.id,
    };
    const users = await select('SELECT id, name, email, status, deleted_at FROM users WHERE tenant_id = ? AND id IN (?, ?)',
      [actor.tenantId, h.from_user_id, h.to_user_id], t);
    const from = users.find((u) => u.id === h.from_user_id); const to = users.find((u) => u.id === h.to_user_id);
    if (!from) throw E.badRequest('Invalid handover', ['fromUserId: unknown user']);
    if (!to || to.status !== 'active' || to.deleted_at) throw E.badRequest('Invalid handover', ['toUserId: unknown or inactive user']);
    if (scopeType !== 'tenant') {
      const table = { department: 'departments', division: 'divisions', project: 'projects' }[scopeType];
      if (!(await one(`SELECT id FROM ${table} WHERE id = ? AND tenant_id = ?`, [h.scope_id, actor.tenantId], t))) {
        throw E.badRequest('Invalid handover', [`scopeId: unknown ${scopeType}`]);
      }
    }
    if (!(await successorCovers(t, h))) {
      throw E.unprocessable(`${to.email} has no manager role on this ${scopeType}. Grant MANAGER (or similar) first.`, 'SUCCESSOR_NO_ACCESS');
    }
    const open = await one(`SELECT id FROM handovers WHERE tenant_id = ? AND from_user_id = ? AND scope_type = ? AND scope_id = ?
                              AND status = 'DRAFT'`, [actor.tenantId, h.from_user_id, h.scope_type, h.scope_id], t);
    if (open) throw E.conflict(`A draft handover (#${open.id}) already exists for this manager and scope`, 'DUPLICATE');

    const items = await collect(t, h);
    const id = await insert('handovers', { ...h, items_total: items.length }, t);
    for (const it of items) await insert('handover_items', { handover_id: id, ...it }, t);
    await audit.logEvent('ACCESS.HANDOVER_STARTED', { ...actorFields(g), entityType: 'handover', entityId: id, entityPublicId: h.public_id,
      entityLabel: `${from.email} -> ${to.email}`, reason: h.reason, divisionId: scopeType === 'division' ? h.scope_id : null,
      after: { from_user_id: h.from_user_id, to_user_id: h.to_user_id, scope_type: h.scope_type, scope_id: h.scope_id,
        revoke_source_access: Boolean(h.revoke_source_access), items: items.length } }, t);
    return { id, publicId: h.public_id, status: 'DRAFT', itemsTotal: items.length };
  });
}

async function lock(t, actor, id) {
  const h = await one('SELECT * FROM handovers WHERE id = ? AND tenant_id = ? FOR UPDATE', [id, actor.tenantId], t);
  if (!h) throw E.notFound('Handover');
  if (h.status !== 'DRAFT') throw E.unprocessable(`Handover is already ${h.status}`, 'INVALID_STATE');
  return h;
}

async function transferItem(t, actor, h, it, now) {
  let newRowId = null; let note = null;
  if (it.item_type === 'work_request_manager') {
    const src = await one('SELECT * FROM work_request_managers WHERE id = ? FOR UPDATE', [it.source_row_id], t);
    await exec(`UPDATE work_request_managers SET released_at = ?, released_by = ?, release_reason = ?, handover_id = ?
                 WHERE id = ? AND released_at IS NULL`, [now, actor.id, `handover #${h.id}`, h.id, it.source_row_id], t);
    const has = await one('SELECT id FROM work_request_managers WHERE work_request_id = ? AND manager_user_id = ? AND released_at IS NULL',
      [it.work_request_id, h.to_user_id], t);
    if (has) { newRowId = has.id; note = 'successor was already a manager of this request'; }
    else {
      newRowId = await insert('work_request_managers', { tenant_id: h.tenant_id, work_request_id: it.work_request_id,
        manager_user_id: h.to_user_id, division_id: src ? src.division_id : null, assigned_by: actor.id, handover_id: h.id }, t);
    }
  } else if (it.item_type === 'task_responsibility') {
    await exec('UPDATE tasks SET responsible_manager_id = ?, row_version = row_version + 1 WHERE id = ? AND responsible_manager_id = ?',
      [h.to_user_id, it.task_id, h.from_user_id], t);
  } else {
    note = 'follows the task responsibility';
  }
  await exec(`UPDATE handover_items SET status = 'TRANSFERRED', new_row_id = ?, note = ?, processed_at = ? WHERE id = ?`,
    [newRowId, note, now, it.id], t);
  await insert('status_history', {
    tenant_id: h.tenant_id, entity_type: 'handover', entity_id: h.id, work_request_id: it.work_request_id || null, task_id: it.task_id || null,
    division_id: h.scope_type === 'division' ? h.scope_id : null, from_status: 'PENDING', to_status: 'TRANSFERRED',
    transition_code: 'handover_transfer', actor_user_id: actor.id, actor_type: 'user', reason: h.reason,
    metadata: { item_type: it.item_type, from_user_id: h.from_user_id, to_user_id: h.to_user_id, change_request_id: it.change_request_id || null },
    correlation_id: ctx.get().correlationId || null,
  }, t);
  await audit.logEvent('ACCESS.HANDOVER_ITEM_TRANSFERRED', { entityType: 'handover', entityId: h.id, workRequestId: it.work_request_id,
    taskId: it.task_id, divisionId: h.scope_type === 'division' ? h.scope_id : null,
    metadata: { item_type: it.item_type, from_user_id: h.from_user_id, to_user_id: h.to_user_id, new_row_id: newRowId } }, t);
}

async function complete(actor, id) {
  const g = await rbac.requireTenantScope(actor, 'handover.manage', { resourceType: 'handover', resourceId: id });
  return tx(async (t) => {
    const h = await lock(t, actor, id);
    const to = await one("SELECT id, email, status, deleted_at FROM users WHERE id = ?", [h.to_user_id], t);
    if (!to || to.status !== 'active' || to.deleted_at) throw E.unprocessable('The successor is no longer active', 'SUCCESSOR_INACTIVE');
    if (!(await successorCovers(t, h))) throw E.unprocessable('The successor no longer has a manager role on this scope', 'SUCCESSOR_NO_ACCESS');
    const now = new Date();

    // refresh: work that finished since the draft is skipped, new work is added
    const fresh = await collect(t, h);
    const freshKeys = new Set(fresh.map(keyOf));
    const existing = await select("SELECT * FROM handover_items WHERE handover_id = ? AND status = 'PENDING'", [h.id], t);
    const existingKeys = new Set(existing.map(keyOf));
    let skipped = 0;
    for (const it of existing.filter((x) => !freshKeys.has(keyOf(x)))) {
      await exec(`UPDATE handover_items SET status = 'SKIPPED', note = 'no longer pending', processed_at = ? WHERE id = ?`, [now, it.id], t);
      skipped++;
    }
    for (const it of fresh.filter((x) => !existingKeys.has(keyOf(x)))) await insert('handover_items', { handover_id: h.id, ...it }, t);

    const pending = await select("SELECT * FROM handover_items WHERE handover_id = ? AND status = 'PENDING' ORDER BY id", [h.id], t);
    for (const it of pending) await transferItem(t, actor, h, it, now);

    let revoked = 0;
    if (h.revoke_source_access) {
      const old = await select(`SELECT g.id FROM user_role_scopes g WHERE g.user_id = ? AND g.tenant_id = ? AND g.scope_type = ?
                                  AND g.scope_id = ? AND g.revoked_at IS NULL`, [h.from_user_id, h.tenant_id, h.scope_type, h.scope_id], t);
      for (const x of old) {
        await access.revokeInTx(t, actor, g, x.id, `handover #${h.id}: ${h.reason}`.slice(0, 255), { handoverId: h.id });
        revoked++;
      }
    }
    const [{ total }] = await select('SELECT COUNT(*) AS total FROM handover_items WHERE handover_id = ?', [h.id], t);
    await exec(`UPDATE handovers SET status = 'COMPLETED', items_total = ?, items_transferred = ?, completed_by = ?, completed_at = ?
                 WHERE id = ?`, [total, pending.length, actor.id, now, h.id], t);
    await audit.logEvent('ACCESS.HANDOVER_COMPLETED', { ...actorFields(g), entityType: 'handover', entityId: h.id, entityPublicId: h.public_id,
      reason: h.reason, divisionId: h.scope_type === 'division' ? h.scope_id : null,
      after: { status: 'COMPLETED', items_transferred: pending.length, items_skipped: skipped, grants_revoked: revoked } }, t);
    await notify.toUsers(t, { tenantId: h.tenant_id, actorId: actor.id, userIds: [h.to_user_id, h.from_user_id],
      eventCode: 'ACCESS.HANDOVER_COMPLETED', entityType: 'handover', entityId: h.id, version: 1,
      title: `Handover completed: ${pending.length} item(s) moved to the new manager`, linkPath: '/work-requests?mine=true' });
    return { id: h.id, status: 'COMPLETED', itemsTransferred: pending.length, itemsSkipped: skipped, grantsRevoked: revoked };
  });
}

async function cancel(actor, id, b = {}) {
  const g = await rbac.requireTenantScope(actor, 'handover.manage', { resourceType: 'handover', resourceId: id });
  checker('request').str(b.reason, 'reason', { required: true, max: 255 }).done();
  return tx(async (t) => {
    const h = await lock(t, actor, id);
    await exec("UPDATE handovers SET status = 'CANCELLED', cancelled_at = UTC_TIMESTAMP(3) WHERE id = ?", [h.id], t);
    await audit.logEvent('ACCESS.HANDOVER_CANCELLED', { ...actorFields(g), entityType: 'handover', entityId: h.id,
      entityPublicId: h.public_id, reason: String(b.reason).trim(), before: { status: 'DRAFT' }, after: { status: 'CANCELLED' } }, t);
    return { id: h.id, status: 'CANCELLED' };
  });
}

async function list(actor, q = {}) {
  await rbac.requireTenantScope(actor, 'handover.manage');
  const { limit, offset } = paging(q);
  const where = ['h.tenant_id = ?']; const p = [actor.tenantId];
  if (q.status) { where.push('h.status = ?'); p.push(String(q.status).toUpperCase()); }
  if (q.userId) { where.push('(h.from_user_id = ? OR h.to_user_id = ?)'); p.push(Number(q.userId), Number(q.userId)); }
  return {
    items: await select(`SELECT h.id, h.public_id, h.status, h.scope_type, h.scope_id, h.reason, h.revoke_source_access,
                                h.items_total, h.items_transferred, h.from_user_id, fu.name AS from_name, fu.email AS from_email,
                                h.to_user_id, tu.name AS to_name, tu.email AS to_email, h.created_at, h.completed_at, h.cancelled_at
                           FROM handovers h JOIN users fu ON fu.id = h.from_user_id JOIN users tu ON tu.id = h.to_user_id
                          WHERE ${where.join(' AND ')} ORDER BY h.id DESC LIMIT ? OFFSET ?`, [...p, limit, offset]),
  };
}

async function get(actor, id) {
  await rbac.requireTenantScope(actor, 'handover.manage', { resourceType: 'handover', resourceId: id });
  const h = await one(`SELECT h.*, fu.email AS from_email, tu.email AS to_email FROM handovers h
                         JOIN users fu ON fu.id = h.from_user_id JOIN users tu ON tu.id = h.to_user_id
                        WHERE h.id = ? AND h.tenant_id = ?`, [id, actor.tenantId]);
  if (!h) throw E.notFound('Handover');
  const items = await select(`SELECT i.id, i.item_type, i.status, i.note, i.processed_at, i.work_request_id, wr.request_no, wr.title AS request_title,
                                     i.task_id, tk.task_no, tk.title AS task_title, i.change_request_id, cr.change_no
                                FROM handover_items i LEFT JOIN work_requests wr ON wr.id = i.work_request_id
                                LEFT JOIN tasks tk ON tk.id = i.task_id LEFT JOIN change_requests cr ON cr.id = i.change_request_id
                               WHERE i.handover_id = ? ORDER BY i.id`, [h.id]);
  return { ...h, items };
}

module.exports = { draft, complete, cancel, list, get, collect };
