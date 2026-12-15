-- =====================================================================
-- 023_annotations_brand_assets.sql
-- Item 84 (idea list 2026-12-11, built 2026-12-15): comments pinned on an image ("make the logo bigger").
--   One row = one numbered pin on one image file (x / y in % of the image, so it fits any screen size).
--   Same visibility as comments: all_parties (PMT sees it) or internal (creative side only).
-- Item 87 (built 2026-12-15): brand asset library: logos, fonts, guidelines per brand in one place.
--   Not tied to a project, so the file expiry job (item 60, attachments only) never deletes them.
--   brand = the same free text as projects.brand (matched without case).
-- =====================================================================

CREATE TABLE IF NOT EXISTS file_annotations (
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
  CONSTRAINT fk_fann_tenant     FOREIGN KEY (tenant_id)     REFERENCES tenants (id),
  CONSTRAINT fk_fann_attachment FOREIGN KEY (attachment_id) REFERENCES attachments (id),
  CONSTRAINT fk_fann_created_by FOREIGN KEY (created_by)    REFERENCES users (id),
  CONSTRAINT fk_fann_resolved_by FOREIGN KEY (resolved_by)  REFERENCES users (id),
  CONSTRAINT fk_fann_deleted_by FOREIGN KEY (deleted_by)    REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Comments pinned on an image file (item 84)';

CREATE TABLE IF NOT EXISTS brand_assets (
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
  CONSTRAINT fk_bra_tenant      FOREIGN KEY (tenant_id)   REFERENCES tenants (id),
  CONSTRAINT fk_bra_uploaded_by FOREIGN KEY (uploaded_by) REFERENCES users (id),
  CONSTRAINT fk_bra_deleted_by  FOREIGN KEY (deleted_by)  REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Brand asset library (item 87): logos, fonts, guidelines per brand; never expires';
