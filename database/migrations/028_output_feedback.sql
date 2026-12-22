-- =====================================================================
-- 028_output_feedback.sql
-- Item 145 (user 2026-12-21):
--   feedback_asks = one feedback the requester still has to give (or gave):
--     kind output  : after the approval of a task or change: "How happy are you with the output?" 1-5 + comment
--     kind project : only the "Later" counter of the project feedback (the answers stay in task_feedback)
--     later_count  : "Later" was pressed this many times (at most 3, then the feedback must be given)
--   task_feedback.recommendation_score = no longer asked, so it may be empty (old answers stay)
-- =====================================================================

SET NAMES utf8mb4;

ALTER TABLE task_feedback MODIFY COLUMN recommendation_score TINYINT UNSIGNED NULL;

CREATE TABLE IF NOT EXISTS feedback_asks (
  id                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id         INT UNSIGNED NOT NULL,
  kind              ENUM('output','project') NOT NULL,
  ask_key           VARCHAR(40)  NOT NULL COMMENT 'output:<revision id> or project:<project id>, so nothing is asked twice',
  work_request_id   INT UNSIGNED NOT NULL,
  task_id           INT UNSIGNED NULL,
  revision_id       INT UNSIGNED NULL,
  change_request_id INT UNSIGNED NULL,
  status            ENUM('PENDING','GIVEN') NOT NULL DEFAULT 'PENDING',
  later_count       TINYINT UNSIGNED NOT NULL DEFAULT 0,
  later_until       DATETIME(3)  NULL COMMENT 'Not shown by itself before this time',
  rating            TINYINT UNSIGNED NULL,
  comments          TEXT         NULL,
  user_id           INT UNSIGNED NULL COMMENT 'Who gave it',
  asked_at          DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  answered_at       DATETIME(3)  NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_feedback_asks_key (ask_key),
  KEY ix_feedback_asks_wr (work_request_id, kind, status),
  KEY ix_feedback_asks_task (task_id),
  CONSTRAINT ck_feedback_asks_rating CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
  CONSTRAINT fk_feedback_asks_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_feedback_asks_wr FOREIGN KEY (work_request_id) REFERENCES work_requests (id),
  CONSTRAINT fk_feedback_asks_task FOREIGN KEY (task_id) REFERENCES tasks (id),
  CONSTRAINT fk_feedback_asks_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Feedback asked from the requester: per approved output, and the Later counter per project (item 145)';
