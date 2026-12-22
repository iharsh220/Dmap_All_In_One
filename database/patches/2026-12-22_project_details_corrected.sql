-- =====================================================================
-- D-Map 0.107.0 (item 152): the manager corrects project details the requester gave wrong. For a database ALREADY IN USE.
-- Run it BEFORE you start the new version. phpMyAdmin > Import (or the SQL tab). It is safe to run it more than once.
-- It ADDS: 1 log event. No table changes. It changes no user, project, task, change or file.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('WORK_REQUEST.DETAILS_CORRECTED', 'WORK_REQUEST', 'Manager corrected the project details the requester gave, with a reason; the requester is told (item 152)', 'notice', 'audit_logs', 0, 1)
ON DUPLICATE KEY UPDATE category = VALUES(category), description = VALUES(description), severity = VALUES(severity), log_table = VALUES(log_table), is_sensitive = VALUES(is_sensitive), notify = VALUES(notify);

-- CHECK: expect event_added = 1
SELECT (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code = 'WORK_REQUEST.DETAILS_CORRECTED') AS event_added;
