-- =====================================================================
-- Patch 2026-12-10 (2): field force login + import (item 54)
-- Run once in phpMyAdmin on alembicdigilabs_Digi_dmap_revamp. Safe to run again.
-- Adds 2 log event codes. Adds no table and changes no other row
-- (field users = users + field_profiles, doctors = doctors, imports = data_imports: all exist already).
-- =====================================================================

SET NAMES utf8mb4;

-- 1. log event codes
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('FIELD.USERS_IMPORTED', 'FIELD', 'Field user list imported (item 54)', 'notice', 'audit_logs', 0, 0),
 ('FIELD.USER_CHANGED',   'FIELD', 'Field user added, changed or set inactive by an import (item 54)', 'info', 'audit_logs', 0, 0)
ON DUPLICATE KEY UPDATE description = VALUES(description), severity = VALUES(severity), notify = VALUES(notify);

-- 2. check: expect 2
SELECT COUNT(*) AS field_import_events
  FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types
 WHERE code IN ('FIELD.USERS_IMPORTED', 'FIELD.USER_CHANGED');
