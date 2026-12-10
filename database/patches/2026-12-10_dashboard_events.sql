-- =====================================================================
-- Patch 2026-12-10: Dashboard (item 36, legacy admin panel copy)
-- Run once in phpMyAdmin on alembicdigilabs_Digi_dmap_revamp. Safe to run again.
-- Adds 2 log event codes for master data change requests. Adds no table and changes no other row:
-- the Dashboard keeps its data in tables that already exist (master_data_requests, weekly_reports).
-- =====================================================================

SET NAMES utf8mb4;

-- 1. log event codes
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('MASTER_REQUEST.CREATED', 'ORG', 'Master data change requested by a manager (item 36)',  'info', 'audit_logs', 0, 1),
 ('MASTER_REQUEST.UPDATED', 'ORG', 'Master data change request status / comment (item 36)', 'info', 'audit_logs', 0, 1)
ON DUPLICATE KEY UPDATE description = VALUES(description), severity = VALUES(severity), notify = VALUES(notify);

-- 2. check: expect 2, 1, 1 (the last two show the tables the Dashboard uses are there)
SELECT
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code IN ('MASTER_REQUEST.CREATED', 'MASTER_REQUEST.UPDATED')) AS master_request_events,
  (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'master_data_requests') AS master_data_requests_table,
  (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'weekly_reports') AS weekly_reports_table;
