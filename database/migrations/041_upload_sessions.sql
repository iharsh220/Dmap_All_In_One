-- =====================================================================
-- 041_upload_sessions.sql
-- Item 191 (user 2026-12-28): "file upload and download me chunks". A big file is sent in parts of 5 MB:
--   POST /uploads (name, size) -> one row here, PUT /uploads/:id/chunk?offset=N (raw bytes) adds a part,
--   then the normal upload route gets header X-Upload-Id instead of the multipart file and runs every check as before.
-- A part that fails is sent again (only that part); a person who picks the same file again within 24 hours goes on
-- from the last part the server has (fingerprint = name + size + last modified of the file in the browser).
-- The parts are written to UPLOAD_DIR/.tmp/<public_id>.chunks; nothing here is a stored file of the app.
-- Job upload_cleanup (seeder 006) deletes unfinished parts after expires_at and forgets rows after 30 days.
-- Live DB: patch 2026-12-28_chunk_upload.sql.
-- =====================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS upload_sessions (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id       INT UNSIGNED    NOT NULL,
  public_id       CHAR(36)        NOT NULL COMMENT 'Upload id the browser uses',
  user_id         INT UNSIGNED    NOT NULL COMMENT 'Only this person may add parts or use the file',
  file_name       VARCHAR(255)    NOT NULL,
  size_bytes      BIGINT UNSIGNED NOT NULL COMMENT 'Whole file',
  chunk_bytes     INT UNSIGNED    NOT NULL COMMENT 'Size of one part (the last one may be smaller)',
  received_bytes  BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Bytes the server has, from the start of the file',
  fingerprint     VARCHAR(400)    NULL COMMENT 'name|size|lastModified from the browser: picks up an unfinished upload',
  status          ENUM('OPEN','COMPLETE','USED','CANCELLED','EXPIRED') NOT NULL DEFAULT 'OPEN'
                  COMMENT 'OPEN = parts coming, COMPLETE = all parts, USED = handed to the upload, CANCELLED / EXPIRED = parts deleted',
  used_at         DATETIME(3)     NULL,
  expires_at      DATETIME(3)     NOT NULL COMMENT 'Unfinished parts are deleted after this',
  created_at      DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at      DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_upload_sessions_public (public_id),
  KEY ix_upload_sessions_user (user_id, status),
  KEY ix_upload_sessions_expiry (status, expires_at),
  CONSTRAINT fk_upload_sessions_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Item 191: chunked uploads in progress';
