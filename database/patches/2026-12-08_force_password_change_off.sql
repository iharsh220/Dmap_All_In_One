-- D-036 (2026-12-08): no forced password change.
-- OPTIONAL. The code already treats a missing row as "off", so login works after the app restart
-- even without this file. Run it in phpMyAdmin only to make the setting visible in tenant_settings.
-- Safe to run more than once. Changes no user and no password.
INSERT INTO tenant_settings (tenant_id, setting_key, setting_value, description)
VALUES (1, 'auth.force_password_change', 'false', 'Force a password change for temporary or expired passwords (D-036: off)')
ON DUPLICATE KEY UPDATE setting_value = 'false', description = VALUES(description);

UPDATE tenant_settings SET description = 'Password age in days (only enforced when auth.force_password_change is true)'
 WHERE tenant_id = 1 AND setting_key = 'auth.password_expiry_days';

SELECT setting_key, setting_value FROM tenant_settings
 WHERE tenant_id = 1 AND setting_key IN ('auth.force_password_change', 'auth.password_expiry_days');
