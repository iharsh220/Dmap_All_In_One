-- =====================================================================
-- 012_views.sql
-- Read helpers. Views do not apply permissions: the API must still
-- filter by the caller's active scopes (see docs/RBAC.md).
-- =====================================================================

SET NAMES utf8mb4;

-- Grants that are active right now
CREATE OR REPLACE VIEW v_active_role_grants AS
SELECT urs.id            AS grant_id,
       urs.tenant_id,
       urs.user_id,
       u.name            AS user_name,
       u.status          AS user_status,
       r.id              AS role_id,
       r.code            AS role_code,
       urs.scope_type,
       urs.scope_id,
       urs.valid_from,
       urs.valid_to,
       urs.granted_by
  FROM user_role_scopes urs
  JOIN roles r ON r.id = urs.role_id AND r.status = 'active'
  JOIN users u ON u.id = urs.user_id AND u.deleted_at IS NULL
 WHERE urs.revoked_at IS NULL
   AND urs.valid_from <= UTC_TIMESTAMP(3)
   AND (urs.valid_to IS NULL OR urs.valid_to > UTC_TIMESTAMP(3));

-- Effective permissions per user and scope (expand roles)
CREATE OR REPLACE VIEW v_effective_permissions AS
SELECT g.tenant_id, g.user_id, g.role_code, g.scope_type, g.scope_id, p.code AS permission_code
  FROM v_active_role_grants g
  JOIN role_permissions rp ON rp.role_id = g.role_id
  JOIN permissions p ON p.id = rp.permission_id;

-- Task board: one row per live task with its current state and owners
CREATE OR REPLACE VIEW v_task_board AS
SELECT t.id                    AS task_id,
       t.tenant_id,
       t.public_id,
       t.task_no,
       t.title,
       t.status,
       ws.waiting_on,
       t.current_revision_no,
       t.deadline,
       t.start_date,
       t.end_date,
       t.handling_division_id,
       d.name                  AS handling_division,
       wr.id                   AS work_request_id,
       wr.request_no,
       wr.title                AS work_request_title,
       wr.requester_user_id,
       wr.requester_division_id,
       wr.priority,
       t.responsible_manager_id,
       mgr.name                AS responsible_manager,
       tt.name                 AS task_type,
       (SELECT GROUP_CONCAT(u.name ORDER BY u.name SEPARATOR ', ')
          FROM task_assignments ta JOIN users u ON u.id = ta.assignee_user_id
         WHERE ta.revision_id = t.current_revision_id AND ta.status IN ('PENDING','ACCEPTED')) AS current_assignees,
       s.submitted_at          AS last_submitted_at,
       s.version_label         AS last_version,
       t.updated_at
  FROM tasks t
  JOIN work_requests wr ON wr.id = t.work_request_id
  LEFT JOIN workflow_states ws ON ws.entity_type = 'task' AND ws.code = t.status
  LEFT JOIN divisions d   ON d.id = t.handling_division_id
  LEFT JOIN users mgr     ON mgr.id = t.responsible_manager_id
  LEFT JOIN task_types tt ON tt.id = t.task_type_id
  LEFT JOIN submissions s ON s.id = t.current_submission_id
 WHERE t.deleted_at IS NULL AND wr.deleted_at IS NULL;

-- Revision timeline of a task: every submission with its decisions
CREATE OR REPLACE VIEW v_task_revision_timeline AS
SELECT s.task_id,
       tr.revision_no,
       tr.origin,
       cr.change_no,
       cr.reason               AS change_reason,
       s.id                    AS submission_id,
       s.submission_no,
       s.version_label,
       s.submitted_by,
       s.submitted_at,
       mrd.decision            AS manager_decision,
       mrd.reason              AS manager_reason,
       mrd.reviewer_user_id    AS manager_reviewer_id,
       mrd.decided_at          AS manager_decided_at,
       prd.decision            AS pmt_decision,
       prd.reason              AS pmt_reason,
       prd.reviewer_user_id    AS pmt_reviewer_id,
       prd.decided_at          AS pmt_decided_at
  FROM submissions s
  JOIN task_revisions tr ON tr.id = s.revision_id
  LEFT JOIN change_requests cr   ON cr.revision_id = tr.id
  LEFT JOIN review_decisions mrd ON mrd.submission_id = s.id AND mrd.stage = 'manager'
  LEFT JOIN review_decisions prd ON prd.submission_id = s.id AND prd.stage = 'pmt';

-- Unified activity feed for a work request (status changes + audit events)
CREATE OR REPLACE VIEW v_work_request_activity AS
SELECT 'status'          AS feed_type,
       sh.tenant_id,
       sh.work_request_id,
       sh.task_id,
       sh.occurred_at,
       sh.actor_user_id,
       CONCAT(sh.entity_type, '.', sh.transition_code) AS event,
       sh.from_status,
       sh.to_status,
       sh.reason         AS detail
  FROM status_history sh
 WHERE sh.work_request_id IS NOT NULL
UNION ALL
SELECT 'audit',
       al.tenant_id,
       al.work_request_id,
       al.task_id,
       al.occurred_at,
       al.actor_user_id,
       al.event_code,
       NULL,
       NULL,
       al.reason
  FROM audit_logs al
 WHERE al.work_request_id IS NOT NULL
   -- transitions are already listed from status_history
   AND al.event_code NOT IN (SELECT wt.audit_event_code FROM workflow_transitions wt);

-- Login activity summary per user (for admin user screen)
CREATE OR REPLACE VIEW v_user_login_summary AS
SELECT ae.tenant_id,
       ae.user_id,
       MAX(CASE WHEN ae.outcome = 'success' AND ae.event_code = 'AUTH.LOGIN_SUCCEEDED' THEN ae.occurred_at END) AS last_success_at,
       MAX(CASE WHEN ae.outcome <> 'success' AND ae.event_code = 'AUTH.LOGIN_FAILED' THEN ae.occurred_at END)   AS last_failure_at,
       SUM(ae.event_code = 'AUTH.LOGIN_FAILED' AND ae.occurred_at > UTC_TIMESTAMP(3) - INTERVAL 1 DAY)           AS failures_24h
  FROM auth_events ae
 WHERE ae.user_id IS NOT NULL
 GROUP BY ae.tenant_id, ae.user_id;
