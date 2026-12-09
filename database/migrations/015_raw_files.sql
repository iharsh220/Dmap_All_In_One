-- =====================================================================
-- 015_raw_files.sql
-- Item 49 (user 2026-12-09): raw (source) file on request.
--   1. the manager ticks "Raw file available" when approving / forwarding a task (OFFERED)
--   2. the requester (PMT) answers: yes (REQUESTED) or no (DECLINED); a "no" can still become a yes later
--   3. the artist who did the work, or a manager of the team, uploads the raw files
--      (attachments.purpose = 'raw_file') and / or gives a link, then sends it (SHARED)
-- A side request: the task stays approved / completed, its status and dates never change.
-- One row per task.
-- =====================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS raw_file_requests (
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
  CONSTRAINT fk_raw_file_tenant FOREIGN KEY (tenant_id)       REFERENCES tenants (id),
  CONSTRAINT fk_raw_file_wr     FOREIGN KEY (work_request_id) REFERENCES work_requests (id),
  CONSTRAINT fk_raw_file_task   FOREIGN KEY (task_id)         REFERENCES tasks (id),
  CONSTRAINT fk_raw_file_offer  FOREIGN KEY (offered_by)      REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Item 49: raw file asked for by the requester (side request, task stays as it is)';
