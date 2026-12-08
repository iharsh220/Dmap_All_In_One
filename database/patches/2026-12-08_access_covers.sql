-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Leave cover (D-038):
-- 1. new table access_covers: the backup a PMT picks for their leave dates
-- 2. two log events: ACCESS.COVER_SET (backup chosen), ACCESS.COVER_REMOVED (backup removed)
-- (Manager on leave -> Creative Lead covers: needs no table, it reads the leaves table.)
-- Adds only; changes no user, no request and no existing row.
-- Safe to run more than once. Run in phpMyAdmin (SQL tab or Import).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
SET time_zone = '+00:00';

CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.access_covers (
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
  CONSTRAINT fk_access_covers_tenant FOREIGN KEY (tenant_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.tenants (id),
  CONSTRAINT fk_access_covers_absent FOREIGN KEY (absent_user_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id),
  CONSTRAINT fk_access_covers_cover  FOREIGN KEY (cover_user_id)  REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id),
  CONSTRAINT chk_access_covers_dates CHECK (ends_on >= starts_on),
  CONSTRAINT chk_access_covers_people CHECK (absent_user_id <> cover_user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Leave cover: backup person for a PMT on leave (D-038)';

INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('ACCESS.COVER_SET',     'ACCESS', 'Leave backup chosen (access to the absent PMT''s requests for the dates)', 'notice', 'audit_logs', 1, 1),
 ('ACCESS.COVER_REMOVED', 'ACCESS', 'Leave backup removed before its end',                                     'notice', 'audit_logs', 1, 1)
ON DUPLICATE KEY UPDATE description = VALUES(description);

-- check: 1 table row + 2 events
SELECT 'access_covers table' AS item, COUNT(*) AS found FROM information_schema.tables
 WHERE table_schema = 'alembicdigilabs_Digi_dmap_revamp' AND table_name = 'access_covers'
UNION ALL
SELECT 'cover events', COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code IN ('ACCESS.COVER_SET', 'ACCESS.COVER_REMOVED');
