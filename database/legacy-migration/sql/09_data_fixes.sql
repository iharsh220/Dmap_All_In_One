-- =====================================================================
-- Legacy -> revamp migration, part 09: fix the wrong old data on the way in (item 103.2).
-- User 2026-12-16: "Migration mein auto-fix" (the old database is never changed), with these rules:
--   P03  project Completed but a task still open        -> the task is taken as approved: COMPLETED
--                                                          (open round closed, open change resolved, artist row completed)
--   P02  every task done but the project not Completed  -> project COMPLETED (completed at = its last task)
--   P05  project In progress / On hold with no task     -> back to Accepted (MANAGER_ACCEPTED): the manager adds a task or cancels
--   T04  task never submitted but has an end date       -> end date emptied
--   T06  task starts before the project was requested   -> start date = the request day (only when that is not after its end date:
--                                                          a task that also ENDED before the request stays as it is, for a person)
--   R02  closed round without an end date               -> end date = the day of its last submit (else the day it was closed),
--                                                          never before the round's start date. Also the current round of a task
--                                                          that was submitted (in manager / PMT review, or completed) but has no end date.
-- Only rows that came from the old D-Map (legacy_id_mappings). Every fix: one migration_issues row
-- (issue_type invalid_value, resolution defaulted, message "Data fix Pxx ...") and, for a status change,
-- one status_history row (transition legacy_data_fix, source migration). Same checks as
-- database/reports/2026-12-16_data_check.sql. Needs parts 01-08 first. Safe to run again (it only touches rows still wrong).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
SET time_zone = '+00:00';
USE alembicdigilabs_Digi_dmap_revamp;
SET @dmap_migration = 1;

UPDATE migration_runs SET status = 'FAILED', finished_at = UTC_TIMESTAMP(3) WHERE status = 'RUNNING' AND source_label = 'alembicdigilabs_Digi_dmap: 09 data fixes';
INSERT INTO migration_runs (tenant_id, run_uuid, mode, source_label, tool_version, status, operator, started_at)
VALUES (1, UUID(), 'apply', 'alembicdigilabs_Digi_dmap: 09 data fixes', 'sql-1.0', 'RUNNING', CURRENT_USER(), UTC_TIMESTAMP(3));
SET @run = LAST_INSERT_ID();

-- ---------- P03: project Completed, task still open -> task COMPLETED ----------
DROP TEMPORARY TABLE IF EXISTS fx_task;
CREATE TEMPORARY TABLE fx_task (task_id INT PRIMARY KEY, legacy_id BIGINT, wr_id INT, old_status VARCHAR(40), done_at DATETIME(3));
INSERT INTO fx_task (task_id, legacy_id, wr_id, old_status, done_at)
SELECT n.id, mt.legacy_id, w.id, n.status, COALESCE(w.completed_at, n.updated_at, UTC_TIMESTAMP(3))
  FROM tasks n
  JOIN work_requests w ON w.id = n.work_request_id AND w.deleted_at IS NULL AND w.status = 'COMPLETED'
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.target_table = 'tasks' AND mt.target_id = n.id
 WHERE n.tenant_id = 1 AND n.deleted_at IS NULL AND n.status NOT IN ('COMPLETED','CANCELLED');

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'tasks', f.legacy_id, 'invalid_value', 'info', 'status', f.old_status,
       'Data fix P03: the project was Completed but this task was still open: task set to COMPLETED (taken as approved)', 'defaulted'
  FROM fx_task f;
INSERT INTO status_history (tenant_id, entity_type, entity_id, work_request_id, task_id, from_status, to_status, transition_code,
                            actor_type, reason, metadata, source, occurred_at)
SELECT 1, 'task', f.task_id, f.wr_id, f.task_id, f.old_status, 'COMPLETED', 'legacy_data_fix', 'migration',
       'Old data fix: the project was completed, so this task is taken as approved', JSON_OBJECT('fix', 'P03'), 'migration', f.done_at
  FROM fx_task f;
UPDATE task_revisions r JOIN fx_task f ON f.task_id = r.task_id
   SET r.status = 'completed', r.closed_at = COALESCE(r.closed_at, f.done_at),
       r.end_date = COALESCE(r.end_date, DATE(f.done_at + INTERVAL 330 MINUTE))
 WHERE r.status = 'open';
UPDATE change_requests c JOIN fx_task f ON f.task_id = c.task_id
   SET c.status = 'RESOLVED', c.resolved_at = COALESCE(c.resolved_at, f.done_at)
 WHERE c.deleted_at IS NULL AND c.status IN ('OPEN','ACCEPTED','IN_PROGRESS');
UPDATE task_assignments a JOIN fx_task f ON f.task_id = a.task_id
   SET a.status = 'COMPLETED'
 WHERE a.status IN ('PENDING','ACCEPTED');
UPDATE tasks n JOIN fx_task f ON f.task_id = n.id
   SET n.status = 'COMPLETED', n.status_before_hold = NULL, n.completed_at = COALESCE(n.completed_at, f.done_at),
       n.end_date = COALESCE(n.end_date, DATE(f.done_at + INTERVAL 330 MINUTE));
SET @fix_p03 = (SELECT COUNT(*) FROM fx_task);

-- ---------- P02: every live task done, project not Completed -> project COMPLETED ----------
DROP TEMPORARY TABLE IF EXISTS fx_wr;
CREATE TEMPORARY TABLE fx_wr (wr_id INT PRIMARY KEY, legacy_id BIGINT, old_status VARCHAR(40), done_at DATETIME(3), code CHAR(3), new_status VARCHAR(40));
INSERT INTO fx_wr (wr_id, legacy_id, old_status, done_at, code, new_status)
SELECT w.id, mw.legacy_id, w.status,
       COALESCE((SELECT MAX(t.completed_at) FROM tasks t WHERE t.work_request_id = w.id AND t.deleted_at IS NULL AND t.status = 'COMPLETED'), w.updated_at, UTC_TIMESTAMP(3)),
       'P02', 'COMPLETED'
  FROM work_requests w
  JOIN legacy_id_mappings mw ON mw.tenant_id = 1 AND mw.legacy_table = 'work_requests' AND mw.target_table = 'work_requests' AND mw.target_id = w.id
 WHERE w.tenant_id = 1 AND w.deleted_at IS NULL AND w.status NOT IN ('COMPLETED','CANCELLED','REJECTED')
   AND EXISTS (SELECT 1 FROM tasks t WHERE t.work_request_id = w.id AND t.deleted_at IS NULL AND t.status <> 'CANCELLED')
   AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.work_request_id = w.id AND t.deleted_at IS NULL AND t.status NOT IN ('CANCELLED','COMPLETED'));

-- ---------- P05: In progress / On hold with no task -> back to Accepted ----------
INSERT INTO fx_wr (wr_id, legacy_id, old_status, done_at, code, new_status)
SELECT w.id, mw.legacy_id, w.status, COALESCE(w.accepted_at, w.updated_at, UTC_TIMESTAMP(3)), 'P05', 'MANAGER_ACCEPTED'
  FROM work_requests w
  JOIN legacy_id_mappings mw ON mw.tenant_id = 1 AND mw.legacy_table = 'work_requests' AND mw.target_table = 'work_requests' AND mw.target_id = w.id
 WHERE w.tenant_id = 1 AND w.deleted_at IS NULL AND w.status IN ('IN_PROGRESS','ON_HOLD')
   AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.work_request_id = w.id AND t.deleted_at IS NULL);

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'work_requests', f.legacy_id, 'invalid_value', 'info', 'status', f.old_status,
       IF(f.code = 'P02', 'Data fix P02: every task was done but the project was not Completed: project set to COMPLETED',
          'Data fix P05: project was in work but had no task: set back to Accepted (the manager adds a task or cancels)'), 'defaulted'
  FROM fx_wr f;
INSERT INTO status_history (tenant_id, entity_type, entity_id, work_request_id, from_status, to_status, transition_code,
                            actor_type, reason, metadata, source, occurred_at)
SELECT 1, 'work_request', f.wr_id, f.wr_id, f.old_status, f.new_status, 'legacy_data_fix', 'migration',
       IF(f.code = 'P02', 'Old data fix: every task was done, so the project is completed', 'Old data fix: no task yet, so the project is back to Accepted'),
       JSON_OBJECT('fix', f.code), 'migration', f.done_at
  FROM fx_wr f;
UPDATE work_requests w JOIN fx_wr f ON f.wr_id = w.id
   SET w.status = f.new_status, w.status_before_hold = NULL,
       w.completed_at = IF(f.code = 'P02', COALESCE(w.completed_at, f.done_at), w.completed_at),
       w.accepted_at = COALESCE(w.accepted_at, IF(f.code = 'P05', f.done_at, NULL));
SET @fix_p02 = (SELECT COUNT(*) FROM fx_wr WHERE code = 'P02');
SET @fix_p05 = (SELECT COUNT(*) FROM fx_wr WHERE code = 'P05');

-- ---------- T04: never submitted but has an end date -> end date emptied ----------
DROP TEMPORARY TABLE IF EXISTS fx_date;
CREATE TEMPORARY TABLE fx_date (task_id INT PRIMARY KEY, legacy_id BIGINT, old_value VARCHAR(40), new_value DATE NULL);
INSERT INTO fx_date (task_id, legacy_id, old_value, new_value)
SELECT n.id, mt.legacy_id, DATE_FORMAT(n.end_date, '%Y-%m-%d'), NULL
  FROM tasks n
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.target_table = 'tasks' AND mt.target_id = n.id
 WHERE n.tenant_id = 1 AND n.deleted_at IS NULL AND n.end_date IS NOT NULL AND n.status IN ('UNASSIGNED','ASSIGNED','ARTIST_ACCEPTED','IN_PROGRESS','ON_HOLD');
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'tasks', f.legacy_id, 'invalid_value', 'info', 'end_date', f.old_value,
       'Data fix T04: the task was never submitted but had an end date: end date emptied', 'defaulted' FROM fx_date f;
UPDATE task_revisions r JOIN tasks n ON n.id = r.task_id JOIN fx_date f ON f.task_id = n.id SET r.end_date = NULL WHERE r.id = n.current_revision_id;
UPDATE tasks n JOIN fx_date f ON f.task_id = n.id SET n.end_date = NULL;
SET @fix_t04 = (SELECT COUNT(*) FROM fx_date);

-- ---------- T06: starts before the project was requested -> start = request day ----------
DELETE FROM fx_date;
INSERT INTO fx_date (task_id, legacy_id, old_value, new_value)
SELECT n.id, mt.legacy_id, DATE_FORMAT(n.start_date, '%Y-%m-%d'), DATE(COALESCE(w.requested_at, w.created_at))
  FROM tasks n
  JOIN work_requests w ON w.id = n.work_request_id AND w.deleted_at IS NULL
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.target_table = 'tasks' AND mt.target_id = n.id
 WHERE n.tenant_id = 1 AND n.deleted_at IS NULL AND n.start_date IS NOT NULL AND n.start_date < DATE(COALESCE(w.requested_at, w.created_at))
   AND (n.end_date IS NULL OR n.end_date >= DATE(COALESCE(w.requested_at, w.created_at)));
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'tasks', f.legacy_id, 'invalid_value', 'info', 'start_date', f.old_value,
       CONCAT('Data fix T06: the task started before the project was requested: start date set to the request day ', DATE_FORMAT(f.new_value, '%Y-%m-%d')), 'defaulted' FROM fx_date f;
UPDATE task_revisions r JOIN fx_date f ON f.task_id = r.task_id SET r.start_date = f.new_value
 WHERE r.start_date IS NOT NULL AND r.start_date < f.new_value AND (r.end_date IS NULL OR r.end_date >= f.new_value);
UPDATE tasks n JOIN fx_date f ON f.task_id = n.id SET n.start_date = f.new_value;
SET @fix_t06 = (SELECT COUNT(*) FROM fx_date);

-- ---------- R02: closed round without an end date -> day of its last submit (else the day it was closed) ----------
DROP TEMPORARY TABLE IF EXISTS fx_rev;
CREATE TEMPORARY TABLE fx_rev (revision_id INT PRIMARY KEY, task_id INT, legacy_id BIGINT, revision_no INT, new_value DATE);
INSERT INTO fx_rev (revision_id, task_id, legacy_id, revision_no, new_value)
SELECT r.id, r.task_id, mt.legacy_id, r.revision_no,
       GREATEST(DATE(COALESCE((SELECT MAX(s.submitted_at) FROM submissions s WHERE s.revision_id = r.id), r.closed_at) + INTERVAL 330 MINUTE),
                COALESCE(r.start_date, '1000-01-01'))
  FROM task_revisions r
  JOIN tasks n ON n.id = r.task_id AND n.deleted_at IS NULL
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.target_table = 'tasks' AND mt.target_id = n.id
 WHERE r.tenant_id = 1 AND r.end_date IS NULL
   AND (r.status = 'completed' OR (r.id = n.current_revision_id AND n.status IN ('MANAGER_REVIEW','PMT_REVIEW','COMPLETED')))
   AND COALESCE((SELECT MAX(s.submitted_at) FROM submissions s WHERE s.revision_id = r.id), r.closed_at) IS NOT NULL;
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'tasks', f.legacy_id, 'invalid_value', 'info', 'end_date', CONCAT('V', f.revision_no, ' empty'),
       CONCAT('Data fix R02: round V', f.revision_no, ' was submitted / closed without an end date: set to ', DATE_FORMAT(f.new_value, '%Y-%m-%d'), ' (its last submit / close day)'), 'defaulted' FROM fx_rev f;
UPDATE task_revisions r JOIN fx_rev f ON f.revision_id = r.id SET r.end_date = f.new_value;
UPDATE tasks n JOIN fx_rev f ON f.task_id = n.id AND f.revision_id = n.current_revision_id SET n.end_date = COALESCE(n.end_date, f.new_value);
SET @fix_r02 = (SELECT COUNT(*) FROM fx_rev);

DROP TEMPORARY TABLE IF EXISTS fx_task;
DROP TEMPORARY TABLE IF EXISTS fx_wr;
DROP TEMPORARY TABLE IF EXISTS fx_date;
DROP TEMPORARY TABLE IF EXISTS fx_rev;

UPDATE migration_runs
   SET status = 'SUCCEEDED', finished_at = UTC_TIMESTAMP(3),
       summary = JSON_OBJECT('p03_tasks_completed', @fix_p03, 'p02_projects_completed', @fix_p02, 'p05_projects_back_to_accepted', @fix_p05,
                             't04_end_dates_emptied', @fix_t04, 't06_start_dates_set', @fix_t06, 'r02_round_end_dates_set', @fix_r02,
                             'issues_this_run', (SELECT COUNT(*) FROM migration_issues WHERE run_id = @run))
 WHERE id = @run;

SELECT 'part 09 done' AS info, summary FROM migration_runs WHERE id = @run;
