-- =====================================================================
-- D-Map 0.103.0 (item 146): ask old work for feedback by hand, manager "Away". For a database ALREADY IN USE.
-- Run it AFTER 2026-12-21_output_feedback.sql and BEFORE you start the new version.
-- phpMyAdmin > Import (or the SQL tab). It is safe to run it more than once.
-- It ADDS: 2 empty columns on feedback_asks, 2 empty columns + 1 index on access_covers,
-- the cover type 'manager_away', 3 log events. It changes no user, project, task, change, file or feedback.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. feedback_asks: who asked by hand + note (only when missing)
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'feedback_asks' AND COLUMN_NAME = 'asked_by') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.feedback_asks ADD COLUMN asked_by INT UNSIGNED NULL COMMENT ''Admin / manager who asked by hand (item 146); NULL = asked by itself'' AFTER asked_at', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'feedback_asks' AND COLUMN_NAME = 'ask_note') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.feedback_asks ADD COLUMN ask_note VARCHAR(255) NULL COMMENT ''Message to the requester with a hand-made ask'' AFTER asked_by', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
SET @sql = IF((SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'feedback_asks' AND CONSTRAINT_NAME = 'fk_feedback_asks_asked_by') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.feedback_asks ADD CONSTRAINT fk_feedback_asks_asked_by FOREIGN KEY (asked_by) REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id)', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- 2. access_covers: the new cover type + exact times + index
ALTER TABLE alembicdigilabs_Digi_dmap_revamp.access_covers MODIFY COLUMN cover_type ENUM('pmt_backup','manager_away') NOT NULL DEFAULT 'pmt_backup';
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'access_covers' AND COLUMN_NAME = 'starts_at') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.access_covers ADD COLUMN starts_at DATETIME(3) NULL COMMENT ''manager_away: exact start (UTC)'' AFTER ends_on', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'access_covers' AND COLUMN_NAME = 'ends_at') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.access_covers ADD COLUMN ends_at DATETIME(3) NULL COMMENT ''manager_away: exact end (UTC); "I am back" sets revoked_at'' AFTER starts_at', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;
SET @sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'access_covers' AND INDEX_NAME = 'ix_access_covers_type') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.access_covers ADD KEY ix_access_covers_type (cover_type, cover_user_id, ends_on)', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- 3. log events
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('ACCESS.AWAY_SET',   'ACCESS',   'Manager is away: the chosen Creative Lead(s) act for them until the end time (item 146)', 'notice', 'audit_logs', 1, 1),
 ('ACCESS.AWAY_ENDED', 'ACCESS',   'Manager is back ("I am back" or by an admin) before the end time (item 146)', 'notice', 'audit_logs', 1, 1),
 ('FEEDBACK.ASKED',    'FEEDBACK', 'Admin / manager asked the requester for feedback by hand (old work, item 146)', 'info', 'audit_logs', 0, 1)
ON DUPLICATE KEY UPDATE category = VALUES(category), description = VALUES(description), severity = VALUES(severity), log_table = VALUES(log_table), is_sensitive = VALUES(is_sensitive), notify = VALUES(notify);

-- 4. migration list
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by) VALUES ('migrations/029_feedback_ask_manager_away.sql', '1fce1bde110ea52cfdad8ed7326922b985913f8838fb8c048a5ae438da33889a', 'phpMyAdmin patch');

-- CHECK: expect ask_columns = 2, away_type = 1, time_columns = 2, events = 3, migration = 1
SELECT
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'feedback_asks' AND COLUMN_NAME IN ('asked_by','ask_note')) AS ask_columns,
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'access_covers' AND COLUMN_NAME = 'cover_type' AND COLUMN_TYPE LIKE '%manager_away%') AS away_type,
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'access_covers' AND COLUMN_NAME IN ('starts_at','ends_at')) AS time_columns,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code IN ('ACCESS.AWAY_SET','ACCESS.AWAY_ENDED','FEEDBACK.ASKED')) AS events,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/029_feedback_ask_manager_away.sql') AS migration;
