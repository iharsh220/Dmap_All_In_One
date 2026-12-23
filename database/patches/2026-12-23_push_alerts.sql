-- =====================================================================
-- D-Map 0.114.0 (item 163): D-Map as an app (PWA) + push alerts on phone and computer. For a database ALREADY IN USE.
-- Run it AFTER 2026-12-23_help_tips.sql and BEFORE you start the new version.
-- phpMyAdmin > Import (or the SQL tab). It is safe to run it more than once.
-- It ADDS: 1 table push_subscriptions (empty), 1 setting, 6 log events.
-- It CHANGES notification_deliveries (the delivery log): channel can also be 'push', and attempt numbers count per channel.
-- Old rows stay as they are. It changes no user, project, task, change or file.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. table
CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.push_subscriptions (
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
  CONSTRAINT fk_push_tenant FOREIGN KEY (tenant_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.tenants (id),
  CONSTRAINT fk_push_user   FOREIGN KEY (user_id)   REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Item 163: devices with push alerts on';

-- 2. delivery log: channel 'push' (only when missing)
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'notification_deliveries'
                AND COLUMN_NAME = 'channel' AND COLUMN_TYPE LIKE '%push%') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.notification_deliveries MODIFY COLUMN channel ENUM(''email'',''in_app'',''push'') NOT NULL', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- 3. delivery log: attempt numbers per channel (only when the unique key has no channel yet)
SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'notification_deliveries'
                AND INDEX_NAME = 'uq_nd_attempt' AND COLUMN_NAME = 'channel') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.notification_deliveries DROP INDEX uq_nd_attempt, ADD UNIQUE KEY uq_nd_attempt (notification_id, channel, attempt_no)', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- 4. setting (INSERT IGNORE: a second run keeps the value)
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.tenant_settings (tenant_id, setting_key, setting_value, description) VALUES
 (1, 'push.enabled', 'true', 'Item 163: send every bell notification as a push alert to the devices where people turned alerts on (false = bell only)');

-- 5. log events
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('PUSH.SUBSCRIBED',   'NOTIFICATION', 'Push alerts turned on for a device (item 163)', 'info', 'audit_logs', 0, 0),
 ('PUSH.UNSUBSCRIBED', 'NOTIFICATION', 'Push alerts turned off for a device: turned off, signed out or removed (item 163)', 'info', 'audit_logs', 0, 0),
 ('PUSH.SENT',         'NOTIFICATION', 'Push alert sent to the person''s devices (item 163)', 'info', 'audit_logs', 0, 0),
 ('PUSH.FAILED',       'NOTIFICATION', 'Push alert could not be sent to a device (item 163)', 'notice', 'audit_logs', 0, 0),
 ('PUSH.EXPIRED',      'NOTIFICATION', 'Push service says the device address is gone: device removed from the list (item 163)', 'info', 'audit_logs', 0, 0),
 ('PUSH.TEST_SENT',    'NOTIFICATION', 'The person sent a test push alert to their devices (item 163)', 'info', 'audit_logs', 0, 0)
ON DUPLICATE KEY UPDATE category = VALUES(category), description = VALUES(description), severity = VALUES(severity), log_table = VALUES(log_table), is_sensitive = VALUES(is_sensitive), notify = VALUES(notify);

-- 6. migration list
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by) VALUES ('migrations/035_push_subscriptions.sql', 'dfb02dc65bf64385fe3dc6e9fcb42136b89a096efd7ed216bf9bb9d0e37fc2f1', 'phpMyAdmin patch');

-- CHECK: expect table_added = 1, devices = 0, channel_push = 1, attempt_per_channel = 1, setting = 1, events = 6, migration = 1
SELECT
  (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'push_subscriptions') AS table_added,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.push_subscriptions) AS devices,
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'notification_deliveries' AND COLUMN_NAME = 'channel' AND COLUMN_TYPE LIKE '%push%') AS channel_push,
  (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'notification_deliveries' AND INDEX_NAME = 'uq_nd_attempt' AND COLUMN_NAME = 'channel') AS attempt_per_channel,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.tenant_settings WHERE tenant_id = 1 AND setting_key = 'push.enabled') AS setting,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code LIKE 'PUSH.%') AS events,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/035_push_subscriptions.sql') AS migration;
