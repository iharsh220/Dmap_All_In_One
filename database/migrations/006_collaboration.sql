-- =====================================================================
-- 006_collaboration.sql
-- Comments, attachments, task feedback.
-- Every row carries work_request_id so that scope checks (who may read
-- it) are a single indexed join, and so attachments of old requests are
-- visible to a newly granted manager of the same division.
-- Legacy sources: work_request_documents, task_documents, issue_documents,
-- tasks.comments / issue_assignments.comments, feedbacks.
-- =====================================================================

SET NAMES utf8mb4;

-- Comments are never overwritten: an edit inserts a comment_versions row
-- and updates body + edited_at; hiding sets hidden_* (row stays).
CREATE TABLE IF NOT EXISTS comments (
  id                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id         INT UNSIGNED NOT NULL,
  public_id         CHAR(36)     NOT NULL,
  work_request_id   INT UNSIGNED NOT NULL,
  task_id           INT UNSIGNED NULL,
  revision_id       INT UNSIGNED NULL,
  submission_id     BIGINT UNSIGNED NULL,
  change_request_id INT UNSIGNED NULL,
  review_decision_id BIGINT UNSIGNED NULL,
  parent_comment_id BIGINT UNSIGNED NULL,
  author_user_id    INT UNSIGNED NOT NULL,
  author_role_code  VARCHAR(50)  NULL,
  visibility        ENUM('all_parties','internal') NOT NULL DEFAULT 'all_parties'
                      COMMENT 'internal = creative team only (not shown to PMT)',
  body              TEXT         NOT NULL,
  edit_count        SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  edited_at         DATETIME(3)  NULL,
  hidden_at         DATETIME(3)  NULL,
  hidden_by         INT UNSIGNED NULL,
  hidden_reason     VARCHAR(255) NULL,
  source            ENUM('app','migration') NOT NULL DEFAULT 'app',
  created_at        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_comments_public_id (public_id),
  KEY ix_comments_work_request (work_request_id, created_at),
  KEY ix_comments_task (task_id, created_at),
  KEY ix_comments_submission (submission_id),
  KEY ix_comments_change_request (change_request_id),
  KEY ix_comments_parent (parent_comment_id),
  KEY ix_comments_author (author_user_id, created_at),
  FULLTEXT KEY ft_comments_body (body),
  CONSTRAINT fk_cm_tenant          FOREIGN KEY (tenant_id)          REFERENCES tenants (id),
  CONSTRAINT fk_cm_work_request    FOREIGN KEY (work_request_id)    REFERENCES work_requests (id),
  CONSTRAINT fk_cm_task            FOREIGN KEY (task_id)            REFERENCES tasks (id),
  CONSTRAINT fk_cm_revision        FOREIGN KEY (revision_id)        REFERENCES task_revisions (id),
  CONSTRAINT fk_cm_submission      FOREIGN KEY (submission_id)      REFERENCES submissions (id),
  CONSTRAINT fk_cm_change_request  FOREIGN KEY (change_request_id)  REFERENCES change_requests (id),
  CONSTRAINT fk_cm_review_decision FOREIGN KEY (review_decision_id) REFERENCES review_decisions (id),
  CONSTRAINT fk_cm_parent          FOREIGN KEY (parent_comment_id)  REFERENCES comments (id),
  CONSTRAINT fk_cm_author          FOREIGN KEY (author_user_id)     REFERENCES users (id),
  CONSTRAINT fk_cm_hidden_by       FOREIGN KEY (hidden_by)          REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Threaded comments (legacy kept comments as columns)';

CREATE TABLE IF NOT EXISTS comment_versions (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  comment_id  BIGINT UNSIGNED NOT NULL,
  version_no  SMALLINT UNSIGNED NOT NULL,
  body        TEXT         NOT NULL COMMENT 'Body BEFORE the edit',
  edited_by   INT UNSIGNED NOT NULL,
  edited_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_comment_versions (comment_id, version_no),
  CONSTRAINT fk_cv_comment   FOREIGN KEY (comment_id) REFERENCES comments (id),
  CONSTRAINT fk_cv_edited_by FOREIGN KEY (edited_by)  REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Previous comment bodies (append-only)';

-- Files. Bytes live on disk/object storage under storage_key; never in DB.
CREATE TABLE IF NOT EXISTS attachments (
  id                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id          INT UNSIGNED NOT NULL,
  public_id          CHAR(36)     NOT NULL,
  work_request_id    INT UNSIGNED NOT NULL,
  task_id            INT UNSIGNED NULL,
  revision_id        INT UNSIGNED NULL,
  submission_id      BIGINT UNSIGNED NULL,
  change_request_id  INT UNSIGNED NULL,
  comment_id         BIGINT UNSIGNED NULL,
  purpose            ENUM('request_brief','submission','change_reference','comment','pmt_upload','avatar','other','raw_file') NOT NULL,
  original_name      VARCHAR(255) NOT NULL,
  storage_driver     ENUM('local','s3','azure') NOT NULL DEFAULT 'local',
  storage_key        VARCHAR(700) NOT NULL COMMENT 'Relative path / object key (no absolute host paths)',
  mime_type          VARCHAR(150) NULL,
  size_bytes         BIGINT UNSIGNED NULL,
  checksum_sha256    CHAR(64)     NULL,
  upload_status      ENUM('UPLOADING','UPLOADED','FAILED','QUARANTINED') NOT NULL DEFAULT 'UPLOADING',
  scan_status        ENUM('not_scanned','clean','infected','error') NOT NULL DEFAULT 'not_scanned',
  uploaded_by        INT UNSIGNED NULL,
  uploader_side      ENUM('artist','manager','pmt','admin','system') NOT NULL DEFAULT 'artist',
  shared_with_pmt    TINYINT(1)   NOT NULL DEFAULT 0 COMMENT 'Legacy intimate_client',
  shared_with_pmt_at DATETIME(3)  NULL,
  shared_by          INT UNSIGNED NULL,
  legacy_version     VARCHAR(10)  NULL COMMENT 'Legacy V1/V2 label (migration only)',
  source             ENUM('app','migration') NOT NULL DEFAULT 'app',
  uploaded_at        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at         DATETIME(3)  NULL,
  deleted_by         INT UNSIGNED NULL,
  delete_reason      VARCHAR(255) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_attachments_public_id (public_id),
  KEY ix_att_work_request (work_request_id, purpose),
  KEY ix_att_task (task_id, revision_id),
  KEY ix_att_submission (submission_id),
  KEY ix_att_change_request (change_request_id),
  KEY ix_att_comment (comment_id),
  KEY ix_att_uploader (uploaded_by, uploaded_at),
  KEY ix_att_checksum (tenant_id, checksum_sha256),
  CONSTRAINT fk_att_tenant         FOREIGN KEY (tenant_id)         REFERENCES tenants (id),
  CONSTRAINT fk_att_work_request   FOREIGN KEY (work_request_id)   REFERENCES work_requests (id),
  CONSTRAINT fk_att_task           FOREIGN KEY (task_id)           REFERENCES tasks (id),
  CONSTRAINT fk_att_revision       FOREIGN KEY (revision_id)       REFERENCES task_revisions (id),
  CONSTRAINT fk_att_submission     FOREIGN KEY (submission_id)     REFERENCES submissions (id),
  CONSTRAINT fk_att_change_request FOREIGN KEY (change_request_id) REFERENCES change_requests (id),
  CONSTRAINT fk_att_comment        FOREIGN KEY (comment_id)        REFERENCES comments (id),
  CONSTRAINT fk_att_uploaded_by    FOREIGN KEY (uploaded_by)       REFERENCES users (id),
  CONSTRAINT fk_att_shared_by      FOREIGN KEY (shared_by)         REFERENCES users (id),
  CONSTRAINT fk_att_deleted_by     FOREIGN KEY (deleted_by)        REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: work_request_documents + task_documents + issue_documents';

ALTER TABLE users
  ADD CONSTRAINT fk_users_avatar FOREIGN KEY (avatar_attachment_id) REFERENCES attachments (id);

-- PMT feedback after completion (legacy feedbacks)
CREATE TABLE IF NOT EXISTS task_feedback (
  id                         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id                  INT UNSIGNED NOT NULL,
  task_id                    INT UNSIGNED NOT NULL,
  work_request_id            INT UNSIGNED NOT NULL,
  user_id                    INT UNSIGNED NOT NULL,
  rating_functionality       TINYINT UNSIGNED NOT NULL,
  rating_timeliness          TINYINT UNSIGNED NOT NULL,
  rating_communication       TINYINT UNSIGNED NOT NULL,
  recommendation_score       TINYINT UNSIGNED NOT NULL,
  rating_functionality_comment  TEXT NULL,
  rating_timeliness_comment     TEXT NULL,
  rating_communication_comment  TEXT NULL,
  comments                   TEXT NULL,
  question                   TEXT NULL,
  created_at                 DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at                 DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at                 DATETIME(3) NULL,
  PRIMARY KEY (id),
  KEY ix_tf_task (task_id),
  KEY ix_tf_user (user_id),
  KEY ix_tf_work_request (work_request_id),
  CONSTRAINT ck_tf_ratings CHECK (rating_functionality BETWEEN 1 AND 5
                              AND rating_timeliness BETWEEN 1 AND 5
                              AND rating_communication BETWEEN 1 AND 5
                              AND recommendation_score BETWEEN 0 AND 10),
  CONSTRAINT fk_tf_tenant       FOREIGN KEY (tenant_id)       REFERENCES tenants (id),
  CONSTRAINT fk_tf_task         FOREIGN KEY (task_id)         REFERENCES tasks (id),
  CONSTRAINT fk_tf_work_request FOREIGN KEY (work_request_id) REFERENCES work_requests (id),
  CONSTRAINT fk_tf_user         FOREIGN KEY (user_id)         REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: feedbacks';
