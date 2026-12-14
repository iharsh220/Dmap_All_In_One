-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Item 73 (user 2026-12-11): linked work. A task can wait for other tasks of the project
--   (e.g. Web waits for Graphic + Video). Uses the existing table task_dependencies (no table change).
--   Event codes TASK.LINKED (links set) and TASK.UNBLOCKED (linked work approved, team told).
-- Item 75 (user 2026-12-11): overdue tasks + changes reach the artist ONCE A WEEK in one mail.
--   Event code TASK.OVERDUE_WEEKLY + the job artist_overdue_weekly (Monday 10:00 IST).
-- Changes no user, no project, no task. Safe to run more than once. Run in phpMyAdmin (SQL tab or Import).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('TASK.LINKED',         'TASK', 'Linked work set: the task waits for other tasks (item 73)',               'info',   'audit_logs', 0, 0),
 ('TASK.UNBLOCKED',      'TASK', 'Linked work approved: the waiting task can start, team told (item 73)',   'info',   'audit_logs', 0, 1),
 ('TASK.OVERDUE_WEEKLY', 'TASK', 'Weekly list of overdue tasks + changes to the artist (item 75)',          'notice', 'audit_logs', 0, 1)
ON DUPLICATE KEY UPDATE description = VALUES(description), severity = VALUES(severity), notify = VALUES(notify);

INSERT INTO alembicdigilabs_Digi_dmap_revamp.scheduled_jobs (tenant_id, code, description, cron_expression, timezone, is_enabled) VALUES
 (NULL, 'artist_overdue_weekly', 'Monday 10:00: one mail per artist with their overdue tasks + changes (item 75)', '0 10 * * 1', 'Asia/Kolkata', 1)
ON DUPLICATE KEY UPDATE description = VALUES(description), cron_expression = VALUES(cron_expression), timezone = VALUES(timezone);

-- check: 4 rows (3 event codes + 1 job)
SELECT 'event' AS what, code FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code IN ('TASK.LINKED', 'TASK.UNBLOCKED', 'TASK.OVERDUE_WEEKLY')
UNION ALL
SELECT 'job', code FROM alembicdigilabs_Digi_dmap_revamp.scheduled_jobs WHERE code = 'artist_overdue_weekly';
