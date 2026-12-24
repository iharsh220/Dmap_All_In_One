-- =====================================================================
-- D-Map 0.119.0 (item 168): regional + optional holidays, at most 3 optional leaves a year, backup person on a leave.
-- For a database ALREADY IN USE. Run it AFTER 2026-12-23_help_contacts.sql and BEFORE you start the new version.
-- phpMyAdmin > Import (or the SQL tab). It is safe to run it more than once.
-- It ADDS: holidays.kind (every holiday there today stays "regional"), leaves.backup_user_id (empty for every leave
-- there today) and the log event HOLIDAY.IMPORTED. It changes no holiday date, no leave and no user.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. holidays.kind (only when missing)
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'holidays' AND COLUMN_NAME = 'kind') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.holidays ADD COLUMN kind ENUM(''regional'',''optional'') NOT NULL DEFAULT ''regional'' COMMENT ''Item 168: regional = company holiday (no work); optional = any 3 per person per year'' AFTER name, ADD KEY ix_holidays_kind (tenant_id, kind, holiday_date)', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- 2. leaves.backup_user_id (only when missing)
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'leaves' AND COLUMN_NAME = 'backup_user_id') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.leaves ADD COLUMN backup_user_id INT UNSIGNED NULL COMMENT ''Item 168: who covers the work while the person is away (same division)'' AFTER user_id, ADD KEY ix_leaves_backup (backup_user_id), ADD CONSTRAINT fk_leaves_backup FOREIGN KEY (backup_user_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id)', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- 3. log event
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('HOLIDAY.IMPORTED', 'MASTER_DATA', 'Holiday list of a year uploaded from Excel: regional + optional (item 168)', 'notice', 'audit_logs', 0, 0);

-- 4. migration list
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by) VALUES ('migrations/038_holiday_kind_leave_backup.sql', 'e773f9caf98af47ddd4b78cb7aa602a71ea2a5ba7b2b0a0cb5f5730cc036e787', 'phpMyAdmin patch');

-- CHECK: expect kind_column = 1, backup_column = 1, backup_fk = 1, event = 1, migration = 1, optional_holidays = 0 (until the admin uploads the list)
SELECT
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'holidays' AND COLUMN_NAME = 'kind') AS kind_column,
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'leaves' AND COLUMN_NAME = 'backup_user_id') AS backup_column,
  (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'leaves' AND CONSTRAINT_NAME = 'fk_leaves_backup') AS backup_fk,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code = 'HOLIDAY.IMPORTED') AS event,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/038_holiday_kind_leave_backup.sql') AS migration,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.holidays WHERE kind = 'optional') AS optional_holidays;
