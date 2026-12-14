-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Item 88 (2026-12-14): company holiday calendar. New table holidays (one row per date).
-- A holiday is not a working day: "How planned" lead times skip it, a task cannot start on it,
-- and the daily reminders / alerts / digest do not run on it. Super Admin: Dashboard > Setup > Holidays.
-- Adds 1 table + 2 event codes. Changes no user, no project, no task. Safe to run more than once.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.holidays (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id    INT UNSIGNED NOT NULL,
  holiday_date DATE         NOT NULL,
  name         VARCHAR(120) NOT NULL,
  created_by   INT UNSIGNED NULL,
  created_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_holidays_day (tenant_id, holiday_date),
  CONSTRAINT fk_hol_tenant     FOREIGN KEY (tenant_id)  REFERENCES alembicdigilabs_Digi_dmap_revamp.tenants (id),
  CONSTRAINT fk_hol_created_by FOREIGN KEY (created_by) REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Company holidays (item 88): not working days';

INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by)
VALUES ('migrations/020_holidays.sql', '90f3fddc7bb603fb3dc9bc5786a994d962298dcc39fe98645aea4836cab7a873', 'phpMyAdmin patch');

INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('HOLIDAY.ADDED',   'MASTER_DATA', 'Company holiday added (item 88)',   'notice', 'audit_logs', 0, 0),
 ('HOLIDAY.REMOVED', 'MASTER_DATA', 'Company holiday removed (item 88)', 'notice', 'audit_logs', 0, 0)
ON DUPLICATE KEY UPDATE description = VALUES(description), severity = VALUES(severity), notify = VALUES(notify);

-- check: holidays table 1, migration 1, event codes 2
SELECT (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'holidays') AS holidays_table,
       (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/020_holidays.sql') AS migration,
       (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code IN ('HOLIDAY.ADDED', 'HOLIDAY.REMOVED')) AS event_codes;
