-- =====================================================================
-- Patch 2026-12-11: items 61 + 65
-- Database: alembicdigilabs_Digi_dmap_revamp  (phpMyAdmin > SQL tab). Safe to run again.
-- Run it BEFORE the new code is used on this database.
--
-- 1. item 61 "Add task -> Others": a task given to another team may wait without a task type
--    (that team's manager picks it). Same as migration 018_task_type_later.sql. No data changes.
-- 2. item 65 "Wrong kind of work -> move to another team's manager": 1 new log event code.
-- =====================================================================

SET NAMES utf8mb4;

-- 1. tasks.task_type_id may be empty for a short time
ALTER TABLE alembicdigilabs_Digi_dmap_revamp.tasks
  MODIFY task_type_id INT UNSIGNED NULL COMMENT 'NULL only while a task given to another team waits for its manager to pick the type (item 61)';

INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by)
VALUES ('migrations/018_task_type_later.sql', 'db1a602065e1030781e33059b47c393218342d97352fc0c29b2c683b4525be0c', 'phpMyAdmin patch');

-- 2. log event code
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('WORK_REQUEST.TRANSFERRED', 'WORK_REQUEST', 'Request moved to a manager of another division: wrong kind of work (item 65)', 'notice', 'audit_logs', 0, 1)
ON DUPLICATE KEY UPDATE description = VALUES(description), severity = VALUES(severity), notify = VALUES(notify);

-- check: expect task_type_nullable = YES and transfer_event = 1
SELECT
  (SELECT IS_NULLABLE FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'tasks' AND COLUMN_NAME = 'task_type_id') AS task_type_nullable,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code = 'WORK_REQUEST.TRANSFERRED') AS transfer_event;
