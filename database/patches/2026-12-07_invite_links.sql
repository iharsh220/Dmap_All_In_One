-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Invite / set-password links (D-029): new audit event USER.INVITE_SENT.
-- Safe to run more than once. Run in phpMyAdmin (SQL tab or Import).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify)
VALUES ('USER.INVITE_SENT', 'USER', 'Invite / set-password link emailed (result logged)', 'notice', 'audit_logs', 1, 0)
ON DUPLICATE KEY UPDATE description = VALUES(description);
