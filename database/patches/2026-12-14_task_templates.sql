-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Item 78 (2026-12-14): task templates. A ready set of tasks (e.g. Visual Aid + Cover Page + LBL) with task type,
-- complexity, quantity and a default deadline; on a project "Add task > From a template" adds them all at once,
-- "Save as template" keeps a project's tasks as a template.
-- Adds 2 tables + 3 event codes. Changes no user, no project, no task. Safe to run more than once.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.task_templates (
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
  CONSTRAINT fk_ttpl_tenant     FOREIGN KEY (tenant_id)   REFERENCES alembicdigilabs_Digi_dmap_revamp.tenants (id),
  CONSTRAINT fk_ttpl_division   FOREIGN KEY (division_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.divisions (id),
  CONSTRAINT fk_ttpl_created_by FOREIGN KEY (created_by)  REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id),
  CONSTRAINT fk_ttpl_updated_by FOREIGN KEY (updated_by)  REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Task templates (item 78): ready sets of tasks';

CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.task_template_items (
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
  CONSTRAINT fk_ttpli_template  FOREIGN KEY (template_id)  REFERENCES alembicdigilabs_Digi_dmap_revamp.task_templates (id) ON DELETE CASCADE,
  CONSTRAINT fk_ttpli_task_type FOREIGN KEY (task_type_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.task_types (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Tasks of a task template (item 78)';

INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by)
VALUES ('migrations/021_task_templates.sql', 'f1983a43f690731d626c3c82d18deff1555b63ff84aea181a858109e15dee15f', 'phpMyAdmin patch');

INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('TASK_TEMPLATE.SAVED',   'MASTER_DATA', 'Task template saved (item 78)',         'notice', 'audit_logs', 0, 0),
 ('TASK_TEMPLATE.REMOVED', 'MASTER_DATA', 'Task template removed (item 78)',       'notice', 'audit_logs', 0, 0),
 ('TASK_TEMPLATE.USED',    'TASK',        'Tasks added from a template (item 78)', 'info',   'audit_logs', 0, 0)
ON DUPLICATE KEY UPDATE description = VALUES(description), severity = VALUES(severity), notify = VALUES(notify);

-- check: tables 2, migration 1, event codes 3
SELECT (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME IN ('task_templates', 'task_template_items')) AS tables_added,
       (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/021_task_templates.sql') AS migration,
       (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code LIKE 'TASK_TEMPLATE.%') AS event_codes;
