-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Item 49 (user 2026-12-09): raw file on request.
--  - the manager ticks "Raw file available" when approving; the requester (PMT) is asked yes / no;
--    on yes, the artist who did the work or a manager uploads the raw file / link and sends it
--  - a side request: the task's status and dates never change
-- Adds 1 table (raw_file_requests), 1 file type ('raw_file' on attachments), 4 log event codes.
-- Changes no user, no project, no task, no file. Safe to run more than once. Run in phpMyAdmin.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. new table (only if missing)
CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.raw_file_requests (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id       INT UNSIGNED NOT NULL,
  work_request_id INT UNSIGNED NOT NULL,
  task_id         INT UNSIGNED NOT NULL,
  status          ENUM('OFFERED','DECLINED','REQUESTED','SHARED') NOT NULL DEFAULT 'OFFERED',
  offered_by      INT UNSIGNED NOT NULL,
  offered_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  answered_by     INT UNSIGNED NULL COMMENT 'PMT who said yes / no',
  answered_at     DATETIME(3)  NULL,
  shared_by       INT UNSIGNED NULL COMMENT 'artist or manager who sent the raw file',
  shared_at       DATETIME(3)  NULL,
  link            VARCHAR(1000) NULL COMMENT 'raw file link (drive, etc.)',
  note            VARCHAR(1000) NULL,
  row_version     INT UNSIGNED NOT NULL DEFAULT 1,
  updated_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_raw_file_task (task_id),
  KEY ix_raw_file_wr (work_request_id),
  KEY ix_raw_file_status (tenant_id, status),
  CONSTRAINT fk_raw_file_tenant FOREIGN KEY (tenant_id)       REFERENCES alembicdigilabs_Digi_dmap_revamp.tenants (id),
  CONSTRAINT fk_raw_file_wr     FOREIGN KEY (work_request_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.work_requests (id),
  CONSTRAINT fk_raw_file_task   FOREIGN KEY (task_id)         REFERENCES alembicdigilabs_Digi_dmap_revamp.tasks (id),
  CONSTRAINT fk_raw_file_offer  FOREIGN KEY (offered_by)      REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Item 49: raw file asked for by the requester (side request, task stays as it is)';

-- 2. attachments: file type 'raw_file' (same list as before + raw_file; running it again changes nothing)
ALTER TABLE alembicdigilabs_Digi_dmap_revamp.attachments
  MODIFY COLUMN purpose ENUM('request_brief','submission','change_reference','comment','pmt_upload','avatar','other','raw_file') NOT NULL;

-- 3. log event codes
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('RAW_FILE.OFFERED',   'TASK', 'Manager marked the raw file as available (item 49)', 'info', 'audit_logs', 0, 1),
 ('RAW_FILE.REQUESTED', 'TASK', 'Requester asked for the raw file (item 49)',         'info', 'audit_logs', 0, 1),
 ('RAW_FILE.DECLINED',  'TASK', 'Requester does not need the raw file (item 49)',     'info', 'audit_logs', 0, 0),
 ('RAW_FILE.SHARED',    'TASK', 'Raw file sent to the requester (item 49)',           'info', 'audit_logs', 0, 1)
ON DUPLICATE KEY UPDATE description = VALUES(description), severity = VALUES(severity), notify = VALUES(notify);

-- 4. check: expect raw_file_requests = 1, raw_file in the purpose list, 4 event codes
SELECT
  (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'raw_file_requests') AS raw_file_requests_table,
  (SELECT COLUMN_TYPE LIKE '%raw_file%' FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'attachments' AND COLUMN_NAME = 'purpose') AS raw_file_purpose,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code LIKE 'RAW_FILE.%') AS raw_file_events;
