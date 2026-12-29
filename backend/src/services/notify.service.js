'use strict';
/*
 * Resolves who must hear about a transition (workflow_transitions.notify_target)
 * and writes, in the SAME transaction:
 *   notifications (in_app row the bell reads)  +  outbox_jobs (for the mail worker)
 * Dedupe key = event + entity + id + new row_version + recipient, so a retry
 * never notifies twice but every new cycle (rework, R2 ...) does.
 */
const { select, insert, exec } = require('../utils/db');
const ctx = require('../utils/context');
const cover = require('./cover.service');

async function recipients(target, { workRequest, task }, t) {
  if (!target || target === 'none') return [];
  const ids = new Set();
  const want = (k) => target === k || target === 'all_parties';
  // item 154 (user 2026-12-22): the requester sees internal tasks too (no skip any more)
  if (want('pmt') && workRequest) {
    ids.add(workRequest.requester_user_id);
    (await cover.backupsOf(workRequest.requester_user_id, t)).forEach((u) => ids.add(u)); // leave backup (D-038)
  }
  if (want('manager')) {
    if (task && task.responsible_manager_id) ids.add(task.responsible_manager_id);
    if (workRequest) {
      const m = await select(`SELECT manager_user_id FROM work_request_managers
                               WHERE work_request_id = ? AND released_at IS NULL`, [workRequest.id], t);
      m.forEach((r) => ids.add(r.manager_user_id));
      if (!m.length && !(task && task.responsible_manager_id)) {
        // nobody accepted yet: every active MANAGER of the handling division
        const g = await select(`SELECT DISTINCT g.user_id FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
                                 WHERE r.code = 'MANAGER' AND g.scope_type = 'division' AND g.scope_id = ?
                                   AND g.tenant_id = ? AND g.revoked_at IS NULL
                                   AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))`,
        [workRequest.handling_division_id, workRequest.tenant_id], t);
        g.forEach((r) => ids.add(r.user_id));
      }
    }
  }
  if (want('manager')) {
    // every manager of the creative team on leave: the Creative Lead covers (D-038)
    const div = (workRequest && workRequest.handling_division_id) || (task && task.handling_division_id);
    if (div) (await cover.leadsCovering((workRequest || task).tenant_id, div, t)).forEach((u) => ids.add(u));
  }
  if (want('artist') && task) {
    const a = await select(`SELECT assignee_user_id FROM task_assignments
                             WHERE task_id = ? AND status IN ('PENDING','ACCEPTED')`, [task.id], t);
    a.forEach((r) => ids.add(r.assignee_user_id));
  }
  return [...ids].filter(Boolean).map(Number);
}

// item 105 (T2, C12): the Creative Heads. They are told only about late work, "no" answers and work given to them
async function heads(tenantId, t) {
  const rows = await select(`SELECT DISTINCT g.user_id FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code = 'CREATIVE_HEAD'
                              JOIN users u ON u.id = g.user_id AND u.status = 'active' AND u.deleted_at IS NULL
                             WHERE g.tenant_id = ? AND g.revoked_at IS NULL AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))`, [tenantId], t);
  return rows.map((r) => Number(r.user_id));
}

// item 105 (T4, C9): a small action that is not a step of the flow (a file, an edit, a rating ...) -> the bell of the people it concerns.
// to = any of 'pmt' | 'manager' | 'artist'; version = what makes it new (the same version never rings twice)
async function tell(t, { user, workRequest, task = null, to, eventCode, version, title, linkPath }) {
  const ids = new Set();
  for (const k of to) (await recipients(k, { workRequest, task }, t)).forEach((u) => ids.add(u));
  return toUsers(t, { tenantId: workRequest.tenant_id, actorId: user ? user.id : null, userIds: [...ids], eventCode, entityType: task ? 'task' : 'work_request',
    entityId: task ? task.id : workRequest.id, version, workRequest, task, title: String(title).slice(0, 255),
    linkPath: linkPath || (task ? `/tasks/${task.public_id}` : `/work-requests/${workRequest.public_id}`) });
}

async function forTransition(t, { tenantId, actorId, target, alsoTell = [], eventCode, entityType, entityId, version,
  workRequest, task, changeRequestId, title, body = null, linkPath }) {
  const users = [...new Set([...await recipients(target, { workRequest, task }, t), ...alsoTell])];
  return toUsers(t, { tenantId, actorId, userIds: users, eventCode, entityType, entityId, version, workRequest, task, changeRequestId, title, body, linkPath });
}

// Same as forTransition but for an explicit list of users (admin events such as a handover).
// includeActor: also notify the actor (a leave the employee records for themselves).
// templateCode / body / payload: optional (payload.cc = extra email addresses for the mail worker).
// item 91 (user 2026-12-11): work handed to a division -> ONE email: To = the person picked (main responsible),
// CC = every other active manager + Creative Lead of that division. Other managers who are recipients too still get
// the bell, but no second email (they are in the CC). The steps where work reaches a division:
const DIVISION_CC_EVENTS = new Set(['WORK_REQUEST.CREATED', 'WORK_REQUEST.SUBMITTED', 'WORK_REQUEST.RESUBMITTED', 'WORK_REQUEST.TRANSFERRED',
  'WORK_REQUEST.REOPENED', 'TASK.DELEGATED', 'REVIEW.PMT_CHANGES_REQUESTED', 'CHANGE_REQUEST.CREATED']);
async function divisionTeam(t, tenantId, divisionId) {
  if (!divisionId) return [];
  return select(`SELECT DISTINCT u.id, u.email FROM user_role_scopes g JOIN roles r ON r.id = g.role_id JOIN users u ON u.id = g.user_id
                  WHERE r.code IN ('MANAGER','CREATIVE_LEAD') AND g.scope_type = 'division' AND g.scope_id = ? AND g.tenant_id = ?
                    AND g.revoked_at IS NULL AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))
                    AND u.status = 'active' AND u.deleted_at IS NULL ORDER BY u.id`, [divisionId, tenantId], t);
}
async function ccPlan(t, { tenantId, actorId, eventCode, workRequest, task, users }) {
  if (!DIVISION_CC_EVENTS.has(eventCode)) return null;
  let div = task && task.handling_division_id;
  if (!div && workRequest) { const w = await select('SELECT handling_division_id FROM work_requests WHERE id = ?', [workRequest.id], t); div = w[0] && w[0].handling_division_id; }
  const team = await divisionTeam(t, tenantId, div);
  const teamIds = new Set(team.map((x) => Number(x.id)));
  const inTeam = users.filter((u) => teamIds.has(u));
  if (!inTeam.length) return null;
  const primary = inTeam[0]; // the picked person comes first (task manager / accepting manager / delegated manager)
  const cc = team.filter((x) => Number(x.id) !== primary && Number(x.id) !== Number(actorId) && x.email).map((x) => String(x.email).toLowerCase());
  return { primary, cc, quiet: new Set(inTeam.filter((u) => u !== primary)) };
}

// /tasks/12#qc -> /tasks/<uuid>#qc, /work-requests/7 -> /work-requests/<uuid> (other links unchanged)
async function publicLink(t, linkPath) {
  const path = String(linkPath || '');
  // item 96: a change -> /tasks/<task uuid>/v<round>/changes/<change uuid>
  const c = path.match(/^\/changes\/([0-9a-f-]{36}|\d+)(.*)$/i);
  if (c) {
    const row = await select(`SELECT c.public_id, t.public_id AS task_public_id, r.revision_no FROM change_requests c JOIN tasks t ON t.id = c.task_id
                                JOIN task_revisions r ON r.id = c.revision_id WHERE c.${/^\d+$/.test(c[1]) ? 'id' : 'public_id'} = ?`, [c[1]], t);
    return row[0] ? `/tasks/${row[0].task_public_id}/v${row[0].revision_no}/changes/${row[0].public_id}${c[2]}` : linkPath;
  }
  const m = path.match(/^\/(tasks|work-requests)\/([0-9a-f-]{36}|\d+)(.*)$/i);
  if (!m) return linkPath;
  const byNo = /^\d+$/.test(m[2]);
  if (m[1] === 'tasks') {
    // a task that is in a change round: its steps belong to that change, so the link opens the change page (item 96).
    // Links with a #part (a comment of the task thread, #qc ...) stay on the task page.
    const row = await select(`SELECT t.public_id, t.current_revision_no, c.public_id AS change_public_id FROM tasks t
                                LEFT JOIN change_requests c ON c.revision_id = t.current_revision_id AND c.deleted_at IS NULL
                               WHERE t.${byNo ? 'id' : 'public_id'} = ? LIMIT 1`, [m[2]], t);
    const r = row[0];
    if (!r || !r.public_id) return linkPath;
    if (!m[3] && r.change_public_id && Number(r.current_revision_no) > 1) return `/tasks/${r.public_id}/v${r.current_revision_no}/changes/${r.change_public_id}`;
    return `/tasks/${r.public_id}${m[3]}`;
  }
  if (!byNo) return linkPath;
  const row = await select('SELECT public_id FROM work_requests WHERE id = ?', [Number(m[2])], t);
  return row[0] && row[0].public_id ? `/${m[1]}/${row[0].public_id}${m[3]}` : linkPath;
}

// oneMail (item 213 change, user 2026-12-29 "individual mail ja raha ... manager To me, CC me baaki 2"): ONE email to a group:
// To = the first person of userIds (after the actor is left out; the caller puts the main person first), CC = the others;
// everybody still gets the bell. Same mechanism as item 91.
async function oneMailPlan(t, users) {
  if (users.length < 2) return null;
  const rows = await select(`SELECT id, email FROM users WHERE id IN (${users.map(() => '?').join(',')}) AND status = 'active' AND deleted_at IS NULL`, users, t);
  const mail = new Map(rows.filter((r) => r.email).map((r) => [Number(r.id), String(r.email).toLowerCase()]));
  const primary = users.find((u) => mail.has(u));
  if (!primary) return null;
  const others = users.filter((u) => u !== primary);
  return { primary, cc: [...new Set(others.filter((u) => mail.has(u)).map((u) => mail.get(u)))], quiet: new Set(others.filter((u) => mail.has(u))) };
}

async function toUsers(t, { tenantId, actorId, userIds, eventCode, entityType, entityId, version,
  workRequest, task, changeRequestId, title, linkPath, includeActor = false, templateCode = null, body = null, payload = null, oneMail = false }) {
  const users = [...new Set(userIds.map(Number))].filter((u) => u && (includeActor || u !== Number(actorId)));
  const c = ctx.get();
  const plan = oneMail ? await oneMailPlan(t, users) : await ccPlan(t, { tenantId, actorId, eventCode, workRequest, task, users });
  linkPath = await publicLink(t, linkPath); // user 2026-12-14: links in the bell + emails use the UUID, never the number
  const basePayload = payload;
  for (const uid of users) {
    // item 91: the primary gets the email with the division team in CC; the other team members get only the bell
    if (plan && uid === plan.primary && plan.cc.length) payload = { ...(basePayload || {}), cc: [...new Set([...((basePayload && basePayload.cc) || []), ...plan.cc])] };
    else if (plan && plan.quiet.has(uid)) payload = { ...(basePayload || {}), email: 'in_cc' };
    else payload = basePayload;
    const dedupe = `${eventCode}:${entityType}:${entityId}:v${version}:u${uid}`;
    const res = await exec(
      `INSERT IGNORE INTO notifications (tenant_id, recipient_user_id, event_code, channel, template_code, title, body, link_path,
              work_request_id, task_id, change_request_id, payload, dedupe_key, status, correlation_id)
       VALUES (?, ?, ?, 'in_app', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)`,
      [tenantId, uid, eventCode, templateCode, title.slice(0, 255), body, linkPath || null, workRequest ? workRequest.id : null,
        task ? task.id : null, changeRequestId || null, payload ? JSON.stringify(payload) : null, dedupe, c.correlationId || null], t);
    if (!res.affectedRows) continue; // already notified (retry)
    // item 163: the same bell row as a push alert on the person's phone / computer (own job; mail ON or OFF does not matter)
    if (await require('./push.service').wanted(t, tenantId, uid)) {
      await insert('outbox_jobs', { tenant_id: tenantId, job_type: 'push.deliver', aggregate_type: 'notification', aggregate_id: res.insertId,
        payload: { notification_id: res.insertId, event_code: eventCode, recipient_user_id: uid }, priority: 3, max_attempts: 3,
        dedupe_key: `push:${dedupe}`.slice(0, 190), correlation_id: c.correlationId || null, created_by: actorId || null }, t);
    }
    // item 133 (user 2026-12-21): MAIL_DELIVERY_ENABLED=false -> no email is ever queued. The bell row stays; the email part is
    // closed now as SKIPPED mail_disabled, so it can never be sent later (when the worker starts or mail is switched on).
    if (!require('../config/env').mail.enabled) {
      await exec("UPDATE notifications SET status = 'SKIPPED', skip_reason = 'mail_disabled' WHERE id = ?", [res.insertId], t);
      require('../utils/startupStatus').mailSkipped();
      require('./audit.service').logSafe('NOTIFICATION.SKIPPED', { tenantId, actorType: actorId ? 'user' : 'system', actorUserId: actorId || null,
        entityType: 'notification', entityId: res.insertId, workRequestId: workRequest ? workRequest.id : null, taskId: task ? task.id : null,
        metadata: { reason: 'mail_disabled', event_code: eventCode, at: 'queue' } });
      continue;
    }
    const jobId = await insert('outbox_jobs', {
      tenant_id: tenantId, job_type: 'notification.deliver', aggregate_type: 'notification', aggregate_id: res.insertId,
      payload: { notification_id: res.insertId, event_code: eventCode, recipient_user_id: uid },
      dedupe_key: `notify:${dedupe}`.slice(0, 190), correlation_id: c.correlationId || null, created_by: actorId || null,
    }, t);
    await exec('UPDATE notifications SET outbox_job_id = ? WHERE id = ?', [jobId, res.insertId], t);
  }
  return users;
}

module.exports = { tell, heads, forTransition, toUsers, recipients, DIVISION_CC_EVENTS };
