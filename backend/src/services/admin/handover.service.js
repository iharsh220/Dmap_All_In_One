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
// item 99: in a division scope, tasks and changes follow the TASK's team (a task given to another team = that team's work)
async function collect(t, h) {
  const s = scopeSql(h);
  const ts = h.scope_type === 'division' ? { sql: 'tk.handling_division_id = ?', p: [h.scope_id] } : s;
  const base = [h.from_user_id, h.tenant_id, ...s.p];
  const tbase = [h.from_user_id, h.tenant_id, ...ts.p];
  const wrm = await select(`SELECT m.id AS source_row_id, m.work_request_id FROM work_request_managers m
                              JOIN work_requests wr ON wr.id = m.work_request_id
                             WHERE m.manager_user_id = ? AND m.released_at IS NULL AND wr.tenant_id = ? AND ${s.sql} AND ${WR_OPEN}
                             ORDER BY m.id`, base, t);
  const tasks = await select(`SELECT tk.id AS task_id, tk.work_request_id FROM tasks tk JOIN work_requests wr ON wr.id = tk.work_request_id
                               WHERE tk.responsible_manager_id = ? AND tk.tenant_id = ? AND ${ts.sql} AND ${TASK_OPEN}
                               ORDER BY tk.id`, tbase, t);
  const crs = await select(`SELECT cr.id AS change_request_id, cr.task_id, cr.work_request_id FROM change_requests cr
                              JOIN tasks tk ON tk.id = cr.task_id JOIN work_requests wr ON wr.id = cr.work_request_id
                             WHERE tk.responsible_manager_id = ? AND cr.tenant_id = ? AND ${ts.sql}
                               AND cr.status IN ('OPEN','ACCEPTED','IN_PROGRESS') AND cr.deleted_at IS NULL ORDER BY cr.id`, tbase, t);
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
    const moved = await movedList(t, h.id);
    await notify.toUsers(t, { tenantId: h.tenant_id, actorId: actor.id, userIds: [h.to_user_id, h.from_user_id],
      eventCode: 'ACCESS.HANDOVER_COMPLETED', entityType: 'handover', entityId: h.id, version: 1,
      title: `Handover completed: ${pending.length} item(s) moved to the new manager`, linkPath: '/work-requests?mine=true',
      body: moved.text || null });
    await tellRequesters(t, actor, h, moved.projects);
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


/*
 * Item 99 (user 2026-12-14): "manager change hua, inactive kiya ... admin karega". The Dashboard > Setup > Handover page:
 *   overview -> who still holds open work (inactive people first), who can take it over, past handovers
 *   preview  -> the exact list that would move (nothing is written)
 *   run      -> optional role for the new person on that team, then draft + complete in one go (a failed complete cancels the draft)
 */
const MGR_ROLES = ['MANAGER', 'CREATIVE_LEAD'];

// the moved projects / tasks / changes as a short text for the mail (+ the projects for the PMT mails)
async function movedList(t, handoverId) {
  const rows = await select(`SELECT i.item_type, wr.id AS wr_id, wr.request_no, wr.title, wr.requester_user_id, tk.task_no, tk.title AS task_title, cr.change_no
                               FROM handover_items i LEFT JOIN work_requests wr ON wr.id = i.work_request_id
                               LEFT JOIN tasks tk ON tk.id = i.task_id LEFT JOIN change_requests cr ON cr.id = i.change_request_id
                              WHERE i.handover_id = ? AND i.status = 'TRANSFERRED' ORDER BY i.id`, [handoverId], t);
  const projects = new Map();
  for (const r of rows) if (r.wr_id && !projects.has(r.wr_id)) projects.set(r.wr_id, { id: r.wr_id, request_no: r.request_no, title: r.title, requester_user_id: r.requester_user_id });
  const line = (r) => (r.item_type === 'work_request_manager' ? `Project ${r.request_no} ${r.title}`
    : r.item_type === 'task_responsibility' ? `Task ${r.task_no} ${r.task_title} (${r.request_no})` : `Change ${r.change_no || ''} on ${r.task_no} (${r.request_no})`);
  const lines = rows.slice(0, 40).map((r) => `- ${line(r)}`);
  if (rows.length > 40) lines.push(`- ... and ${rows.length - 40} more`);
  return { text: lines.join('\n'), projects: [...projects.values()] };
}

// the PMT of each moved project: "your project now has a new manager" (one per project)
async function tellRequesters(t, actor, h, projects) {
  if (!projects.length) return;
  const to = await one('SELECT name FROM users WHERE id = ?', [h.to_user_id], t);
  for (const p of projects) {
    if (!p.requester_user_id || Number(p.requester_user_id) === Number(h.to_user_id)) continue;
    await notify.toUsers(t, { tenantId: h.tenant_id, actorId: actor.id, userIds: [p.requester_user_id], eventCode: 'WORK_REQUEST.MANAGER_CHANGED',
      entityType: 'work_request', entityId: p.id, version: h.id, workRequest: { id: p.id },
      title: `${p.request_no}: your project's manager is now ${to ? to.name : 'a new manager'}`.slice(0, 250), linkPath: `/work-requests/${p.id}` });
  }
}

// GET /admin/handovers/overview
async function overview(actor) {
  await rbac.requireTenantScope(actor, 'handover.manage');
  const tid = actor.tenantId;
  const [projects, tasks, changes] = await Promise.all([
    select(`SELECT m.manager_user_id AS uid, wr.handling_division_id AS div_id, COUNT(DISTINCT m.work_request_id) AS n
              FROM work_request_managers m JOIN work_requests wr ON wr.id = m.work_request_id
             WHERE m.released_at IS NULL AND wr.tenant_id = ? AND ${WR_OPEN} GROUP BY m.manager_user_id, wr.handling_division_id`, [tid]),
    select(`SELECT tk.responsible_manager_id AS uid, tk.handling_division_id AS div_id, COUNT(*) AS n
              FROM tasks tk WHERE tk.tenant_id = ? AND tk.responsible_manager_id IS NOT NULL AND ${TASK_OPEN}
             GROUP BY tk.responsible_manager_id, tk.handling_division_id`, [tid]),
    select(`SELECT tk.responsible_manager_id AS uid, tk.handling_division_id AS div_id, COUNT(*) AS n
              FROM change_requests cr JOIN tasks tk ON tk.id = cr.task_id
             WHERE cr.tenant_id = ? AND tk.responsible_manager_id IS NOT NULL AND cr.status IN ('OPEN','ACCEPTED','IN_PROGRESS') AND cr.deleted_at IS NULL
             GROUP BY tk.responsible_manager_id, tk.handling_division_id`, [tid]),
  ]);
  const key = (r) => `${r.uid}:${r.div_id}`;
  const map = new Map();
  const add = (rows, f) => rows.forEach((r) => {
    if (!r.div_id) return;
    const k = key(r);
    if (!map.has(k)) map.set(k, { user_id: Number(r.uid), division_id: Number(r.div_id), projects: 0, tasks: 0, changes: 0 });
    map.get(k)[f] += Number(r.n);
  });
  add(projects, 'projects'); add(tasks, 'tasks'); add(changes, 'changes');
  const holders = [...map.values()];
  const uids = [...new Set(holders.map((x) => x.user_id))];
  const users = uids.length ? await select(`SELECT id, name, email, status, deleted_at FROM users WHERE tenant_id = ? AND id IN (${uids.map(() => '?').join(',')})`, [tid, ...uids]) : [];
  const divisions = await select("SELECT id, name, department_id, status FROM divisions WHERE tenant_id = ? ORDER BY name", [tid]);
  const dname = new Map(divisions.map((d) => [Number(d.id), d.name]));
  // the grants that make someone a manager of a team (+ every active grant per team: possible successors who need the role first)
  const grants = await select(`SELECT g.user_id, r.code AS role_code, g.scope_type, g.scope_id, u.name, u.email
                                 FROM user_role_scopes g JOIN roles r ON r.id = g.role_id JOIN users u ON u.id = g.user_id
                                WHERE g.tenant_id = ? AND ${access.ACTIVE} AND u.status = 'active' AND u.deleted_at IS NULL
                                  AND g.scope_type IN ('division','department','tenant') ORDER BY u.name`, [tid]);
  const grantsOf = (uid) => grants.filter((g) => Number(g.user_id) === Number(uid) && MGR_ROLES.includes(g.role_code));
  const items = holders.map((x) => {
    const u = users.find((y) => Number(y.id) === x.user_id) || {};
    const active = u.status === 'active' && !u.deleted_at;
    const stillManager = grantsOf(x.user_id).some((g) => g.scope_type === 'tenant' || (g.scope_type === 'division' && Number(g.scope_id) === x.division_id));
    return { ...x, name: u.name || `User #${x.user_id}`, email: u.email || null, active, still_manager: stillManager,
      division_name: dname.get(x.division_id) || `Team #${x.division_id}`, needs_handover: !active || !stillManager };
  }).sort((a, b) => Number(b.needs_handover) - Number(a.needs_handover) || a.name.localeCompare(b.name) || a.division_name.localeCompare(b.division_name));
  // per team: who can take over now (manager / lead of that team, or wider), and others of the team (get the role first)
  const teams = divisions.filter((d) => d.status === 'active').map((d) => {
    const covers = (g) => g.scope_type === 'tenant' || (g.scope_type === 'division' && Number(g.scope_id) === Number(d.id))
      || (g.scope_type === 'department' && Number(g.scope_id) === Number(d.department_id));
    const managers = new Map(); const others = new Map();
    for (const g of grants) {
      if (MGR_ROLES.includes(g.role_code) && covers(g)) managers.set(Number(g.user_id), { id: Number(g.user_id), name: g.name, email: g.email, role: g.role_code });
    }
    for (const g of grants) {
      if (g.scope_type === 'division' && Number(g.scope_id) === Number(d.id) && !managers.has(Number(g.user_id))) {
        others.set(Number(g.user_id), { id: Number(g.user_id), name: g.name, email: g.email, role: g.role_code });
      }
    }
    return { id: Number(d.id), name: d.name, managers: [...managers.values()], others: [...others.values()].filter((o) => !['PMT', 'VIEWER'].includes(o.role)) };
  });
  const history = (await list(actor, { limit: 50 })).items;
  return { items, teams, history };
}

// GET /admin/handovers/preview?fromUserId=&divisionId= : what would move (nothing is written)
async function preview(actor, q = {}) {
  await rbac.requireTenantScope(actor, 'handover.manage');
  const v = checker('handover');
  v.int(q.fromUserId, 'fromUserId', { required: true }).int(q.divisionId, 'divisionId', { required: true }).done();
  const h = { tenant_id: actor.tenantId, from_user_id: Number(q.fromUserId), scope_type: 'division', scope_id: Number(q.divisionId) };
  const items = await collect(undefined, h);
  const wrIds = [...new Set(items.map((i) => i.work_request_id).filter(Boolean))];
  const tIds = [...new Set(items.map((i) => i.task_id).filter(Boolean))];
  const cIds = [...new Set(items.map((i) => i.change_request_id).filter(Boolean))];
  const inList = (a) => a.map(() => '?').join(',');
  const wrs = wrIds.length ? await select(`SELECT id, public_id, request_no, title, status FROM work_requests WHERE id IN (${inList(wrIds)})`, wrIds) : [];
  const tks = tIds.length ? await select(`SELECT id, public_id, task_no, title, status FROM tasks WHERE id IN (${inList(tIds)})`, tIds) : [];
  const crs = cIds.length ? await select(`SELECT id, change_no, status FROM change_requests WHERE id IN (${inList(cIds)})`, cIds) : [];
  const by = (rows) => new Map(rows.map((r) => [Number(r.id), r]));
  const W = by(wrs); const T = by(tks); const C = by(crs);
  return {
    items: items.map((i) => {
      const w = W.get(Number(i.work_request_id)) || {}; const tk = T.get(Number(i.task_id)) || {}; const c = C.get(Number(i.change_request_id)) || {};
      return { item_type: i.item_type, request_no: w.request_no, request_title: w.title, request_status: w.status, request_public_id: w.public_id,
        task_no: tk.task_no || null, task_title: tk.title || null, task_status: tk.status || null, change_no: c.change_no || null, change_status: c.status || null };
    }),
    counts: { projects: items.filter((i) => i.item_type === 'work_request_manager').length, tasks: items.filter((i) => i.item_type === 'task_responsibility').length,
      changes: items.filter((i) => i.item_type === 'change_request').length },
  };
}

// POST /admin/handovers/run { fromUserId, toUserId, divisionId, reason, revokeSourceAccess?, grantRole? }
async function run(actor, b = {}) {
  await rbac.requireTenantScope(actor, 'handover.manage', { resourceType: 'handover' });
  const v = checker('handover');
  v.int(b.fromUserId, 'fromUserId', { required: true }).int(b.toUserId, 'toUserId', { required: true })
    .int(b.divisionId, 'divisionId', { required: true }).str(b.reason, 'reason', { required: true, max: 500 });
  if (b.grantRole) v.oneOf(String(b.grantRole).toUpperCase(), 'grantRole', MGR_ROLES);
  v.done();
  let granted = null;
  if (b.grantRole) {
    const h = { tenant_id: actor.tenantId, to_user_id: Number(b.toUserId), scope_type: 'division', scope_id: Number(b.divisionId) };
    const covered = await tx((t) => successorCovers(t, h));
    if (!covered) {
      const g = await rbac.requireTenantScope(actor, 'access.grant', { resourceType: 'user', resourceId: Number(b.toUserId) });
      granted = await tx((t) => access.grantInTx(t, actor, g, Number(b.toUserId), { role: String(b.grantRole).toUpperCase(), scopeType: 'division',
        scopeId: Number(b.divisionId), reason: `Handover: ${String(b.reason).trim()}`.slice(0, 255) }));
    }
  }
  const d = await draft(actor, { fromUserId: Number(b.fromUserId), toUserId: Number(b.toUserId), scopeType: 'division', scopeId: Number(b.divisionId),
    reason: b.reason, revokeSourceAccess: b.revokeSourceAccess !== false });
  try {
    const r = await complete(actor, d.id);
    return { ...r, publicId: d.publicId, roleGranted: Boolean(granted) };
  } catch (e) {
    await cancel(actor, d.id, { reason: `Not completed: ${String(e.message || 'error').slice(0, 200)}` }).catch(() => {});
    throw e;
  }
}

module.exports = { draft, complete, cancel, list, get, collect, overview, preview, run };
