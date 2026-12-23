'use strict';
/*
 * Generic state-machine engine driven by workflow_transitions (docs/WORKFLOW.md §5).
 * Called INSIDE a transaction by the entity services:
 *
 *   resolve()  -> transition row + permission/scope check + reason check
 *   update()   -> UPDATE status, row_version+1 WHERE row_version = expected
 *   record()   -> status_history + audit_logs + notifications/outbox
 *   apply()    -> all of the above for an existing, locked row
 *
 * Every refusal carries a SECURITY.* event that the error handler writes
 * after rollback.
 */
const { one, select, exec, insert } = require('../utils/db');
const { E } = require('../utils/errors');
const rbac = require('./rbac.service');
const audit = require('./audit.service');
const notify = require('./notify.service');

const TABLE = { work_request: 'work_requests', task: 'tasks', change_request: 'change_requests' };
const HAS_UPDATED_BY = { work_request: true, task: true, change_request: false };

async function resolve(t, { user, system = false, entityType, entityId, code, from, to, scopeRecord, reason }) {
  let rows = await select(
    `SELECT * FROM workflow_transitions WHERE entity_type = ? AND transition_code = ? AND from_state <=> ?`,
    [entityType, code, from === undefined ? null : from], t);
  if (to) rows = rows.filter((r) => r.to_state === to);
  if (rows.length !== 1) {
    throw E.unprocessable(`Action "${code}" is not allowed when ${entityType} is ${from || 'new'}`, 'INVALID_TRANSITION', {
      code: 'SECURITY.INVALID_TRANSITION', resourceType: entityType, resourceId: entityId,
      details: { transition: code, from: from || null, to: to || null },
    });
  }
  const tr = rows[0];
  let grant = null;
  if (tr.permission_code === null) {
    if (!system) {
      throw E.forbidden(`"${code}" is done by the system only`, {
        code: 'SECURITY.PERMISSION_DENIED', resourceType: entityType, resourceId: entityId, details: { transition: code } });
    }
  } else if (!system) {
    grant = await rbac.authorize(user, tr.permission_code, scopeRecord, { resourceType: entityType, resourceId: entityId, t });
    // item 146: a Creative Lead covering an away manager never rejects or cancels
    if (grant.cover === 'manager_leave' && ['reject', 'cancel'].includes(tr.transition_code)) {
      throw E.forbidden('A Creative Lead covering for the manager cannot reject or cancel', { code: 'SECURITY.PERMISSION_DENIED', permissionCode: tr.permission_code,
        resourceType: entityType, resourceId: entityId, details: { transition: code, cover: 'manager_leave' } });
    }
  }
  if (tr.requires_reason && !String(reason || '').trim()) throw E.badRequest(`A reason is required for "${code}"`);
  return { tr, grant };
}

function checkVersion(entityType, row, rowVersion) {
  if (rowVersion === undefined || rowVersion === null) throw E.badRequest('rowVersion is required');
  if (Number(rowVersion) !== Number(row.row_version)) {
    throw E.conflict('This record was changed by someone else. Reload and try again.', 'STALE_VERSION', {
      code: 'SECURITY.CONCURRENCY_CONFLICT', resourceType: entityType, resourceId: row.id,
      details: { sent: Number(rowVersion), current: Number(row.row_version) },
    });
  }
}

async function update(t, { entityType, row, to, patch = {}, actorId }) {
  const sets = ['status = ?', 'row_version = row_version + 1'];
  const params = [to];
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    sets.push(`${k} = ?`); params.push(v);
  }
  if (HAS_UPDATED_BY[entityType]) { sets.push('updated_by = ?'); params.push(actorId || null); }
  params.push(row.id, row.row_version);
  const res = await exec(`UPDATE ${TABLE[entityType]} SET ${sets.join(', ')} WHERE id = ? AND row_version = ?`, params, t);
  if (res.affectedRows !== 1) throw E.conflict('This record was changed by someone else. Reload and try again.', 'STALE_VERSION');
  return Number(row.row_version) + 1;
}

// Plain words for the bell, the side popup and the mail subject (D-035):
// "New task for you: TK-2026-000003 Banner resize". Unknown codes fall back to the catalog text.
const SAYS = {
  create: 'New request', save_draft: 'Request saved as draft', submit_draft: 'New request', accept: 'Request accepted',
  defer: 'Please add details', resubmit: 'Request sent again with details', reject: 'Request not accepted',
  start: 'Work started', complete: 'Project finished', reopen: 'Opened again', cancel: 'Cancelled',
  create_unassigned: 'New task created', create_assign: 'New task for you', assign: 'New task for you', reassign: 'This task is now yours',
  artist_accept: 'Artist accepted the task', artist_decline: 'Artist declined the task', auto_start: 'Task started',
  submit: 'Work is ready for you to check', manager_approve: 'Work is ready for you to check',
  manager_reject: 'Please fix this work', pmt_approve: 'Approved (final)', pmt_request_changes: 'Changes asked',
  post_completion_change: 'Change requested', accept_change: 'Change accepted', assign_change: 'Change assigned to you',
  hold: 'Put on hold', resume: 'Started again', pmt_hold: 'The requester put it on hold', pmt_resume: 'The requester wants to go on', withdraw_change: 'The change is cancelled',
  manager_raise_change: 'The manager asked for a change. Please confirm it is needed', stop_change: 'The change is stopped', // item 160
};
function notifyTitle(tr, entityLabel) {
  const say = SAYS[tr.transition_code] || tr.description || tr.transition_code.replace(/_/g, ' ');
  return `${say}: ${entityLabel}`;
}

async function onBehalf(t, user, grant, wr, divisionId) {
  if (!user || !grant) return null;
  const cover = require('./cover.service');
  const name = async (id) => ((await one('SELECT name FROM users WHERE id = ?', [id], t)) || {}).name || null;
  if (grant.cover === 'manager_leave') return rbac.onBehalfOf(grant); // item 146: names the away manager(s)
  const requester = wr && wr.requester_user_id ? Number(wr.requester_user_id) : null;
  let absent = grant.cover === 'pmt_backup' ? Number(grant.scope_id) : null;
  if (!absent && requester && requester !== Number(user.id) && grant.role_code === 'PMT'
    && (await cover.absentsCoveredBy(user.id, t)).includes(requester)) absent = requester;
  return absent ? { type: 'pmt_backup', user_id: absent, name: await name(absent) } : null;
}

async function record(t, { user, system = false, tr, grant, entityType, entityId, entityPublicId, entityLabel,
  from, version, reason, workRequest, task, changeRequestId, divisionId, before, after, metadata, title, body, alsoTell = [] }) {
  const actorId = user ? user.id : null;
  // leave cover (D-038): say for whom the person acted ("done by X on behalf of Y"), in history + audit + timeline
  const ob = await onBehalf(t, user, grant, workRequest || (task ? { requester_user_id: null } : null), divisionId);
  if (ob) metadata = { ...(metadata || {}), on_behalf_of: ob };
  await insert('status_history', {
    tenant_id: (workRequest || task).tenant_id, entity_type: entityType, entity_id: entityId,
    work_request_id: workRequest ? workRequest.id : null, task_id: task ? task.id : null, division_id: divisionId || null,
    from_status: from || null, to_status: tr.to_state, transition_code: tr.transition_code,
    actor_user_id: actorId, actor_type: system ? 'system' : 'user',
    actor_role_code: grant ? grant.role_code : null, actor_scope_type: grant ? grant.scope_type : null,
    actor_scope_id: grant ? grant.scope_id : null, reason: reason || null,
    metadata: metadata || null, correlation_id: require('../utils/context').get().correlationId || null,
  }, t);
  await audit.logEvent(tr.audit_event_code, {
    action: tr.transition_code.slice(0, 40), actorType: system ? 'system' : 'user',
    roleCode: grant && grant.role_code, scopeType: grant && grant.scope_type, scopeId: grant && grant.scope_id,
    entityType, entityId, entityPublicId, entityLabel, divisionId,
    workRequestId: workRequest ? workRequest.id : null, taskId: task ? task.id : null, reason,
    changedFields: ['status'], before: { status: from || null, ...(before || {}) }, after: { status: tr.to_state, ...(after || {}) },
    metadata: { transition: tr.transition_code, row_version: version, ...(metadata || {}) },
  }, t);
  const link = task ? `/tasks/${task.public_id}` : workRequest ? `/work-requests/${workRequest.public_id}` : null;
  await notify.forTransition(t, {
    tenantId: (workRequest || task).tenant_id, actorId, target: tr.notify_target, alsoTell, eventCode: tr.audit_event_code,
    entityType, entityId, version, workRequest, task, changeRequestId,
    title: title || notifyTitle(tr, entityLabel), body: body || null, linkPath: link,
  });
}

/*
 * User 2026-12-08: a PMT sees the projects of their team (same division) but may act on a project only when it is
 * theirs or handed over to them (leave backup, max 2 at a time). So a PMT-role step (cancel, resubmit, approve,
 * ask for changes, take back ...) needs: I raised it, or I am the active backup of the person who did.
 * Manager / admin grants are not touched.
 */
async function ownProjectOnly(user, system, grant, rec) {
  if (system || !user || !grant || grant.role_code !== 'PMT' || grant.cover === 'pmt_backup') return;
  const owner = rec && rec.requester_user_id ? Number(rec.requester_user_id) : null;
  if (!owner || owner === Number(user.id)) return;
  if ((await require('./rbac.service').coveredRequesters(user)).includes(owner)) return;
  throw E.forbidden('This project belongs to a colleague. You can view it; you can act on it only when they hand it over to you.', {
    code: 'SECURITY.SCOPE_VIOLATION', permissionCode: 'own_project', resourceType: 'work_request', resourceId: rec.id || null,
    details: { reason: 'not_own_project', owner_user_id: owner } });
}

/*
 * Full transition on a row the caller already locked (SELECT ... FOR UPDATE).
 * handler({tr, grant}) writes business rows and returns { patch, after, metadata, changeRequestId }.
 */
async function apply(t, opts) {
  const { user, system = false, entityType, row, code, rowVersion, reason, to, scopeRecord, handler,
    workRequest, task, entityLabel, divisionId } = opts;
  if (!system) checkVersion(entityType, row, rowVersion);
  const { tr, grant } = await resolve(t, { user, system, entityType, entityId: row.id, code, from: row.status,
    to: typeof to === 'function' ? to(row) : to, scopeRecord, reason });
  await ownProjectOnly(user, system, grant, scopeRecord || workRequest);
  // item 105 (T4): a cancel takes the artist off the task first; remember who had it, so that they are told too
  const had = entityType === 'task' && code === 'cancel' ? await notify.recipients('artist', { workRequest, task: task || row }, t) : [];
  const out = (handler && (await handler({ tr, grant }))) || {};
  const version = await update(t, { entityType, row, to: tr.to_state, patch: out.patch, actorId: user && user.id });
  await record(t, { user, system, tr, grant, entityType, entityId: row.id, entityPublicId: row.public_id,
    entityLabel, from: row.status, version, reason, workRequest, task: task || (entityType === 'task' ? row : null),
    changeRequestId: out.changeRequestId, divisionId, after: out.after, metadata: out.metadata, title: out.title, body: out.body, alsoTell: had });
  return { from: row.status, to: tr.to_state, transition: tr.transition_code, rowVersion: version, grant, ...out.result };
}

module.exports = { resolve, update, record, apply, checkVersion, ownProjectOnly, TABLE };
