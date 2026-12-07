-- =====================================================================
-- 003_catalog.sql
-- Work catalog: request type -> project type -> task type -> change type,
-- the creative division that handles each request type, brief options,
-- work metrics and the rate card.
-- Legacy sources: request_type, project_type, task_type, issue_register,
-- request_division_reference, project_request_reference,
-- task_project_reference, change_issue_tasktype, about_project,
-- work_medium, master_card, master_card_history.
-- =====================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS request_types (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id   INT UNSIGNED NOT NULL,
  name        VARCHAR(100) NOT NULL,
  description TEXT         NULL,
  status      ENUM('active','inactive') NOT NULL DEFAULT 'active',
  sort_order  SMALLINT     NOT NULL DEFAULT 0,
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_request_types_name (tenant_id, name),
  CONSTRAINT fk_request_types_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: request_type';

CREATE TABLE IF NOT EXISTS project_types (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id      INT UNSIGNED NOT NULL,
  name           VARCHAR(100) NOT NULL,
  description    TEXT         NULL,
  quantification VARCHAR(100) NULL,
  status         ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_project_types_name (tenant_id, name),
  CONSTRAINT fk_project_types_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: project_type (work_requests.project_id pointed here)';

CREATE TABLE IF NOT EXISTS task_types (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id      INT UNSIGNED NOT NULL,
  name           VARCHAR(100) NOT NULL,
  description    TEXT         NULL,
  quantification VARCHAR(100) NULL,
  status         ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_task_types_name (tenant_id, name),
  CONSTRAINT fk_task_types_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: task_type (names are not unique in legacy data)';

CREATE TABLE IF NOT EXISTS change_types (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id      INT UNSIGNED NOT NULL,
  name           VARCHAR(100) NOT NULL,
  description    TEXT         NULL,
  quantification VARCHAR(100) NULL,
  status         ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_change_types_name (tenant_id, name),
  CONSTRAINT fk_change_types_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: issue_register (change/issue categories)';

-- Which creative division(s) handle a request type (routing of new requests)
CREATE TABLE IF NOT EXISTS request_type_divisions (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id       INT UNSIGNED NOT NULL,
  request_type_id INT UNSIGNED NOT NULL,
  division_id     INT UNSIGNED NOT NULL,
  created_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_request_type_divisions (request_type_id, division_id),
  KEY ix_rtd_division (division_id),
  CONSTRAINT fk_rtd_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_rtd_request_type FOREIGN KEY (request_type_id) REFERENCES request_types (id),
  CONSTRAINT fk_rtd_division FOREIGN KEY (division_id) REFERENCES divisions (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: request_division_reference';

CREATE TABLE IF NOT EXISTS request_type_project_types (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id       INT UNSIGNED NOT NULL,
  request_type_id INT UNSIGNED NOT NULL,
  project_type_id INT UNSIGNED NOT NULL,
  created_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_rtpt (request_type_id, project_type_id),
  KEY ix_rtpt_project_type (project_type_id),
  CONSTRAINT fk_rtpt_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_rtpt_request_type FOREIGN KEY (request_type_id) REFERENCES request_types (id),
  CONSTRAINT fk_rtpt_project_type FOREIGN KEY (project_type_id) REFERENCES project_types (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: project_request_reference';

CREATE TABLE IF NOT EXISTS project_type_task_types (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id       INT UNSIGNED NOT NULL,
  project_type_id INT UNSIGNED NOT NULL,
  task_type_id    INT UNSIGNED NOT NULL,
  created_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_pttt (project_type_id, task_type_id),
  KEY ix_pttt_task_type (task_type_id),
  CONSTRAINT fk_pttt_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_pttt_project_type FOREIGN KEY (project_type_id) REFERENCES project_types (id),
  CONSTRAINT fk_pttt_task_type FOREIGN KEY (task_type_id) REFERENCES task_types (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: task_project_reference';

CREATE TABLE IF NOT EXISTS task_type_change_types (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id      INT UNSIGNED NOT NULL,
  task_type_id   INT UNSIGNED NOT NULL,
  change_type_id INT UNSIGNED NOT NULL,
  created_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_ttct (task_type_id, change_type_id),
  KEY ix_ttct_change_type (change_type_id),
  CONSTRAINT fk_ttct_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_ttct_task_type FOREIGN KEY (task_type_id) REFERENCES task_types (id),
  CONSTRAINT fk_ttct_change_type FOREIGN KEY (change_type_id) REFERENCES change_types (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: change_issue_tasktype';

-- Options shown on the request brief (output devices, target audience)
CREATE TABLE IF NOT EXISTS brief_options (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id   INT UNSIGNED NOT NULL,
  option_group ENUM('output_devices','target_audience') NOT NULL,
  label       VARCHAR(100) NOT NULL,
  status      ENUM('active','inactive') NOT NULL DEFAULT 'active',
  sort_order  SMALLINT     NOT NULL DEFAULT 0,
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_brief_options (tenant_id, option_group, label),
  CONSTRAINT fk_brief_options_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: about_project';

CREATE TABLE IF NOT EXISTS work_mediums (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id   INT UNSIGNED NOT NULL,
  division_id INT UNSIGNED NOT NULL,
  medium_type VARCHAR(100) NOT NULL,
  category    VARCHAR(100) NOT NULL,
  description TEXT         NULL,
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_work_mediums_division (division_id),
  CONSTRAINT fk_work_mediums_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_work_mediums_division FOREIGN KEY (division_id) REFERENCES divisions (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: work_medium (empty in 2 Dec 2026 dump)';

-- Work output metrics captured at submission time. Replaces the 15 fixed
-- columns duplicated on legacy tasks and issue_assignments
-- (no_of_options_provided, no_of_words_written, concept_work, ...).
CREATE TABLE IF NOT EXISTS metric_definitions (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id   INT UNSIGNED NOT NULL,
  code        VARCHAR(60)  NOT NULL,
  label       VARCHAR(120) NOT NULL,
  value_type  ENUM('integer','boolean','decimal') NOT NULL DEFAULT 'integer',
  unit        VARCHAR(30)  NULL,
  legacy_column VARCHAR(64) NULL COMMENT 'Legacy tasks/issue_assignments column it replaces',
  status      ENUM('active','inactive') NOT NULL DEFAULT 'active',
  sort_order  SMALLINT     NOT NULL DEFAULT 0,
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_metric_definitions_code (tenant_id, code),
  CONSTRAINT fk_metric_definitions_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Configurable delivery metrics';

-- Rate card (legacy master_card). Names are NOT copied: join to divisions/task_types.
CREATE TABLE IF NOT EXISTS rate_cards (
  id                 INT UNSIGNED  NOT NULL AUTO_INCREMENT,
  tenant_id          INT UNSIGNED  NOT NULL,
  division_id        INT UNSIGNED  NOT NULL,
  task_type_id       INT UNSIGNED  NOT NULL,
  financial_year     VARCHAR(9)    NOT NULL COMMENT 'e.g. FY 25-26',
  unit_basis         VARCHAR(255)  NOT NULL DEFAULT '',
  new_work_rate      DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  changes_rate       DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  concept_charge     DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  ai_charges         DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  resize_page_rate   DECIMAL(12,2) NOT NULL DEFAULT 0.00 COMMENT 'Legacy: no_of_resize_pages',
  last_moment_charge DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  import_id          INT UNSIGNED  NULL COMMENT 'rate_card_imports.id that last wrote the row',
  created_at         DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at         DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_rate_cards (tenant_id, financial_year, division_id, task_type_id),
  KEY ix_rate_cards_task_type (task_type_id),
  KEY ix_rate_cards_division (division_id),
  CONSTRAINT fk_rate_cards_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_rate_cards_division FOREIGN KEY (division_id) REFERENCES divisions (id),
  CONSTRAINT fk_rate_cards_task_type FOREIGN KEY (task_type_id) REFERENCES task_types (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: master_card';
