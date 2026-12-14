-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Item 82 (2026-12-14): step SLA alerts. Mon-Sat 11:00 IST: a step that waits longer than its limit
-- (by "How planned": Delayed / Rushed 1 working day, Well-timed 2, Visionary 3) tells the next level
-- (Creative Lead of the team; for an artist who has not accepted: the task's manager); twice the limit: the Super Admin too.
-- Adds the event code SLA.BREACHED and the job sla_alerts. Switch off: tenant_settings sla.enabled = false
-- or scheduled_jobs.is_enabled = 0. Changes no user, no project, no task. Safe to run more than once.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('SLA.BREACHED', 'NOTIFICATION', 'A step waited longer than its limit: next level told (item 82)', 'warning', 'audit_logs', 0, 1)
ON DUPLICATE KEY UPDATE description = VALUES(description), severity = VALUES(severity), notify = VALUES(notify);

INSERT INTO alembicdigilabs_Digi_dmap_revamp.scheduled_jobs (tenant_id, code, description, cron_expression, timezone, is_enabled) VALUES
 (NULL, 'sla_alerts', 'Mon-Sat 11:00: a step waits longer than its limit (by How planned) -> the next level is told (item 82)', '0 11 * * 1-6', 'Asia/Kolkata', 1)
ON DUPLICATE KEY UPDATE description = VALUES(description), cron_expression = VALUES(cron_expression), timezone = VALUES(timezone);

-- check: 2 rows (1 event code + 1 job)
SELECT 'event' AS what, code FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code = 'SLA.BREACHED'
UNION ALL
SELECT 'job', code FROM alembicdigilabs_Digi_dmap_revamp.scheduled_jobs WHERE code = 'sla_alerts';
