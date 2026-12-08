-- =====================================================================
-- 014_access_covers.sql
-- Leave cover (D-038). A PMT going on leave chooses a backup: from starts_on
-- to ends_on (IST dates, both included) the backup may see and act on the
-- work requests the PMT raised, with the PMT's own rights, nothing more.
-- (A manager on leave is covered by the division's Creative Lead: that needs
-- no row here, it follows the leaves table.)
-- =====================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS access_covers (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id      INT UNSIGNED NOT NULL,
  cover_type     ENUM('pmt_backup') NOT NULL DEFAULT 'pmt_backup',
  absent_user_id INT UNSIGNED NOT NULL COMMENT 'the person on leave',
  cover_user_id  INT UNSIGNED NOT NULL COMMENT 'the backup',
  starts_on      DATE         NOT NULL,
  ends_on        DATE         NOT NULL,
  note           VARCHAR(255) NULL,
  created_by     INT UNSIGNED NOT NULL,
  created_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  revoked_at     DATETIME(3)  NULL,
  revoked_by     INT UNSIGNED NULL,
  PRIMARY KEY (id),
  KEY ix_access_covers_cover (cover_user_id, starts_on, ends_on),
  KEY ix_access_covers_absent (absent_user_id, starts_on, ends_on),
  CONSTRAINT fk_access_covers_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_access_covers_absent FOREIGN KEY (absent_user_id) REFERENCES users (id),
  CONSTRAINT fk_access_covers_cover  FOREIGN KEY (cover_user_id)  REFERENCES users (id),
  CONSTRAINT chk_access_covers_dates CHECK (ends_on >= starts_on),
  CONSTRAINT chk_access_covers_people CHECK (absent_user_id <> cover_user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Leave cover: backup person for a PMT on leave (D-038)';
