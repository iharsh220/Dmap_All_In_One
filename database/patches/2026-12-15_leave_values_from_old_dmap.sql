-- =====================================================================
-- Patch for an ALREADY IMPORTED database (2026-12-15, before the legacy migration run).
-- The old D-Map has 2 leave values the new app did not know (the migration run stopped on them):
--   leave_type 'Policy' (90 leaves) and inform status 'Same-day Info' (494 leaves).
-- This only ADDS the 2 values to the lists of the leaves table; existing rows keep their values.
-- Changes no user data, no project and no task. Safe to run more than once. phpMyAdmin > SQL tab (or Import).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE alembicdigilabs_Digi_dmap_revamp.leaves
  MODIFY leave_type    ENUM('Unplanned','Planned','Policy') NOT NULL DEFAULT 'Unplanned',
  MODIFY inform_status ENUM('Inform','Not Inform','Same-day Info') NOT NULL DEFAULT 'Inform';

INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by)
VALUES ('migrations/024_leave_values_from_old_dmap.sql', '1282f3ca4f2425dda154897381df9223fe434075c3c0e0d700d220e18b1b5f1a', 'phpMyAdmin patch');

-- CHECK: expect policy = 1, same_day = 1, migration = 1
SELECT
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'leaves'
     AND COLUMN_NAME = 'leave_type' AND COLUMN_TYPE LIKE '%''Policy''%') AS policy,
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'leaves'
     AND COLUMN_NAME = 'inform_status' AND COLUMN_TYPE LIKE '%''Same-day Info''%') AS same_day,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/024_leave_values_from_old_dmap.sql') AS migration;
