-- =====================================================================
-- 026_notification_clear.sql
-- Item 103.8 (user 2026-12-17): "Clear" on the bell. The person's bell no longer shows a cleared notification;
-- the row stays (admin, logs, and dedupe_key so the same thing never rings twice).
-- =====================================================================

SET NAMES utf8mb4;

ALTER TABLE notifications
  ADD COLUMN cleared_at DATETIME(3) NULL COMMENT 'The person cleared it from the bell (item 103.8)' AFTER read_at;
