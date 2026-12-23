-- =====================================================================
-- Legacy -> revamp migration, part 07: history (work_request_history, task_history,
-- issue_history). (docs/MIGRATION.md). Needs parts 01-04 first.
--   * EVERY legacy history row -> audit_logs  MIGRATION.LEGACY_EVENT  (source 'migration'):
--     action = legacy action, actor + name snapshot, entity (request / task / change) and its
--     number, comments as reason, previous_data -> before_data, next_data -> after_data,
--     legacy statuses / review stages / changes in metadata.
--   * rows where the (mapped) status changed -> status_history too (the timeline in the app):
--     statuses mapped like parts 02-04, transition_code 'legacy_<action>'.
--   * item 127 (user 2026-12-18 "admin panel par sara data chahiye"): the legacy WORK STEPS get the
--     new app's step codes (accept, artist_accept, submit, manager_approve, manager_reject, pmt_approve,
--     pmt_request_changes, complete, ...), also when the status did not change, so the Dashboard,
--     reports and timelines read their times, TATs, counters and people like new work.
--     Change (issue) steps are written on their task (as the new app does); the round is found by time.
--     Not mapped (kept as legacy_<action>): edits, deletes, restores, "shared for client review"
--     (same moment as manager_approved), the V3+ "child change" row (the task row has it already).
--     Tasks / changes with no step rows: the legacy "shared with client" date -> manager_approve.
-- Passwords / tokens that users typed into comments or descriptions ("password: xyz") are
-- replaced by [redacted] in these logs (logs must never hold secrets).
-- Logs are append-only (DB triggers), so each row gets a fixed correlation_id derived from a
-- secret salt + legacy table + id: a second run skips rows already there (safe to run again).
-- Time rule: see part 01 (legacy history is IST; it starts 2026-07).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
SET time_zone = '+00:00';
USE alembicdigilabs_Digi_dmap_revamp;
SET @dmap_migration = 1;
SET @ist_cut = '2026-04-29 08:00:00';

-- an earlier run of this part that stopped half way (error / timeout) is closed as FAILED
UPDATE migration_runs SET status = 'FAILED', finished_at = UTC_TIMESTAMP(3) WHERE status = 'RUNNING' AND source_label = 'alembicdigilabs_Digi_dmap: 07 history';
INSERT INTO migration_runs (tenant_id, run_uuid, mode, source_label, tool_version, status, operator, started_at)
VALUES (1, UUID(), 'apply', 'alembicdigilabs_Digi_dmap: 07 history', 'sql-1.0', 'RUNNING', CURRENT_USER(), UTC_TIMESTAMP(3));
SET @run = LAST_INSERT_ID();
SET @salt = (SELECT run_uuid FROM migration_runs WHERE tenant_id = 1 ORDER BY id LIMIT 1);

DROP TEMPORARY TABLE IF EXISTS mig_hist;
CREATE TEMPORARY TABLE mig_hist (
  src VARCHAR(30) NOT NULL, legacy_id INT NOT NULL, entity_type VARCHAR(20) NOT NULL, entity_id BIGINT UNSIGNED NOT NULL,
  work_request_id INT UNSIGNED NULL, task_id INT UNSIGNED NULL, division_id INT UNSIGNED NULL, label VARCHAR(255) NULL,
  action VARCHAR(40) NOT NULL, actor_legacy INT NULL, actor_kind VARCHAR(10) NOT NULL, actor_name VARCHAR(150) NULL, actor_id INT UNSIGNED NULL,
  from_status VARCHAR(40) NULL, to_status VARCHAR(40) NULL,
  prev_data LONGTEXT NULL, next_data LONGTEXT NULL, changes LONGTEXT NULL, comments TEXT NULL, extra JSON NULL,
  at DATETIME(3) NOT NULL, corr CHAR(36) NULL,
  code VARCHAR(50) NULL, step_status VARCHAR(40) NULL,
  PRIMARY KEY (src, legacy_id), KEY (corr)
);

INSERT INTO mig_hist (src, legacy_id, entity_type, entity_id, work_request_id, task_id, division_id, label, action, actor_legacy, actor_kind, actor_name, from_status, to_status, prev_data, next_data, changes, comments, extra, at)
SELECT 'work_request_history', h.id, 'work_request', nw.id, nw.id, NULL, nw.handling_division_id, nw.request_no, LEFT(h.action, 40), h.actor_id,
       CASE WHEN h.actor_type = 'system' OR h.actor_id IS NULL THEN 'system' ELSE 'user' END, LEFT(h.actor_name, 150),
       CASE h.previous_status WHEN 'draft' THEN 'DRAFT' WHEN 'pending' THEN 'REQUESTED' WHEN 'accepted' THEN 'MANAGER_ACCEPTED'
            WHEN 'assigned' THEN 'IN_PROGRESS' WHEN 'in_progress' THEN 'IN_PROGRESS' WHEN 'completed' THEN 'COMPLETED'
            WHEN 'rejected' THEN 'REJECTED' WHEN 'deferred' THEN 'DEFERRED' WHEN 'cancelled' THEN 'CANCELLED' ELSE UPPER(h.previous_status) END,
       CASE h.new_status WHEN 'draft' THEN 'DRAFT' WHEN 'pending' THEN 'REQUESTED' WHEN 'accepted' THEN 'MANAGER_ACCEPTED'
            WHEN 'assigned' THEN 'IN_PROGRESS' WHEN 'in_progress' THEN 'IN_PROGRESS' WHEN 'completed' THEN 'COMPLETED'
            WHEN 'rejected' THEN 'REJECTED' WHEN 'deferred' THEN 'DEFERRED' WHEN 'cancelled' THEN 'CANCELLED' ELSE UPPER(h.new_status) END,
       REGEXP_REPLACE(REGEXP_REPLACE(h.previous_data, '(?i)(password|passwd|pwd)([^\"\\\\]|\\\\.){0,40}', '[redacted]'), '(?i)\\b(otp|token|secret)[[:space:]]*[:=][[:space:]]*[^[:space:]\",\\\\]+', '[redacted]'), REGEXP_REPLACE(REGEXP_REPLACE(h.next_data, '(?i)(password|passwd|pwd)([^\"\\\\]|\\\\.){0,40}', '[redacted]'), '(?i)\\b(otp|token|secret)[[:space:]]*[:=][[:space:]]*[^[:space:]\",\\\\]+', '[redacted]'), REGEXP_REPLACE(REGEXP_REPLACE(h.changes, '(?i)(password|passwd|pwd)([^\"\\\\]|\\\\.){0,40}', '[redacted]'), '(?i)\\b(otp|token|secret)[[:space:]]*[:=][[:space:]]*[^[:space:]\",\\\\]+', '[redacted]'), REGEXP_REPLACE(REGEXP_REPLACE(h.comments, '(?i)(password|passwd|pwd)([^\"\\\\]|\\\\.){0,40}', '[redacted]'), '(?i)\\b(otp|token|secret)[[:space:]]*[:=][[:space:]]*[^[:space:]\",\\\\]+', '[redacted]'),
       JSON_OBJECT('legacy_table', 'work_request_history', 'legacy_id', h.id, 'legacy_actor_type', h.actor_type,
                   'previous_status', h.previous_status, 'new_status', h.new_status, 'previous_review', h.previous_review,
                   'new_review', h.new_review, 'previous_review_stage', h.previous_review_stage, 'new_review_stage', h.new_review_stage, 'related_user', h.related_user_name, 'related_task_id', h.related_task_id, 'related_issue_id', h.related_issue_id),
       IF(h.created_at < @ist_cut, h.created_at, h.created_at - INTERVAL 330 MINUTE)
  FROM alembicdigilabs_Digi_dmap.work_request_history h
  JOIN legacy_id_mappings mw ON mw.tenant_id = 1 AND mw.legacy_table = 'work_requests' AND mw.legacy_id = h.work_request_id AND mw.target_table = 'work_requests'
  JOIN work_requests nw ON nw.id = mw.target_id;

INSERT INTO mig_hist (src, legacy_id, entity_type, entity_id, work_request_id, task_id, division_id, label, action, actor_legacy, actor_kind, actor_name, from_status, to_status, prev_data, next_data, changes, comments, extra, at)
SELECT 'task_history', h.id, 'task', n.id, n.work_request_id, n.id, n.handling_division_id, n.task_no, LEFT(h.action, 40), h.actor_id,
       CASE WHEN h.actor_type = 'system' OR h.actor_id IS NULL THEN 'system' ELSE 'user' END, LEFT(h.actor_name, 150),
       CASE WHEN h.previous_status IS NULL AND h.previous_review_stage IS NULL THEN NULL
            WHEN h.previous_status = 'cancelled' THEN 'CANCELLED' WHEN h.previous_review_stage = 'final_approved' THEN 'COMPLETED'
            WHEN h.previous_review_stage = 'pm_review' THEN 'PMT_REVIEW' WHEN h.previous_review_stage = 'manager_review' THEN 'MANAGER_REVIEW'
            WHEN h.previous_review_stage = 'change_requested' THEN 'CHANGES_REQUESTED' WHEN h.previous_status = 'completed' THEN 'COMPLETED'
            WHEN h.previous_status IN ('pending','assigned') THEN 'ASSIGNED' WHEN h.previous_status = 'accepted' THEN 'ARTIST_ACCEPTED'
            WHEN h.previous_status = 'in_progress' THEN 'IN_PROGRESS' WHEN h.previous_status = 'deferred' THEN 'ON_HOLD' ELSE UPPER(h.previous_status) END,
       CASE WHEN h.new_status IS NULL AND h.new_review_stage IS NULL THEN NULL
            WHEN h.new_status = 'cancelled' THEN 'CANCELLED' WHEN h.new_review_stage = 'final_approved' THEN 'COMPLETED'
            WHEN h.new_review_stage = 'pm_review' THEN 'PMT_REVIEW' WHEN h.new_review_stage = 'manager_review' THEN 'MANAGER_REVIEW'
            WHEN h.new_review_stage = 'change_requested' THEN 'CHANGES_REQUESTED' WHEN h.new_status = 'completed' THEN 'COMPLETED'
            WHEN h.new_status IN ('pending','assigned') THEN 'ASSIGNED' WHEN h.new_status = 'accepted' THEN 'ARTIST_ACCEPTED'
            WHEN h.new_status = 'in_progress' THEN 'IN_PROGRESS' WHEN h.new_status = 'deferred' THEN 'ON_HOLD' ELSE UPPER(h.new_status) END,
       REGEXP_REPLACE(REGEXP_REPLACE(h.previous_data, '(?i)(password|passwd|pwd)([^\"\\\\]|\\\\.){0,40}', '[redacted]'), '(?i)\\b(otp|token|secret)[[:space:]]*[:=][[:space:]]*[^[:space:]\",\\\\]+', '[redacted]'), REGEXP_REPLACE(REGEXP_REPLACE(h.next_data, '(?i)(password|passwd|pwd)([^\"\\\\]|\\\\.){0,40}', '[redacted]'), '(?i)\\b(otp|token|secret)[[:space:]]*[:=][[:space:]]*[^[:space:]\",\\\\]+', '[redacted]'), REGEXP_REPLACE(REGEXP_REPLACE(h.changes, '(?i)(password|passwd|pwd)([^\"\\\\]|\\\\.){0,40}', '[redacted]'), '(?i)\\b(otp|token|secret)[[:space:]]*[:=][[:space:]]*[^[:space:]\",\\\\]+', '[redacted]'), REGEXP_REPLACE(REGEXP_REPLACE(h.comments, '(?i)(password|passwd|pwd)([^\"\\\\]|\\\\.){0,40}', '[redacted]'), '(?i)\\b(otp|token|secret)[[:space:]]*[:=][[:space:]]*[^[:space:]\",\\\\]+', '[redacted]'),
       JSON_OBJECT('legacy_table', 'task_history', 'legacy_id', h.id, 'legacy_actor_type', h.actor_type,
                   'previous_status', h.previous_status, 'new_status', h.new_status, 'previous_review', h.previous_review,
                   'new_review', h.new_review, 'previous_review_stage', h.previous_review_stage, 'new_review_stage', h.new_review_stage, 'related_user', h.related_user_name, 'assigned_to', h.assigned_to_user_name, 'related_issue_id', h.related_issue_id),
       IF(h.created_at < @ist_cut, h.created_at, h.created_at - INTERVAL 330 MINUTE)
  FROM alembicdigilabs_Digi_dmap.task_history h
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.legacy_id = h.task_id AND mt.target_table = 'tasks'
  JOIN tasks n ON n.id = mt.target_id;

INSERT INTO mig_hist (src, legacy_id, entity_type, entity_id, work_request_id, task_id, division_id, label, action, actor_legacy, actor_kind, actor_name, from_status, to_status, prev_data, next_data, changes, comments, extra, at)
SELECT 'issue_history', h.id, 'change_request', c.id, c.work_request_id, c.task_id, n.handling_division_id, c.change_no, LEFT(h.action, 40), h.actor_id,
       CASE WHEN h.actor_type = 'system' OR h.actor_id IS NULL THEN 'system' ELSE 'user' END, LEFT(h.actor_name, 150),
       CASE h.previous_status WHEN 'm_pending' THEN 'OPEN' WHEN 'm_accepted' THEN 'ACCEPTED' WHEN 'u_pending' THEN 'IN_PROGRESS'
            WHEN 'u_accepted' THEN 'IN_PROGRESS' WHEN 'in_progress' THEN 'IN_PROGRESS' WHEN 'completed' THEN 'RESOLVED'
            WHEN 'rejected' THEN 'REJECTED' WHEN 'on_hold' THEN 'IN_PROGRESS' WHEN 'cancelled' THEN 'CANCELLED' ELSE UPPER(h.previous_status) END,
       CASE h.new_status WHEN 'm_pending' THEN 'OPEN' WHEN 'm_accepted' THEN 'ACCEPTED' WHEN 'u_pending' THEN 'IN_PROGRESS'
            WHEN 'u_accepted' THEN 'IN_PROGRESS' WHEN 'in_progress' THEN 'IN_PROGRESS' WHEN 'completed' THEN 'RESOLVED'
            WHEN 'rejected' THEN 'REJECTED' WHEN 'on_hold' THEN 'IN_PROGRESS' WHEN 'cancelled' THEN 'CANCELLED' ELSE UPPER(h.new_status) END,
       REGEXP_REPLACE(REGEXP_REPLACE(h.previous_data, '(?i)(password|passwd|pwd)([^\"\\\\]|\\\\.){0,40}', '[redacted]'), '(?i)\\b(otp|token|secret)[[:space:]]*[:=][[:space:]]*[^[:space:]\",\\\\]+', '[redacted]'), REGEXP_REPLACE(REGEXP_REPLACE(h.next_data, '(?i)(password|passwd|pwd)([^\"\\\\]|\\\\.){0,40}', '[redacted]'), '(?i)\\b(otp|token|secret)[[:space:]]*[:=][[:space:]]*[^[:space:]\",\\\\]+', '[redacted]'), REGEXP_REPLACE(REGEXP_REPLACE(h.changes, '(?i)(password|passwd|pwd)([^\"\\\\]|\\\\.){0,40}', '[redacted]'), '(?i)\\b(otp|token|secret)[[:space:]]*[:=][[:space:]]*[^[:space:]\",\\\\]+', '[redacted]'), REGEXP_REPLACE(REGEXP_REPLACE(h.comments, '(?i)(password|passwd|pwd)([^\"\\\\]|\\\\.){0,40}', '[redacted]'), '(?i)\\b(otp|token|secret)[[:space:]]*[:=][[:space:]]*[^[:space:]\",\\\\]+', '[redacted]'),
       JSON_OBJECT('legacy_table', 'issue_history', 'legacy_id', h.id, 'legacy_actor_type', h.actor_type,
                   'previous_status', h.previous_status, 'new_status', h.new_status, 'previous_review', h.previous_review,
                   'new_review', h.new_review, 'previous_review_stage', h.previous_review_stage, 'new_review_stage', h.new_review_stage, 'related_user', h.related_user_name, 'assigned_to', h.assigned_to_user_name, 'parent_issue_id', h.parent_issue_id),
       IF(h.created_at < @ist_cut, h.created_at, h.created_at - INTERVAL 330 MINUTE)
  FROM alembicdigilabs_Digi_dmap.issue_history h
  JOIN legacy_id_mappings mc ON mc.tenant_id = 1 AND mc.legacy_table = 'issue_assignments' AND mc.legacy_id = h.issue_assignment_id AND mc.target_table = 'change_requests'
  JOIN change_requests c ON c.id = mc.target_id
  JOIN tasks n ON n.id = c.task_id;

-- actor + fixed correlation id
UPDATE mig_hist h LEFT JOIN legacy_id_mappings mu ON mu.tenant_id = 1 AND mu.legacy_table = 'users' AND mu.legacy_id = h.actor_legacy AND mu.target_table = 'users'
   SET h.actor_id = IF(h.actor_kind = 'user', mu.target_id, NULL),
       h.corr = LOWER(CONCAT_WS('-', SUBSTRING(MD5(CONCAT(@salt, '|', h.src, '|', h.legacy_id)), 1, 8),
                                     SUBSTRING(MD5(CONCAT(@salt, '|', h.src, '|', h.legacy_id)), 9, 4),
                                     CONCAT('4', SUBSTRING(MD5(CONCAT(@salt, '|', h.src, '|', h.legacy_id)), 14, 3)),
                                     CONCAT('8', SUBSTRING(MD5(CONCAT(@salt, '|', h.src, '|', h.legacy_id)), 18, 3)),
                                     SUBSTRING(MD5(CONCAT(@salt, '|', h.src, '|', h.legacy_id)), 21, 12)));

-- item 127: the new app's step code of each legacy work step (NULL = not a step, stays legacy_<action>)
UPDATE mig_hist h
   SET h.code = CASE h.src
         WHEN 'work_request_history' THEN CASE h.action
           WHEN 'created' THEN 'create' WHEN 'manager_accepted' THEN 'accept' WHEN 'completed' THEN 'complete'
           WHEN 'auto_completed' THEN 'auto_complete' WHEN 'cancelled' THEN 'cancel' WHEN 'manager_deferred' THEN 'defer'
           WHEN 'manager_deferred_reassigned' THEN 'transfer' WHEN 'work_started' THEN 'start' WHEN 'resubmitted' THEN 'resubmit'
           WHEN 'reopened' THEN 'reopen' END
         WHEN 'task_history' THEN CASE h.action
           WHEN 'created' THEN 'create_assign' WHEN 'assigned' THEN 'assign' WHEN 'accepted' THEN 'artist_accept'
           WHEN 'submitted' THEN 'submit' WHEN 'manager_approved' THEN 'manager_approve' WHEN 'manager_change_requested' THEN 'manager_reject'
           WHEN 'pm_approved' THEN 'pmt_approve' WHEN 'change_request_created' THEN 'pmt_request_changes'
           WHEN 'cancelled' THEN 'cancel' WHEN 'cancelled_with_project' THEN 'cancel' END
         ELSE CASE h.action
           WHEN 'manager_accepted' THEN 'accept_change' WHEN 'assigned' THEN 'assign_change'
           WHEN 'accepted' THEN IF(JSON_UNQUOTE(JSON_EXTRACT(h.extra, '$.legacy_actor_type')) = 'manager', 'accept_change', 'artist_accept')
           WHEN 'submitted' THEN 'submit' WHEN 'manager_approved' THEN 'manager_approve' WHEN 'manager_change_requested' THEN 'manager_reject'
           WHEN 'pm_approved' THEN 'pmt_approve' END
       END;
-- the task status after the step (change steps are written on the task; a task step keeps its mapped status)
UPDATE mig_hist h
   SET h.step_status = CASE h.code
         WHEN 'create_assign' THEN 'ASSIGNED' WHEN 'assign' THEN 'ASSIGNED' WHEN 'assign_change' THEN 'ASSIGNED'
         WHEN 'artist_accept' THEN 'ARTIST_ACCEPTED' WHEN 'accept_change' THEN 'CHANGE_ACCEPTED' WHEN 'submit' THEN 'MANAGER_REVIEW'
         WHEN 'manager_approve' THEN 'PMT_REVIEW' WHEN 'manager_reject' THEN 'MANAGER_REWORK' WHEN 'pmt_approve' THEN 'COMPLETED'
         WHEN 'pmt_request_changes' THEN 'CHANGES_REQUESTED' WHEN 'cancel' THEN 'CANCELLED' END
 WHERE h.code IS NOT NULL AND h.src <> 'work_request_history';

-- ---------------------------------------------------------------- audit_logs (every row)
INSERT INTO audit_logs (tenant_id, occurred_at, event_code, category, action, outcome, severity, actor_type, actor_user_id, actor_name,
                        entity_type, entity_id, entity_label, division_id, work_request_id, task_id, reason,
                        before_data, after_data, metadata, correlation_id, source)
SELECT 1, h.at, 'MIGRATION.LEGACY_EVENT', 'MIGRATION', h.action, 'success', 'info',
       IF(h.actor_kind = 'user' AND h.actor_id IS NOT NULL, 'user', 'migration'), h.actor_id, h.actor_name,
       h.entity_type, h.entity_id, h.label, h.division_id, h.work_request_id, h.task_id, NULLIF(TRIM(h.comments), ''),
       IF(h.prev_data IS NOT NULL AND JSON_VALID(h.prev_data), JSON_EXTRACT(h.prev_data, '$'), NULL),
       IF(h.next_data IS NOT NULL AND JSON_VALID(h.next_data), JSON_EXTRACT(h.next_data, '$'), NULL),
       -- (IF() would turn a JSON value into text, so the whole JSON_SET is chosen instead)
       IF(h.changes IS NOT NULL AND JSON_VALID(h.changes),
          JSON_SET(h.extra, '$.changes', JSON_EXTRACT(h.changes, '$')), JSON_SET(h.extra, '$.changes', h.changes)),
       h.corr, 'migration'
  FROM mig_hist h
 WHERE NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.correlation_id = h.corr AND a.event_code = 'MIGRATION.LEGACY_EVENT');

-- ---------------------------------------------------------------- status_history (status changes + work steps)
-- item 127: a work step (code set) is always written, with the new app's code; a change step on its task
INSERT INTO status_history (tenant_id, entity_type, entity_id, work_request_id, task_id, division_id, from_status, to_status, transition_code,
                            actor_user_id, actor_type, actor_role_code, reason, metadata, correlation_id, source, occurred_at)
SELECT 1, IF(h.code IS NOT NULL AND h.entity_type = 'change_request', 'task', h.entity_type),
       IF(h.code IS NOT NULL AND h.entity_type = 'change_request', h.task_id, h.entity_id),
       h.work_request_id, h.task_id, h.division_id,
       IF(h.code IS NOT NULL AND h.entity_type = 'change_request', NULL, h.from_status),
       COALESCE(IF(h.entity_type = 'change_request', h.step_status, NULL), h.to_status, h.step_status, 'UNKNOWN'),
       COALESCE(h.code, LEFT(CONCAT('legacy_', h.action), 50)), h.actor_id, IF(h.actor_id IS NULL, 'migration', 'user'), 'LEGACY',
       NULLIF(TRIM(h.comments), ''),
       JSON_OBJECT('legacy_table', h.src, 'legacy_id', h.legacy_id, 'actor_name', h.actor_name, 'legacy_action', h.action,
                   'change_request_id', IF(h.entity_type = 'change_request', h.entity_id, NULL)),
       h.corr, 'migration', h.at
  FROM mig_hist h
 WHERE (h.code IS NOT NULL OR (h.to_status IS NOT NULL AND NOT (h.from_status <=> h.to_status)))
   AND NOT EXISTS (SELECT 1 FROM status_history s WHERE s.correlation_id = h.corr AND s.source = 'migration');

-- item 146 (user 2026-12-21, "jiska mila nahi woh mila nahi karke batao"): old work from before the history tables
-- (July 2026) has no step rows. Where another old column holds the time of that step, it becomes the step
-- (only when the step has no row yet; measured on newer work that has both):
--   project accepted        = first task created on it                (1,125 of 1,180 within 5 minutes)
--   task submitted          = first file uploaded on the task          (1,303 of 1,337)
--   change submitted        = first file the creative user uploaded    (1,072 of 1,092)
--   change given to a user  = issue_user_assignments.created_at        (1,145 of 1,190)
--   task approved by manager (round 1) = first task_review_history manager / approved
--   task approved by requester (last)  = last task_review_history project_manager / approved, completed tasks only
-- All these old columns are TIMESTAMP (real instants, UTC here): copied as they are, no -5:30.
-- metadata.stand_in = true and legacy_field name the column. Steps with no such column stay without a time:
-- the Dashboard shows "Not found" for them (creative user's accept before July 2026, most older requester answers).
DROP TEMPORARY TABLE IF EXISTS mig_si;
CREATE TEMPORARY TABLE mig_si (
  kind VARCHAR(20) NOT NULL, lt VARCHAR(40) NOT NULL, lid INT NOT NULL, entity_type VARCHAR(20) NOT NULL, entity_id INT UNSIGNED NOT NULL,
  work_request_id INT UNSIGNED NULL, task_id INT UNSIGNED NULL, division_id INT UNSIGNED NULL, cr_id INT UNSIGNED NULL,
  code VARCHAR(50) NOT NULL, to_status VARCHAR(40) NOT NULL, field VARCHAR(80) NOT NULL, at DATETIME(3) NOT NULL,
  win_from DATETIME(3) NOT NULL, win_to DATETIME(3) NOT NULL, PRIMARY KEY (kind, lid)
);
-- project accepted = its first task
INSERT INTO mig_si (kind, lt, lid, entity_type, entity_id, work_request_id, division_id, code, to_status, field, at, win_from, win_to)
SELECT 'accept', 'work_requests', mw.legacy_id, 'work_request', nw.id, nw.id, nw.handling_division_id, 'accept', 'MANAGER_ACCEPTED', 'tasks.created_at (first task)',
       MIN(lt.created_at), '1000-01-01', '9999-12-31'
  FROM alembicdigilabs_Digi_dmap.tasks lt
  JOIN legacy_id_mappings mw ON mw.tenant_id = 1 AND mw.legacy_table = 'work_requests' AND mw.legacy_id = lt.work_request_id AND mw.target_table = 'work_requests'
  JOIN work_requests nw ON nw.id = mw.target_id
 WHERE lt.created_at IS NOT NULL AND nw.status IN ('MANAGER_ACCEPTED','IN_PROGRESS','ON_HOLD','COMPLETED')
 GROUP BY mw.legacy_id, nw.id, nw.handling_division_id
HAVING MIN(lt.created_at) >= MIN(nw.requested_at);
-- task submitted (round 1) = first file of the task
INSERT INTO mig_si (kind, lt, lid, entity_type, entity_id, work_request_id, task_id, division_id, code, to_status, field, at, win_from, win_to)
SELECT 'task_submit', 'tasks', f.task_id, 'task', n.id, n.work_request_id, n.id, n.handling_division_id, 'submit', 'MANAGER_REVIEW', 'task_documents.uploaded_at (first file)',
       f.at, '1000-01-01', COALESCE(r2.opened_at, '9999-12-31')
  FROM (SELECT a.task_id, MIN(d.uploaded_at) at FROM alembicdigilabs_Digi_dmap.task_documents d
          JOIN alembicdigilabs_Digi_dmap.task_assignments a ON a.id = d.task_assignment_id WHERE d.uploaded_at IS NOT NULL GROUP BY a.task_id) f
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.legacy_id = f.task_id AND mt.target_table = 'tasks'
  JOIN tasks n ON n.id = mt.target_id
  LEFT JOIN task_revisions r2 ON r2.task_id = n.id AND r2.revision_no = 2;
-- task approved by the manager (round 1) = first manager review
INSERT INTO mig_si (kind, lt, lid, entity_type, entity_id, work_request_id, task_id, division_id, code, to_status, field, at, win_from, win_to)
SELECT 'task_mgr_ok', 'tasks', f.task_id, 'task', n.id, n.work_request_id, n.id, n.handling_division_id, 'manager_approve', 'PMT_REVIEW', 'task_review_history (manager, approved)',
       f.at, '1000-01-01', COALESCE(r2.opened_at, '9999-12-31')
  FROM (SELECT task_id, MIN(created_at) at FROM alembicdigilabs_Digi_dmap.task_review_history
         WHERE reviewer_type = 'manager' AND action = 'approved' AND created_at IS NOT NULL GROUP BY task_id) f
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.legacy_id = f.task_id AND mt.target_table = 'tasks'
  JOIN tasks n ON n.id = mt.target_id
  LEFT JOIN task_revisions r2 ON r2.task_id = n.id AND r2.revision_no = 2;
-- task approved by the requester (its last round) = last requester review, completed tasks only
INSERT INTO mig_si (kind, lt, lid, entity_type, entity_id, work_request_id, task_id, division_id, code, to_status, field, at, win_from, win_to)
SELECT 'task_pm_ok', 'tasks', f.task_id, 'task', n.id, n.work_request_id, n.id, n.handling_division_id, 'pmt_approve', 'COMPLETED', 'task_review_history (project_manager, approved)',
       f.at, IF(rl.revision_no = 1, '1000-01-01', rl.opened_at), '9999-12-31'
  FROM (SELECT task_id, MAX(created_at) at FROM alembicdigilabs_Digi_dmap.task_review_history
         WHERE reviewer_type = 'project_manager' AND action = 'approved' AND created_at IS NOT NULL GROUP BY task_id) f
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.legacy_id = f.task_id AND mt.target_table = 'tasks'
  JOIN tasks n ON n.id = mt.target_id AND n.status = 'COMPLETED'
  JOIN task_revisions rl ON rl.id = n.current_revision_id;
-- change given to a creative user = the first user row (not the requester's own row)
INSERT INTO mig_si (kind, lt, lid, entity_type, entity_id, work_request_id, task_id, division_id, cr_id, code, to_status, field, at, win_from, win_to)
SELECT 'change_assign', 'issue_assignments', f.i, 'task', c.task_id, c.work_request_id, c.task_id, n.handling_division_id, c.id, 'assign_change', 'ASSIGNED',
       'issue_user_assignments.created_at', f.at, r.opened_at, COALESCE(rn.opened_at, '9999-12-31')
  FROM (SELECT u.issue_assignment_id i, MIN(u.created_at) at FROM alembicdigilabs_Digi_dmap.issue_user_assignments u
          JOIN alembicdigilabs_Digi_dmap.issue_assignments ia ON ia.id = u.issue_assignment_id
         WHERE u.created_at IS NOT NULL AND u.user_id <> ia.requested_by_user_id GROUP BY u.issue_assignment_id) f
  JOIN legacy_id_mappings mc ON mc.tenant_id = 1 AND mc.legacy_table = 'issue_assignments' AND mc.legacy_id = f.i AND mc.target_table = 'change_requests'
  JOIN change_requests c ON c.id = mc.target_id
  JOIN task_revisions r ON r.id = c.revision_id
  JOIN tasks n ON n.id = c.task_id
  LEFT JOIN task_revisions rn ON rn.task_id = r.task_id AND rn.revision_no = r.revision_no + 1;
-- change submitted = first file the creative user uploaded
INSERT INTO mig_si (kind, lt, lid, entity_type, entity_id, work_request_id, task_id, division_id, cr_id, code, to_status, field, at, win_from, win_to)
SELECT 'change_submit', 'issue_assignments', f.i, 'task', c.task_id, c.work_request_id, c.task_id, n.handling_division_id, c.id, 'submit', 'MANAGER_REVIEW',
       'issue_documents.uploaded_at (first file of the creative user)', f.at, r.opened_at, COALESCE(rn.opened_at, '9999-12-31')
  FROM (SELECT u.issue_assignment_id i, MIN(d.uploaded_at) at FROM alembicdigilabs_Digi_dmap.issue_documents d
          JOIN alembicdigilabs_Digi_dmap.issue_user_assignments u ON u.id = d.issue_user_assignment_id
         WHERE d.uploaded_by = 'user' AND d.uploaded_at IS NOT NULL GROUP BY u.issue_assignment_id) f
  JOIN legacy_id_mappings mc ON mc.tenant_id = 1 AND mc.legacy_table = 'issue_assignments' AND mc.legacy_id = f.i AND mc.target_table = 'change_requests'
  JOIN change_requests c ON c.id = mc.target_id
  JOIN task_revisions r ON r.id = c.revision_id
  JOIN tasks n ON n.id = c.task_id
  LEFT JOIN task_revisions rn ON rn.task_id = r.task_id AND rn.revision_no = r.revision_no + 1;

INSERT INTO status_history (tenant_id, entity_type, entity_id, work_request_id, task_id, division_id, from_status, to_status, transition_code,
                            actor_user_id, actor_type, actor_role_code, reason, metadata, correlation_id, source, occurred_at)
SELECT 1, x.entity_type, x.entity_id, x.work_request_id, x.task_id, x.division_id, NULL, x.to_status, x.code, NULL, 'migration', 'LEGACY',
       CONCAT('Time from the old D-Map: ', x.field),
       JSON_OBJECT('legacy_table', x.lt, 'legacy_id', x.lid, 'legacy_field', x.field, 'stand_in', TRUE, 'change_request_id', x.cr_id),
       LOWER(CONCAT_WS('-', SUBSTRING(MD5(CONCAT(@salt, '|standin|', x.kind, '|', x.lid)), 1, 8), SUBSTRING(MD5(CONCAT(@salt, '|standin|', x.kind, '|', x.lid)), 9, 4),
                       CONCAT('4', SUBSTRING(MD5(CONCAT(@salt, '|standin|', x.kind, '|', x.lid)), 14, 3)), CONCAT('8', SUBSTRING(MD5(CONCAT(@salt, '|standin|', x.kind, '|', x.lid)), 18, 3)),
                       SUBSTRING(MD5(CONCAT(@salt, '|standin|', x.kind, '|', x.lid)), 21, 12))),
       'migration', x.at
  FROM mig_si x
 WHERE x.at >= x.win_from AND x.at < x.win_to
   -- the step has no row yet in that round
   AND NOT EXISTS (SELECT 1 FROM status_history s WHERE s.entity_type = x.entity_type AND s.entity_id = x.entity_id AND s.transition_code = x.code
                      AND s.occurred_at >= x.win_from AND s.occurred_at < x.win_to)
   -- a submit file after the manager already decided is a later upload, not the submit
   AND NOT (x.code = 'submit' AND EXISTS (SELECT 1 FROM status_history s WHERE s.entity_type = 'task' AND s.entity_id = x.entity_id
                      AND s.transition_code IN ('manager_approve','manager_reject') AND s.occurred_at >= x.win_from AND s.occurred_at < x.at))
   AND NOT EXISTS (SELECT 1 FROM status_history s WHERE s.correlation_id = LOWER(CONCAT_WS('-', SUBSTRING(MD5(CONCAT(@salt, '|standin|', x.kind, '|', x.lid)), 1, 8),
                       SUBSTRING(MD5(CONCAT(@salt, '|standin|', x.kind, '|', x.lid)), 9, 4), CONCAT('4', SUBSTRING(MD5(CONCAT(@salt, '|standin|', x.kind, '|', x.lid)), 14, 3)),
                       CONCAT('8', SUBSTRING(MD5(CONCAT(@salt, '|standin|', x.kind, '|', x.lid)), 18, 3)), SUBSTRING(MD5(CONCAT(@salt, '|standin|', x.kind, '|', x.lid)), 21, 12))));
-- the project's accepted date where the history had none
UPDATE work_requests w JOIN mig_si x ON x.kind = 'accept' AND x.entity_id = w.id SET w.accepted_at = x.at WHERE w.accepted_at IS NULL;
DROP TEMPORARY TABLE IF EXISTS mig_si;

-- item 127: tasks (round 1) and changes with no "approved" step: the legacy "shared with client" date is that step
-- (the old admin panel showed this date too). Fixed correlation ids: a second run skips them.
INSERT INTO status_history (tenant_id, entity_type, entity_id, work_request_id, task_id, division_id, from_status, to_status, transition_code,
                            actor_user_id, actor_type, actor_role_code, reason, metadata, correlation_id, source, occurred_at)
SELECT 1, 'task', x.task_id, x.work_request_id, x.task_id, x.division_id, NULL, 'PMT_REVIEW', 'manager_approve', NULL, 'migration', 'LEGACY',
       'Shared with the client (date from the old D-Map)', JSON_OBJECT('legacy_table', x.lt, 'legacy_id', x.lid, 'legacy_field', 'shared_with_client_at', 'change_request_id', x.cr_id),
       LOWER(CONCAT_WS('-', SUBSTRING(MD5(CONCAT(@salt, '|shared|', x.lt, '|', x.lid)), 1, 8), SUBSTRING(MD5(CONCAT(@salt, '|shared|', x.lt, '|', x.lid)), 9, 4),
                       CONCAT('4', SUBSTRING(MD5(CONCAT(@salt, '|shared|', x.lt, '|', x.lid)), 14, 3)), CONCAT('8', SUBSTRING(MD5(CONCAT(@salt, '|shared|', x.lt, '|', x.lid)), 18, 3)),
                       SUBSTRING(MD5(CONCAT(@salt, '|shared|', x.lt, '|', x.lid)), 21, 12))),
       'migration', x.at
  FROM (SELECT 'tasks' lt, lt.id lid, n.id task_id, n.work_request_id, n.handling_division_id division_id, NULL cr_id,
               IF(lt.shared_with_client_at < @ist_cut, lt.shared_with_client_at, lt.shared_with_client_at - INTERVAL 330 MINUTE) at,
               (SELECT r2.opened_at FROM task_revisions r2 WHERE r2.task_id = n.id AND r2.revision_no = 2) until_at, NULL from_at
          FROM alembicdigilabs_Digi_dmap.tasks lt
          JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.legacy_id = lt.id AND mt.target_table = 'tasks'
          JOIN tasks n ON n.id = mt.target_id
         WHERE lt.shared_with_client_at IS NOT NULL
        UNION ALL
        SELECT 'issue_assignments', i.id, c.task_id, c.work_request_id, n.handling_division_id, c.id,
               IF(i.shared_with_client_at < @ist_cut, i.shared_with_client_at, i.shared_with_client_at - INTERVAL 330 MINUTE),
               (SELECT r2.opened_at FROM task_revisions r2 WHERE r2.task_id = r.task_id AND r2.revision_no = r.revision_no + 1), r.opened_at
          FROM alembicdigilabs_Digi_dmap.issue_assignments i
          JOIN legacy_id_mappings mc ON mc.tenant_id = 1 AND mc.legacy_table = 'issue_assignments' AND mc.legacy_id = i.id AND mc.target_table = 'change_requests'
          JOIN change_requests c ON c.id = mc.target_id
          JOIN task_revisions r ON r.id = c.revision_id
          JOIN tasks n ON n.id = c.task_id
         WHERE i.shared_with_client_at IS NOT NULL) x
 WHERE NOT EXISTS (SELECT 1 FROM status_history s WHERE s.entity_type = 'task' AND s.entity_id = x.task_id AND s.transition_code = 'manager_approve'
                      AND s.occurred_at >= COALESCE(x.from_at, '1000-01-01') AND s.occurred_at < COALESCE(x.until_at, '9999-12-31'));

-- ---------------------------------------------------------------- report
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, x.t, NULL, 'orphan', 'info', 'parent', CAST(x.n AS CHAR), CONCAT(x.n, ' history rows skipped: their request / task / change was not migrated'), 'skipped'
  FROM (SELECT 'work_request_history' t, COUNT(*) n FROM alembicdigilabs_Digi_dmap.work_request_history h
         WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings m WHERE m.tenant_id = 1 AND m.legacy_table = 'work_requests' AND m.legacy_id = h.work_request_id)
        UNION ALL
        SELECT 'task_history', COUNT(*) FROM alembicdigilabs_Digi_dmap.task_history h
         WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings m WHERE m.tenant_id = 1 AND m.legacy_table = 'tasks' AND m.legacy_id = h.task_id)
        UNION ALL
        SELECT 'issue_history', COUNT(*) FROM alembicdigilabs_Digi_dmap.issue_history h
         WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings m WHERE m.tenant_id = 1 AND m.legacy_table = 'issue_assignments' AND m.legacy_id = h.issue_assignment_id)) x
 WHERE x.n > 0
   AND NOT EXISTS (SELECT 1 FROM migration_issues i WHERE i.legacy_table = x.t AND i.field_name = 'parent' AND i.legacy_id IS NULL);

-- users wrote passwords into task text: tell the admin (the text itself stays in the task / change)
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, x.t, x.id, 'info', 'warning', 'secret_in_text', NULL,
       'A password-like value was typed into this text in legacy: hidden in the logs; check the task / change text and change that password', 'pending'
  FROM (SELECT 'tasks' t, id FROM alembicdigilabs_Digi_dmap.tasks
         WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'tasks' AND sk.legacy_id = id AND sk.target_table = 'skipped_last_fy') AND CONCAT_WS(' ', description, comments) REGEXP '(?i)(password|passwd|pwd)[[:space:]]*[:=-]'
        UNION ALL
        SELECT 'issue_assignments', id FROM alembicdigilabs_Digi_dmap.issue_assignments
         WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'issue_assignments' AND sk.legacy_id = id AND sk.target_table = 'skipped_last_fy') AND CONCAT_WS(' ', description, comments) REGEXP '(?i)(password|passwd|pwd)[[:space:]]*[:=-]'
        UNION ALL
        SELECT 'work_requests', id FROM alembicdigilabs_Digi_dmap.work_requests
         WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'work_requests' AND sk.legacy_id = id AND sk.target_table = 'skipped_last_fy') AND CONCAT_WS(' ', description, remarks) REGEXP '(?i)(password|passwd|pwd)[[:space:]]*[:=-]') x
 WHERE NOT EXISTS (SELECT 1 FROM migration_issues i WHERE i.legacy_table = x.t AND i.legacy_id = x.id AND i.field_name = 'secret_in_text');

-- ---------------------------------------------------------------- finish
DROP TEMPORARY TABLE IF EXISTS mig_hist;
UPDATE migration_runs
   SET status = 'SUCCEEDED', finished_at = UTC_TIMESTAMP(3),
       summary = JSON_OBJECT(
         'legacy_events',   (SELECT COUNT(*) FROM audit_logs WHERE event_code = 'MIGRATION.LEGACY_EVENT'),
         'status_history',  (SELECT COUNT(*) FROM status_history WHERE source = 'migration'),
         'work_steps',      (SELECT COUNT(*) FROM status_history WHERE source = 'migration' AND transition_code NOT LIKE 'legacy\_%'),
         'stand_in_steps',  (SELECT COUNT(*) FROM status_history WHERE source = 'migration' AND JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.stand_in')) = 'true'),
         'issues_this_run', (SELECT COUNT(*) FROM migration_issues WHERE run_id = @run))
 WHERE id = @run;

SELECT 'part 07 done' AS info, summary FROM migration_runs WHERE id = @run;
