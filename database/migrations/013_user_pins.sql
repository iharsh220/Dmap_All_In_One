-- =====================================================================
-- 013_user_pins.sql
-- Personal pins (frontend brief, D-031): a user pins the work requests /
-- tasks they are working on; pinned items always come first in their lists.
-- Pins are private to the user (nobody else sees them).
-- =====================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS user_pins (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id    INT UNSIGNED NOT NULL,
  user_id      INT UNSIGNED NOT NULL,
  entity_type  ENUM('work_request','task') NOT NULL,
  entity_id    INT UNSIGNED NOT NULL,
  created_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_user_pins (user_id, entity_type, entity_id),
  KEY ix_user_pins_entity (entity_type, entity_id),
  CONSTRAINT fk_user_pins_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_user_pins_user   FOREIGN KEY (user_id)   REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Personal pins: pinned work requests / tasks are listed first for that user';
