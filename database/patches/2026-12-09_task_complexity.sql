-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Item 46 (user 2026-12-09): asset complexity on every task (Low / Medium / High / Ultra).
--  - required when a manager creates a task; a manager may change it later (logged)
--  - older tasks keep it empty (shown as "Not set")
-- Adds 1 column (tasks.complexity) + 1 log event code. Changes no existing row.
-- Safe to run more than once. Run in phpMyAdmin (SQL tab or Import).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. tasks.complexity (only if missing)
SET @has_col = (SELECT COUNT(*) FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'tasks' AND COLUMN_NAME = 'complexity');
SET @sql = IF(@has_col = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.tasks
     ADD COLUMN complexity ENUM(''low'',''medium'',''high'',''ultra'') NULL
       COMMENT ''Item 46: picked by the manager on create (required for new tasks); NULL = older task'' AFTER quantity',
  'SELECT ''tasks.complexity already there, ALTER skipped'' AS info');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. log event code
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('TASK.COMPLEXITY_CHANGED', 'TASK', 'Task complexity changed by a manager (item 46)', 'info', 'audit_logs', 0, 0)
ON DUPLICATE KEY UPDATE description = VALUES(description), severity = VALUES(severity), notify = VALUES(notify);

-- 3. check: expect 1 and 1
SELECT
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'tasks' AND COLUMN_NAME = 'complexity') AS complexity_column,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code = 'TASK.COMPLEXITY_CHANGED') AS complexity_event;
