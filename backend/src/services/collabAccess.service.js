'use strict';
/*
 * Who may read / write comments and files of a work request or task.
 * Same rules as the records themselves (docs/RBAC.md):
 *   - the permission must cover the work request's scope;
 *   - an artist with a division grant only reaches tasks they are / were assigned to;
 *   - "creative side" = holds comment.view_internal on the record (manager, lead,
 *     artist, auditor). Only the creative side sees internal comments and files
 *     that were not shared with PMT. PMT sees its own uploads, briefs and shared files.
 */
const { one } = require('../utils/db');
const { E } = require('../utils/errors');
const rbac = require('./rbac.service');
const wrs = require('./workRequest.service');

const SIDE_BY_ROLE = { PMT: 'pmt', ARTIST: 'artist', MANAGER: 'manager', CREATIVE_LEAD: 'manager', CREATIVE_HEAD: 'manager',
  TENANT_ADMIN: 'admin', PLATFORM_ADMIN: 'admin' };

async function loadTarget(user, { workRequestId, taskId }, t) {
  let task = null;
  if (taskId) {
    task = await one(`SELECT * FROM tasks WHERE ${isNaN(taskId) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL`,
      [taskId, user.tenantId], t);
    if (!task) throw E.notFound('Task');
    if (workRequestId && Number(workRequestId) !== Number(task.work_request_id)) throw E.badRequest('taskId does not belong to this work request');
    workRequestId = task.work_request_id;
  }
  const wr = await one(`SELECT * FROM work_requests WHERE ${isNaN(workRequestId) ? 'public_id' : 'id'} = ? AND tenant_id = ? AND deleted_at IS NULL`,
    [workRequestId, user.tenantId], t);
  if (!wr) throw E.notFound('Work request');
  await wrs.draftGate(user, wr); // item 144
  return { wr, task };
}

async function isCreative(user, wr, t) {
  try { await rbac.authorize(user, 'comment.view_internal', await wrs.viewScope(wr, t), { t }); return true; } catch (_) { return false; }
}

// Checks `permission` on the target; returns { wr, task, grant, creative, side }.
// item 207: what an artist may do on a project of their team (from My Team): read only, project level only
const PEEK = new Set(['attachment.view', 'attachment.download', 'comment.view']);

async function resolve(user, permission, target, { t, resourceType } = {}) {
  const { wr, task } = await loadTarget(user, target, t);
  // item 26: a task given to another division: its task manager / artists of that division too
  const rec = task ? wrs.taskScope(wr, task) : await wrs.viewScope(wr, t);
  const peekOf = async () => (!task && PEEK.has(permission) ? wrs.peekGrant(user, wr, permission, t) : null);
  let grant; let peek = false;
  try {
    grant = await rbac.authorize(user, permission, rec, { resourceType: resourceType || (task ? 'task' : 'work_request'), resourceId: task ? task.id : wr.id, t });
  } catch (e) { grant = await peekOf(); if (!grant) throw e; peek = true; }
  if (!peek && grant.role_code === 'ARTIST' && !['tenant', 'platform'].includes(grant.scope_type)) {
    // artists: only tasks they are / were assigned to; on request level only if they have a task in it
    const mine = await one(`SELECT 1 AS ok FROM task_assignments ta JOIN tasks tk ON tk.id = ta.task_id
                             WHERE ta.assignee_user_id = ? AND ${task ? 'tk.id = ?' : 'tk.work_request_id = ?'} LIMIT 1`,
    [user.id, task ? task.id : wr.id], t);
    const pg = mine ? null : await peekOf();
    if (pg) peek = true;
    else if (!mine) throw E.forbidden('Not your task', { code: 'SECURITY.SCOPE_VIOLATION', permissionCode: permission,
      resourceType: task ? 'task' : 'work_request', resourceId: task ? task.id : wr.id });
  }
  const creative = await isCreative(user, wr, t);
  return { wr, task, grant, creative, peek, side: SIDE_BY_ROLE[grant.role_code] || (creative ? 'manager' : 'pmt') };
}

module.exports = { resolve, loadTarget, isCreative };
