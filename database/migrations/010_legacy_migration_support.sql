-- =====================================================================
-- 010_legacy_migration_support.sql
-- Bookkeeping for the idempotent legacy import (requirement 5):
-- dry-run, batch progress, id mapping, reconciliation counts,
-- orphan / duplicate / unmappable reports, rollback by run id.
-- The legacy database alembicdigilabs_Digi_dmap is only ever READ.
-- =====================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS migration_runs (
  id               INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id        INT UNSIGNED NOT NULL,
  run_uuid         CHAR(36)     NOT NULL,
  mode             ENUM('dry_run','apply','rollback','validate') NOT NULL,
  source_label     VARCHAR(150) NOT NULL COMMENT 'e.g. alembicdigilabs_Digi_dmap @ 2026-12-02 dump',
  source_checksum  CHAR(64)     NULL,
  tool_version     VARCHAR(40)  NULL,
  status           ENUM('RUNNING','SUCCEEDED','FAILED','ROLLED_BACK','ABORTED') NOT NULL DEFAULT 'RUNNING',
  operator         VARCHAR(100) NULL COMMENT 'Person/OS user who ran it',
  options          JSON         NULL COMMENT 'batch size, table filter ...',
  summary          JSON         NULL,
  started_at       DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  finished_at      DATETIME(3)  NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_migration_runs_uuid (run_uuid),
  KEY ix_migration_runs_status (tenant_id, status, started_at),
  CONSTRAINT fk_mr_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per legacy table per run: progress + reconciliation counts
CREATE TABLE IF NOT EXISTS migration_steps (
  id                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  run_id            INT UNSIGNED NOT NULL,
  step_order        SMALLINT UNSIGNED NOT NULL,
  legacy_table      VARCHAR(64)  NOT NULL,
  target_table      VARCHAR(64)  NULL,
  status            ENUM('PENDING','RUNNING','SUCCEEDED','FAILED','SKIPPED') NOT NULL DEFAULT 'PENDING',
  source_count      INT UNSIGNED NULL,
  inserted_count    INT UNSIGNED NOT NULL DEFAULT 0,
  updated_count     INT UNSIGNED NOT NULL DEFAULT 0,
  skipped_count     INT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Already mapped (idempotent re-run)',
  issue_count       INT UNSIGNED NOT NULL DEFAULT 0,
  last_legacy_id    BIGINT UNSIGNED NULL COMMENT 'Resume point for batches',
  started_at        DATETIME(3)  NULL,
  finished_at       DATETIME(3)  NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_migration_steps (run_id, legacy_table),
  CONSTRAINT fk_ms_run FOREIGN KEY (run_id) REFERENCES migration_runs (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- legacy id -> new id. UNIQUE on (legacy_table, legacy_id, target_table)
-- makes re-runs idempotent: a mapped row is skipped, never duplicated.
CREATE TABLE IF NOT EXISTS legacy_id_mappings (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id       INT UNSIGNED NOT NULL,
  legacy_table    VARCHAR(64)  NOT NULL,
  legacy_id       BIGINT UNSIGNED NOT NULL,
  target_table    VARCHAR(64)  NOT NULL,
  target_id       BIGINT UNSIGNED NOT NULL,
  run_id          INT UNSIGNED NOT NULL,
  row_checksum    CHAR(64)     NULL COMMENT 'sha256 of legacy row => detects later source edits',
  created_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_lim_legacy (tenant_id, legacy_table, legacy_id, target_table),
  KEY ix_lim_target (target_table, target_id),
  KEY ix_lim_run (run_id),
  CONSTRAINT fk_lim_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_lim_run    FOREIGN KEY (run_id)    REFERENCES migration_runs (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS migration_issues (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  run_id        INT UNSIGNED NOT NULL,
  legacy_table  VARCHAR(64)  NOT NULL,
  legacy_id     BIGINT UNSIGNED NULL,
  issue_type    ENUM('orphan','duplicate','unmappable','invalid_value','missing_file','truncated','info') NOT NULL,
  severity      ENUM('info','warning','error') NOT NULL DEFAULT 'warning',
  field_name    VARCHAR(64)  NULL,
  legacy_value  VARCHAR(500) NULL COMMENT 'Redacted; never passwords/tokens',
  message       VARCHAR(1000) NOT NULL,
  resolution    ENUM('skipped','defaulted','mapped_manually','pending') NOT NULL DEFAULT 'pending',
  created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_mi_run (run_id, issue_type),
  KEY ix_mi_legacy (legacy_table, legacy_id),
  CONSTRAINT fk_mi_run FOREIGN KEY (run_id) REFERENCES migration_runs (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Orphan / duplicate / unmappable report';
