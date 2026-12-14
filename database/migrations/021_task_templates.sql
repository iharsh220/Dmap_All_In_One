-- =====================================================================
-- 021_task_templates.sql
-- Item 78 (idea list 2026-12-11, built 2026-12-14): task templates.
-- A ready set of tasks (e.g. Visual Aid + Cover Page + LBL) with task type, complexity, quantity and a
-- default deadline (working days from the day it is used). One click adds them all to a project.
-- A template belongs to one creative division (its task types are that team's types).
-- =====================================================================

CREATE TABLE IF NOT EXISTS task_templates (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id    INT UNSIGNED NOT NULL,
  public_id    CHAR(36)     NOT NULL,
  division_id  INT UNSIGNED NOT NULL COMMENT 'Creative team whose task types it uses',
  name         VARCHAR(120) NOT NULL,
  description  VARCHAR(500) NULL,
  status       ENUM('active','inactive') NOT NULL DEFAULT 'active',
  used_count   INT UNSIGNED NOT NULL DEFAULT 0,
  created_by   INT UNSIGNED NULL,
  updated_by   INT UNSIGNED NULL,
  created_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at   DATETIME(3)  NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_task_templates_public (public_id),
  KEY ix_task_templates_division (tenant_id, division_id, status),
  CONSTRAINT fk_ttpl_tenant     FOREIGN KEY (tenant_id)   REFERENCES tenants (id),
  CONSTRAINT fk_ttpl_division   FOREIGN KEY (division_id) REFERENCES divisions (id),
  CONSTRAINT fk_ttpl_created_by FOREIGN KEY (created_by)  REFERENCES users (id),
  CONSTRAINT fk_ttpl_updated_by FOREIGN KEY (updated_by)  REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Task templates (item 78): ready sets of tasks';

CREATE TABLE IF NOT EXISTS task_template_items (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  template_id   INT UNSIGNED NOT NULL,
  sort_order    SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  title         VARCHAR(255) NOT NULL,
  task_type_id  INT UNSIGNED NULL,
  complexity    ENUM('low','medium','high','ultra') NULL,
  quantity      SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  deadline_days SMALLINT UNSIGNED NULL COMMENT 'Working days from the day the template is used',
  description   TEXT NULL,
  PRIMARY KEY (id),
  KEY ix_task_template_items_tpl (template_id, sort_order),
  CONSTRAINT fk_ttpli_template  FOREIGN KEY (template_id)  REFERENCES task_templates (id) ON DELETE CASCADE,
  CONSTRAINT fk_ttpli_task_type FOREIGN KEY (task_type_id) REFERENCES task_types (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Tasks of a task template (item 78)';
