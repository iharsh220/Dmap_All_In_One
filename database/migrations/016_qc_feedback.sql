-- =====================================================================
-- 016_qc_feedback.sql
-- Item 47 (user 2026-12-09): QC questions about the client after the client (PMT) approves a task.
--   One row per task per role, made PENDING when the PMT first approves the task:
--     cm = the task's manager (tasks.responsible_manager_id), cu = the artist who did the work.
--   The person answers once (ANSWERED). Internal: never shown to the PMT; used in reports.
-- =====================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS qc_feedback (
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
  CONSTRAINT fk_qc_tenant FOREIGN KEY (tenant_id)          REFERENCES tenants (id),
  CONSTRAINT fk_qc_wr     FOREIGN KEY (work_request_id)    REFERENCES work_requests (id),
  CONSTRAINT fk_qc_task   FOREIGN KEY (task_id)            REFERENCES tasks (id),
  CONSTRAINT fk_qc_user   FOREIGN KEY (respondent_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Item 47: QC questions about the client, asked to the manager (CM) and artist (CU); internal';
