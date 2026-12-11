-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Item 60 (user 2026-12-10): project files expire 60 days after the project ends.
--  - attachments.expired_at (+ index): the file's bytes were deleted; the row stays (name, size, uploader)
--  - work_requests.files_warned_at: the "files expire in 7 days" warning was sent
--  - 3 event codes, the daily job file_expiry (02:20 IST), 3 settings
--  - files.expire_mode starts as 'dry_run': the job ONLY LISTS what it would delete (in scheduled_job_runs.summary).
--    Nothing is deleted until you switch it on (query at the end of this file, commented out).
-- Changes 2 tables (1 new column each); changes no user, no project, no task and no file.
-- Safe to run more than once. Run in phpMyAdmin (SQL tab or Import).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. attachments.expired_at (only if missing)
SET @has_col = (SELECT COUNT(*) FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'attachments' AND COLUMN_NAME = 'expired_at');
SET @sql = IF(@has_col = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.attachments
     ADD COLUMN expired_at DATETIME(3) NULL COMMENT ''Bytes deleted by the file expiry job (item 60); row kept'' AFTER uploaded_at',
  'SELECT ''attachments.expired_at already there, ALTER skipped'' AS info');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. index ix_att_expired (only if missing)
SET @has_ix = (SELECT COUNT(*) FROM information_schema.STATISTICS
                WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'attachments' AND INDEX_NAME = 'ix_att_expired');
SET @sql = IF(@has_ix = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.attachments ADD KEY ix_att_expired (work_request_id, expired_at)',
  'SELECT ''ix_att_expired already there, skipped'' AS info');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. work_requests.files_warned_at (only if missing)
SET @has_col = (SELECT COUNT(*) FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'work_requests' AND COLUMN_NAME = 'files_warned_at');
SET @sql = IF(@has_col = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.work_requests
     ADD COLUMN files_warned_at DATETIME(3) NULL COMMENT ''Files-expire-soon warning sent (item 60); again after a reopen + new end'' AFTER cancelled_at',
  'SELECT ''work_requests.files_warned_at already there, ALTER skipped'' AS info');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by)
VALUES ('migrations/019_file_expiry.sql', '78f8bdfb22e63743d9a3f65a0a278b4f3c82d83409e765ec0f0d4dd9e22d48ad', 'phpMyAdmin patch');

-- 4. event codes
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('ATTACHMENT.EXPIRED',          'ATTACHMENT',   'File bytes deleted N days after the project ended (item 60)', 'notice', 'audit_logs', 0, 0),
 ('ATTACHMENT.FILE_REQUESTED',   'ATTACHMENT',   'Expired file asked for again: managers told (item 60)',       'info',   'audit_logs', 0, 1),
 ('WORK_REQUEST.FILES_EXPIRING', 'WORK_REQUEST', 'Project files expire soon: PMT + managers warned (item 60)',  'notice', 'audit_logs', 0, 1)
ON DUPLICATE KEY UPDATE description = VALUES(description), severity = VALUES(severity), notify = VALUES(notify);

-- 5. daily job + settings (the settings keep their value if they are already there)
INSERT INTO alembicdigilabs_Digi_dmap_revamp.scheduled_jobs (tenant_id, code, description, cron_expression, timezone, is_enabled) VALUES
 (NULL, 'file_expiry', 'Delete project files N days after the project ended + warn 7 days before (item 60)', '20 2 * * *', 'Asia/Kolkata', 1)
ON DUPLICATE KEY UPDATE description = VALUES(description), cron_expression = VALUES(cron_expression), timezone = VALUES(timezone);

INSERT INTO alembicdigilabs_Digi_dmap_revamp.tenant_settings (tenant_id, setting_key, setting_value, description) VALUES
 (1, 'files.expire_days',      '60',                  'Project files are deleted this many days after the project ended (item 60)'),
 (1, 'files.expire_warn_days', '7',                   'Warn the PMT + managers this many days before (item 60)'),
 (1, 'files.expire_mode',      JSON_QUOTE('dry_run'), 'dry_run = only list what would be deleted (job run summary); on = delete (item 60)')
ON DUPLICATE KEY UPDATE description = VALUES(description);

-- check: expired_at = 1, index = 1, files_warned_at = 1, migration = 1, event codes = 3, job = 1, settings = 3
SELECT 'attachments.expired_at' AS item, COUNT(*) AS found FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'attachments' AND COLUMN_NAME = 'expired_at'
UNION ALL
SELECT 'ix_att_expired', COUNT(DISTINCT INDEX_NAME) FROM information_schema.STATISTICS
 WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'attachments' AND INDEX_NAME = 'ix_att_expired'
UNION ALL
SELECT 'work_requests.files_warned_at', COUNT(*) FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'work_requests' AND COLUMN_NAME = 'files_warned_at'
UNION ALL
SELECT 'migration 019', COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/019_file_expiry.sql'
UNION ALL
SELECT 'event codes', COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types
 WHERE code IN ('ATTACHMENT.EXPIRED', 'ATTACHMENT.FILE_REQUESTED', 'WORK_REQUEST.FILES_EXPIRING')
UNION ALL
SELECT 'file_expiry job', COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.scheduled_jobs WHERE code = 'file_expiry' AND is_enabled = 1
UNION ALL
SELECT 'file settings', COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.tenant_settings
 WHERE tenant_id = 1 AND setting_key IN ('files.expire_days', 'files.expire_warn_days', 'files.expire_mode');

-- LATER, after you have checked the dry-run list (Admin > scheduled job runs, job file_expiry, or `npm run files:expiry`),
-- switch deleting ON with this one line (and restart the app, or wait 60 seconds):
-- UPDATE alembicdigilabs_Digi_dmap_revamp.tenant_settings SET setting_value = JSON_QUOTE('on') WHERE tenant_id = 1 AND setting_key = 'files.expire_mode';
