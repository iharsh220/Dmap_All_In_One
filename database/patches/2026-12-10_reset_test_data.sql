-- =====================================================================
-- Patch 2026-12-10 (reset): EMPTY THE DATABASE FOR TESTING
-- Database: alembicdigilabs_Digi_dmap_revamp  (phpMyAdmin > SQL tab)
--
-- !!! THIS DELETES DATA. TAKE A BACKUP FIRST: phpMyAdmin > Export > Quick > SQL > Go.
--
-- KEEPS (untouched):
--   users, user_role_scopes (roles/grants), division_members, field_profiles,
--   password_history, all master data (divisions, departments, designations,
--   locations, job roles, request/project/task/change types and their links,
--   brief options, work mediums, metrics, rate cards), roles, permissions,
--   workflow, notification templates + preferences, audit event catalog,
--   scheduled jobs, log retention policies, tenant settings/features,
--   schema_migrations, migration run history,
--   task templates, holidays, the brand library (item 87: logos / fonts stay; they belong to brands, not to projects).
--   Field users stay as users (you said: keep all users).
--
-- CLEARS:
--   * work: projects, requests, tasks, changes, submissions, reviews, status
--     history, comments, files (DB rows only) + pins on images, pins, handovers, covers, feedback
--   * leaves, work reports, weekly reports
--   * field force: field activities, doctors, data imports
--   * notifications, outbox, job runs, master-data requests
--   * all logs (audit, auth, api, data access, security, error, client, purge)
--   * sessions + tokens => everybody must sign in again
--   * number sequences => next request is WR-...-000001 again
--   * legacy id mappings of the cleared work rows (so a later re-import is not skipped)
--
-- Why TRUNCATE: the safety triggers block DELETE on work tables; TRUNCATE
-- skips them and resets the auto numbers. FK checks are off only during it.
-- Uploaded files on disk (storage/uploads) are NOT deleted - delete by hand if you want.
-- Safe to run again.
-- =====================================================================

SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;

-- ---------------- work data
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.projects;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.work_requests;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.work_request_managers;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.work_request_deferrals;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.tasks;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.task_dependencies;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.task_revisions;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.task_assignments;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.change_requests;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.change_request_types;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.submissions;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.submission_metrics;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.submission_corrections; -- item 105 (left out before 0.103.0)
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.review_decisions;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.status_history;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.comments;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.comment_versions;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.comment_reads;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.attachments;
-- item 84 (2026-12-15): pins on images belong to the cleared files (else they would sit on the wrong image after a re-import)
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.file_annotations;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.raw_file_requests;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.task_feedback;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.feedback_asks;  -- item 145 / 146
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.brief_receipts; -- item 144
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.qc_feedback;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.user_pins;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.access_covers;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.handovers;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.handover_items;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.master_data_requests;

-- ---------------- leaves + reports
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.leaves;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.work_reports;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.weekly_reports;

-- ---------------- field force
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.field_activities;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.doctors;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.data_imports;

-- ---------------- notifications + background jobs
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.notifications;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.notification_deliveries;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.outbox_jobs;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.job_runs;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.scheduled_job_runs;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.idempotency_keys;

-- ---------------- sign-ins (everybody signs in again)
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.user_sessions;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.user_tokens;

-- ---------------- logs
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.audit_logs;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.auth_events;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.api_request_logs;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.data_access_logs;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.security_events;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.error_logs;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.client_events;
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.log_purge_runs;

-- ---------------- numbering restarts (WR / TK / CR ...)
TRUNCATE TABLE alembicdigilabs_Digi_dmap_revamp.id_sequences;

SET FOREIGN_KEY_CHECKS = 1;

-- ---------------- legacy mappings of cleared rows (users + master data mappings stay)
DELETE FROM alembicdigilabs_Digi_dmap_revamp.legacy_id_mappings
 WHERE target_table IN ('projects','work_requests','work_request_managers','tasks','task_assignments',
                        'change_requests','change_request_types','submissions','review_decisions',
                        'status_history','comments','attachments','task_feedback','qc_feedback',
                        'leaves','work_reports','weekly_reports','field_activities','doctors',
                        'raw_file_requests','handovers','handover_items','access_covers','notifications');

-- ---------------- one log row for the reset itself
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('SYSTEM.DATA_RESET', 'SYSTEM', 'Test data cleared by a DB patch (users + master data kept)', 'critical', 'audit_logs', 0, 0)
ON DUPLICATE KEY UPDATE description = VALUES(description), severity = VALUES(severity);

INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_logs
  (tenant_id, event_code, category, action, outcome, severity, actor_type, actor_name, reason, source)
SELECT t.id, 'SYSTEM.DATA_RESET', 'SYSTEM', 'reset', 'success', 'critical', 'system', 'phpMyAdmin patch',
       'Reset for testing: work, leaves, reports, field force, notifications, logs, sessions cleared', 'db_procedure'
  FROM alembicdigilabs_Digi_dmap_revamp.tenants t;

-- ---------------- check: kept counts > 0, cleared counts = 0, reset_log = number of tenants (1)
SELECT
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.users)            AS kept_users,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.user_role_scopes) AS kept_grants,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.divisions)        AS kept_divisions,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.work_requests)    AS requests_0,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.tasks)            AS tasks_0,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.comments)         AS comments_0,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.leaves)           AS leaves_0,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.work_reports)     AS work_reports_0,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.doctors)          AS doctors_0,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.user_sessions)    AS sessions_0,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_logs WHERE event_code = 'SYSTEM.DATA_RESET') AS reset_log;
