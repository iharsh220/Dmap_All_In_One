-- =====================================================================
-- Patch: times written by the API before the UTC fix (0.2.2) were IST (+5:30).
-- 1. Shift the admin's password / login times back to UTC (only rows in the future = wrong ones).
-- 2. Revoke every open session of the admin (one token was shared in chat).
-- Safe to run more than once. Restart the API (npm start) with the fixed code first.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
SET time_zone = '+00:00';

UPDATE alembicdigilabs_Digi_dmap_revamp.users
   SET password_changed_at = password_changed_at - INTERVAL 330 MINUTE,
       password_expires_at = password_expires_at - INTERVAL 330 MINUTE
 WHERE id = 1 AND password_changed_at > UTC_TIMESTAMP(3);

UPDATE alembicdigilabs_Digi_dmap_revamp.users
   SET last_login_at = last_login_at - INTERVAL 330 MINUTE
 WHERE id = 1 AND last_login_at > UTC_TIMESTAMP(3);

INSERT INTO alembicdigilabs_Digi_dmap_revamp.auth_events (tenant_id, event_code, outcome, user_id, metadata)
SELECT 1, 'AUTH.SESSION_REVOKED', 'success', 1, JSON_OBJECT('reason', 'token shared outside the app', 'sessions', COUNT(*))
  FROM alembicdigilabs_Digi_dmap_revamp.user_sessions WHERE user_id = 1 AND revoked_at IS NULL HAVING COUNT(*) > 0;

UPDATE alembicdigilabs_Digi_dmap_revamp.user_sessions SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = 'admin_revoked'
 WHERE user_id = 1 AND revoked_at IS NULL;

-- check: times must be in the past (UTC), no open session
SELECT password_changed_at, password_expires_at, last_login_at, UTC_TIMESTAMP(3) AS now_utc FROM alembicdigilabs_Digi_dmap_revamp.users WHERE id = 1;
SELECT COUNT(*) AS open_sessions FROM alembicdigilabs_Digi_dmap_revamp.user_sessions WHERE user_id = 1 AND revoked_at IS NULL;
