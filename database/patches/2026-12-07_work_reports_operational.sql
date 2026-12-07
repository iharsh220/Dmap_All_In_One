-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Work reports (phase 2f-2, docs/WORK_REPORTS.md): legacy "Operational" work
-- has no division (admin "Operational" vertical) and no task type (fixed list instead):
--   division_id / task_type_id NULL-able, new operational_task, work_type as ENUM,
--   CHECK: exactly one of task_type_id / operational_task.
-- Plus: MANAGER / CREATIVE_LEAD get work_report.create + work_report.manage.
-- Safe to run more than once: the ALTER only runs when operational_task is missing.
-- Run in phpMyAdmin (SQL tab or Import).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

SET @has_col = (SELECT COUNT(*) FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'work_reports'
                   AND COLUMN_NAME = 'operational_task');
SET @sql = IF(@has_col = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.work_reports
     MODIFY division_id  INT UNSIGNED NULL COMMENT ''NULL = admin "Operational" vertical (legacy)'',
     MODIFY task_type_id INT UNSIGNED NULL COMMENT ''NULL for work type Operational (operational_task set instead)'',
     ADD COLUMN operational_task VARCHAR(100) NULL COMMENT ''Operational work: Meeting, MIS Report Creation, PPT Creation, R&D, Coordination'' AFTER task_type_id,
     MODIFY work_type ENUM(''Task'',''Changes'',''Operational'') NOT NULL,
     ADD CONSTRAINT ck_work_reports_task CHECK ((task_type_id IS NULL) <> (operational_task IS NULL))',
  'SELECT ''work_reports already patched, ALTER skipped'' AS info');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Work report API: MANAGER and CREATIVE_LEAD log their own entries (work_report.create) and
-- manage their team's (work_report.manage, division scope). ARTIST already has work_report.create.
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM alembicdigilabs_Digi_dmap_revamp.roles r JOIN alembicdigilabs_Digi_dmap_revamp.permissions p
    ON p.code IN ('work_report.create','work_report.manage') AND r.code IN ('MANAGER','CREATIVE_LEAD')
 WHERE r.tenant_id IS NULL;
