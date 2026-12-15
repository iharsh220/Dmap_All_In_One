-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Items 84 + 87 (user 2026-12-15, v0.74.0):
--  - file_annotations: comments pinned on an image (item 84)
--  - brand_assets: the brand library - logos, fonts, guidelines per brand; never expires (item 87)
--  - 7 event codes: ANNOTATION.CREATED / RESOLVED / REOPENED / DELETED, BRAND_ASSET.UPLOADED / UPDATED / REMOVED
-- Adds 2 NEW empty tables; changes no existing table, no user data, no project and no task.
-- Safe to run more than once. Run in phpMyAdmin (SQL tab or Import).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1 + 2. the two new tables (only if missing)
CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.file_annotations (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id       INT UNSIGNED NOT NULL,
  public_id       CHAR(36)     NOT NULL,
  attachment_id   BIGINT UNSIGNED NOT NULL,
  work_request_id INT UNSIGNED NOT NULL,
  task_id         INT UNSIGNED NULL,
  pin_no          SMALLINT UNSIGNED NOT NULL COMMENT '1, 2, 3 ... per file',
  x_pct           DECIMAL(6,3) NOT NULL COMMENT 'From the left, 0-100 % of the image width',
  y_pct           DECIMAL(6,3) NOT NULL COMMENT 'From the top, 0-100 % of the image height',
  body            VARCHAR(1000) NOT NULL,
  visibility      ENUM('all_parties','internal') NOT NULL DEFAULT 'all_parties',
  author_side     ENUM('pmt','manager','artist','admin') NOT NULL,
  created_by      INT UNSIGNED NOT NULL,
  created_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  resolved_at     DATETIME(3)  NULL,
  resolved_by     INT UNSIGNED NULL,
  deleted_at      DATETIME(3)  NULL,
  deleted_by      INT UNSIGNED NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_file_annotations_public (public_id),
  KEY ix_file_annotations_file (attachment_id, deleted_at, pin_no),
  KEY ix_file_annotations_wr (work_request_id),
  CONSTRAINT fk_fann_tenant     FOREIGN KEY (tenant_id)     REFERENCES alembicdigilabs_Digi_dmap_revamp.tenants (id),
  CONSTRAINT fk_fann_attachment FOREIGN KEY (attachment_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.attachments (id),
  CONSTRAINT fk_fann_created_by FOREIGN KEY (created_by)    REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id),
  CONSTRAINT fk_fann_resolved_by FOREIGN KEY (resolved_by)  REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id),
  CONSTRAINT fk_fann_deleted_by FOREIGN KEY (deleted_by)    REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Comments pinned on an image file (item 84)';

CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.brand_assets (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id       INT UNSIGNED NOT NULL,
  public_id       CHAR(36)     NOT NULL,
  brand           VARCHAR(100) NOT NULL COMMENT 'Same text as projects.brand (case does not matter)',
  category        ENUM('logo','font','guideline','template','image','other') NOT NULL DEFAULT 'other',
  title           VARCHAR(150) NOT NULL,
  description     VARCHAR(500) NULL,
  original_name   VARCHAR(255) NOT NULL,
  storage_driver  VARCHAR(20)  NOT NULL DEFAULT 'local',
  storage_key     VARCHAR(500) NOT NULL COMMENT 'Relative to UPLOAD_DIR: t{tenant}/brands/{yyyy}/{mm}/{uuid}.{ext}',
  mime_type       VARCHAR(150) NOT NULL,
  size_bytes      BIGINT UNSIGNED NOT NULL,
  checksum_sha256 CHAR(64)     NOT NULL,
  uploaded_by     INT UNSIGNED NOT NULL,
  uploaded_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at      DATETIME(3)  NULL,
  deleted_by      INT UNSIGNED NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_brand_assets_public (public_id),
  KEY ix_brand_assets_brand (tenant_id, brand, deleted_at),
  CONSTRAINT fk_bra_tenant      FOREIGN KEY (tenant_id)   REFERENCES alembicdigilabs_Digi_dmap_revamp.tenants (id),
  CONSTRAINT fk_bra_uploaded_by FOREIGN KEY (uploaded_by) REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id),
  CONSTRAINT fk_bra_deleted_by  FOREIGN KEY (deleted_by)  REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Brand asset library (item 87): logos, fonts, guidelines per brand; never expires';

-- 3. event codes
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('ANNOTATION.CREATED',   'ATTACHMENT',  'Comment pinned on an image (item 84)',           'info',   'audit_logs', 0, 1),
 ('ANNOTATION.RESOLVED',  'ATTACHMENT',  'Image pin marked done (item 84)',                'info',   'audit_logs', 0, 0),
 ('ANNOTATION.REOPENED',  'ATTACHMENT',  'Image pin opened again (item 84)',               'info',   'audit_logs', 0, 0),
 ('ANNOTATION.DELETED',   'ATTACHMENT',  'Image pin removed (item 84)',                    'notice', 'audit_logs', 0, 0),
 ('BRAND_ASSET.UPLOADED', 'MASTER_DATA', 'File added to the brand library (item 87)',      'info',   'audit_logs', 0, 0),
 ('BRAND_ASSET.UPDATED',  'MASTER_DATA', 'Brand library file details changed (item 87)',   'info',   'audit_logs', 0, 0),
 ('BRAND_ASSET.REMOVED',  'MASTER_DATA', 'File removed from the brand library (item 87)',  'notice', 'audit_logs', 0, 0)
ON DUPLICATE KEY UPDATE category = VALUES(category), description = VALUES(description), severity = VALUES(severity), notify = VALUES(notify);

-- 4. the build's migration list (so a later full build check sees 023 as applied)
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by)
VALUES ('migrations/023_annotations_brand_assets.sql', 'ae9285a2e0bb62c6e9f55e1e7eeaad3250993145a8d50181f12086caae4a4921', 'phpMyAdmin patch');

-- CHECK: expect tables = 2, events = 7, migration = 1
SELECT
  (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp'
     AND TABLE_NAME IN ('file_annotations', 'brand_assets')) AS tables_added,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types
     WHERE code LIKE 'ANNOTATION.%' OR code LIKE 'BRAND_ASSET.%') AS events,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/023_annotations_brand_assets.sql') AS migration;
