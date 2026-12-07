-- =====================================================================
-- 900_bootstrap_admin.TEMPLATE.sql   (NOT part of the build file)
-- Creates the first tenant administrator so you can log in before the
-- legacy users are migrated. Run it ONCE by hand, after the build file.
--
-- 1. Make a bcrypt hash on your machine (never paste a plain password here):
--      node -e "console.log(require('bcryptjs').hashSync(process.argv[1], 12))" 'YourStrongPassword'
-- 2. Fill the three SET lines below, run the file, then delete your copy.
-- The admin is forced to change the password at first login.
-- =====================================================================
-- COLLATE matters: phpMyAdmin's default (general_ci) clashes with the tables (unicode_ci) in @variable comparisons
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
SET time_zone = '+00:00';   -- all DATETIMEs are UTC (D-009); phpMyAdmin otherwise uses server local time

SET @admin_email = 'someone@alembic.co.in';   -- lower-case; domain must be in auth.allowed_email_domains
SET @admin_name  = 'DMap Administrator';
SET @admin_hash  = '$2a$12$REPLACE_WITH_BCRYPT_HASH';

INSERT INTO users (tenant_id, public_id, user_type, name, email, password_hash, password_algo,
                   status, email_verified_at, must_change_password, password_changed_at)
VALUES (1, UUID(), 'staff', @admin_name, LOWER(@admin_email), @admin_hash, 'bcrypt',
        'active', UTC_TIMESTAMP(3), 1, UTC_TIMESTAMP(3));

SET @admin_id = LAST_INSERT_ID();

INSERT INTO user_role_scopes (tenant_id, user_id, role_id, scope_type, scope_id, grant_reason)
SELECT 1, @admin_id, r.id, 'tenant', 0, 'Bootstrap administrator'
  FROM roles r WHERE r.tenant_id IS NULL AND r.code = 'TENANT_ADMIN';

INSERT INTO audit_logs (tenant_id, event_code, category, action, outcome, severity, actor_type,
                        entity_type, entity_id, metadata, source)
VALUES (1, 'USER.CREATED', 'USER', 'create', 'success', 'notice', 'system', 'user', @admin_id,
        JSON_OBJECT('via', 'bootstrap_admin_template'), 'db_procedure'),
       (1, 'ACCESS.GRANTED', 'ACCESS', 'grant', 'success', 'notice', 'system', 'user', @admin_id,
        JSON_OBJECT('role', 'TENANT_ADMIN', 'scope', 'tenant'), 'db_procedure');
