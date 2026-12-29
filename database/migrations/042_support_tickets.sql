-- =====================================================================
-- 042_support_tickets.sql
-- Item 213 (user 2026-12-29): "Report an issue" under Help required. A signed-in person tells the support team
-- (the people picked in Help required + the Super Admin) what goes wrong, with up to 3 screenshots. D-Map adds the page,
-- the app version, the device and the last error id by itself. The person gets "Our support team will help you out"
-- with a ticket number (SUP-2026-000001); the support team gets a mail with the screenshots and replies / changes the status.
--   support_tickets       one issue (status OPEN -> IN_PROGRESS -> RESOLVED; the person may reopen within 7 days)
--   support_ticket_files  screenshots (images only), stored under UPLOAD_DIR/t{tenant}/support/...
--   support_replies       replies + status steps, append-only (never edited or deleted)
-- Live DB: patch 2026-12-29_support_tickets.sql.
-- =====================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS support_tickets (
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
  CONSTRAINT fk_support_tickets_user FOREIGN KEY (user_id) REFERENCES users (id),
  CONSTRAINT fk_support_tickets_resolved_by FOREIGN KEY (resolved_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Item 213: issues reported from D-Map';

CREATE TABLE IF NOT EXISTS support_replies (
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
  CONSTRAINT fk_support_replies_ticket FOREIGN KEY (ticket_id) REFERENCES support_tickets (id),
  CONSTRAINT fk_support_replies_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Item 213: replies and status steps of an issue (append-only)';

CREATE TABLE IF NOT EXISTS support_ticket_files (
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
  CONSTRAINT fk_support_files_ticket FOREIGN KEY (ticket_id) REFERENCES support_tickets (id),
  CONSTRAINT fk_support_files_user FOREIGN KEY (uploaded_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Item 213: screenshots of an issue';
