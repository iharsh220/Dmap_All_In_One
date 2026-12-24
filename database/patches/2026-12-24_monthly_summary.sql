-- =====================================================================
-- D-Map 0.129.0 (item 179): monthly summary email on the 1st of every month, 09:00 IST.
-- For a database ALREADY IN USE. Run it after 2026-12-24_request_type_order.sql (or any time after the 0.120.0 patch),
-- BEFORE you start the new version. phpMyAdmin > Import (or the SQL tab). It is safe to run it more than once.
-- It ADDS the event code DIGEST.MONTHLY and the job monthly_summary. It changes no user, no project, no task.
-- Switch off later: tenant_settings notify.monthly_summary_enabled = false, or Dashboard > Jobs (scheduled_jobs.is_enabled = 0).
-- No email reaches anyone while MAIL_DELIVERY_ENABLED=false (the bell message is still made).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('DIGEST.MONTHLY', 'NOTIFICATION', 'Monthly summary on the 1st: Super Admin the company, each manager their division (item 179)', 'info', 'audit_logs', 0, 1)
ON DUPLICATE KEY UPDATE description = VALUES(description), severity = VALUES(severity), notify = VALUES(notify);

INSERT INTO alembicdigilabs_Digi_dmap_revamp.scheduled_jobs (tenant_id, code, description, cron_expression, timezone, is_enabled) VALUES
 (NULL, 'monthly_summary', '1st of the month 09:00: last month''s summary, Super Admin = company, each manager = their division (item 179)', '0 9 1 * *', 'Asia/Kolkata', 1)
ON DUPLICATE KEY UPDATE description = VALUES(description), cron_expression = VALUES(cron_expression), timezone = VALUES(timezone);

-- CHECK: expect event = 1, job = 1, job_on = 1
SELECT
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code = 'DIGEST.MONTHLY') AS event,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.scheduled_jobs WHERE code = 'monthly_summary') AS job,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.scheduled_jobs WHERE code = 'monthly_summary' AND is_enabled = 1) AS job_on;
