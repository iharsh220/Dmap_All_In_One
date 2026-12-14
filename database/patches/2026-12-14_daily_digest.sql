-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Item 80 (2026-12-14): morning digest. Mon-Sat 09:00 IST, one email per manager / Creative Lead with their
-- team's day (new requests, to review, changes to accept / assign, tasks without an artist, due today, overdue).
-- Adds the event code DIGEST.DAILY and the job daily_digest. Switch off: tenant_settings notify.daily_digest_enabled = false
-- or scheduled_jobs.is_enabled = 0. Changes no user, no project, no task. Safe to run more than once.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('DIGEST.DAILY', 'NOTIFICATION', 'Morning digest to managers + leads: their team''s day (item 80)', 'info', 'audit_logs', 0, 1)
ON DUPLICATE KEY UPDATE description = VALUES(description), severity = VALUES(severity), notify = VALUES(notify);

INSERT INTO alembicdigilabs_Digi_dmap_revamp.scheduled_jobs (tenant_id, code, description, cron_expression, timezone, is_enabled) VALUES
 (NULL, 'daily_digest', 'Mon-Sat 09:00: one morning mail per manager / lead with the team''s day (item 80)', '0 9 * * 1-6', 'Asia/Kolkata', 1)
ON DUPLICATE KEY UPDATE description = VALUES(description), cron_expression = VALUES(cron_expression), timezone = VALUES(timezone);

-- check: 2 rows (1 event code + 1 job)
SELECT 'event' AS what, code FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code = 'DIGEST.DAILY'
UNION ALL
SELECT 'job', code FROM alembicdigilabs_Digi_dmap_revamp.scheduled_jobs WHERE code = 'daily_digest';
