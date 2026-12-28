-- =====================================================================
-- D-Map 0.136.0 (item 191): big files go up and down in parts of 5 MB (a failed part is sent again, not the whole file).
-- For a database ALREADY IN USE. Run it after 2026-12-24_turnaround_times.sql, BEFORE you start the new version.
-- phpMyAdmin > Import (or the SQL tab). It is safe to run it more than once.
-- It ADDS the table upload_sessions (empty), the event codes ATTACHMENT.UPLOAD_STARTED + ATTACHMENT.UPLOAD_CANCELLED and the
-- job upload_cleanup (every hour at :45, deletes unfinished parts after 24 hours). It changes no user, no project, no file.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. table
CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.upload_sessions (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id       INT UNSIGNED    NOT NULL,
  public_id       CHAR(36)        NOT NULL COMMENT 'Upload id the browser uses',
  user_id         INT UNSIGNED    NOT NULL COMMENT 'Only this person may add parts or use the file',
  file_name       VARCHAR(255)    NOT NULL,
  size_bytes      BIGINT UNSIGNED NOT NULL COMMENT 'Whole file',
  chunk_bytes     INT UNSIGNED    NOT NULL COMMENT 'Size of one part (the last one may be smaller)',
  received_bytes  BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Bytes the server has, from the start of the file',
  fingerprint     VARCHAR(400)    NULL COMMENT 'name|size|lastModified from the browser: picks up an unfinished upload',
  status          ENUM('OPEN','COMPLETE','USED','CANCELLED','EXPIRED') NOT NULL DEFAULT 'OPEN'
                  COMMENT 'OPEN = parts coming, COMPLETE = all parts, USED = handed to the upload, CANCELLED / EXPIRED = parts deleted',
  used_at         DATETIME(3)     NULL,
  expires_at      DATETIME(3)     NOT NULL COMMENT 'Unfinished parts are deleted after this',
  created_at      DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at      DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_upload_sessions_public (public_id),
  KEY ix_upload_sessions_user (user_id, status),
  KEY ix_upload_sessions_expiry (status, expires_at),
  CONSTRAINT fk_upload_sessions_user FOREIGN KEY (user_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Item 191: chunked uploads in progress';

-- 2. event codes
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('ATTACHMENT.UPLOAD_STARTED',   'ATTACHMENT', 'Big file upload started in parts, or picked up again (item 191)', 'info', 'audit_logs', 0, 0),
 ('ATTACHMENT.UPLOAD_CANCELLED', 'ATTACHMENT', 'Upload in parts cancelled, its parts deleted (item 191)', 'info', 'audit_logs', 0, 0)
ON DUPLICATE KEY UPDATE description = VALUES(description), severity = VALUES(severity), log_table = VALUES(log_table);

-- 3. job
INSERT INTO alembicdigilabs_Digi_dmap_revamp.scheduled_jobs (tenant_id, code, description, cron_expression, timezone, is_enabled) VALUES
 (NULL, 'upload_cleanup', 'Delete unfinished upload parts after 24 hours, forget upload rows after 30 days (item 191)', '45 * * * *', 'UTC', 1)
ON DUPLICATE KEY UPDATE description = VALUES(description), cron_expression = VALUES(cron_expression), timezone = VALUES(timezone);

-- 4. migration list
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by) VALUES ('migrations/041_upload_sessions.sql', 'd1475a8e9096c64af43cd4185de66f719e4f2c8c8e82387e6a5332a0aaaa5f24', 'phpMyAdmin patch');

-- CHECK: expect table = 1, events = 2, job = 1, migration = 1, sessions = 0
SELECT
  (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'upload_sessions') AS `table`,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code IN ('ATTACHMENT.UPLOAD_STARTED', 'ATTACHMENT.UPLOAD_CANCELLED')) AS events,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.scheduled_jobs WHERE code = 'upload_cleanup' AND is_enabled = 1) AS job,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/041_upload_sessions.sql') AS migration,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.upload_sessions) AS sessions;
