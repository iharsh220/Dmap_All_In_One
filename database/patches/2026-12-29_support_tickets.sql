-- =====================================================================
-- D-Map 0.149.0 (item 213): "Report an issue" under Help required (screenshots, ticket number, support page, My issues).
-- For a database ALREADY IN USE. Run it after 2026-12-28_chunk_upload.sql, BEFORE you start the new version.
-- phpMyAdmin > Import (or the SQL tab). It is safe to run it more than once.
-- It ADDS 3 empty tables (support_tickets, support_replies, support_ticket_files) and 4 event codes (SUPPORT.*).
-- It changes no user, no project, no task, no file. The support team = the people picked in Help required + the admins.
-- No email reaches anyone while MAIL_DELIVERY_ENABLED=false (the bell message is still made).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. tables
CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.support_tickets (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id        INT UNSIGNED    NOT NULL,
  public_id        CHAR(36)        NOT NULL COMMENT 'Id in links',
  ticket_no        VARCHAR(30)     NOT NULL COMMENT 'SUP-2026-000001',
  user_id          INT UNSIGNED    NOT NULL COMMENT 'Who reported it',
  description      TEXT            NOT NULL COMMENT 'What goes wrong, in the person''s words',
  urgency          ENUM('blocked','normal') NOT NULL DEFAULT 'normal' COMMENT 'blocked = my work has stopped',
  status           ENUM('OPEN','IN_PROGRESS','RESOLVED') NOT NULL DEFAULT 'OPEN',
  page_path        VARCHAR(500)    NULL COMMENT 'D-Map page where it happened',
  page_title       VARCHAR(200)    NULL,
  context          JSON            NULL COMMENT 'Added by D-Map: app version, browser, screen, role, last error id (never a password or token)',
  reopen_count     SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  last_reply_at    DATETIME(3)     NULL,
  resolved_at      DATETIME(3)     NULL,
  resolved_by      INT UNSIGNED    NULL,
  created_at       DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at       DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_support_tickets_public (public_id),
  UNIQUE KEY uq_support_tickets_no (tenant_id, ticket_no),
  KEY ix_support_tickets_user (user_id, created_at),
  KEY ix_support_tickets_status (tenant_id, status, created_at),
  CONSTRAINT fk_support_tickets_user FOREIGN KEY (user_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id),
  CONSTRAINT fk_support_tickets_resolved_by FOREIGN KEY (resolved_by) REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Item 213: issues reported from D-Map';

CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.support_replies (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id        INT UNSIGNED    NOT NULL,
  ticket_id        BIGINT UNSIGNED NOT NULL,
  user_id          INT UNSIGNED    NOT NULL COMMENT 'Who wrote it / changed the status',
  body             TEXT            NULL,
  status_from      ENUM('OPEN','IN_PROGRESS','RESOLVED') NULL COMMENT 'Set when this row is a status step',
  status_to        ENUM('OPEN','IN_PROGRESS','RESOLVED') NULL,
  from_support     TINYINT(1)      NOT NULL DEFAULT 0 COMMENT '1 = written by the support team',
  created_at       DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_support_replies_ticket (ticket_id, id),
  CONSTRAINT fk_support_replies_ticket FOREIGN KEY (ticket_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.support_tickets (id),
  CONSTRAINT fk_support_replies_user FOREIGN KEY (user_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Item 213: replies and status steps of an issue (append-only)';

CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.support_ticket_files (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id        INT UNSIGNED    NOT NULL,
  ticket_id        BIGINT UNSIGNED NOT NULL,
  public_id        CHAR(36)        NOT NULL,
  original_name    VARCHAR(255)    NOT NULL,
  storage_key      VARCHAR(500)    NOT NULL COMMENT 'Path under UPLOAD_DIR',
  mime_type        VARCHAR(100)    NOT NULL,
  size_bytes       BIGINT UNSIGNED NOT NULL,
  checksum_sha256  CHAR(64)        NOT NULL,
  uploaded_by      INT UNSIGNED    NOT NULL,
  uploaded_at      DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_support_files_public (public_id),
  KEY ix_support_files_ticket (ticket_id),
  CONSTRAINT fk_support_files_ticket FOREIGN KEY (ticket_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.support_tickets (id),
  CONSTRAINT fk_support_files_user FOREIGN KEY (uploaded_by) REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Item 213: screenshots of an issue';

-- 2. event codes
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('SUPPORT.TICKET_CREATED',  'SUPPORT', 'Issue reported from D-Map with screenshots: support team told, the person gets the ticket number (item 213)', 'notice', 'audit_logs', 0, 1),
 ('SUPPORT.TICKET_RECEIVED', 'SUPPORT', 'The person who reported an issue is told: our support team will help you out (item 213)', 'info', 'audit_logs', 0, 1),
 ('SUPPORT.REPLIED',         'SUPPORT', 'Reply on an issue (support team or the person who reported it) (item 213)', 'info', 'audit_logs', 0, 1),
 ('SUPPORT.STATUS_CHANGED',  'SUPPORT', 'Issue status changed: in progress, resolved or reopened (item 213)', 'info', 'audit_logs', 0, 1)
ON DUPLICATE KEY UPDATE category = VALUES(category), description = VALUES(description), severity = VALUES(severity), log_table = VALUES(log_table), notify = VALUES(notify);

-- 3. migration list
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by) VALUES ('migrations/042_support_tickets.sql', '52b81d521d4d748721e39494333c0dbe3aabef45776c391b67e0128c56a7264b', 'phpMyAdmin patch');

-- CHECK: expect tables = 3, events = 4, migration = 1, tickets = 0 (or the issues already reported)
SELECT
  (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME IN ('support_tickets', 'support_replies', 'support_ticket_files')) AS `tables`,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code LIKE 'SUPPORT.%') AS events,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/042_support_tickets.sql') AS migration,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.support_tickets) AS tickets;
