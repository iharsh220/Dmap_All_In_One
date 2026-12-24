-- =====================================================================
-- 039_keep_signed_in.sql
-- Item 170 (user 2026-12-24): "Keep me signed in on this device" (installed app on a phone / PC, or a browser).
-- A remembered session has a refresh token (only its sha256 is kept in user_sessions.refresh_token_hash, the token itself
-- is an HttpOnly cookie). When the short access token ends (idle 60 min / 12 h), the app gets a new one with it.
--   refresh_expires_at   end of the remembered session: auth.refresh_token_days (90) after the LAST use; NULL = not remembered
--   refresh_prev_hash    the refresh token before the last rotation: used again later = stolen -> the session is closed
--   refresh_rotated_at   when it was last rotated (two tabs refreshing at the same moment within 60 s is not theft)
-- Existing sessions stay as they are (not remembered).
-- =====================================================================

SET NAMES utf8mb4;

ALTER TABLE user_sessions
  ADD COLUMN refresh_prev_hash  CHAR(64)    NULL COMMENT 'Item 170: refresh token before the last rotation (reuse = theft)' AFTER refresh_family,
  ADD COLUMN refresh_rotated_at DATETIME(3) NULL COMMENT 'Item 170: last rotation of the refresh token' AFTER refresh_prev_hash,
  ADD COLUMN refresh_expires_at DATETIME(3) NULL COMMENT 'Item 170: remembered session ends here (renewed at every use); NULL = not remembered' AFTER expires_at,
  ADD KEY ix_user_sessions_refresh_prev (refresh_prev_hash);
