-- =====================================================================
-- D-Map 0.115.0 (item 164): old D-Map work that was never shared with the requester. For a database ALREADY IN USE.
-- Run it AFTER 2026-12-23_push_alerts.sql and BEFORE you start the new version.
-- phpMyAdmin > Import (or the SQL tab). It is safe to run it more than once.
-- It ADDS: 3 columns legacy_closed on tasks, work_requests (projects) and change_requests (0 for every row = no change in what anyone sees).
-- It changes no user, project, task status, change or file. The old-data clean-up itself runs in the legacy migration (part 09, P07).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. column (only when missing)
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'tasks' AND COLUMN_NAME = 'legacy_closed') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.tasks ADD COLUMN legacy_closed TINYINT(1) NOT NULL DEFAULT 0 COMMENT ''Item 164: closed in the old D-Map without the requester (shown as "Closed in old D-Map")'' AFTER is_internal', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- 2. project and change columns (only when missing)
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'work_requests' AND COLUMN_NAME = 'legacy_closed') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.work_requests ADD COLUMN legacy_closed TINYINT(1) NOT NULL DEFAULT 0 COMMENT ''Item 164: closed in the old D-Map, nothing ever shared with the requester (shown as "Closed in old D-Map")'' AFTER status', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'change_requests' AND COLUMN_NAME = 'legacy_closed') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.change_requests ADD COLUMN legacy_closed TINYINT(1) NOT NULL DEFAULT 0 COMMENT ''Item 164: change completed in the old D-Map without sharing it with the requester (shown as "Closed in old D-Map")'' AFTER status', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- 3. migration list
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by) VALUES ('migrations/036_legacy_closed.sql', '9ac0912728db1765e7c7628409deb17348ed59e8aba8e3bbfc20a011d43c1428', 'phpMyAdmin patch');
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by) VALUES ('migrations/037_legacy_closed_projects_changes.sql', '14847887f1e426b3a90f837f9028cc7cb7d83fcebbfe66e6123272707952a314', 'phpMyAdmin patch');

-- CHECK: expect task_column = 1, project_column = 1, change_column = 1, migrations = 2 (closed_rows = 0 until the legacy migration is run again)
SELECT
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'tasks' AND COLUMN_NAME = 'legacy_closed') AS task_column,
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'work_requests' AND COLUMN_NAME = 'legacy_closed') AS project_column,
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'change_requests' AND COLUMN_NAME = 'legacy_closed') AS change_column,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version IN ('migrations/036_legacy_closed.sql', 'migrations/037_legacy_closed_projects_changes.sql')) AS migrations,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.tasks WHERE legacy_closed = 1) AS closed_rows;
