-- =====================================================================
-- D-Map 0.113.0 (item 162): help tips per page for people new to D-Map. For a database ALREADY IN USE.
-- Run it AFTER 2026-12-23_review_waits.sql and BEFORE you start the new version.
-- phpMyAdmin > Import (or the SQL tab). It is safe to run it more than once.
-- It ADDS: 1 empty column users.help_seen, 1 setting, 1 log event. It changes no user data, project, task or file.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. users.help_seen (only when missing)
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'users' AND COLUMN_NAME = 'help_seen') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.users ADD COLUMN help_seen TEXT NULL COMMENT ''Item 162: JSON list of page keys whose help tips the person has seen'' AFTER whats_new_seen', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- 2. setting (INSERT IGNORE: a second run keeps the value)
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.tenant_settings (tenant_id, setting_key, setting_value, description) VALUES
 (1, 'help.auto_show', 'true', 'Item 162: help tips open by themselves on the first visit of a page (false = only with the ? button)');

-- 3. log event
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('HELP.TIPS_SEEN', 'USER', 'The person finished or skipped the help tips of a page (item 162)', 'info', 'audit_logs', 0, 0)
ON DUPLICATE KEY UPDATE category = VALUES(category), description = VALUES(description), severity = VALUES(severity), log_table = VALUES(log_table), is_sensitive = VALUES(is_sensitive), notify = VALUES(notify);

-- 4. migration list
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by) VALUES ('migrations/034_help_seen.sql', '5cc168bb1ca903c173ef3d3236e3bc2e3ad7174f1244e393c6d8707c9b3f412e', 'phpMyAdmin patch');

-- CHECK: expect column_added = 1, users_with_tips_seen = 0, setting = 1, event = 1, migration = 1
SELECT
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'users' AND COLUMN_NAME = 'help_seen') AS column_added,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.users WHERE help_seen IS NOT NULL) AS users_with_tips_seen,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.tenant_settings WHERE tenant_id = 1 AND setting_key = 'help.auto_show') AS setting,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code = 'HELP.TIPS_SEEN') AS event,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/034_help_seen.sql') AS migration;
