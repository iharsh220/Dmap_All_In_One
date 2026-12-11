-- =====================================================================
-- 019_file_expiry.sql
-- Item 60 (user 2026-12-10): files expire 60 days after the project ends (COMPLETED / CANCELLED / REJECTED).
-- The bytes are deleted from storage by the daily job file_expiry; the attachments row stays (name, size, uploader)
-- with expired_at set. A reopened project counts again from its next end. A file uploaded again later counts from
-- its own upload. work_requests.files_warned_at = when the "files expire in 7 days" warning was sent for this end.
-- =====================================================================

ALTER TABLE attachments
  ADD COLUMN expired_at DATETIME(3) NULL COMMENT 'Bytes deleted by the file expiry job (item 60); row kept' AFTER uploaded_at,
  ADD KEY ix_att_expired (work_request_id, expired_at);

ALTER TABLE work_requests
  ADD COLUMN files_warned_at DATETIME(3) NULL COMMENT 'Files-expire-soon warning sent (item 60); again after a reopen + new end' AFTER cancelled_at;
