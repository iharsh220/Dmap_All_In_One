-- =====================================================================
-- 035_push_subscriptions.sql
-- Item 163 (user 2026-12-23): D-Map as an installable app (PWA) with push alerts on phone and computer.
-- Every bell notification is also sent as a push alert to the devices where the person turned alerts on.
--   push_subscriptions       = one row per browser / phone that turned alerts on (the browser's push address + keys)
--   notification_deliveries  = also logs every push attempt (channel 'push'); attempt numbers count per channel
-- The push address is never written to the logs (only the device name and the push service host).
-- =====================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id       INT UNSIGNED NOT NULL,
  user_id         INT UNSIGNED NOT NULL,
  endpoint        VARCHAR(1000) NOT NULL COMMENT 'Push address given by the browser (never logged)',
  endpoint_hash   CHAR(64)     NOT NULL COMMENT 'sha256 of endpoint (unique: one row per browser)',
  p256dh          VARCHAR(255) NOT NULL COMMENT 'Browser public key (encrypts the alert)',
  auth_key        VARCHAR(100) NOT NULL COMMENT 'Browser auth secret (encrypts the alert)',
  device_label    VARCHAR(120) NULL COMMENT 'e.g. Chrome on Windows, Safari on iPhone',
  push_host       VARCHAR(120) NULL COMMENT 'Push service host, e.g. fcm.googleapis.com',
  created_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  last_success_at DATETIME(3)  NULL,
  fail_count      SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  last_error      VARCHAR(255) NULL,
  revoked_at      DATETIME(3)  NULL COMMENT 'Set when turned off, signed out or the push service says the address is gone',
  revoke_reason   VARCHAR(40)  NULL COMMENT 'turned_off, signed_out, removed, expired, moved_to_other_user',
  PRIMARY KEY (id),
  UNIQUE KEY uq_push_endpoint (endpoint_hash),
  KEY ix_push_user (user_id, revoked_at),
  CONSTRAINT fk_push_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_push_user   FOREIGN KEY (user_id)   REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Item 163: devices with push alerts on';

ALTER TABLE notification_deliveries
  MODIFY COLUMN channel ENUM('email','in_app','push') NOT NULL,
  DROP INDEX uq_nd_attempt,
  ADD UNIQUE KEY uq_nd_attempt (notification_id, channel, attempt_no);
