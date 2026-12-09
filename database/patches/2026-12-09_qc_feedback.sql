-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Item 47 (user 2026-12-09): QC questions about the client after the client (PMT) approves a task.
--  - asked to the task's manager (CM: 3 questions + comment) and the artist who did it (CU: 4 star questions + comment)
--  - internal: the PMT never sees them; shown on My work until answered; every answer logged
-- Adds 1 table (qc_feedback) + 2 log event codes. Changes no existing row.
-- Safe to run more than once. Run in phpMyAdmin (SQL tab or Import).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. new table (only if missing)
CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.qc_feedback (
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id          INT UNSIGNED NOT NULL,
  work_request_id    INT UNSIGNED NOT NULL,
  task_id            INT UNSIGNED NOT NULL,
  respondent_role    ENUM('cm','cu') NOT NULL COMMENT 'cm = manager, cu = artist',
  respondent_user_id INT UNSIGNED NOT NULL,
  status             ENUM('PENDING','ANSWERED') NOT NULL DEFAULT 'PENDING',
  answers            JSON         NULL COMMENT 'question code -> answer (see backend/src/services/qc.service.js)',
  comment            VARCHAR(2000) NULL,
  asked_at           DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  answered_at        DATETIME(3)  NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_qc_task_role (task_id, respondent_role),
  KEY ix_qc_respondent (respondent_user_id, status),
  KEY ix_qc_wr (work_request_id),
  CONSTRAINT fk_qc_tenant FOREIGN KEY (tenant_id)          REFERENCES alembicdigilabs_Digi_dmap_revamp.tenants (id),
  CONSTRAINT fk_qc_wr     FOREIGN KEY (work_request_id)    REFERENCES alembicdigilabs_Digi_dmap_revamp.work_requests (id),
  CONSTRAINT fk_qc_task   FOREIGN KEY (task_id)            REFERENCES alembicdigilabs_Digi_dmap_revamp.tasks (id),
  CONSTRAINT fk_qc_user   FOREIGN KEY (respondent_user_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Item 47: QC questions about the client, asked to the manager (CM) and artist (CU); internal';

-- 2. log event codes
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('QC.ASKED',    'TASK', 'QC questions about the client asked to the manager / artist (item 47)', 'info', 'audit_logs', 0, 1),
 ('QC.ANSWERED', 'TASK', 'QC questions answered (item 47, internal)',                             'info', 'audit_logs', 0, 0)
ON DUPLICATE KEY UPDATE description = VALUES(description), severity = VALUES(severity), notify = VALUES(notify);

-- 3. check: expect 1 and 2
SELECT
  (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'qc_feedback') AS qc_feedback_table,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code IN ('QC.ASKED', 'QC.ANSWERED')) AS qc_events;
