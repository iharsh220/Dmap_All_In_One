-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Item 101 (user 2026-12-15): "What's new" window after an update, per role (PMT / Manager + Lead / creative team / Super Admin).
--  - users.whats_new_seen: the last version whose What's new the person closed (NULL = never: shows the last 3 releases)
--  - 2 event codes: WHATS_NEW.SEEN (log) and WORK_REQUEST.MANAGER_CHANGED (item 99: the PMT is told the new manager)
-- Changes 1 table (users: 1 new empty column); changes no user data, no project and no task.
-- Safe to run more than once. Run in phpMyAdmin (SQL tab or Import).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. users.whats_new_seen (only if missing)
SET @has_col = (SELECT COUNT(*) FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'users'
                   AND COLUMN_NAME = 'whats_new_seen');
SET @sql = IF(@has_col = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.users
     ADD COLUMN whats_new_seen VARCHAR(20) NULL COMMENT ''Last app version whose What''''s new the person closed (item 101)''',
  'SELECT ''users.whats_new_seen already there, ALTER skipped'' AS info');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. event codes
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('WORK_REQUEST.MANAGER_CHANGED', 'WORK_REQUEST', 'Project handed to a new manager: the PMT is told (item 99)', 'info', 'audit_logs', 0, 1),
 ('WHATS_NEW.SEEN',               'USER',         'The person closed the What''s new window (item 101)',       'info', 'audit_logs', 0, 0)
ON DUPLICATE KEY UPDATE category = VALUES(category), description = VALUES(description), severity = VALUES(severity), notify = VALUES(notify);

-- 3. the build's migration list (so a later full build check sees 022 as applied)
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by)
VALUES ('migrations/022_whats_new.sql', '4688470fd9b4e77dfe29a2dc35227aff6b24786478a1c9775ad4c7b3538fd62a', 'phpMyAdmin patch');

-- CHECK: expect has_column = 1, events = 2, migration = 1
SELECT
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp'
     AND TABLE_NAME = 'users' AND COLUMN_NAME = 'whats_new_seen') AS has_column,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types
     WHERE code IN ('WORK_REQUEST.MANAGER_CHANGED', 'WHATS_NEW.SEEN')) AS events,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/022_whats_new.sql') AS migration;
