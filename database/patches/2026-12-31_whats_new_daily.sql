-- =====================================================================
-- D-Map 0.155.0 (item 223): What's new at most once a day + Showcase REMOVED (user 2026-12-31: "showcase nai acha lag raha
-- nikal do ... database se bhi nikaldena").
-- For a database ALREADY IN USE. Run it after 2026-12-30_restore_WR-LEG-2999.sql, BEFORE you start the new version.
-- phpMyAdmin > Import (or the SQL tab). It is safe to run it more than once, with or without the earlier showcase patch.
-- It:
--   1. drops the 5 Showcase tables (if they are there) with the test posts, pictures list, reactions and clicks in them;
--   2. removes the Showcase event codes and the 043_showcase migration line; Showcase bells are cleared (read + cleared);
--      the audit log lines stay (the log can never be deleted: history);
--   3. adds users.whats_new_shown_on (if missing) + the event code WHATS_NEW.SHOWN.
-- It changes no user, no project, no task, no file.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. Showcase tables (children first)
DROP TABLE IF EXISTS alembicdigilabs_Digi_dmap_revamp.showcase_clicks;
DROP TABLE IF EXISTS alembicdigilabs_Digi_dmap_revamp.showcase_reactions;
DROP TABLE IF EXISTS alembicdigilabs_Digi_dmap_revamp.showcase_popups;
DROP TABLE IF EXISTS alembicdigilabs_Digi_dmap_revamp.showcase_media;
DROP TABLE IF EXISTS alembicdigilabs_Digi_dmap_revamp.showcase_posts;

-- 2. Showcase event codes, migration line, bells
DELETE FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code LIKE 'SHOWCASE.%';
DELETE FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/043_showcase.sql';
UPDATE alembicdigilabs_Digi_dmap_revamp.notifications SET read_at = COALESCE(read_at, UTC_TIMESTAMP(3)), cleared_at = COALESCE(cleared_at, UTC_TIMESTAMP(3))
 WHERE event_code LIKE 'SHOWCASE.%';

-- 3. users.whats_new_shown_on (only if missing)
SET @has_col = (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp'
                   AND TABLE_NAME = 'users' AND COLUMN_NAME = 'whats_new_shown_on');
SET @sql = IF(@has_col = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.users
     ADD COLUMN whats_new_shown_on DATE NULL COMMENT ''Item 223: India day the What''''s new popup was last shown (at most once a day)'' AFTER whats_new_seen',
  'SELECT ''users.whats_new_shown_on already there, ALTER skipped'' AS info');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('WHATS_NEW.SHOWN', 'USER', 'What\'s new popup shown (at most once a day) (item 223)', 'info', 'audit_logs', 0, 0)
ON DUPLICATE KEY UPDATE category = VALUES(category), description = VALUES(description), severity = VALUES(severity), log_table = VALUES(log_table), notify = VALUES(notify);

INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by) VALUES ('migrations/043_whats_new_daily.sql', '30cd7e26313d090ca78db93b4a0663a31c9526338b1dcd441f0ac9ec61226f41', 'phpMyAdmin patch');

-- CHECK: expect showcase_tables = 0, showcase_events = 0, old_migration = 0, has_column = 1, whats_new_event = 1, migration = 1, open_showcase_bells = 0
SELECT
  (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME LIKE 'showcase%') AS showcase_tables,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code LIKE 'SHOWCASE.%') AS showcase_events,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/043_showcase.sql') AS old_migration,
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'users' AND COLUMN_NAME = 'whats_new_shown_on') AS has_column,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code = 'WHATS_NEW.SHOWN') AS whats_new_event,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/043_whats_new_daily.sql') AS migration,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.notifications WHERE event_code LIKE 'SHOWCASE.%' AND cleared_at IS NULL) AS open_showcase_bells;
