-- =====================================================================
-- D-Map 0.101.0 (item 144): execution date, scheduled requests, brief received, scenes + voice overs. For a database ALREADY IN USE.
-- Run it BEFORE you start the new version. phpMyAdmin > Import (or the SQL tab). It is safe to run it more than once.
-- It ADDS: 2 empty columns + 1 index on work_requests, 1 empty table (brief_receipts), 4 output numbers, 2 log events, 1 daily job.
-- It changes no user, project, task, change, file or number that is already there.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. new columns + index (only when missing)
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'work_requests' AND COLUMN_NAME = 'execution_date') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.work_requests ADD COLUMN execution_date DATE NULL COMMENT ''The day the requester starts to use the work (item 144)'' AFTER due_date', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'work_requests' AND COLUMN_NAME = 'send_on') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.work_requests ADD COLUMN send_on DATE NULL COMMENT ''Scheduled request: sent to the creative team on this day (item 144)'' AFTER execution_date', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'work_requests' AND INDEX_NAME = 'ix_wr_send_on') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.work_requests ADD KEY ix_wr_send_on (status, send_on)', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- 2. new table
CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.brief_receipts (
  id               INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id        INT UNSIGNED NOT NULL,
  work_request_id  INT UNSIGNED NOT NULL,
  user_id          INT UNSIGNED NOT NULL,
  side             ENUM('manager','lead','artist') NOT NULL,
  received         TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '1 = got the brief, 0 = not yet',
  received_at      DATETIME(3)  NULL,
  answered_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_brief_receipts_person (work_request_id, user_id),
  KEY ix_brief_receipts_user (user_id),
  CONSTRAINT fk_brief_receipts_tenant FOREIGN KEY (tenant_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.tenants (id),
  CONSTRAINT fk_brief_receipts_wr FOREIGN KEY (work_request_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.work_requests (id),
  CONSTRAINT fk_brief_receipts_user FOREIGN KEY (user_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Brief received from the requester, per person (item 144)';

-- 3. output numbers of the video form
INSERT INTO alembicdigilabs_Digi_dmap_revamp.metric_definitions (tenant_id, code, label, value_type, unit, legacy_column, sort_order) VALUES
 (1,'scene_work',  'Scenes',             'boolean', NULL,    NULL, 160),
 (1,'scenes',      'No. of scenes',      'integer', 'count', NULL, 170),
 (1,'voice_over',  'Voice over',         'boolean', NULL,    NULL, 180),
 (1,'voice_overs', 'No. of voice overs', 'integer', 'count', NULL, 190)
ON DUPLICATE KEY UPDATE label = VALUES(label);

-- 4. log events
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('WORK_REQUEST.SCHEDULE_SENT',  'WORK_REQUEST', 'Scheduled request sent on its day (item 144)', 'info', 'audit_logs', 0, 1),
 ('WORK_REQUEST.BRIEF_ANSWERED', 'WORK_REQUEST', 'Brief received from the requester: yes / not yet (item 144)', 'info', 'audit_logs', 0, 0)
ON DUPLICATE KEY UPDATE category = VALUES(category), description = VALUES(description), severity = VALUES(severity), log_table = VALUES(log_table), notify = VALUES(notify);

-- 5. daily job, 08:00 India (platform rows have no tenant, so a second run must not add it twice)
INSERT INTO alembicdigilabs_Digi_dmap_revamp.scheduled_jobs (tenant_id, code, description, cron_expression, timezone, is_enabled)
SELECT NULL, 'scheduled_requests', 'Every day 08:00: send the requests that were scheduled for today (item 144)', '0 8 * * *', 'Asia/Kolkata', 1
  FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.scheduled_jobs WHERE code = 'scheduled_requests');

-- 6. migration list
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by) VALUES ('migrations/027_execution_schedule_brief.sql', 'f0a5f860deac876ccd6038db7b4ab20d74817238097beb31369f520d60d7558a', 'phpMyAdmin patch');

-- CHECK: expect columns_added = 2, table_added = 1, numbers_added = 4, events_added = 2, job_added = 1, migration = 1
SELECT
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'work_requests' AND COLUMN_NAME IN ('execution_date', 'send_on')) AS columns_added,
  (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'brief_receipts') AS table_added,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.metric_definitions WHERE tenant_id = 1 AND code IN ('scene_work', 'scenes', 'voice_over', 'voice_overs')) AS numbers_added,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code IN ('WORK_REQUEST.SCHEDULE_SENT', 'WORK_REQUEST.BRIEF_ANSWERED')) AS events_added,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.scheduled_jobs WHERE code = 'scheduled_requests' AND is_enabled = 1) AS job_added,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/027_execution_schedule_brief.sql') AS migration;
