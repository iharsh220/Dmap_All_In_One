-- =====================================================================
-- D-Map 0.78.0: "Clear" on the notifications + bug fixes of the E2E list. For a database that is ALREADY IN USE.
-- Run it BEFORE you start the new version. phpMyAdmin > Import (or the SQL tab). It is safe to run it more than once.
-- It ADDS: one empty column (notifications.cleared_at), one log event, one setting. It changes no user, project, task, file or notification.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. new column (only when it is missing)
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'notifications' AND COLUMN_NAME = 'cleared_at') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.notifications ADD COLUMN cleared_at DATETIME(3) NULL COMMENT ''The person cleared it from the bell (item 103.8)'' AFTER read_at', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- 2. log event
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('NOTIFICATION.CLEARED', 'NOTIFICATION', 'Bell cleared by the person (the rows stay in the database)', 'info', 'audit_logs', 0, 0)
ON DUPLICATE KEY UPDATE category = VALUES(category), description = VALUES(description), severity = VALUES(severity), log_table = VALUES(log_table);

-- 3. setting: no single reminder about old D-Map work that nobody has touched in this D-Map ('false' brings the reminders back)
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.tenant_settings (tenant_id, setting_key, setting_value, description) VALUES
 (1, 'notify.skip_old_items', 'true', 'No single reminder about old D-Map work that nobody has touched here (B-44)');

-- 4. migration list
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by) VALUES ('migrations/026_notification_clear.sql', '68b608385ab7b3ac6475f02cff48eee2cdc059b154ca133d59501e0d1b5ac952', 'phpMyAdmin patch');

-- CHECK: expect column_added = 1, event_added = 1, setting_added = 1, migration = 1
SELECT
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'notifications' AND COLUMN_NAME = 'cleared_at') AS column_added,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code = 'NOTIFICATION.CLEARED') AS event_added,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.tenant_settings WHERE tenant_id = 1 AND setting_key = 'notify.skip_old_items') AS setting_added,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/026_notification_clear.sql') AS migration;
