-- =====================================================================
-- D-Map 0.79.0: one upload limit of 100 MB a file for everyone (item 111). For a database that is ALREADY IN USE.
-- phpMyAdmin > SQL tab. Safe to run more than once. It changes one setting; no user, project, task or file changes.
-- It can run before or after the new version starts (the screens check 100 MB too).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO alembicdigilabs_Digi_dmap_revamp.tenant_settings (tenant_id, setting_key, setting_value, description)
VALUES (1, 'upload.max_file_mb', '100', 'Max single upload size in MB (item 111: 100 for everyone)')
ON DUPLICATE KEY UPDATE setting_value = '100', description = VALUES(description);

-- CHECK: expect upload_limit_mb = 100
SELECT setting_value AS upload_limit_mb FROM alembicdigilabs_Digi_dmap_revamp.tenant_settings WHERE tenant_id = 1 AND setting_key = 'upload.max_file_mb';
