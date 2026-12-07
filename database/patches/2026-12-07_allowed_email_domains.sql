-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- 1. Only @alembic.co.in emails may sign in / be registered (legacy rule).
-- 2. Change the bootstrap admin email to an @alembic.co.in address.
-- Safe to run more than once. Run in phpMyAdmin (SQL tab or Import).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
SET time_zone = '+00:00';   -- all DATETIMEs are UTC (D-009); phpMyAdmin otherwise uses server local time

INSERT INTO alembicdigilabs_Digi_dmap_revamp.tenant_settings (tenant_id, setting_key, setting_value, description)
VALUES (1, 'auth.allowed_email_domains', '["alembic.co.in"]', 'Only these email domains may sign in / be registered (legacy rule); [] = any')
ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), description = VALUES(description);

-- ---- 2. admin email: put the real address on the next line -------------
SET @new_email = 'CHANGE_ME@alembic.co.in';

UPDATE alembicdigilabs_Digi_dmap_revamp.users SET email = LOWER(@new_email)
 WHERE id = 1 AND email = 'admin@alembicdigilabs.co.in' AND @new_email NOT LIKE 'CHANGE_ME%';

INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_logs (tenant_id, event_code, category, action, outcome, severity, actor_type,
                           entity_type, entity_id, changed_fields, before_data, after_data, metadata, source)
SELECT 1, 'USER.UPDATED', 'USER', 'update', 'success', 'info', 'system', 'user', 1,
       JSON_ARRAY('email'), JSON_OBJECT('email', 'admin@alembicdigilabs.co.in'), JSON_OBJECT('email', LOWER(@new_email)),
       JSON_OBJECT('via', 'patch 2026-12-07_allowed_email_domains'), 'db_procedure'
  FROM DUAL
 WHERE EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.users WHERE id = 1 AND email = LOWER(@new_email))
   AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.audit_logs
                    WHERE event_code = 'USER.UPDATED' AND entity_type = 'user' AND entity_id = 1
                      AND JSON_UNQUOTE(JSON_EXTRACT(after_data, '$.email')) = LOWER(@new_email));

-- check
SELECT setting_value AS allowed_domains FROM alembicdigilabs_Digi_dmap_revamp.tenant_settings WHERE tenant_id = 1 AND setting_key = 'auth.allowed_email_domains';
SELECT u.id, u.email, u.status, r.code AS role
  FROM alembicdigilabs_Digi_dmap_revamp.users u JOIN alembicdigilabs_Digi_dmap_revamp.user_role_scopes g ON g.user_id = u.id JOIN alembicdigilabs_Digi_dmap_revamp.roles r ON r.id = g.role_id;
