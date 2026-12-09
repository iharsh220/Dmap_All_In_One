-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Items 33-35 (user list items 25 + 22): alerts and reminders, in-app + email.
--  - pmt_review_reminder: switched ON, now 09:00 + 17:00 IST Mon-Sat ("You have not approved X" + list)
--  - deadline_alerts (new): task / project due today or tomorrow, overdue every day, 09:30 IST Mon-Sat
--  - pending_reminders (new): artist not accepted, manager not reviewed / not accepted changes,
--    new request not accepted; Creative Lead added after 3 days. 10:00 IST Mon-Sat
--  - 6 tenant settings to switch them off or change the limits (admin settings)
-- No new table or column; changes no user, no project and no task.
-- next_run_at is cleared so the scheduler works out the next time from the new cron.
-- Safe to run more than once. Run in phpMyAdmin (SQL tab or Import).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO alembicdigilabs_Digi_dmap_revamp.scheduled_jobs (tenant_id, code, description, cron_expression, timezone, is_enabled) VALUES
 (NULL, 'pmt_review_reminder', 'PMT has not approved: reminder with the list, Mon-Sat 09:00 + 17:00 (item 33)',          '0 9,17 * * 1-6', 'Asia/Kolkata', 1),
 (NULL, 'deadline_alerts',     'Task / project due today or tomorrow, overdue every day (item 34)',                      '30 9 * * 1-6',   'Asia/Kolkata', 1),
 (NULL, 'pending_reminders',   'Not accepted / not reviewed / new request waiting; Creative Lead after N days (item 35)', '0 10 * * 1-6',   'Asia/Kolkata', 1)
ON DUPLICATE KEY UPDATE description = VALUES(description), cron_expression = VALUES(cron_expression),
  timezone = VALUES(timezone), is_enabled = 1, next_run_at = NULL;

INSERT INTO alembicdigilabs_Digi_dmap_revamp.tenant_settings (tenant_id, setting_key, setting_value, description) VALUES
 (1, 'notify.pmt_review_reminder_enabled', 'true', 'PMT not-approved reminder 09:00 + 17:00 (item 33)'),
 (1, 'notify.deadline_alerts_enabled',     'true', 'Deadline close / overdue alerts (item 34)'),
 (1, 'notify.deadline_alert_days_before',  '1',    'Alert this many days before a deadline (0 = only on the day)'),
 (1, 'notify.pending_reminders_enabled',   'true', 'Not accepted / not reviewed / new request reminders (item 35)'),
 (1, 'notify.reminder_after_hours',        '24',   'Remind when something waits longer than this'),
 (1, 'notify.escalate_after_days',         '3',    'After this many days the Creative Lead of the team is reminded too')
ON DUPLICATE KEY UPDATE description = VALUES(description);

-- the PMT reminder was OFF before: switch it on (only this one; other values you changed are kept)
UPDATE alembicdigilabs_Digi_dmap_revamp.tenant_settings SET setting_value = 'true'
 WHERE tenant_id = 1 AND setting_key = 'notify.pmt_review_reminder_enabled';

-- check: 3 jobs ON (cron 0 9,17 / 30 9 / 0 10), 6 settings
SELECT code AS item, CONCAT(cron_expression, IF(is_enabled = 1, '  ON', '  OFF')) AS found
  FROM alembicdigilabs_Digi_dmap_revamp.scheduled_jobs
 WHERE tenant_id IS NULL AND code IN ('pmt_review_reminder', 'deadline_alerts', 'pending_reminders')
UNION ALL
SELECT 'alert settings', COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.tenant_settings
 WHERE tenant_id = 1 AND setting_key IN ('notify.pmt_review_reminder_enabled', 'notify.deadline_alerts_enabled', 'notify.deadline_alert_days_before',
                                         'notify.pending_reminders_enabled', 'notify.reminder_after_hours', 'notify.escalate_after_days');
