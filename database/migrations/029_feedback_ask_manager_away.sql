-- =====================================================================
-- 029_feedback_ask_manager_away.sql
-- Item 146 (user 2026-12-21):
--   feedback_asks.asked_by / ask_note : an admin or manager asked the requester by hand
--     (old migrated work that was never asked by itself)
--   access_covers.cover_type 'manager_away' : a manager taps "Away" and chooses the Creative Lead(s)
--     who act for them until ends_at (at most 7 days). starts_at / ends_at = exact times (UTC);
--     starts_on / ends_on stay filled with the India dates (old rows keep only the dates).
-- =====================================================================

SET NAMES utf8mb4;

ALTER TABLE feedback_asks
  ADD COLUMN asked_by INT UNSIGNED NULL COMMENT 'Admin / manager who asked by hand (item 146); NULL = asked by itself' AFTER asked_at,
  ADD COLUMN ask_note VARCHAR(255) NULL COMMENT 'Message to the requester with a hand-made ask' AFTER asked_by,
  ADD CONSTRAINT fk_feedback_asks_asked_by FOREIGN KEY (asked_by) REFERENCES users (id);

ALTER TABLE access_covers
  MODIFY COLUMN cover_type ENUM('pmt_backup','manager_away') NOT NULL DEFAULT 'pmt_backup',
  ADD COLUMN starts_at DATETIME(3) NULL COMMENT 'manager_away: exact start (UTC)' AFTER ends_on,
  ADD COLUMN ends_at   DATETIME(3) NULL COMMENT 'manager_away: exact end (UTC); "I am back" sets revoked_at' AFTER starts_at,
  ADD KEY ix_access_covers_type (cover_type, cover_user_id, ends_on);
