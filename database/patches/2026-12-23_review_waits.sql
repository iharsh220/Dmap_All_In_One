-- =====================================================================
-- D-Map 0.112.0 (item 161): shared work must be answered within 7 working days, else D-Map is paused for the requester.
-- For a database ALREADY IN USE. Run it AFTER 2026-12-23_change_requester_check.sql and BEFORE you start the new version.
-- phpMyAdmin > Import (or the SQL tab). It is safe to run it more than once.
-- It ADDS: 1 table review_waits (empty), 3 settings, 2 log events.
-- The start time (review.response_start_at) = the moment this patch runs: work shared before it is never blocked.
-- A second run keeps the first start time. It changes no user, project, task, change or file.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. table
CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.review_waits (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id     INT UNSIGNED NOT NULL,
  task_id       INT UNSIGNED NOT NULL,
  since         DATETIME(3)  NOT NULL COMMENT 'UTC time the work came to the requester (status_history to PMT_REVIEW)',
  extra_days    INT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Working days added by a manager / admin (with reason, logged)',
  paused_at     DATETIME(3)  NULL COMMENT 'When the requester was first blocked for this share (logged once)',
  created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_review_waits_share (task_id, since),
  KEY ix_review_waits_tenant (tenant_id, paused_at),
  CONSTRAINT fk_review_waits_tenant FOREIGN KEY (tenant_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.tenants (id),
  CONSTRAINT fk_review_waits_task   FOREIGN KEY (task_id)   REFERENCES alembicdigilabs_Digi_dmap_revamp.tasks (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Item 161: requester answer window per share';

-- 2. settings (INSERT IGNORE: a second run keeps the values, also the start time)
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.tenant_settings (tenant_id, setting_key, setting_value, description) VALUES
 (1, 'review.response_days',     '7',    'Item 161: working days the requester has to answer shared work; then a window blocks every page'),
 (1, 'review.block_enabled',     'true', 'Item 161: block the requester after review.response_days (false = reminders only)'),
 (1, 'review.response_start_at', JSON_QUOTE(DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%d %H:%i:%s')), 'Item 161: only work shared after this UTC time counts (set once, when the version went live)');

-- 3. log events
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('REVIEW.EXTRA_DAYS_GIVEN', 'REVIEW', 'Manager / admin gave the requester extra working days to answer shared work (item 161)', 'notice', 'audit_logs', 0, 1),
 ('REVIEW.ACCESS_PAUSED',    'REVIEW', 'Requester did not answer shared work in time: D-Map blocked until they answer (item 161)', 'warning', 'audit_logs', 0, 1)
ON DUPLICATE KEY UPDATE category = VALUES(category), description = VALUES(description), severity = VALUES(severity), log_table = VALUES(log_table), is_sensitive = VALUES(is_sensitive), notify = VALUES(notify);

-- 4. migration list
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by) VALUES ('migrations/033_review_waits.sql', 'd915fb692d2a5393016cdab364ea92c77e834870217fd6ebb780f6bcacd7a01f', 'phpMyAdmin patch');

-- CHECK: expect table_added = 1, waits = 0, settings = 3, start_at = the time you ran it (UTC), events = 2, migration = 1
SELECT
  (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'review_waits') AS table_added,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.review_waits) AS waits,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.tenant_settings WHERE tenant_id = 1 AND setting_key IN ('review.response_days','review.block_enabled','review.response_start_at')) AS settings,
  (SELECT setting_value FROM alembicdigilabs_Digi_dmap_revamp.tenant_settings WHERE tenant_id = 1 AND setting_key = 'review.response_start_at') AS start_at,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code IN ('REVIEW.EXTRA_DAYS_GIVEN','REVIEW.ACCESS_PAUSED')) AS events,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/033_review_waits.sql') AS migration;
