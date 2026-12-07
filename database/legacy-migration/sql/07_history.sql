-- =====================================================================
-- Legacy -> revamp migration, part 07: history (work_request_history, task_history,
-- issue_history). (docs/MIGRATION.md). Needs parts 01-04 first.
--   * EVERY legacy history row -> audit_logs  MIGRATION.LEGACY_EVENT  (source 'migration'):
--     action = legacy action, actor + name snapshot, entity (request / task / change) and its
--     number, comments as reason, previous_data -> before_data, next_data -> after_data,
--     legacy statuses / review stages / changes in metadata.
--   * rows where the (mapped) status changed -> status_history too (the timeline in the app):
--     statuses mapped like parts 02-04, transition_code 'legacy_<action>'.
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

-- ---------------------------------------------------------------- status_history (status changes only)
INSERT INTO status_history (tenant_id, entity_type, entity_id, work_request_id, task_id, division_id, from_status, to_status, transition_code,
                            actor_user_id, actor_type, actor_role_code, reason, metadata, correlation_id, source, occurred_at)
SELECT 1, h.entity_type, h.entity_id, h.work_request_id, h.task_id, h.division_id, h.from_status, h.to_status,
       LEFT(CONCAT('legacy_', h.action), 50), h.actor_id, IF(h.actor_id IS NULL, 'migration', 'user'), 'LEGACY',
       NULLIF(TRIM(h.comments), ''), JSON_OBJECT('legacy_table', h.src, 'legacy_id', h.legacy_id, 'actor_name', h.actor_name),
       h.corr, 'migration', h.at
  FROM mig_hist h
 WHERE h.to_status IS NOT NULL AND NOT (h.from_status <=> h.to_status)
   AND NOT EXISTS (SELECT 1 FROM status_history s WHERE s.correlation_id = h.corr AND s.source = 'migration');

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
         WHERE CONCAT_WS(' ', description, comments) REGEXP '(?i)(password|passwd|pwd)[[:space:]]*[:=-]'
        UNION ALL
        SELECT 'issue_assignments', id FROM alembicdigilabs_Digi_dmap.issue_assignments
         WHERE CONCAT_WS(' ', description, comments) REGEXP '(?i)(password|passwd|pwd)[[:space:]]*[:=-]'
        UNION ALL
        SELECT 'work_requests', id FROM alembicdigilabs_Digi_dmap.work_requests
         WHERE CONCAT_WS(' ', description, remarks) REGEXP '(?i)(password|passwd|pwd)[[:space:]]*[:=-]') x
 WHERE NOT EXISTS (SELECT 1 FROM migration_issues i WHERE i.legacy_table = x.t AND i.legacy_id = x.id AND i.field_name = 'secret_in_text');

-- ---------------------------------------------------------------- finish
DROP TEMPORARY TABLE IF EXISTS mig_hist;
UPDATE migration_runs
   SET status = 'SUCCEEDED', finished_at = UTC_TIMESTAMP(3),
       summary = JSON_OBJECT(
         'legacy_events',   (SELECT COUNT(*) FROM audit_logs WHERE event_code = 'MIGRATION.LEGACY_EVENT'),
         'status_history',  (SELECT COUNT(*) FROM status_history WHERE source = 'migration'),
         'issues_this_run', (SELECT COUNT(*) FROM migration_issues WHERE run_id = @run))
 WHERE id = @run;

SELECT 'part 07 done' AS info, summary FROM migration_runs WHERE id = @run;
