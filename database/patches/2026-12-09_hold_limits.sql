-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Item 45 (user 2026-12-09): hold with limits.
--  - a PROJECT can now go on hold (new status ON_HOLD + status_before_hold); every open task is held with it,
--    and on resume only those tasks come back
--  - "Keep on hold" (reason) for tasks and projects, max 3 times per item; then resume or cancel
--  - a task can also be held from review states (manager review, PMT review, changes asked)
--  - job hold_check 09:15 IST Mon-Sat: on hold for 30 days -> the managers are alerted
--  - 2 settings: workflow.hold_max_days (30), workflow.hold_max_extensions (3)
-- Changes 1 table (work_requests: 1 status value + 1 column); changes no user, no project and no task.
-- Safe to run more than once. Run in phpMyAdmin (SQL tab or Import).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. work_requests: ON_HOLD status (same list as before + ON_HOLD; running it again changes nothing)
ALTER TABLE alembicdigilabs_Digi_dmap_revamp.work_requests
  MODIFY COLUMN status ENUM('DRAFT','REQUESTED','DEFERRED','MANAGER_ACCEPTED','IN_PROGRESS','ON_HOLD',
                            'COMPLETED','REJECTED','CANCELLED') NOT NULL DEFAULT 'REQUESTED';

-- 2. work_requests.status_before_hold (only if missing)
SET @has_col = (SELECT COUNT(*) FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'work_requests'
                   AND COLUMN_NAME = 'status_before_hold');
SET @sql = IF(@has_col = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.work_requests
     ADD COLUMN status_before_hold VARCHAR(40) NULL COMMENT ''Restored on resume (item 45)'' AFTER status',
  'SELECT ''work_requests.status_before_hold already there, ALTER skipped'' AS info');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. state + event codes
INSERT INTO alembicdigilabs_Digi_dmap_revamp.workflow_states (entity_type, code, label, is_initial, is_terminal, waiting_on, badge_color, sort_order) VALUES
 ('work_request', 'ON_HOLD', 'On hold', 0, 0, 'manager', 'amber', 55)
ON DUPLICATE KEY UPDATE label = VALUES(label), waiting_on = VALUES(waiting_on), badge_color = VALUES(badge_color), sort_order = VALUES(sort_order);

INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('TASK.HOLD_EXTENDED',         'TASK',         'Task kept on hold (reason, max 3 times)',             'notice', 'audit_logs', 0, 1),
 ('WORK_REQUEST.HELD',          'WORK_REQUEST', 'Project put on hold with its open tasks (reason)',    'notice', 'audit_logs', 0, 1),
 ('WORK_REQUEST.RESUMED',       'WORK_REQUEST', 'Project resumed with the tasks its hold stopped',     'info',   'audit_logs', 0, 1),
 ('WORK_REQUEST.HOLD_EXTENDED', 'WORK_REQUEST', 'Project kept on hold (reason, max 3 times)',          'notice', 'audit_logs', 0, 1)
ON DUPLICATE KEY UPDATE description = VALUES(description), severity = VALUES(severity), notify = VALUES(notify);

-- 4. workflow steps (13)
INSERT INTO alembicdigilabs_Digi_dmap_revamp.workflow_transitions
 (entity_type, transition_code, from_state, to_state, permission_code, actor_kind, requires_reason, notify_target, audit_event_code, description)
VALUES
 ('work_request', 'hold',      'MANAGER_ACCEPTED',  'ON_HOLD',           'task.hold',           'manager', 1, 'all_parties', 'WORK_REQUEST.HELD',          'Holds every open task too (item 45)'),
 ('work_request', 'hold',      'IN_PROGRESS',       'ON_HOLD',           'task.hold',           'manager', 1, 'all_parties', 'WORK_REQUEST.HELD',          'Holds every open task too (item 45)'),
 ('work_request', 'resume',    'ON_HOLD',           'MANAGER_ACCEPTED',  'task.hold',           'manager', 0, 'all_parties', 'WORK_REQUEST.RESUMED',       'to = status_before_hold; resumes the tasks the hold stopped'),
 ('work_request', 'resume',    'ON_HOLD',           'IN_PROGRESS',       'task.hold',           'manager', 0, 'all_parties', 'WORK_REQUEST.RESUMED',       'to = status_before_hold; resumes the tasks the hold stopped'),
 ('work_request', 'keep_hold', 'ON_HOLD',           'ON_HOLD',           'task.hold',           'manager', 1, 'all_parties', 'WORK_REQUEST.HOLD_EXTENDED', 'Keep on hold after the 30-day check (max 3 times, item 45)'),
 ('work_request', 'cancel',    'ON_HOLD',           'CANCELLED',         'work_request.cancel', 'manager', 1, 'all_parties', 'WORK_REQUEST.CANCELLED',     'Cancels open tasks too'),
 ('task',         'hold',      'MANAGER_REVIEW',    'ON_HOLD',           'task.hold',           'manager', 1, 'all_parties', 'TASK.HELD',                  'item 45: project hold stops every open task'),
 ('task',         'hold',      'PMT_REVIEW',        'ON_HOLD',           'task.hold',           'manager', 1, 'all_parties', 'TASK.HELD',                  'item 45: project hold stops every open task'),
 ('task',         'hold',      'CHANGES_REQUESTED', 'ON_HOLD',           'task.hold',           'manager', 1, 'all_parties', 'TASK.HELD',                  'item 45: project hold stops every open task'),
 ('task',         'resume',    'ON_HOLD',           'MANAGER_REVIEW',    'task.hold',           'manager', 0, 'all_parties', 'TASK.RESUMED',               'to = status_before_hold'),
 ('task',         'resume',    'ON_HOLD',           'PMT_REVIEW',        'task.hold',           'manager', 0, 'all_parties', 'TASK.RESUMED',               'to = status_before_hold'),
 ('task',         'resume',    'ON_HOLD',           'CHANGES_REQUESTED', 'task.hold',           'manager', 0, 'all_parties', 'TASK.RESUMED',               'to = status_before_hold'),
 ('task',         'keep_hold', 'ON_HOLD',           'ON_HOLD',           'task.hold',           'manager', 1, 'all_parties', 'TASK.HOLD_EXTENDED',         'Keep on hold after the 30-day check (max 3 times, item 45)')
ON DUPLICATE KEY UPDATE permission_code = VALUES(permission_code), requires_reason = VALUES(requires_reason), notify_target = VALUES(notify_target),
  audit_event_code = VALUES(audit_event_code), description = VALUES(description);

-- 5. job + settings
INSERT INTO alembicdigilabs_Digi_dmap_revamp.scheduled_jobs (tenant_id, code, description, cron_expression, timezone, is_enabled) VALUES
 (NULL, 'hold_check', 'On hold for 30 days: alert the managers to resume / cancel / keep on hold (item 45)', '15 9 * * 1-6', 'Asia/Kolkata', 1)
ON DUPLICATE KEY UPDATE description = VALUES(description), cron_expression = VALUES(cron_expression), timezone = VALUES(timezone), is_enabled = 1;

INSERT INTO alembicdigilabs_Digi_dmap_revamp.tenant_settings (tenant_id, setting_key, setting_value, description) VALUES
 (1, 'workflow.hold_max_days',       '30', 'Alert when a task / project is on hold this long (item 45)'),
 (1, 'workflow.hold_max_extensions', '3',  'How many times "Keep on hold" may be used per item; then resume or cancel')
ON DUPLICATE KEY UPDATE description = VALUES(description);

-- check: ON_HOLD in status = 1, column = 1, steps = 13, event codes = 4, job = 1, settings = 2
SELECT 'ON_HOLD status' AS item, COUNT(*) AS found FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'work_requests' AND COLUMN_NAME = 'status' AND COLUMN_TYPE LIKE '%ON_HOLD%'
UNION ALL
SELECT 'status_before_hold column', COUNT(*) FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'work_requests' AND COLUMN_NAME = 'status_before_hold'
UNION ALL
SELECT 'hold steps', COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.workflow_transitions
 WHERE (entity_type = 'work_request' AND (transition_code IN ('hold', 'resume', 'keep_hold') OR (transition_code = 'cancel' AND from_state = 'ON_HOLD')))
    OR (entity_type = 'task' AND (transition_code = 'keep_hold' OR (transition_code = 'hold' AND from_state IN ('MANAGER_REVIEW', 'PMT_REVIEW', 'CHANGES_REQUESTED'))
                                  OR (transition_code = 'resume' AND to_state IN ('MANAGER_REVIEW', 'PMT_REVIEW', 'CHANGES_REQUESTED'))))
UNION ALL
SELECT 'event codes', COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types
 WHERE code IN ('TASK.HOLD_EXTENDED', 'WORK_REQUEST.HELD', 'WORK_REQUEST.RESUMED', 'WORK_REQUEST.HOLD_EXTENDED')
UNION ALL
SELECT 'hold_check job', COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.scheduled_jobs WHERE code = 'hold_check' AND is_enabled = 1
UNION ALL
SELECT 'hold settings', COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.tenant_settings
 WHERE tenant_id = 1 AND setting_key IN ('workflow.hold_max_days', 'workflow.hold_max_extensions');
