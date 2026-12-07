-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Frontend phase backend additions:
-- 1. user_pins table: personal pins (D-031)
-- 2. setting auth.max_sessions = 5: the 6th login is blocked until one device is signed out (D-030)
-- 3. new audit events AUTH.SESSION_LIMIT_REACHED, USER.PIN_ADDED, USER.PIN_REMOVED
-- Safe to run more than once. Run in phpMyAdmin (SQL tab or Import).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
SET time_zone = '+00:00';

CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.user_pins (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id    INT UNSIGNED NOT NULL,
  user_id      INT UNSIGNED NOT NULL,
  entity_type  ENUM('work_request','task') NOT NULL,
  entity_id    INT UNSIGNED NOT NULL,
  created_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_user_pins (user_id, entity_type, entity_id),
  KEY ix_user_pins_entity (entity_type, entity_id),
  CONSTRAINT fk_user_pins_tenant FOREIGN KEY (tenant_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.tenants (id),
  CONSTRAINT fk_user_pins_user   FOREIGN KEY (user_id)   REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Personal pins: pinned work requests / tasks are listed first for that user';

INSERT INTO alembicdigilabs_Digi_dmap_revamp.tenant_settings (tenant_id, setting_key, setting_value, description)
SELECT id, 'auth.max_sessions', '5', 'Max devices signed in at once; the next login is blocked until one is logged out (D-030)'
  FROM alembicdigilabs_Digi_dmap_revamp.tenants
ON DUPLICATE KEY UPDATE description = VALUES(description);

INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('AUTH.SESSION_LIMIT_REACHED', 'AUTH', 'Login blocked: already signed in on the max number of devices', 'notice', 'auth_events', 0, 0),
 ('USER.PIN_ADDED',             'USER', 'User pinned a work request / task (personal)',                 'info',   'audit_logs',  0, 0),
 ('USER.PIN_REMOVED',           'USER', 'User unpinned a work request / task (personal)',               'info',   'audit_logs',  0, 0)
ON DUPLICATE KEY UPDATE description = VALUES(description);

INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by)
VALUES ('patches/2026-12-07_session_limit_pins.sql', NULL, 'phpMyAdmin');
