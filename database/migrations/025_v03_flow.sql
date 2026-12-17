-- =====================================================================
-- 025_v03_flow.sql
-- Item 105 (D-Map V03, user 2026-12-16), decisions D-042:
--   1. task_revisions: every round (task = round 1, change = round 2+) keeps its first deadline, how often it moved,
--      the expected deadline (sister vertical) and the number of working days (linked work, deadline set later)
--   2. review_decisions.decision_no: after a cancelled change the requester may decide again on the same work
--   3. submission_corrections: the approver corrects a number of the artist; the submission itself is never changed
--   4. qc_feedback.later_count ("Later" on the QC pop-up), raw_file_requests.seen_at (raw file opened by the requester)
--   5. attachments: a file uploaded BEFORE "Submit work" gets its submission once (empty -> set); after that it is locked as before
-- =====================================================================

SET NAMES utf8mb4;

ALTER TABLE task_revisions
  ADD COLUMN expected_deadline DATE NULL COMMENT 'Wished by the project manager for a sister vertical (item 105)' AFTER deadline,
  ADD COLUMN first_deadline    DATE NULL COMMENT 'The deadline before it was moved the first time; NULL = never moved' AFTER expected_deadline,
  ADD COLUMN deadline_moves    SMALLINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'How often the deadline was moved' AFTER first_deadline,
  ADD COLUMN tat_days          SMALLINT UNSIGNED NULL COMMENT 'Linked work: working days after the work before it is approved' AFTER deadline_moves;

ALTER TABLE review_decisions
  ADD COLUMN decision_no TINYINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '2+ = decided again after the change was cancelled (item 105)' AFTER stage,
  DROP INDEX uq_review_once_per_stage,
  ADD UNIQUE KEY uq_review_once_per_stage (submission_id, stage, decision_no);

CREATE TABLE IF NOT EXISTS submission_corrections (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id       INT UNSIGNED NOT NULL,
  task_id         INT UNSIGNED NOT NULL,
  submission_id   BIGINT UNSIGNED NOT NULL,
  field_code      VARCHAR(60)  NOT NULL COMMENT 'quantity or a metric_definitions.code',
  field_label     VARCHAR(150) NOT NULL,
  old_value       DECIMAL(14,2) NULL,
  new_value       DECIMAL(14,2) NOT NULL,
  reason          VARCHAR(500) NULL,
  corrected_by    INT UNSIGNED NOT NULL,
  corrected_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_subcorr_submission (submission_id, id),
  KEY ix_subcorr_task (task_id),
  CONSTRAINT fk_subcorr_tenant     FOREIGN KEY (tenant_id)     REFERENCES tenants (id),
  CONSTRAINT fk_subcorr_task       FOREIGN KEY (task_id)       REFERENCES tasks (id),
  CONSTRAINT fk_subcorr_submission FOREIGN KEY (submission_id) REFERENCES submissions (id),
  CONSTRAINT fk_subcorr_user       FOREIGN KEY (corrected_by)  REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Item 105: numbers corrected by the approver (the last row per field counts)';

ALTER TABLE qc_feedback
  ADD COLUMN later_count SMALLINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Pressed "Later" on the pop-up (item 105)' AFTER asked_at,
  ADD COLUMN later_at    DATETIME(3) NULL AFTER later_count;

ALTER TABLE raw_file_requests
  ADD COLUMN seen_at DATETIME(3) NULL COMMENT 'The requester opened it: leaves My work (item 105)' AFTER shared_at;

DELIMITER $$
DROP TRIGGER IF EXISTS trg_attachments_bu $$
CREATE TRIGGER trg_attachments_bu BEFORE UPDATE ON attachments FOR EACH ROW
BEGIN
  IF OLD.upload_status = 'UPLOADED' AND (
       NOT (OLD.storage_key <=> NEW.storage_key)
    OR NOT (OLD.checksum_sha256 <=> NEW.checksum_sha256)
    OR NOT (OLD.original_name <=> NEW.original_name)
    OR NOT (OLD.work_request_id <=> NEW.work_request_id)
    OR (OLD.submission_id IS NOT NULL AND NOT (OLD.submission_id <=> NEW.submission_id))) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'uploaded file identity is immutable; upload a new attachment';
  END IF;
END $$
DELIMITER ;
