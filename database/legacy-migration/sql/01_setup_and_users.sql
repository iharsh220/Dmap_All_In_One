-- =====================================================================
-- Legacy -> revamp migration, part 01: run bookkeeping + users, field users,
-- division membership, role grants.  (docs/MIGRATION.md)
-- Reads  alembicdigilabs_Digi_dmap         (legacy, never changed)
-- Writes alembicdigilabs_Digi_dmap_revamp  (new)
-- Safe to run again: every insert skips rows that are already migrated
-- (legacy_id_mappings / unique keys).
-- Time rule (checked 2026-12-07, docs/MIGRATION.md "Time zones"):
--   * legacy TIMESTAMP columns (created_at / updated_at of most tables) are real instants:
--     read with time_zone +00:00 they come out in UTC -> copied as they are.
--   * legacy DATETIME columns written by the app (Sequelize) hold UTC until the legacy
--     app switched to timezone '+05:30' (commit 2028ee6, 2026-04-29 morning) and IST after.
--     Values >= @ist_cut ('2026-04-29 08:00:00', safely between the two) get -5:30.
--     (India has no daylight saving, so the offset is fixed.)
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
SET time_zone = '+00:00';
USE alembicdigilabs_Digi_dmap_revamp;
SET @dmap_migration = 1;
SET @ist_cut = '2026-04-29 08:00:00';

-- ---------------------------------------------------------------- run row (one per execution of part 01)
-- an earlier run of this part that stopped half way (error / timeout) is closed as FAILED
UPDATE migration_runs SET status = 'FAILED', finished_at = UTC_TIMESTAMP(3) WHERE status = 'RUNNING' AND source_label = 'alembicdigilabs_Digi_dmap';
INSERT INTO migration_runs (tenant_id, run_uuid, mode, source_label, tool_version, status, operator, started_at)
VALUES (1, UUID(), 'apply', 'alembicdigilabs_Digi_dmap', 'sql-1.0', 'RUNNING', CURRENT_USER(), UTC_TIMESTAMP(3));
SET @run = LAST_INSERT_ID();

-- ---------------------------------------------------------------- pending users (item 138, user 2026-12-21)
-- legacy account_status = 'pending' (registration never finished: no password, never signed in) -> NOT migrated.
-- Only exception: somebody gave them work in the legacy D-Map (project, task, change, leave ...). Without the user that work
-- could not be migrated, so such a user still comes over (as pending) and is reported.
DROP TEMPORARY TABLE IF EXISTS mig_skip_user;
CREATE TEMPORARY TABLE mig_skip_user (id INT NOT NULL PRIMARY KEY)
SELECT lu.id FROM alembicdigilabs_Digi_dmap.users lu
 WHERE lu.account_status = 'pending'
   AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.work_requests x WHERE x.user_id = lu.id)
   AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.work_request_managers x WHERE x.manager_id = lu.id)
   AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.work_request_deferrals x WHERE x.manager_id = lu.id)
   AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.task_assignments x WHERE x.user_id = lu.id)
   AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.issue_assignments x WHERE x.requested_by_user_id = lu.id)
   AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.issue_user_assignments x WHERE x.user_id = lu.id)
   AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.task_review_history x WHERE x.reviewer_id = lu.id)
   AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.feedbacks x WHERE x.user_id = lu.id)
   AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.leaves x WHERE x.user_id = lu.id)
   AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.work_reports x WHERE x.user_id = lu.id)
   AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.master_data_requests x WHERE x.requested_by = lu.id)
   AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.pm_review_reminder_history x WHERE x.user_id = lu.id);

-- Earlier (trial) runs did bring pending users over, and the reset keeps users: remove those copies. A person who finished the
-- registration in the legacy D-Map meanwhile is added again below with the current data (before: stayed pending, no password).
-- Matched by email, not by the id mapping, so a run that stopped half way is also cleaned up by the next one.
-- Kept: anyone set up in the new app (password, sign-in, a role given by an admin, an open link) or already used by work rows.
DROP TEMPORARY TABLE IF EXISTS mig_drop_user;
CREATE TEMPORARY TABLE mig_drop_user (id INT UNSIGNED NOT NULL PRIMARY KEY)
SELECT DISTINCT nu.id FROM alembicdigilabs_Digi_dmap.users lu JOIN users nu ON nu.tenant_id = 1 AND nu.email = LOWER(TRIM(lu.email))
 WHERE (lu.account_status <> 'pending' OR EXISTS (SELECT 1 FROM mig_skip_user sk WHERE sk.id = lu.id))
   AND nu.user_type = 'staff' AND nu.status = 'pending' AND nu.password_hash IS NULL AND nu.last_login_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM user_role_scopes g WHERE g.user_id = nu.id AND g.granted_by IS NOT NULL)
   AND NOT EXISTS (SELECT 1 FROM division_members g WHERE g.user_id = nu.id AND g.added_by IS NOT NULL)
   AND NOT EXISTS (SELECT 1 FROM user_tokens x WHERE x.user_id = nu.id)
   AND NOT EXISTS (SELECT 1 FROM user_sessions x WHERE x.user_id = nu.id)
   AND NOT EXISTS (SELECT 1 FROM password_history x WHERE x.user_id = nu.id)
   AND NOT EXISTS (SELECT 1 FROM work_requests x WHERE x.requester_user_id = nu.id OR x.created_by = nu.id)
   AND NOT EXISTS (SELECT 1 FROM work_request_managers x WHERE x.manager_user_id = nu.id)
   AND NOT EXISTS (SELECT 1 FROM task_assignments x WHERE x.assignee_user_id = nu.id)
   AND NOT EXISTS (SELECT 1 FROM change_requests x WHERE x.requested_by = nu.id)
   AND NOT EXISTS (SELECT 1 FROM review_decisions x WHERE x.reviewer_user_id = nu.id)
   AND NOT EXISTS (SELECT 1 FROM leaves x WHERE x.user_id = nu.id)
   AND NOT EXISTS (SELECT 1 FROM access_covers x WHERE x.absent_user_id = nu.id OR x.cover_user_id = nu.id)
   AND NOT EXISTS (SELECT 1 FROM notifications x WHERE x.recipient_user_id = nu.id);
SET @dropped = (SELECT COUNT(*) FROM mig_drop_user);
DELETE g FROM user_role_scopes g JOIN mig_drop_user d ON d.id = g.user_id;
DELETE g FROM division_members g JOIN mig_drop_user d ON d.id = g.user_id;
DELETE g FROM notification_preferences g JOIN mig_drop_user d ON d.id = g.user_id;
DELETE m FROM legacy_id_mappings m JOIN mig_drop_user d ON d.id = m.target_id WHERE m.tenant_id = 1 AND m.legacy_table = 'users' AND m.target_table = 'users';
-- the database never hard-deletes a user: soft delete, and the email is freed so the person can sign up in the new D-Map
UPDATE users u JOIN mig_drop_user d ON d.id = u.id
   SET u.status = 'inactive', u.deleted_at = UTC_TIMESTAMP(3), u.email = CONCAT('pending-not-migrated-', u.id, '@removed.invalid');

-- ---------------------------------------------------------------- users (staff)
-- matched by email: a user that already exists in the new DB (e.g. the bootstrap admin) is kept, not duplicated
INSERT INTO users (tenant_id, public_id, user_type, name, email, phone, password_hash, password_algo, department_id, job_role_id,
                   designation_id, location_id, status, email_verified_at, last_login_at, failed_login_count, locked_until,
                   password_changed_at, password_expires_at, must_change_password, created_at, updated_at)
SELECT 1, UUID(), 'staff', LEFT(TRIM(lu.name), 150), LOWER(TRIM(lu.email)), NULLIF(TRIM(lu.phone), ''), lu.password,
       IF(lu.password IS NULL, NULL, 'bcrypt'),
       (SELECT id FROM departments WHERE id = lu.department_id), (SELECT id FROM job_roles WHERE id = lu.job_role_id),
       (SELECT id FROM designations WHERE id = lu.designation_id), (SELECT id FROM locations WHERE id = lu.location_id),
       lu.account_status, IF(lu.email_verified_status = 1, lu.created_at, NULL), IF(lu.last_login < @ist_cut, lu.last_login, lu.last_login - INTERVAL 330 MINUTE), LEAST(COALESCE(lu.login_attempts, 0), 65535),
       IF(lu.lock_until < @ist_cut, lu.lock_until, lu.lock_until - INTERVAL 330 MINUTE), IF(lu.password_changed_at < @ist_cut, lu.password_changed_at, lu.password_changed_at - INTERVAL 330 MINUTE),
       IF(lu.password_expires_at < @ist_cut, lu.password_expires_at, lu.password_expires_at - INTERVAL 330 MINUTE), 0, lu.created_at, COALESCE(lu.updated_at, lu.created_at)
  FROM alembicdigilabs_Digi_dmap.users lu
 WHERE NULLIF(TRIM(lu.email), '') IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM mig_skip_user sk WHERE sk.id = lu.id) -- item 138
   AND NOT EXISTS (SELECT 1 FROM users nu WHERE nu.tenant_id = 1 AND nu.email = LOWER(TRIM(lu.email)));

INSERT IGNORE INTO legacy_id_mappings (tenant_id, legacy_table, legacy_id, target_table, target_id, run_id)
SELECT 1, 'users', lu.id, 'users', nu.id, @run
  FROM alembicdigilabs_Digi_dmap.users lu JOIN users nu ON nu.tenant_id = 1 AND nu.email = LOWER(TRIM(lu.email));

-- ---------------------------------------------------------------- users that were already in the new DB (item 184, user 2026-12-24)
-- "users ki sari details nai aayi jaise ki department, job role": the insert above skips a user whose email is already here
-- (earlier run, bootstrap admin, made in the new app), so their details stayed old / empty. Decision: the old D-Map value
-- OVERWRITES on every run: name, phone, department, job role, designation, location, account status.
-- Kept as it is: an empty legacy name; a legacy department / job role / designation / location id that the new master data does
-- not have (reported below). Division + role: the parts further down add the missing ones (nothing is taken away).
-- Logged: one migration_issues row per changed user and run (field_name profile_updated, legacy_value = the changed fields).
DROP TEMPORARY TABLE IF EXISTS mig_user_upd;
CREATE TEMPORARY TABLE mig_user_upd (user_id INT UNSIGNED PRIMARY KEY, legacy_id INT NOT NULL, name VARCHAR(150) NULL, phone VARCHAR(20) NULL,
  department_id INT UNSIGNED NULL, job_role_id INT UNSIGNED NULL, designation_id INT UNSIGNED NULL, location_id INT UNSIGNED NULL,
  status VARCHAR(16) NOT NULL, changed VARCHAR(500) NOT NULL) ENGINE=MEMORY;
INSERT INTO mig_user_upd (user_id, legacy_id, name, phone, department_id, job_role_id, designation_id, location_id, status, changed)
SELECT x.user_id, x.legacy_id, x.name, x.phone, x.department_id, x.job_role_id, x.designation_id, x.location_id, x.status,
       CONCAT_WS(', ', IF(x.name <=> nu.name, NULL, 'name'), IF(x.phone <=> nu.phone, NULL, 'phone'),
                 IF(x.department_id <=> nu.department_id, NULL, 'department'), IF(x.job_role_id <=> nu.job_role_id, NULL, 'job role'),
                 IF(x.designation_id <=> nu.designation_id, NULL, 'designation'), IF(x.location_id <=> nu.location_id, NULL, 'location'),
                 IF(x.status <=> nu.status, NULL, CONCAT('status ', nu.status, ' -> ', x.status)))
  FROM (SELECT nu.id AS user_id, lu.id AS legacy_id,
               COALESCE(NULLIF(LEFT(TRIM(lu.name), 150), ''), nu.name) AS name,
               LEFT(NULLIF(TRIM(lu.phone), ''), 20) AS phone,
               IF(lu.department_id IS NULL, NULL, COALESCE(dp.id, nu.department_id)) AS department_id,
               IF(lu.job_role_id IS NULL, NULL, COALESCE(jr.id, nu.job_role_id)) AS job_role_id,
               IF(lu.designation_id IS NULL, NULL, COALESCE(dg.id, nu.designation_id)) AS designation_id,
               IF(lu.location_id IS NULL, NULL, COALESCE(lc.id, nu.location_id)) AS location_id,
               COALESCE(lu.account_status, nu.status) AS status
          FROM alembicdigilabs_Digi_dmap.users lu
          JOIN legacy_id_mappings m ON m.tenant_id = 1 AND m.legacy_table = 'users' AND m.legacy_id = lu.id AND m.target_table = 'users'
          JOIN users nu ON nu.id = m.target_id AND nu.tenant_id = 1 AND nu.user_type = 'staff' AND nu.deleted_at IS NULL
          LEFT JOIN departments dp ON dp.id = lu.department_id
          LEFT JOIN job_roles jr ON jr.id = lu.job_role_id
          LEFT JOIN designations dg ON dg.id = lu.designation_id
          LEFT JOIN locations lc ON lc.id = lu.location_id
          LEFT JOIN mig_skip_user sk ON sk.id = lu.id
         WHERE sk.id IS NULL) x
  JOIN users nu ON nu.id = x.user_id;
DELETE FROM mig_user_upd WHERE changed = '';

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'users', u.legacy_id, 'info', 'info', 'profile_updated', LEFT(u.changed, 500),
       'User already in the new D-Map: details overwritten from the old D-Map (item 184)', 'mapped_manually'
  FROM mig_user_upd u;

UPDATE users nu JOIN mig_user_upd u ON u.user_id = nu.id
   SET nu.name = u.name, nu.phone = u.phone, nu.department_id = u.department_id, nu.job_role_id = u.job_role_id,
       nu.designation_id = u.designation_id, nu.location_id = u.location_id, nu.status = u.status, nu.updated_at = UTC_TIMESTAMP(3);

-- a legacy id the new master data does not have: the user keeps the current value (reported once per user + field)
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'users', lu.id, 'unmappable', 'warning', f.fld, CAST(f.val AS CHAR),
       CONCAT('Legacy ', REPLACE(f.fld, '_id', ''), ' ', f.val, ' is not in the new master data: the user keeps the current value'), 'pending'
  FROM (SELECT lu2.id, 'department_id' AS fld, lu2.department_id AS val FROM alembicdigilabs_Digi_dmap.users lu2 LEFT JOIN departments d ON d.id = lu2.department_id WHERE lu2.department_id IS NOT NULL AND d.id IS NULL
        UNION ALL SELECT lu2.id, 'job_role_id', lu2.job_role_id FROM alembicdigilabs_Digi_dmap.users lu2 LEFT JOIN job_roles d ON d.id = lu2.job_role_id WHERE lu2.job_role_id IS NOT NULL AND d.id IS NULL
        UNION ALL SELECT lu2.id, 'designation_id', lu2.designation_id FROM alembicdigilabs_Digi_dmap.users lu2 LEFT JOIN designations d ON d.id = lu2.designation_id WHERE lu2.designation_id IS NOT NULL AND d.id IS NULL
        UNION ALL SELECT lu2.id, 'location_id', lu2.location_id FROM alembicdigilabs_Digi_dmap.users lu2 LEFT JOIN locations d ON d.id = lu2.location_id WHERE lu2.location_id IS NOT NULL AND d.id IS NULL) f
  JOIN alembicdigilabs_Digi_dmap.users lu ON lu.id = f.id
  JOIN legacy_id_mappings m ON m.tenant_id = 1 AND m.legacy_table = 'users' AND m.legacy_id = lu.id AND m.target_table = 'users'
  LEFT JOIN migration_issues mi ON mi.legacy_table = 'users' AND mi.legacy_id = lu.id AND mi.field_name = f.fld
 WHERE mi.id IS NULL;
DROP TEMPORARY TABLE IF EXISTS mig_user_upd;

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'users', lu.id, 'invalid_value', 'warning', 'email', LEFT(lu.email, 500),
       'Email outside the allowed domain (alembic.co.in): the user is migrated but cannot sign in until the email is changed', 'pending'
  FROM alembicdigilabs_Digi_dmap.users lu
 WHERE LOWER(TRIM(lu.email)) NOT LIKE '%@alembic.co.in'
   AND EXISTS (SELECT 1 FROM legacy_id_mappings m WHERE m.tenant_id = 1 AND m.legacy_table = 'users' AND m.legacy_id = lu.id AND m.target_table = 'users')
   AND NOT EXISTS (SELECT 1 FROM migration_issues mi WHERE mi.legacy_table = 'users' AND mi.legacy_id = lu.id AND mi.field_name = 'email');

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'users', lu.id, 'info', 'info', 'password', NULL, 'No password in legacy (pending registration): send an invite link after go-live', 'pending'
  FROM alembicdigilabs_Digi_dmap.users lu
 WHERE lu.password IS NULL
   AND EXISTS (SELECT 1 FROM legacy_id_mappings m WHERE m.tenant_id = 1 AND m.legacy_table = 'users' AND m.legacy_id = lu.id AND m.target_table = 'users')
   AND NOT EXISTS (SELECT 1 FROM migration_issues mi WHERE mi.legacy_table = 'users' AND mi.legacy_id = lu.id AND mi.field_name = 'password');

-- item 138: say which users were left out (the count in part 99 is explained by these rows), and which pending ones still came over
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'users', lu.id, 'info', 'info', 'account_status', 'pending',
       'Registration was never finished in the old D-Map (pending): user not migrated. They can sign up in the new D-Map', 'skipped'
  FROM alembicdigilabs_Digi_dmap.users lu JOIN mig_skip_user sk ON sk.id = lu.id
 WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings m WHERE m.tenant_id = 1 AND m.legacy_table = 'users' AND m.legacy_id = lu.id AND m.target_table = 'users')
   AND NOT EXISTS (SELECT 1 FROM migration_issues mi WHERE mi.legacy_table = 'users' AND mi.legacy_id = lu.id AND mi.field_name = 'account_status');
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'users', lu.id, 'info', 'warning', 'account_status', 'pending',
       'Pending user, but the old D-Map has work in their name: migrated as pending, so that work is not lost', 'pending'
  FROM alembicdigilabs_Digi_dmap.users lu
 WHERE lu.account_status = 'pending' AND NOT EXISTS (SELECT 1 FROM mig_skip_user sk WHERE sk.id = lu.id)
   AND NOT EXISTS (SELECT 1 FROM migration_issues mi WHERE mi.legacy_table = 'users' AND mi.legacy_id = lu.id AND mi.field_name = 'account_status');

-- ---------------------------------------------------------------- field users (legacy sales) -> users(field) + field_profiles
-- legacy field users log in with SAP / employee code; a missing email gets a technical placeholder (reported)
INSERT INTO users (tenant_id, public_id, user_type, name, email, phone, password_hash, password_algo, status, last_login_at,
                   failed_login_count, locked_until, password_changed_at, password_expires_at, must_change_password, created_at, updated_at)
SELECT 1, UUID(), 'field', LEFT(TRIM(s.emp_name), 150),
       COALESCE(NULLIF(LOWER(TRIM(s.email_id)), ''), CONCAT('field-', s.sap_code, '@field.invalid')),
       NULLIF(TRIM(s.mobile_number), ''),
       -- legacy compared field passwords in plain text: never copied; these users get an invite / reset link
       NULL, NULL, s.account_status, IF(s.last_login < @ist_cut, s.last_login, s.last_login - INTERVAL 330 MINUTE), LEAST(COALESCE(s.login_attempts, 0), 65535),
       IF(s.lock_until < @ist_cut, s.lock_until, s.lock_until - INTERVAL 330 MINUTE), NULL, NULL, 1,
       s.created_at, COALESCE(s.updated_at, s.created_at)
  FROM alembicdigilabs_Digi_dmap.sales s
 WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings m WHERE m.tenant_id = 1 AND m.legacy_table = 'sales' AND m.legacy_id = s.id AND m.target_table = 'users')
   -- two legacy rows with the same email: only the first becomes a user (the other is reported below)
   AND s.id = (SELECT MIN(s2.id) FROM alembicdigilabs_Digi_dmap.sales s2
                WHERE COALESCE(NULLIF(LOWER(TRIM(s2.email_id)), ''), CONCAT('field-', s2.sap_code, '@field.invalid'))
                    = COALESCE(NULLIF(LOWER(TRIM(s.email_id)), ''), CONCAT('field-', s.sap_code, '@field.invalid')))
   AND NOT EXISTS (SELECT 1 FROM users nu WHERE nu.tenant_id = 1
                    AND nu.email = COALESCE(NULLIF(LOWER(TRIM(s.email_id)), ''), CONCAT('field-', s.sap_code, '@field.invalid')));

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'sales', s.id, 'duplicate', 'warning', 'email_id', LEFT(s.email_id, 500),
       'Field user email already used (by a staff user or another field row): field profile not created', 'pending'
  FROM alembicdigilabs_Digi_dmap.sales s
  JOIN users nu ON nu.tenant_id = 1 AND nu.email = LOWER(TRIM(s.email_id))
 WHERE (nu.user_type <> 'field'
        OR s.id <> (SELECT MIN(s2.id) FROM alembicdigilabs_Digi_dmap.sales s2 WHERE LOWER(TRIM(s2.email_id)) = LOWER(TRIM(s.email_id))))
   AND NOT EXISTS (SELECT 1 FROM migration_issues mi WHERE mi.legacy_table = 'sales' AND mi.legacy_id = s.id AND mi.field_name = 'email_id');

INSERT IGNORE INTO legacy_id_mappings (tenant_id, legacy_table, legacy_id, target_table, target_id, run_id)
SELECT 1, 'sales', s.id, 'users', nu.id, @run
  FROM alembicdigilabs_Digi_dmap.sales s
  JOIN users nu ON nu.tenant_id = 1 AND nu.user_type = 'field'
   AND nu.email = COALESCE(NULLIF(LOWER(TRIM(s.email_id)), ''), CONCAT('field-', s.sap_code, '@field.invalid'))
 WHERE s.id = (SELECT MIN(s2.id) FROM alembicdigilabs_Digi_dmap.sales s2
                WHERE COALESCE(NULLIF(LOWER(TRIM(s2.email_id)), ''), CONCAT('field-', s2.sap_code, '@field.invalid'))
                    = COALESCE(NULLIF(LOWER(TRIM(s.email_id)), ''), CONCAT('field-', s.sap_code, '@field.invalid')));

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'sales', s.id, 'info', 'info', 'password', NULL,
       'Field user password was stored in plain text in legacy and is not migrated: send a set-password link (field login decision pending)', 'pending'
  FROM alembicdigilabs_Digi_dmap.sales s
 WHERE NOT EXISTS (SELECT 1 FROM migration_issues mi WHERE mi.legacy_table = 'sales' AND mi.legacy_id = s.id AND mi.field_name = 'password');

INSERT INTO field_profiles (user_id, tenant_id, emp_code, sap_code, field_level, hq, region, zone, division_id, am_sap_code, rm_sap_code, zm_sap_code, created_at)
SELECT m.target_id, 1, CAST(s.emp_code AS CHAR), CAST(s.sap_code AS CHAR),
       IF(UPPER(TRIM(s.level)) IN ('MR','AM','RM','ZM','NSM','HO'), UPPER(TRIM(s.level)), 'OTHER'),
       NULLIF(TRIM(s.hq), ''), NULLIF(TRIM(s.region), ''), NULLIF(TRIM(s.zone), ''), (SELECT id FROM divisions WHERE id = s.division_id),
       NULLIF(CAST(s.am_sapcode AS CHAR), '0'), NULLIF(CAST(s.rm_sapcode AS CHAR), '0'), NULLIF(CAST(s.zm_sapcode AS CHAR), '0'), s.created_at
  FROM alembicdigilabs_Digi_dmap.sales s
  JOIN legacy_id_mappings m ON m.tenant_id = 1 AND m.legacy_table = 'sales' AND m.legacy_id = s.id AND m.target_table = 'users'
 WHERE NOT EXISTS (SELECT 1 FROM field_profiles fp WHERE fp.user_id = m.target_id);

INSERT INTO user_role_scopes (tenant_id, user_id, role_id, scope_type, scope_id, grant_reason, valid_from)
SELECT 1, fp.user_id, r.id, 'division', fp.division_id, 'migrated from legacy sales', fp.created_at
  FROM field_profiles fp JOIN roles r ON r.tenant_id IS NULL AND r.code = 'FIELD_USER'
 WHERE fp.division_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM user_role_scopes g WHERE g.user_id = fp.user_id AND g.role_id = r.id AND g.scope_type = 'division'
                    AND g.scope_id = fp.division_id AND g.revoked_at IS NULL);

-- ---------------------------------------------------------------- division membership (legacy user_divisions)
-- first legacy row per user = primary division
INSERT INTO division_members (tenant_id, user_id, division_id, is_primary, valid_from, created_at)
SELECT 1, m.target_id, ud.division_id,
       ud.id = (SELECT MIN(x.id) FROM alembicdigilabs_Digi_dmap.user_divisions x WHERE x.user_id = ud.user_id),
       COALESCE(ud.created_at, UTC_TIMESTAMP(3)), COALESCE(ud.created_at, UTC_TIMESTAMP(3))
  FROM alembicdigilabs_Digi_dmap.user_divisions ud
  JOIN legacy_id_mappings m ON m.tenant_id = 1 AND m.legacy_table = 'users' AND m.legacy_id = ud.user_id AND m.target_table = 'users'
  JOIN divisions d ON d.id = ud.division_id
 WHERE ud.id = (SELECT MIN(y.id) FROM alembicdigilabs_Digi_dmap.user_divisions y WHERE y.user_id = ud.user_id AND y.division_id = ud.division_id)
   AND NOT EXISTS (SELECT 1 FROM division_members dm WHERE dm.user_id = m.target_id AND dm.division_id = ud.division_id AND dm.valid_to IS NULL);

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'user_divisions', ud.id, 'orphan', 'warning', 'division_id', CAST(ud.division_id AS CHAR), 'Division or user not found: membership skipped', 'skipped'
  FROM alembicdigilabs_Digi_dmap.user_divisions ud
 WHERE (NOT EXISTS (SELECT 1 FROM divisions d WHERE d.id = ud.division_id)
        OR NOT EXISTS (SELECT 1 FROM legacy_id_mappings m WHERE m.tenant_id = 1 AND m.legacy_table = 'users' AND m.legacy_id = ud.user_id))
   AND NOT EXISTS (SELECT 1 FROM mig_skip_user sk WHERE sk.id = ud.user_id)
   AND NOT EXISTS (SELECT 1 FROM migration_issues mi WHERE mi.legacy_table = 'user_divisions' AND mi.legacy_id = ud.id);

-- ---------------------------------------------------------------- role grants from the legacy job role (docs/MIGRATION.md)
-- 1 Super Admin -> TENANT_ADMIN (tenant scope); 2 Creative Manager -> MANAGER, 3 Creative Lead -> CREATIVE_LEAD,
-- 4 Creative User -> ARTIST, 5-22 (marketing, medical, legal ...) -> PMT, each on every division of the user
INSERT INTO user_role_scopes (tenant_id, user_id, role_id, scope_type, scope_id, grant_reason, valid_from)
SELECT 1, m.target_id, r.id, 'tenant', 0, 'migrated from legacy job role Super Admin', COALESCE(lu.created_at, UTC_TIMESTAMP(3))
  FROM alembicdigilabs_Digi_dmap.users lu
  JOIN legacy_id_mappings m ON m.tenant_id = 1 AND m.legacy_table = 'users' AND m.legacy_id = lu.id AND m.target_table = 'users'
  JOIN roles r ON r.tenant_id IS NULL AND r.code = 'TENANT_ADMIN'
 WHERE lu.job_role_id = 1
   AND NOT EXISTS (SELECT 1 FROM user_role_scopes g WHERE g.user_id = m.target_id AND g.role_id = r.id AND g.revoked_at IS NULL);

INSERT INTO user_role_scopes (tenant_id, user_id, role_id, scope_type, scope_id, grant_reason, valid_from)
SELECT 1, dm.user_id, r.id, 'division', dm.division_id, CONCAT('migrated from legacy job role ', lu.job_role_id), dm.valid_from
  FROM alembicdigilabs_Digi_dmap.users lu
  JOIN legacy_id_mappings m ON m.tenant_id = 1 AND m.legacy_table = 'users' AND m.legacy_id = lu.id AND m.target_table = 'users'
  JOIN division_members dm ON dm.user_id = m.target_id AND dm.valid_to IS NULL
  JOIN roles r ON r.tenant_id IS NULL AND r.code = CASE WHEN lu.job_role_id = 2 THEN 'MANAGER' WHEN lu.job_role_id = 3 THEN 'CREATIVE_LEAD'
                                                         WHEN lu.job_role_id = 4 THEN 'ARTIST' WHEN lu.job_role_id BETWEEN 5 AND 22 THEN 'PMT' END
 WHERE NOT EXISTS (SELECT 1 FROM user_role_scopes g WHERE g.user_id = dm.user_id AND g.role_id = r.id AND g.scope_type = 'division'
                    AND g.scope_id = dm.division_id AND g.revoked_at IS NULL);

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'users', lu.id, 'unmappable', 'warning', 'job_role_id', CAST(lu.job_role_id AS CHAR),
       'User has no role in the new system (no division, or unknown job role): give access in Admin > Users', 'pending'
  FROM alembicdigilabs_Digi_dmap.users lu
  JOIN legacy_id_mappings m ON m.tenant_id = 1 AND m.legacy_table = 'users' AND m.legacy_id = lu.id AND m.target_table = 'users'
 WHERE lu.account_status = 'active'
   AND NOT EXISTS (SELECT 1 FROM user_role_scopes g WHERE g.user_id = m.target_id AND g.revoked_at IS NULL)
   AND NOT EXISTS (SELECT 1 FROM migration_issues mi WHERE mi.legacy_table = 'users' AND mi.legacy_id = lu.id AND mi.field_name = 'job_role_id');

-- ---------------------------------------------------------------- finish
UPDATE migration_runs
   SET status = 'SUCCEEDED', finished_at = UTC_TIMESTAMP(3),
       summary = JSON_OBJECT(
         'users',            (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'users'),
         'pending_not_migrated', (SELECT COUNT(*) FROM migration_issues WHERE legacy_table = 'users' AND field_name = 'account_status' AND resolution = 'skipped'),
         'old_pending_copies_removed', @dropped,
         'field_users',      (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'sales' AND target_table = 'users'),
         'division_members', (SELECT COUNT(*) FROM division_members WHERE tenant_id = 1 AND valid_to IS NULL),
         'role_grants',      (SELECT COUNT(*) FROM user_role_scopes WHERE tenant_id = 1 AND revoked_at IS NULL),
         'issues_this_run',  (SELECT COUNT(*) FROM migration_issues WHERE run_id = @run))
 WHERE id = @run;

SELECT 'part 01 done' AS info, summary FROM migration_runs WHERE id = @run;
