'use strict';
/*
 * Item 119 (A8, user 2026-12-17): "Data check" for the Super Admin. Rows (mostly from the old D-Map migration) that do not fit
 * the new statuses or miss something the flow needs. Each check lists the rows with a link to the page where the admin fixes
 * them (the admin may do every step there). "Project status does not match its tasks" also has a one-click fix (the same
 * system step the app runs after every task change, so it is logged as a system step).
 * Read only, except fix(). Nothing here deletes data.
 */
const { select, tx } = require('../../utils/db');
const { E } = require('../../utils/errors');
const rbac = require('../rbac.service');
const audit = require('../audit.service');
const PH = require('../../utils/phase');

const LIMIT = 200;
const OPEN_T = "t.deleted_at IS NULL AND t.status NOT IN ('COMPLETED','CANCELLED')";
const ARTIST_STEPS = "('ASSIGNED','ARTIST_ACCEPTED','IN_PROGRESS','MANAGER_REWORK')";
const ROUND_DL = `(CASE WHEN t.current_revision_no > 1 THEN (SELECT r.deadline FROM task_revisions r WHERE r.id = t.current_revision_id) ELSE t.deadline END)`;
const TASK_COLS = `t.id, t.public_id, t.task_no AS no, t.title, t.status, wr.request_no, wr.title AS project, t.work_request_id`;

const CHECKS = [
  { code: 'task_no_person', entity: 'task', title: 'Open task with nobody working on it',
    help: 'The task is at an artist step, but no person has it. Open it and choose a person (Reassign).',
    sql: `SELECT ${TASK_COLS} FROM tasks t JOIN work_requests wr ON wr.id = t.work_request_id
           WHERE t.tenant_id = ? AND ${OPEN_T} AND t.status IN ${ARTIST_STEPS}
             AND NOT EXISTS (SELECT 1 FROM task_assignments a WHERE a.task_id = t.id AND a.status IN ('PENDING','ACCEPTED'))` },
  { code: 'task_inactive_person', entity: 'task', title: 'Open task with a person who left',
    help: 'The person who has it is not active any more. Open it and give it to someone else.',
    sql: `SELECT ${TASK_COLS}, u.name AS detail FROM tasks t JOIN work_requests wr ON wr.id = t.work_request_id
            JOIN task_assignments a ON a.task_id = t.id AND a.status IN ('PENDING','ACCEPTED') JOIN users u ON u.id = a.assignee_user_id
           WHERE t.tenant_id = ? AND ${OPEN_T} AND (u.status <> 'active' OR u.deleted_at IS NOT NULL)` },
  { code: 'task_no_deadline', entity: 'task', title: 'Open task without a deadline',
    help: 'Someone works on it, but there is no deadline (and it does not wait for linked work). Open it and set the deadline.',
    sql: `SELECT ${TASK_COLS} FROM tasks t JOIN work_requests wr ON wr.id = t.work_request_id
           WHERE t.tenant_id = ? AND ${OPEN_T} AND t.status IN ${ARTIST_STEPS} AND ${ROUND_DL} IS NULL
             AND NOT EXISTS (SELECT 1 FROM task_revisions r WHERE r.id = t.current_revision_id AND r.tat_days IS NOT NULL)` },
  { code: 'task_no_type', entity: 'task', title: 'Open task without a task type',
    help: 'The Dashboard and the rate card need the task type. Open the task and choose it (Edit).',
    sql: `SELECT ${TASK_COLS} FROM tasks t JOIN work_requests wr ON wr.id = t.work_request_id
           WHERE t.tenant_id = ? AND ${OPEN_T} AND t.status <> 'UNASSIGNED' AND t.task_type_id IS NULL` },
  { code: 'task_done_no_dates', entity: 'task', title: 'Completed task without start or end date',
    help: 'Month, financial year and TAT come from these dates. Open the task and use "Correct data" to set them.',
    sql: `SELECT ${TASK_COLS}, CONCAT('Start ', COALESCE(DATE_FORMAT(r1.start_date, '%Y-%m-%d'), '—'), ' · End ', COALESCE(DATE_FORMAT(r1.end_date, '%Y-%m-%d'), '—')) AS detail
            FROM tasks t JOIN work_requests wr ON wr.id = t.work_request_id JOIN task_revisions r1 ON r1.task_id = t.id AND r1.revision_no = 1
           WHERE t.tenant_id = ? AND t.deleted_at IS NULL AND t.status = 'COMPLETED' AND t.current_revision_no = 1
             AND (r1.start_date IS NULL OR r1.end_date IS NULL)` },
  // item 123: also fixable directly with "Correct data" on the task / change page (Super Admin)
  { code: 'task_no_pages', entity: 'task', title: 'Submitted or completed work with 0 work pages',
    help: 'Reports and cost need the number of work pages. Open it and use "Correct data" (task) or open the change and correct it there.',
    sql: `SELECT ${TASK_COLS}, CONCAT('V', r.revision_no, COALESCE(CONCAT(' ', c.change_no), ''), ' · work pages 0') AS detail
            FROM task_revisions r JOIN tasks t ON t.id = r.task_id JOIN work_requests wr ON wr.id = t.work_request_id
            LEFT JOIN change_requests c ON c.revision_id = r.id AND c.deleted_at IS NULL
           WHERE t.tenant_id = ? AND t.deleted_at IS NULL AND wr.deleted_at IS NULL AND r.status <> 'cancelled' AND t.status <> 'CANCELLED'
             AND (r.status = 'completed' OR (r.id = t.current_revision_id AND t.status IN ('MANAGER_REVIEW','PMT_REVIEW','COMPLETED')))
             AND COALESCE(IF(r.revision_no = 1, t.quantity, c.quantity), 0) = 0` },
  { code: 'start_after_end', entity: 'task', title: 'Start date after the end date',
    help: 'A round cannot end before it starts. Open it and use "Correct data".',
    sql: `SELECT ${TASK_COLS}, CONCAT('V', r.revision_no, ' · start ', DATE_FORMAT(r.start_date, '%Y-%m-%d'), ' · end ', DATE_FORMAT(r.end_date, '%Y-%m-%d')) AS detail
            FROM task_revisions r JOIN tasks t ON t.id = r.task_id JOIN work_requests wr ON wr.id = t.work_request_id
           WHERE t.tenant_id = ? AND t.deleted_at IS NULL AND wr.deleted_at IS NULL AND r.start_date > r.end_date` },
  { code: 'project_no_manager', entity: 'work_request', title: 'Accepted project without a project manager',
    help: 'Nobody is the manager of this project. Use Handover, or open the project and transfer it.',
    sql: `SELECT wr.id, wr.public_id, wr.request_no AS no, wr.title, wr.status, NULL AS request_no, NULL AS project
            FROM work_requests wr WHERE wr.tenant_id = ? AND wr.deleted_at IS NULL AND wr.status IN ('MANAGER_ACCEPTED','IN_PROGRESS','ON_HOLD')
             AND NOT EXISTS (SELECT 1 FROM work_request_managers m WHERE m.work_request_id = wr.id AND m.released_at IS NULL)` },
  { code: 'project_no_type', entity: 'work_request', title: 'Accepted project without type of work or project type',
    help: 'The Dashboard groups by these. Open the project and choose them (Edit).',
    sql: `SELECT wr.id, wr.public_id, wr.request_no AS no, wr.title, wr.status, NULL AS request_no, NULL AS project
            FROM work_requests wr WHERE wr.tenant_id = ? AND wr.deleted_at IS NULL AND wr.status IN ('MANAGER_ACCEPTED','IN_PROGRESS','ON_HOLD','COMPLETED')
             AND (wr.request_type_id IS NULL OR wr.project_type_id IS NULL)` },
  { code: 'project_status', entity: 'work_request', fix: true, title: 'Project status does not match its tasks',
    help: 'Every task is done but the project is still open, a completed project has open tasks, or an accepted project has tasks but did not start. "Fix" runs the same system step the app runs after a task changes.',
    sql: `SELECT x.* FROM (SELECT wr.id, wr.public_id, wr.request_no AS no, wr.title, wr.status, NULL AS request_no, NULL AS project,
                 (SELECT COUNT(*) FROM tasks t WHERE t.work_request_id = wr.id AND t.deleted_at IS NULL AND t.status NOT IN ('COMPLETED','CANCELLED')) AS open_n,
                 (SELECT COUNT(*) FROM tasks t WHERE t.work_request_id = wr.id AND t.deleted_at IS NULL AND t.status = 'COMPLETED') AS done_n,
                 (SELECT COUNT(*) FROM tasks t WHERE t.work_request_id = wr.id AND t.deleted_at IS NULL) AS all_n
            FROM work_requests wr WHERE wr.tenant_id = ? AND wr.deleted_at IS NULL AND wr.status IN ('MANAGER_ACCEPTED','IN_PROGRESS','COMPLETED')) x
           WHERE (x.status = 'IN_PROGRESS' AND x.open_n = 0 AND x.done_n > 0) OR (x.status = 'COMPLETED' AND x.open_n > 0) OR (x.status = 'MANAGER_ACCEPTED' AND x.all_n > 0)` },
  { code: 'user_no_role', entity: 'user', title: 'Active person without a role',
    help: 'They can sign in but see nothing. Open Users and roles and give a role (or make them inactive).',
    sql: `SELECT u.id, NULL AS public_id, u.email AS no, u.name AS title, u.status, NULL AS request_no, NULL AS project
            FROM users u WHERE u.tenant_id = ? AND u.status = 'active' AND u.deleted_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM user_role_scopes s WHERE s.user_id = u.id AND s.revoked_at IS NULL AND (s.valid_to IS NULL OR s.valid_to > UTC_TIMESTAMP()))` },
];

async function list(actor) {
  await rbac.requireTenantScope(actor, 'user.manage');
  const out = [];
  for (const c of CHECKS) {
    const rows = await select(`${c.sql} ORDER BY 1 DESC LIMIT ${LIMIT + 1}`, [actor.tenantId]);
    out.push({ code: c.code, entity: c.entity, title: c.title, help: c.help, can_fix: Boolean(c.fix), more: rows.length > LIMIT,
      count: rows.length > LIMIT ? `${LIMIT}+` : rows.length,
      items: rows.slice(0, LIMIT).map((r) => ({ id: r.id, public_id: r.public_id, no: r.no, title: r.title, status: r.status,
        status_label: c.entity === 'task' ? PH.LABEL[PH.TASK[r.status]] || null : c.entity === 'work_request' ? PH.LABEL[PH.WR[r.status]] || null : r.status === 'active' ? 'Active' : null,
        project: r.request_no ? `${r.request_no} ${r.project || ''}`.trim() : null,
        data_source: c.entity === 'user' ? null : /-LEG-/.test(String(r.no || '')) ? 'Old D-Map' : 'New D-Map', // item 122
        detail: r.detail || (r.open_n !== undefined ? `${r.open_n} open · ${r.done_n} done` : null) })) });
  }
  await audit.logSafe('DATA.REPORT_VIEWED', { entityType: 'report', entityLabel: 'Data check', details: { checks: out.map((x) => `${x.code}:${x.count}`) } });
  return { checks: out, total: out.reduce((s, x) => s + (typeof x.count === 'number' ? x.count : LIMIT), 0) };
}

// one-click fix: "project status does not match its tasks" (body: { code, id })
async function fix(actor, body = {}) {
  await rbac.requireTenantScope(actor, 'user.manage');
  if (body.code !== 'project_status') throw E.badRequest('This check has no one-click fix: open the row and fix it there');
  const id = Number(body.id);
  if (!id) throw E.badRequest('id is required');
  return tx(async (t) => {
    const [mine] = await select('SELECT id FROM work_requests WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL', [id, actor.tenantId], t);
    if (!mine) throw E.notFound('Project');
    const wrs = require('../workRequest.service');
    const out = await wrs.systemSync(t, actor, id);
    if (!out) throw E.conflict('Nothing to fix: the project already matches its tasks', 'NO_CHANGE');
    return { fixed: true, to: out.to || null };
  });
}

module.exports = { list, fix, CHECKS };
