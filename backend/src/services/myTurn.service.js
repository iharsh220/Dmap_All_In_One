'use strict';
/*
 * "Needs my action" (D-032): SQL expressions that are 1 when a work request /
 * task is waiting for the signed-in user, used to sort lists (pinned first,
 * then my turn, then open, then recent activity) and for the ?turn=mine filter.
 *
 * Whose turn it is follows workflow_states.waiting_on + the transition permission:
 *   work request  DRAFT / DEFERRED    -> the requester (PMT) who raised it
 *                 REQUESTED           -> managers with work_request.accept on its division
 *                 MANAGER_ACCEPTED    -> managers with task.create (make the tasks)
 *   task          ASSIGNED .. IN_PROGRESS, MANAGER_REWORK -> the assigned artist
 *                 UNASSIGNED / CHANGE_ACCEPTED -> task.assign
 *                 MANAGER_REVIEW      -> review.manager_decide
 *                 PMT_REVIEW          -> the requester of the project (or their leave backup): colleagues cannot act on it (item 145)
 *                 CHANGES_REQUESTED   -> change_request.accept
 * Admin grants (tenant-wide "all permissions") are ignored here, otherwise
 * everything would be "my turn" for an admin.
 */
const rbac = require('./rbac.service');

const ADMIN_ROLES = ['PLATFORM_ADMIN', 'TENANT_ADMIN'];
const scope = (user, perm, alias) => rbac.scopeFilter(user, perm, alias, { ignoreRoles: ADMIN_ROLES });

// alias = work_requests alias
async function workRequest(user, alias = 'wr') {
  const [accept, create, covered] = await Promise.all([scope(user, 'work_request.accept', alias), scope(user, 'task.create', alias),
    rbac.coveredRequesters(user)]);
  const mine = [user.id, ...covered]; // + the PMTs I am leave backup for (D-038)
  return {
    sql: `(CASE WHEN ${alias}.status = 'DRAFT' AND ${alias}.send_on IS NOT NULL THEN 0 -- item 144: it goes on its own
                WHEN ${alias}.status IN ('DRAFT','DEFERRED') THEN ${alias}.requester_user_id IN (${mine.map(() => '?').join(',')})
                WHEN ${alias}.status = 'REQUESTED' THEN ${accept.sql}
                WHEN ${alias}.status = 'MANAGER_ACCEPTED' THEN ${create.sql}
                ELSE 0 END)`,
    params: [...mine, ...accept.params, ...create.params],
  };
}

// t = tasks alias, w = its work_requests alias
async function task(user, t = 't', w = 'wr') {
  const [assign, mgr, pmt, change, covered] = await Promise.all([
    // item 26: assigning / accepting changes is the task manager's turn (task division only); review is either side's
    rbac.scopeFilter(user, 'task.assign', w, { ignoreRoles: ADMIN_ROLES, taskAlias: t, taskOnly: true }),
    rbac.scopeFilter(user, 'review.manager_decide', w, { ignoreRoles: ADMIN_ROLES, taskAlias: t }),
    scope(user, 'review.pmt_decide', w),
    rbac.scopeFilter(user, 'change_request.accept', w, { ignoreRoles: ADMIN_ROLES, taskAlias: t, taskOnly: true }), rbac.coveredRequesters(user)]);
  const mine = [user.id, ...covered];
  return {
    // item 218: a task of a cancelled / rejected project is nobody's turn (old data could leave one open)
    sql: `(CASE WHEN ${w}.status IN ('CANCELLED','REJECTED') THEN 0
                WHEN ${t}.status IN ('ASSIGNED','ARTIST_ACCEPTED','IN_PROGRESS','MANAGER_REWORK')
                  THEN EXISTS (SELECT 1 FROM task_assignments mx WHERE mx.task_id = ${t}.id AND mx.assignee_user_id = ? AND mx.status IN ('PENDING','ACCEPTED'))
                WHEN ${t}.status IN ('UNASSIGNED','CHANGE_ACCEPTED') THEN ${assign.sql}
                WHEN ${t}.status = 'MANAGER_REVIEW' THEN ${mgr.sql}
                WHEN ${t}.status = 'PMT_REVIEW' THEN (${pmt.sql} AND ${w}.requester_user_id IN (${mine.map(() => '?').join(',')}))
                WHEN ${t}.status = 'CHANGES_REQUESTED' THEN ${change.sql}
                ELSE 0 END)`,
    params: [user.id, ...assign.params, ...mgr.params, ...pmt.params, ...mine, ...change.params],
  };
}

module.exports = { workRequest, task };
