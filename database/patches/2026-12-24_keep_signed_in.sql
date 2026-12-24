-- =====================================================================
-- D-Map 0.120.0 (item 170): "Keep me signed in on this device" (installed app on phone / PC, or a browser).
-- For a database ALREADY IN USE. Run it AFTER 2026-12-24_holiday_kind_leave_backup.sql and BEFORE you start the new version.
-- phpMyAdmin > Import (or the SQL tab). It is safe to run it more than once.
-- It ADDS 3 columns to user_sessions (empty for every session there today = nobody is signed out by this patch) and sets
-- auth.refresh_token_days to 90 (it was 7 and not used yet; a value you changed yourself is left as it is).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. columns (only when missing)
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'user_sessions' AND COLUMN_NAME = 'refresh_prev_hash') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.user_sessions ADD COLUMN refresh_prev_hash CHAR(64) NULL COMMENT ''Item 170: refresh token before the last rotation (reuse = theft)'' AFTER refresh_family, ADD COLUMN refresh_rotated_at DATETIME(3) NULL COMMENT ''Item 170: last rotation of the refresh token'' AFTER refresh_prev_hash, ADD COLUMN refresh_expires_at DATETIME(3) NULL COMMENT ''Item 170: remembered session ends here (renewed at every use); NULL = not remembered'' AFTER expires_at, ADD KEY ix_user_sessions_refresh_prev (refresh_prev_hash)', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- 2. setting: 90 days without opening D-Map
UPDATE alembicdigilabs_Digi_dmap_revamp.tenant_settings
   SET setting_value = '90', description = 'Item 170: "Keep me signed in": signed out after this many days without opening D-Map (renewed at every use)'
 WHERE tenant_id = 1 AND setting_key = 'auth.refresh_token_days' AND CAST(setting_value AS CHAR) IN ('7', '"7"');
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.tenant_settings (tenant_id, setting_key, setting_value, description)
VALUES (1, 'auth.refresh_token_days', '90', 'Item 170: "Keep me signed in": signed out after this many days without opening D-Map (renewed at every use)');

-- 3. migration list
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by) VALUES ('migrations/039_keep_signed_in.sql', '6a1ca03d39895e9543d94852f971e25db05e5a71ab90d4f38a98884a852d40db', 'phpMyAdmin patch');

-- CHECK: expect columns = 3, remember_days = 90, migration = 1, remembered_sessions = 0 (until people sign in with the tick)
SELECT
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'user_sessions'
      AND COLUMN_NAME IN ('refresh_prev_hash', 'refresh_rotated_at', 'refresh_expires_at')) AS columns,
  (SELECT setting_value FROM alembicdigilabs_Digi_dmap_revamp.tenant_settings WHERE tenant_id = 1 AND setting_key = 'auth.refresh_token_days') AS remember_days,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/039_keep_signed_in.sql') AS migration,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.user_sessions WHERE refresh_expires_at IS NOT NULL) AS remembered_sessions;
