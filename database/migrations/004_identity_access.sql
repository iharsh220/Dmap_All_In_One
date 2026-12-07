-- =====================================================================
-- 004_identity_access.sql
-- Users, sessions, tokens and scoped RBAC.
-- Legacy sources: users, sales (field force), user_divisions,
-- job_role (legacy authorization via checkRole([ids])).
--
-- Key idea (requirement 4):
--   * division_members       = which team a person belongs to (HR fact)
--   * user_role_scopes       = what a person may SEE and DO, where, and when
--   * responsibility columns = who must act on a record right now
--                              (work_request_managers, task_assignments ...)
--   * actor ids in history   = who actually did something (never rewritten)
-- =====================================================================

SET NAMES utf8mb4;

-- ---------------------------------------------------------------------
-- users: staff (office) and field users (legacy `sales`) in one table.
-- Passwords: bcrypt hashes from legacy are kept as-is (compatible login).
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id                   INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id            INT UNSIGNED NOT NULL,
  public_id            CHAR(36)     NOT NULL,
  user_type            ENUM('staff','field','service') NOT NULL DEFAULT 'staff'
                         COMMENT 'service = system/integration account',
  name                 VARCHAR(150) NULL,
  email                VARCHAR(190) NOT NULL COMMENT 'Stored lower-case',
  phone                VARCHAR(20)  NULL,
  password_hash        VARCHAR(255) NULL COMMENT 'bcrypt/argon2 hash only, never plain text',
  password_algo        VARCHAR(20)  NULL DEFAULT 'bcrypt',
  department_id        INT UNSIGNED NULL,
  job_role_id          INT UNSIGNED NULL,
  designation_id       INT UNSIGNED NULL,
  location_id          INT UNSIGNED NULL,
  status               ENUM('pending','active','inactive','locked','rejected','vacant') NOT NULL DEFAULT 'pending',
  email_verified_at    DATETIME(3)  NULL,
  last_login_at        DATETIME(3)  NULL,
  last_login_ip        VARCHAR(45)  NULL,
  failed_login_count   SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  locked_until         DATETIME(3)  NULL,
  password_changed_at  DATETIME(3)  NULL,
  password_expires_at  DATETIME(3)  NULL,
  must_change_password TINYINT(1)   NOT NULL DEFAULT 0,
  mfa_enabled          TINYINT(1)   NOT NULL DEFAULT 0,
  avatar_attachment_id BIGINT UNSIGNED NULL,
  created_by           INT UNSIGNED NULL,
  updated_by           INT UNSIGNED NULL,
  created_at           DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at           DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at           DATETIME(3)  NULL COMMENT 'Soft delete; users are never hard-deleted (history keeps actor ids)',
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_public_id (public_id),
  UNIQUE KEY uq_users_email (tenant_id, email),
  KEY ix_users_status (tenant_id, status),
  KEY ix_users_department (department_id),
  KEY ix_users_job_role (job_role_id),
  KEY ix_users_designation (designation_id),
  KEY ix_users_location (location_id),
  FULLTEXT KEY ft_users_search (name, email),
  CONSTRAINT fk_users_tenant      FOREIGN KEY (tenant_id)      REFERENCES tenants (id),
  CONSTRAINT fk_users_department  FOREIGN KEY (department_id)  REFERENCES departments (id),
  CONSTRAINT fk_users_job_role    FOREIGN KEY (job_role_id)    REFERENCES job_roles (id),
  CONSTRAINT fk_users_designation FOREIGN KEY (designation_id) REFERENCES designations (id),
  CONSTRAINT fk_users_location    FOREIGN KEY (location_id)    REFERENCES locations (id),
  CONSTRAINT fk_users_created_by  FOREIGN KEY (created_by)     REFERENCES users (id),
  CONSTRAINT fk_users_updated_by  FOREIGN KEY (updated_by)     REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: users + sales';

-- Field-force details (legacy `sales` table columns that are not identity)
CREATE TABLE IF NOT EXISTS field_profiles (
  user_id     INT UNSIGNED NOT NULL,
  tenant_id   INT UNSIGNED NOT NULL,
  emp_code    VARCHAR(30)  NOT NULL,
  sap_code    VARCHAR(30)  NOT NULL,
  field_level ENUM('MR','AM','RM','ZM','NSM','HO','OTHER') NOT NULL DEFAULT 'OTHER',
  hq          VARCHAR(100) NULL,
  region      VARCHAR(100) NULL,
  zone        VARCHAR(100) NULL,
  division_id INT UNSIGNED NULL,
  am_sap_code VARCHAR(30)  NULL,
  rm_sap_code VARCHAR(30)  NULL,
  zm_sap_code VARCHAR(30)  NULL,
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id),
  UNIQUE KEY uq_field_profiles_emp (tenant_id, emp_code),
  KEY ix_field_profiles_sap (tenant_id, sap_code),
  KEY ix_field_profiles_division (division_id),
  CONSTRAINT fk_field_profiles_user     FOREIGN KEY (user_id)     REFERENCES users (id),
  CONSTRAINT fk_field_profiles_tenant   FOREIGN KEY (tenant_id)   REFERENCES tenants (id),
  CONSTRAINT fk_field_profiles_division FOREIGN KEY (division_id) REFERENCES divisions (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: sales (hierarchy & codes)';

-- Team membership, effective-dated (legacy user_divisions had no dates)
CREATE TABLE IF NOT EXISTS division_members (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id    INT UNSIGNED NOT NULL,
  user_id      INT UNSIGNED NOT NULL,
  division_id  INT UNSIGNED NOT NULL,
  is_primary   TINYINT(1)   NOT NULL DEFAULT 0,
  valid_from   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  valid_to     DATETIME(3)  NULL COMMENT 'NULL = still a member',
  added_by     INT UNSIGNED NULL,
  removed_by   INT UNSIGNED NULL,
  remove_reason VARCHAR(255) NULL,
  active_key   TINYINT(1) AS (IF(valid_to IS NULL, 1, NULL)) STORED,
  created_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_division_members_active (user_id, division_id, active_key),
  KEY ix_division_members_division (division_id, valid_to),
  CONSTRAINT fk_dm_tenant     FOREIGN KEY (tenant_id)   REFERENCES tenants (id),
  CONSTRAINT fk_dm_user       FOREIGN KEY (user_id)     REFERENCES users (id),
  CONSTRAINT fk_dm_division   FOREIGN KEY (division_id) REFERENCES divisions (id),
  CONSTRAINT fk_dm_added_by   FOREIGN KEY (added_by)    REFERENCES users (id),
  CONSTRAINT fk_dm_removed_by FOREIGN KEY (removed_by)  REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: user_divisions';

-- ---------------------------------------------------------------------
-- RBAC
-- ---------------------------------------------------------------------
-- System roles have tenant_id NULL and is_system = 1 (seeded, read-only).
-- Tenants may add custom roles (tenant_id set).
CREATE TABLE IF NOT EXISTS roles (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id   INT UNSIGNED NULL,
  code        VARCHAR(50)  NOT NULL,
  name        VARCHAR(100) NOT NULL,
  description VARCHAR(255) NULL,
  is_system   TINYINT(1)   NOT NULL DEFAULT 0,
  allowed_scope_types SET('platform','tenant','department','division','project') NOT NULL DEFAULT 'division',
  priority    SMALLINT     NOT NULL DEFAULT 100 COMMENT 'Lower = shown first / wins display',
  status      ENUM('active','inactive') NOT NULL DEFAULT 'active',
  tenant_key  INT UNSIGNED AS (IFNULL(tenant_id, 0)) STORED,
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_roles_code (tenant_key, code),
  CONSTRAINT fk_roles_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Roles (system + tenant custom)';

CREATE TABLE IF NOT EXISTS permissions (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  code        VARCHAR(80)  NOT NULL COMMENT 'module.action, e.g. task.assign',
  module      VARCHAR(40)  NOT NULL,
  name        VARCHAR(120) NOT NULL,
  description VARCHAR(255) NULL,
  is_sensitive TINYINT(1)  NOT NULL DEFAULT 0 COMMENT '1 = grant/revoke needs tenant admin',
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_permissions_code (code),
  KEY ix_permissions_module (module)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Permission catalog (global)';

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id       INT UNSIGNED NOT NULL,
  permission_id INT UNSIGNED NOT NULL,
  granted_by    INT UNSIGNED NULL,
  created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (role_id, permission_id),
  KEY ix_role_permissions_perm (permission_id),
  CONSTRAINT fk_rp_role       FOREIGN KEY (role_id)       REFERENCES roles (id),
  CONSTRAINT fk_rp_permission FOREIGN KEY (permission_id) REFERENCES permissions (id),
  CONSTRAINT fk_rp_granted_by FOREIGN KEY (granted_by)    REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Effective-dated, scoped role grants. A grant is active when
--   revoked_at IS NULL AND valid_from <= NOW() AND (valid_to IS NULL OR valid_to > NOW()).
-- scope_id = 0 for tenant/platform scope; otherwise departments/divisions/projects id.
-- Rows are never deleted: revocation sets revoked_* (full grant history kept).
CREATE TABLE IF NOT EXISTS user_role_scopes (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id     INT UNSIGNED NOT NULL,
  user_id       INT UNSIGNED NOT NULL,
  role_id       INT UNSIGNED NOT NULL,
  scope_type    ENUM('platform','tenant','department','division','project') NOT NULL,
  scope_id      INT UNSIGNED NOT NULL DEFAULT 0,
  valid_from    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  valid_to      DATETIME(3)  NULL,
  grant_reason  VARCHAR(255) NULL,
  granted_by    INT UNSIGNED NULL,
  revoked_at    DATETIME(3)  NULL,
  revoked_by    INT UNSIGNED NULL,
  revoke_reason VARCHAR(255) NULL,
  handover_id   INT UNSIGNED NULL COMMENT 'Set when the grant was created/revoked by a handover',
  active_key    TINYINT(1) AS (IF(revoked_at IS NULL, 1, NULL)) STORED,
  created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_urs_active (user_id, role_id, scope_type, scope_id, active_key),
  KEY ix_urs_user_active (user_id, revoked_at, valid_from, valid_to),
  KEY ix_urs_scope (tenant_id, scope_type, scope_id, role_id, revoked_at),
  KEY ix_urs_role (role_id),
  CONSTRAINT ck_urs_scope CHECK ((scope_type IN ('platform','tenant') AND scope_id = 0)
                              OR (scope_type NOT IN ('platform','tenant') AND scope_id > 0)),
  CONSTRAINT ck_urs_dates CHECK (valid_to IS NULL OR valid_to > valid_from),
  CONSTRAINT fk_urs_tenant     FOREIGN KEY (tenant_id)  REFERENCES tenants (id),
  CONSTRAINT fk_urs_user       FOREIGN KEY (user_id)    REFERENCES users (id),
  CONSTRAINT fk_urs_role       FOREIGN KEY (role_id)    REFERENCES roles (id),
  CONSTRAINT fk_urs_granted_by FOREIGN KEY (granted_by) REFERENCES users (id),
  CONSTRAINT fk_urs_revoked_by FOREIGN KEY (revoked_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Scoped, effective-dated role assignments';

-- ---------------------------------------------------------------------
-- Sessions and one-time tokens. Only SHA-256 hashes are stored.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_sessions (
  id                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id          INT UNSIGNED NOT NULL,
  user_id            INT UNSIGNED NOT NULL,
  session_key_hash   CHAR(64)     NOT NULL COMMENT 'sha256 of session id / jti',
  refresh_token_hash CHAR(64)     NULL     COMMENT 'sha256 of current refresh token',
  refresh_family     CHAR(36)     NULL     COMMENT 'Rotation family; reuse => revoke family',
  ip_address         VARCHAR(45)  NULL,
  user_agent         VARCHAR(500) NULL,
  device_label       VARCHAR(100) NULL,
  created_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_seen_at       DATETIME(3)  NULL,
  expires_at         DATETIME(3)  NOT NULL,
  revoked_at         DATETIME(3)  NULL,
  revoke_reason      ENUM('logout','expired','admin_revoked','password_changed','refresh_reuse','user_disabled','role_changed') NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_user_sessions_key (session_key_hash),
  KEY ix_user_sessions_user (user_id, revoked_at, expires_at),
  KEY ix_user_sessions_refresh (refresh_token_hash),
  KEY ix_user_sessions_expiry (expires_at),
  CONSTRAINT fk_user_sessions_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_user_sessions_user   FOREIGN KEY (user_id)   REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Login sessions (replaces Redis-only blacklist as source of truth)';

CREATE TABLE IF NOT EXISTS user_tokens (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id   INT UNSIGNED NOT NULL,
  user_id     INT UNSIGNED NOT NULL,
  purpose     ENUM('email_verification','password_reset','invite','email_change') NOT NULL,
  token_hash  CHAR(64)     NOT NULL,
  expires_at  DATETIME(3)  NOT NULL,
  used_at     DATETIME(3)  NULL,
  created_ip  VARCHAR(45)  NULL,
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_user_tokens_hash (token_hash),
  KEY ix_user_tokens_user (user_id, purpose, used_at),
  CONSTRAINT fk_user_tokens_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_user_tokens_user   FOREIGN KEY (user_id)   REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='One-time tokens (legacy users.latest_verification_token)';

CREATE TABLE IF NOT EXISTS password_history (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id       INT UNSIGNED NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_password_history_user (user_id, created_at),
  CONSTRAINT fk_password_history_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Prevents password reuse';

-- Idempotency for unsafe API calls (approve, submit, assign ...)
CREATE TABLE IF NOT EXISTS idempotency_keys (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id       INT UNSIGNED NOT NULL,
  user_id         INT UNSIGNED NOT NULL,
  idem_key        VARCHAR(100) NOT NULL COMMENT 'Idempotency-Key header',
  request_method  VARCHAR(10)  NOT NULL,
  request_path    VARCHAR(255) NOT NULL,
  request_hash    CHAR(64)     NOT NULL COMMENT 'sha256 of normalized body',
  status          ENUM('in_progress','completed','failed') NOT NULL DEFAULT 'in_progress',
  response_status SMALLINT UNSIGNED NULL,
  response_body   JSON         NULL,
  created_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  completed_at    DATETIME(3)  NULL,
  expires_at      DATETIME(3)  NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_idempotency (tenant_id, user_id, idem_key),
  KEY ix_idempotency_expiry (expires_at),
  CONSTRAINT fk_idem_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_idem_user   FOREIGN KEY (user_id)   REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Replay protection for state-changing requests';
