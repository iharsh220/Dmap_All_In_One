-- =====================================================================
-- D-Map 0.110.0 (item 159): difficulty (complexity) of each change. For a database ALREADY IN USE.
-- Run it BEFORE you start the new version. phpMyAdmin > Import (or the SQL tab). It is safe to run it more than once.
-- It ADDS: 1 column change_requests.complexity (empty for every change that is there).
-- It changes no user, project, task, change, file or log.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. change_requests.complexity (only when missing)
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'change_requests' AND COLUMN_NAME = 'complexity') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.change_requests ADD COLUMN complexity ENUM(''low'',''medium'',''high'',''ultra'') NULL COMMENT ''Item 159: difficulty of this change round, set by the manager'' AFTER quantity', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- 2. migration list
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by) VALUES ('migrations/031_change_complexity.sql', 'bea7200e43a6520091fee9e47b264c5e5972cded7608666b22ff65dd29467850', 'phpMyAdmin patch');

-- CHECK: expect column_added = 1, changes_with_complexity = 0 (nothing changed), migration = 1
SELECT
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'change_requests' AND COLUMN_NAME = 'complexity') AS column_added,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.change_requests WHERE complexity IS NOT NULL) AS changes_with_complexity,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/031_change_complexity.sql') AS migration;
