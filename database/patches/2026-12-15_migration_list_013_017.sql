-- =====================================================================
-- Patch for an ALREADY IMPORTED database (2026-12-15, before the legacy migration run).
-- The dry run of `npm run migrate:legacy` said: "the new DB misses 5 migration(s): 013 ... 017".
-- Why: the patches of 2026-12-07 ... 2026-12-10 made these tables but did not write their line in
-- schema_migrations (the build's list of applied migrations). The tables are most likely there already.
--  1. makes each table ONLY if it is missing (CREATE TABLE IF NOT EXISTS; an existing table is not touched)
--  2. writes the 5 lines in schema_migrations (INSERT IGNORE: nothing happens if already there)
-- Changes no user data, no project and no task. Safe to run more than once. phpMyAdmin > SQL tab (or Import).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 013_user_pins: table user_pins
CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.user_pins (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id    INT UNSIGNED NOT NULL,
  user_id      INT UNSIGNED NOT NULL,
  entity_type  ENUM('work_request','task') NOT NULL,
  entity_id    INT UNSIGNED NOT NULL,
  created_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_user_pins (user_id, entity_type, entity_id),
  KEY ix_user_pins_entity (entity_type, entity_id),
  CONSTRAINT fk_user_pins_tenant FOREIGN KEY (tenant_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.tenants (id),
  CONSTRAINT fk_user_pins_user   FOREIGN KEY (user_id)   REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Personal pins: pinned work requests / tasks are listed first for that user';

-- 014_access_covers: table access_covers
CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.access_covers (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id      INT UNSIGNED NOT NULL,
  cover_type     ENUM('pmt_backup') NOT NULL DEFAULT 'pmt_backup',
  absent_user_id INT UNSIGNED NOT NULL COMMENT 'the person on leave',
  cover_user_id  INT UNSIGNED NOT NULL COMMENT 'the backup',
  starts_on      DATE         NOT NULL,
  ends_on        DATE         NOT NULL,
  note           VARCHAR(255) NULL,
  created_by     INT UNSIGNED NOT NULL,
  created_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  revoked_at     DATETIME(3)  NULL,
  revoked_by     INT UNSIGNED NULL,
  PRIMARY KEY (id),
  KEY ix_access_covers_cover (cover_user_id, starts_on, ends_on),
  KEY ix_access_covers_absent (absent_user_id, starts_on, ends_on),
  CONSTRAINT fk_access_covers_tenant FOREIGN KEY (tenant_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.tenants (id),
  CONSTRAINT fk_access_covers_absent FOREIGN KEY (absent_user_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id),
  CONSTRAINT fk_access_covers_cover  FOREIGN KEY (cover_user_id)  REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id),
  CONSTRAINT chk_access_covers_dates CHECK (ends_on >= starts_on),
  CONSTRAINT chk_access_covers_people CHECK (absent_user_id <> cover_user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Leave cover: backup person for a PMT on leave (D-038)';

-- 015_raw_files: table raw_file_requests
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

-- 016_qc_feedback: table qc_feedback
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

-- 017_comment_reads: table comment_reads
CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.comment_reads (
  id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id            INT UNSIGNED NOT NULL,
  user_id              INT UNSIGNED NOT NULL,
  work_request_id      INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '0 = all comments',
  task_id              INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '0 = the whole project thread',
  last_read_comment_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
  updated_at           DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_comment_reads (user_id, work_request_id, task_id),
  CONSTRAINT fk_comment_reads_tenant FOREIGN KEY (tenant_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.tenants (id),
  CONSTRAINT fk_comment_reads_user   FOREIGN KEY (user_id)   REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Comment read markers per user (unread count, item 58)';

INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by) VALUES
 ('migrations/013_user_pins.sql', '46ebbeaca783042cbefdddc1b5277b668688bb95517b2150913340fc58f5172b', 'phpMyAdmin patch'),
 ('migrations/014_access_covers.sql', '149a866c0a80bd896f4a1ebfa9890600624cf9899dd91b46bfe226a4a763b480', 'phpMyAdmin patch'),
 ('migrations/015_raw_files.sql', '512fdf878e672241897761313a2935287cf0703c56faa3090ec35006ee886523', 'phpMyAdmin patch'),
 ('migrations/016_qc_feedback.sql', '8871240c4caabfe6bd2639b81b78440cabc05b1157c6d246edcc7acaeac0d4bc', 'phpMyAdmin patch'),
 ('migrations/017_comment_reads.sql', 'ae7f792fcdf68b1bbd057b22e10970046e83192a7ecfb474a5f71422c693ead7', 'phpMyAdmin patch');

-- CHECK: expect tables = 5, migrations = 5
SELECT
  (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp'
     AND TABLE_NAME IN ('user_pins', 'access_covers', 'raw_file_requests', 'qc_feedback', 'comment_reads')) AS tables_there,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version IN ('migrations/013_user_pins.sql', 'migrations/014_access_covers.sql',
     'migrations/015_raw_files.sql', 'migrations/016_qc_feedback.sql', 'migrations/017_comment_reads.sql')) AS migrations;
