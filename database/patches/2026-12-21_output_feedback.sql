-- =====================================================================
-- D-Map 0.102.0 (item 145): feedback on every approved task or change, "Later" 3 times. For a database ALREADY IN USE.
-- Run it BEFORE you start the new version. phpMyAdmin > Import (or the SQL tab). It is safe to run it more than once.
-- It ADDS: 1 empty table (feedback_asks), 1 log event. It lets task_feedback.recommendation_score be empty (the question is no longer asked).
-- It changes no user, project, task, change, file or feedback that is already there.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. the 0-10 answer may be empty; old answers stay
ALTER TABLE alembicdigilabs_Digi_dmap_revamp.task_feedback MODIFY COLUMN recommendation_score TINYINT UNSIGNED NULL;

-- 2. new table
CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.feedback_asks (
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
  CONSTRAINT fk_feedback_asks_tenant FOREIGN KEY (tenant_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.tenants (id),
  CONSTRAINT fk_feedback_asks_wr FOREIGN KEY (work_request_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.work_requests (id),
  CONSTRAINT fk_feedback_asks_task FOREIGN KEY (task_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.tasks (id),
  CONSTRAINT fk_feedback_asks_user FOREIGN KEY (user_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Feedback asked from the requester: per approved output, and the Later counter per project (item 145)';

-- 3. log event
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('FEEDBACK.POSTPONED', 'FEEDBACK', 'Requester pressed Later on a feedback (at most 3 times, item 145)', 'info', 'audit_logs', 0, 0)
ON DUPLICATE KEY UPDATE category = VALUES(category), description = VALUES(description), severity = VALUES(severity), log_table = VALUES(log_table), notify = VALUES(notify);

-- 4. migration list
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by) VALUES ('migrations/028_output_feedback.sql', 'bb29eb43114adedb7e7edd385648e7a05351cf6697cddcfb556365a6b00c8e12', 'phpMyAdmin patch');

-- CHECK: expect may_be_empty = 1, table_added = 1, event_added = 1, migration = 1
SELECT
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'task_feedback' AND COLUMN_NAME = 'recommendation_score' AND IS_NULLABLE = 'YES') AS may_be_empty,
  (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'feedback_asks') AS table_added,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code = 'FEEDBACK.POSTPONED') AS event_added,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/028_output_feedback.sql') AS migration;
