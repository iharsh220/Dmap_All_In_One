-- =====================================================================
-- 001_platform_tenants.sql
-- DMap All-in-One | SaaS platform layer (multi-tenant)
-- Target: MariaDB 11.4 (also MySQL 8.0.16+ compatible)
-- Every business table carries tenant_id so the product can host more
-- than one organization. Alembic is tenant #1 (see seeders).
-- All timestamps are stored in UTC with millisecond precision.
-- =====================================================================

SET NAMES utf8mb4;
SET time_zone = '+00:00';

-- ---------------------------------------------------------------------
-- tenants: one row per customer organization
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tenants (
  id                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  public_id         CHAR(36)     NOT NULL COMMENT 'UUID exposed in APIs instead of numeric id',
  code              VARCHAR(40)  NOT NULL COMMENT 'Short unique slug, e.g. alembic',
  name              VARCHAR(150) NOT NULL,
  status            ENUM('trial','active','suspended','cancelled') NOT NULL DEFAULT 'active',
  plan_code         VARCHAR(40)  NOT NULL DEFAULT 'enterprise',
  timezone          VARCHAR(64)  NOT NULL DEFAULT 'Asia/Kolkata' COMMENT 'Display timezone; storage is UTC',
  locale            VARCHAR(10)  NOT NULL DEFAULT 'en-IN',
  primary_domain    VARCHAR(190) NULL,
  max_users         INT UNSIGNED NULL COMMENT 'NULL = unlimited',
  storage_quota_mb  INT UNSIGNED NULL COMMENT 'NULL = unlimited',
  trial_ends_at     DATETIME(3)  NULL,
  suspended_at      DATETIME(3)  NULL,
  suspended_reason  VARCHAR(255) NULL,
  created_at        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at        DATETIME(3)  NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_tenants_public_id (public_id),
  UNIQUE KEY uq_tenants_code (code),
  KEY ix_tenants_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='SaaS customer organizations';

-- ---------------------------------------------------------------------
-- tenant_settings: key/value configuration per tenant.
-- Never store secrets here (SMTP passwords etc. live in env variables).
-- Every change is recorded in audit_logs (CONFIG.SETTING_CHANGED).
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tenant_settings (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id     INT UNSIGNED NOT NULL,
  setting_key   VARCHAR(100) NOT NULL,
  setting_value JSON         NOT NULL,
  description   VARCHAR(255) NULL,
  updated_by    INT UNSIGNED NULL COMMENT 'users.id (no FK: settings exist before users)',
  created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_tenant_settings_key (tenant_id, setting_key),
  CONSTRAINT fk_tenant_settings_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Per-tenant configuration (no secrets)';

-- ---------------------------------------------------------------------
-- tenant_features: feature flags / modules enabled per tenant
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tenant_features (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id    INT UNSIGNED NOT NULL,
  feature_code VARCHAR(60)  NOT NULL COMMENT 'e.g. leaves, work_reports, field_force, rate_cards',
  is_enabled   TINYINT(1)   NOT NULL DEFAULT 1,
  config       JSON         NULL,
  created_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_tenant_features (tenant_id, feature_code),
  CONSTRAINT fk_tenant_features_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Module switches per tenant';

-- ---------------------------------------------------------------------
-- id_sequences: human-readable running numbers (WR-2026-000001, TSK-...)
-- App increments with SELECT ... FOR UPDATE inside the business transaction.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS id_sequences (
  tenant_id     INT UNSIGNED NOT NULL,
  sequence_name VARCHAR(40)  NOT NULL COMMENT 'work_request, task, change_request ...',
  period_key    VARCHAR(10)  NOT NULL DEFAULT 'ALL' COMMENT 'e.g. 2026 for yearly reset',
  next_value    BIGINT UNSIGNED NOT NULL DEFAULT 1,
  updated_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (tenant_id, sequence_name, period_key),
  CONSTRAINT fk_id_sequences_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Gap-tolerant document numbering';

-- ---------------------------------------------------------------------
-- schema_migrations: which migration files have been applied
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schema_migrations (
  version     VARCHAR(100) NOT NULL COMMENT 'file name, e.g. 001_platform_tenants.sql',
  checksum    CHAR(64)     NULL COMMENT 'sha256 of the file when applied',
  applied_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  applied_by  VARCHAR(100) NULL COMMENT 'DB user or operator name',
  duration_ms INT UNSIGNED NULL,
  PRIMARY KEY (version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Versioned schema migration ledger';
