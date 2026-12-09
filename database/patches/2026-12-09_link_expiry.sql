-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- User 2026-12-09: every emailed link (sign-up, forgot password, invite) expires in 30 minutes.
-- Adds 1 tenant setting (change the number later to change the time). No table change.
-- Safe to run more than once. Run in phpMyAdmin (SQL tab or Import).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO alembicdigilabs_Digi_dmap_revamp.tenant_settings (tenant_id, setting_key, setting_value, description) VALUES
 (1, 'auth.link_expiry_minutes', '30', 'Emailed links (sign-up, forgot password, invite) expire after this many minutes')
ON DUPLICATE KEY UPDATE description = VALUES(description);

-- check: 1 row, value 30
SELECT setting_key AS item, setting_value AS found FROM alembicdigilabs_Digi_dmap_revamp.tenant_settings
 WHERE tenant_id = 1 AND setting_key = 'auth.link_expiry_minutes';
