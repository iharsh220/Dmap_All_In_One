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
--   P06  (user 2026-12-18) project Completed: every task / change of it closed, and its empty dates filled from the nearest
--        known date: start = the day it was given / opened, end = its last submit / close / project completion day (never before
--        the start), deadline = its end date. Cancelled tasks and cancelled rounds stay as they are.
--   T07  (user 2026-12-18) start date after the end date -> start date = end date (task and every round)
--   P07  (item 164, user 2026-12-23) work the old D-Map never shared with the requester (intimate_client = 0, no share date):
--        P07a waiting for the requester, nothing ever shared -> COMPLETED + internal ("Done internally");
--        P07b waiting for the requester, only the last change not shared -> COMPLETED (change closed);
--        P07c completed and nothing ever shared -> internal + "Closed in old D-Map" (tasks.legacy_closed). Runs first (a, b) and last (c),
--        so P02 then completes a project whose tasks are all done.
--   P08  (item 167, user 2026-12-23) every task / change of an open old project is 'completed' in the old D-Map (review still
--        pending) -> its tasks COMPLETED, so P02 completes the project (date = its last task).
--   P09  (item 218, user 2026-12-30) project Cancelled / Rejected but a task still open -> task CANCELLED (artist released,
--        open changes cancelled). Runs last.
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

-- ---------- P07 (item 164, user 2026-12-23): work the old D-Map never shared with the requester ----------
-- Old D-Map: the manager's approval moved a task to "pm_review" whether or not it was shared; it reached the requester only with
-- intimate_client <> 0 (date in shared_with_client_at). Requester-side proof of sharing = the old flag / date on the task or any of its
-- changes, a requester decision, a change of it, or a file shared with the requester.
--   P07a  waiting for the requester but NOTHING of the task was ever shared -> COMPLETED + internal ("Done internally")
--   P07b  waiting for the requester, the task was shared before but its last change was not -> COMPLETED (change closed), not internal
--   P07c  (at the end) COMPLETED and nothing of it ever shared (closed with "mark as complete", or a completed project) -> internal +
--         "Closed in old D-Map" (tasks.legacy_closed)
--   P07d  (at the end) a change completed and never shared -> "Closed in old D-Map" (change_requests.legacy_closed)
--   P07e  (at the end) a completed project whose tasks are all old internal work -> "Closed in old D-Map" (work_requests.legacy_closed)
-- Open, in-progress, shared-and-waiting and change work is NOT closed: it keeps its status (user 2026-12-23, point 4).
DROP TEMPORARY TABLE IF EXISTS fx_share;
CREATE TEMPORARY TABLE fx_share (task_id INT PRIMARY KEY, legacy_id BIGINT, wr_id INT, status VARCHAR(40), rev_no INT,
                                 ever_shared TINYINT NOT NULL DEFAULT 0, cur_shared TINYINT NOT NULL DEFAULT 0, done_at DATETIME(3) NULL);
INSERT INTO fx_share (task_id, legacy_id, wr_id, status, rev_no)
SELECT n.id, mt.legacy_id, n.work_request_id, n.status, n.current_revision_no
  FROM tasks n JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.target_table = 'tasks' AND mt.target_id = n.id
 WHERE n.tenant_id = 1 AND n.deleted_at IS NULL AND n.status IN ('PMT_REVIEW','COMPLETED');
UPDATE fx_share f JOIN alembicdigilabs_Digi_dmap.tasks lt ON lt.id = f.legacy_id
   SET f.ever_shared = 1, f.cur_shared = IF(f.rev_no = 1, 1, f.cur_shared)
 WHERE COALESCE(lt.intimate_client, 0) <> 0 OR lt.shared_with_client_at IS NOT NULL;
UPDATE fx_share f SET f.ever_shared = 1
 WHERE EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.issue_assignments li WHERE li.task_id = f.legacy_id AND li.is_deleted = 0
                 AND (COALESCE(li.intimate_client, 0) <> 0 OR li.shared_with_client_at IS NOT NULL))
    OR EXISTS (SELECT 1 FROM review_decisions d WHERE d.task_id = f.task_id AND d.stage = 'pmt')
    OR EXISTS (SELECT 1 FROM change_requests c WHERE c.task_id = f.task_id AND c.deleted_at IS NULL)
    OR EXISTS (SELECT 1 FROM attachments a WHERE a.task_id = f.task_id AND a.shared_with_pmt = 1 AND a.deleted_at IS NULL);
UPDATE fx_share f
   SET f.cur_shared = 1
 WHERE f.rev_no > 1 AND EXISTS (SELECT 1 FROM tasks n JOIN change_requests c ON c.revision_id = n.current_revision_id
                                  JOIN legacy_id_mappings mc ON mc.tenant_id = 1 AND mc.legacy_table = 'issue_assignments' AND mc.target_table = 'change_requests' AND mc.target_id = c.id
                                  JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = mc.legacy_id
                                 WHERE n.id = f.task_id AND (COALESCE(li.intimate_client, 0) <> 0 OR li.shared_with_client_at IS NOT NULL));
UPDATE fx_share f JOIN tasks n ON n.id = f.task_id
   SET f.done_at = COALESCE((SELECT MAX(d.decided_at) FROM review_decisions d WHERE d.task_id = f.task_id AND d.revision_id = n.current_revision_id
                              AND d.stage = 'manager' AND d.decision = 'approved'), n.updated_at, UTC_TIMESTAMP(3))
 WHERE f.status = 'PMT_REVIEW';

DROP TEMPORARY TABLE IF EXISTS fx_p07;
CREATE TEMPORARY TABLE fx_p07 (task_id INT PRIMARY KEY, legacy_id BIGINT, wr_id INT, code CHAR(4), done_at DATETIME(3));
INSERT INTO fx_p07 (task_id, legacy_id, wr_id, code, done_at)
SELECT task_id, legacy_id, wr_id, IF(ever_shared = 0, 'P07a', 'P07b'), done_at FROM fx_share
 WHERE status = 'PMT_REVIEW' AND (ever_shared = 0 OR cur_shared = 0);

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'tasks', f.legacy_id, 'invalid_value', 'info', 'status', 'PMT_REVIEW',
       IF(f.code = 'P07a', 'Data fix P07a: approved by the manager in the old D-Map but never shared with the requester: COMPLETED as internal work',
          'Data fix P07b: the last change was approved by the manager in the old D-Map but never shared with the requester: COMPLETED'), 'defaulted'
  FROM fx_p07 f;
INSERT INTO status_history (tenant_id, entity_type, entity_id, work_request_id, task_id, from_status, to_status, transition_code,
                            actor_type, reason, metadata, source, occurred_at)
SELECT 1, 'task', f.task_id, f.wr_id, f.task_id, 'PMT_REVIEW', 'COMPLETED', 'legacy_data_fix', 'migration',
       IF(f.code = 'P07a', 'Old D-Map: approved by the manager and never shared with the requester, so it is done internally',
          'Old D-Map: the last change was approved by the manager and never shared with the requester, so it is closed'),
       JSON_OBJECT('fix', f.code, 'internal', f.code = 'P07a'), 'migration', f.done_at
  FROM fx_p07 f;
UPDATE task_revisions r JOIN tasks n ON n.current_revision_id = r.id JOIN fx_p07 f ON f.task_id = n.id
   SET r.status = 'completed', r.closed_at = COALESCE(r.closed_at, f.done_at)
 WHERE r.status = 'open';
UPDATE change_requests c JOIN tasks n ON n.current_revision_id = c.revision_id JOIN fx_p07 f ON f.task_id = n.id
   SET c.status = 'RESOLVED', c.resolved_at = COALESCE(c.resolved_at, f.done_at)
 WHERE c.deleted_at IS NULL AND c.status IN ('OPEN','ACCEPTED','IN_PROGRESS');
UPDATE task_assignments a JOIN fx_p07 f ON f.task_id = a.task_id
   SET a.status = 'COMPLETED'
 WHERE a.status IN ('PENDING','ACCEPTED');
UPDATE tasks n JOIN fx_p07 f ON f.task_id = n.id
   SET n.status = 'COMPLETED', n.status_before_hold = NULL, n.is_internal = IF(f.code = 'P07a', 1, n.is_internal),
       n.completed_at = COALESCE(n.completed_at, f.done_at), n.end_date = COALESCE(n.end_date, DATE(f.done_at + INTERVAL 330 MINUTE));
SET @fix_p07a = (SELECT COUNT(*) FROM fx_p07 WHERE code = 'P07a');
SET @fix_p07b = (SELECT COUNT(*) FROM fx_p07 WHERE code = 'P07b');

-- ---------- P08 (item 167, user 2026-12-23): old project whose every task / change is "completed" in the old D-Map ----------
-- "bhale review pending ho kuch bhi ho old projects me if task and changes completed hai sare to project migration ke time completed
-- hone chahiye" (example WR-LEG-1770: task completed, review stage pm_review, project still accepted).
-- Old D-Map project not completed / cancelled / rejected, at least one live task, every live (not deleted, not cancelled) task has the
-- old status 'completed' and every live change of them is 'completed' or 'cancelled' -> each of its tasks still in review
-- (manager / requester review, any stage) is COMPLETED here (open round closed, open change resolved, artist row completed).
-- Done day = the manager approval of the current round, else its last submit, else its end date, else the last update.
-- P02 below then completes the project with the date of its last task. Shared work stays shared; never-shared work becomes
-- internal by P07c at the end.
DROP TEMPORARY TABLE IF EXISTS fx_p08;
CREATE TEMPORARY TABLE fx_p08 (task_id INT PRIMARY KEY, legacy_id BIGINT, wr_id INT, old_status VARCHAR(40), done_at DATETIME(3));
INSERT INTO fx_p08 (task_id, legacy_id, wr_id, old_status, done_at)
SELECT n.id, mt.legacy_id, w.id, n.status,
       COALESCE((SELECT MAX(d.decided_at) FROM review_decisions d WHERE d.task_id = n.id AND d.revision_id = n.current_revision_id
                  AND d.stage = 'manager' AND d.decision = 'approved'),
                (SELECT MAX(s.submitted_at) FROM submissions s WHERE s.revision_id = n.current_revision_id),
                IF(n.end_date IS NULL, NULL, TIMESTAMP(n.end_date, '12:30:00')),
                n.updated_at, UTC_TIMESTAMP(3))
  FROM tasks n
  JOIN work_requests w ON w.id = n.work_request_id AND w.deleted_at IS NULL AND w.status NOT IN ('COMPLETED','CANCELLED','REJECTED')
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.target_table = 'tasks' AND mt.target_id = n.id
  JOIN legacy_id_mappings mw ON mw.tenant_id = 1 AND mw.legacy_table = 'work_requests' AND mw.target_table = 'work_requests' AND mw.target_id = w.id
  JOIN alembicdigilabs_Digi_dmap.work_requests lw ON lw.id = mw.legacy_id
  JOIN alembicdigilabs_Digi_dmap.tasks lt ON lt.id = mt.legacy_id
 WHERE n.tenant_id = 1 AND n.deleted_at IS NULL AND n.status NOT IN ('COMPLETED','CANCELLED')
   AND lt.status = 'completed'
   AND lw.status NOT IN ('completed','cancelled','rejected')
   AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.tasks o WHERE o.work_request_id = lw.id AND COALESCE(o.is_deleted, 0) = 0
                     AND o.status NOT IN ('completed','cancelled'))
   AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.tasks o JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.task_id = o.id
                    WHERE o.work_request_id = lw.id AND COALESCE(o.is_deleted, 0) = 0 AND o.status <> 'cancelled'
                      AND COALESCE(li.is_deleted, 0) = 0 AND li.status NOT IN ('completed','cancelled'));

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'tasks', f.legacy_id, 'invalid_value', 'info', 'status', f.old_status,
       'Data fix P08: every task and change of the project was completed in the old D-Map (review still pending): task set to COMPLETED', 'defaulted'
  FROM fx_p08 f;
INSERT INTO status_history (tenant_id, entity_type, entity_id, work_request_id, task_id, from_status, to_status, transition_code,
                            actor_type, reason, metadata, source, occurred_at)
SELECT 1, 'task', f.task_id, f.wr_id, f.task_id, f.old_status, 'COMPLETED', 'legacy_data_fix', 'migration',
       'Old data fix: every task and change of the project was completed in the old D-Map, so this task is completed (review was still pending)',
       JSON_OBJECT('fix', 'P08'), 'migration', f.done_at
  FROM fx_p08 f;
UPDATE task_revisions r JOIN fx_p08 f ON f.task_id = r.task_id
   SET r.status = 'completed', r.closed_at = COALESCE(r.closed_at, f.done_at),
       r.end_date = COALESCE(r.end_date, DATE(f.done_at + INTERVAL 330 MINUTE))
 WHERE r.status = 'open';
UPDATE change_requests c JOIN fx_p08 f ON f.task_id = c.task_id
   SET c.status = 'RESOLVED', c.resolved_at = COALESCE(c.resolved_at, f.done_at)
 WHERE c.deleted_at IS NULL AND c.status IN ('OPEN','ACCEPTED','IN_PROGRESS');
UPDATE task_assignments a JOIN fx_p08 f ON f.task_id = a.task_id
   SET a.status = 'COMPLETED'
 WHERE a.status IN ('PENDING','ACCEPTED');
UPDATE tasks n JOIN fx_p08 f ON f.task_id = n.id
   SET n.status = 'COMPLETED', n.status_before_hold = NULL, n.completed_at = COALESCE(n.completed_at, f.done_at),
       n.end_date = COALESCE(n.end_date, DATE(f.done_at + INTERVAL 330 MINUTE));
SET @fix_p08 = (SELECT COUNT(*) FROM fx_p08);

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

-- ---------- P06: project Completed -> every task / change closed, empty dates filled (user 2026-12-18) ----------
-- (runs after P03 / P02 / R02, so projects completed above and end dates set from submits are used)
DROP TEMPORARY TABLE IF EXISTS fx_done;
CREATE TEMPORARY TABLE fx_done (task_id INT PRIMARY KEY, legacy_id BIGINT, wr_done DATETIME(3));
INSERT INTO fx_done (task_id, legacy_id, wr_done)
SELECT n.id, mt.legacy_id, COALESCE(w.completed_at, n.completed_at, n.updated_at)
  FROM tasks n
  JOIN work_requests w ON w.id = n.work_request_id AND w.deleted_at IS NULL AND w.status = 'COMPLETED'
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.target_table = 'tasks' AND mt.target_id = n.id
 WHERE n.tenant_id = 1 AND n.deleted_at IS NULL AND n.status = 'COMPLETED';
-- a round still open on a completed task of a completed project -> completed; its open change -> resolved
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'tasks', f.legacy_id, 'invalid_value', 'info', 'status', CONCAT('V', r.revision_no, ' ', r.status),
       CONCAT('Data fix P06: the project was Completed but round V', r.revision_no, ' was still open: round completed'), 'defaulted'
  FROM task_revisions r JOIN fx_done f ON f.task_id = r.task_id WHERE r.status = 'open';
SET @fix_p06_rounds = ROW_COUNT();
UPDATE task_revisions r JOIN fx_done f ON f.task_id = r.task_id
   SET r.status = 'completed', r.closed_at = COALESCE(r.closed_at, f.wr_done) WHERE r.status = 'open';
UPDATE change_requests c JOIN fx_done f ON f.task_id = c.task_id
   SET c.status = 'RESOLVED', c.resolved_at = COALESCE(c.resolved_at, f.wr_done)
 WHERE c.deleted_at IS NULL AND c.status IN ('OPEN','ACCEPTED','IN_PROGRESS');
UPDATE task_assignments a JOIN fx_done f ON f.task_id = a.task_id SET a.status = 'COMPLETED' WHERE a.status IN ('PENDING','ACCEPTED');

-- the nearest known dates of every completed round (IST days)
DROP TEMPORARY TABLE IF EXISTS fx_fill;
CREATE TEMPORARY TABLE fx_fill (revision_id INT PRIMARY KEY, task_id INT, legacy_id BIGINT, revision_no INT,
  s_old DATE NULL, e_old DATE NULL, d_old DATE NULL, s_new DATE NULL, e_new DATE NULL, d_new DATE NULL);
INSERT INTO fx_fill (revision_id, task_id, legacy_id, revision_no, s_old, e_old, d_old, s_new, e_new)
SELECT r.id, r.task_id, f.legacy_id, r.revision_no, r.start_date, r.end_date, r.deadline,
       COALESCE(r.start_date, DATE(COALESCE((SELECT MIN(COALESCE(a.accepted_at, a.assigned_at)) FROM task_assignments a WHERE a.revision_id = r.id), r.opened_at) + INTERVAL 330 MINUTE)),
       COALESCE(r.end_date, DATE(COALESCE((SELECT MAX(s.submitted_at) FROM submissions s WHERE s.revision_id = r.id), r.closed_at, f.wr_done) + INTERVAL 330 MINUTE))
  FROM task_revisions r JOIN fx_done f ON f.task_id = r.task_id
 WHERE r.status = 'completed' AND (r.start_date IS NULL OR r.end_date IS NULL OR r.deadline IS NULL);
UPDATE fx_fill SET e_new = GREATEST(e_new, s_new) WHERE e_old IS NULL AND s_new IS NOT NULL AND e_new IS NOT NULL;  -- an end is never before its start
UPDATE fx_fill SET s_new = LEAST(s_new, e_new) WHERE s_old IS NULL AND s_new IS NOT NULL AND e_new IS NOT NULL;
UPDATE fx_fill SET d_new = COALESCE(d_old, e_new);
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'tasks', f.legacy_id, 'invalid_value', 'info',
       TRIM(BOTH ',' FROM CONCAT(IF(f.s_old IS NULL, 'start_date,', ''), IF(f.e_old IS NULL, 'end_date,', ''), IF(f.d_old IS NULL, 'deadline', ''))),
       CONCAT('V', f.revision_no, ' empty'),
       CONCAT('Data fix P06: completed project, round V', f.revision_no, ' had empty dates: start ', COALESCE(DATE_FORMAT(f.s_new, '%Y-%m-%d'), '-'),
              ', end ', COALESCE(DATE_FORMAT(f.e_new, '%Y-%m-%d'), '-'), ', deadline ', COALESCE(DATE_FORMAT(f.d_new, '%Y-%m-%d'), '-'), ' (nearest known dates)'), 'defaulted'
  FROM fx_fill f WHERE (f.s_old IS NULL AND f.s_new IS NOT NULL) OR (f.e_old IS NULL AND f.e_new IS NOT NULL) OR (f.d_old IS NULL AND f.d_new IS NOT NULL);
SET @fix_p06_dates = ROW_COUNT();
UPDATE task_revisions r JOIN fx_fill f ON f.revision_id = r.id
   SET r.start_date = COALESCE(r.start_date, f.s_new), r.end_date = COALESCE(r.end_date, f.e_new), r.deadline = COALESCE(r.deadline, f.d_new);
-- the task row keeps round 1 (V1); a change keeps its own deadline
UPDATE tasks n JOIN task_revisions r ON r.task_id = n.id AND r.revision_no = 1 JOIN fx_done f ON f.task_id = n.id
   SET n.start_date = COALESCE(n.start_date, r.start_date), n.end_date = COALESCE(n.end_date, r.end_date), n.deadline = COALESCE(n.deadline, r.deadline);
UPDATE change_requests c JOIN task_revisions r ON r.id = c.revision_id JOIN fx_done f ON f.task_id = c.task_id
   SET c.deadline = r.deadline WHERE c.deadline IS NULL AND c.deleted_at IS NULL AND r.deadline IS NOT NULL;
SET @fix_p06_tasks = (SELECT COUNT(DISTINCT task_id) FROM fx_fill);

-- ---------- T07: start date after the end date -> start = end (user 2026-12-18) ----------
DROP TEMPORARY TABLE IF EXISTS fx_se;
CREATE TEMPORARY TABLE fx_se (row_key VARCHAR(40) PRIMARY KEY, kind VARCHAR(10), row_id INT, legacy_id BIGINT, revision_no INT NULL, s_old DATE, e_old DATE);
INSERT INTO fx_se (row_key, kind, row_id, legacy_id, revision_no, s_old, e_old)
SELECT CONCAT('r', r.id), 'round', r.id, mt.legacy_id, r.revision_no, r.start_date, r.end_date
  FROM task_revisions r JOIN tasks n ON n.id = r.task_id  -- deleted tasks too: no old row stays the wrong way round
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.target_table = 'tasks' AND mt.target_id = n.id
 WHERE r.tenant_id = 1 AND r.start_date IS NOT NULL AND r.end_date IS NOT NULL AND r.start_date > r.end_date;
INSERT INTO fx_se (row_key, kind, row_id, legacy_id, revision_no, s_old, e_old)
SELECT CONCAT('t', n.id), 'task', n.id, mt.legacy_id, NULL, n.start_date, n.end_date
  FROM tasks n
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.target_table = 'tasks' AND mt.target_id = n.id
 WHERE n.tenant_id = 1 AND n.start_date IS NOT NULL AND n.end_date IS NOT NULL AND n.start_date > n.end_date;
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'tasks', f.legacy_id, 'invalid_value', 'info', 'start_date', DATE_FORMAT(f.s_old, '%Y-%m-%d'),
       CONCAT('Data fix T07: ', IF(f.kind = 'task', 'the task', CONCAT('round V', f.revision_no)), ' started (', DATE_FORMAT(f.s_old, '%Y-%m-%d'), ') after it ended (',
              DATE_FORMAT(f.e_old, '%Y-%m-%d'), '): start date set to the end date'), 'defaulted'
  FROM fx_se f;
UPDATE task_revisions r JOIN fx_se f ON f.kind = 'round' AND f.row_id = r.id SET r.start_date = r.end_date;
UPDATE tasks n JOIN fx_se f ON f.kind = 'task' AND f.row_id = n.id SET n.start_date = n.end_date;
SET @fix_t07 = (SELECT COUNT(*) FROM fx_se);

-- ---------- P07c (item 164): COMPLETED in the old D-Map and nothing of it ever shared -> "Closed in old D-Map" ----------
-- (runs last, so tasks closed by P03 / P06 above count too; P07a tasks are already internal)
DROP TEMPORARY TABLE IF EXISTS fx_p07c;
CREATE TEMPORARY TABLE fx_p07c (task_id INT PRIMARY KEY, legacy_id BIGINT, wr_id INT, done_at DATETIME(3));
INSERT INTO fx_p07c (task_id, legacy_id, wr_id, done_at)
SELECT n.id, mt.legacy_id, n.work_request_id, COALESCE(n.completed_at, n.updated_at, UTC_TIMESTAMP(3))
  FROM tasks n
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.target_table = 'tasks' AND mt.target_id = n.id
  JOIN alembicdigilabs_Digi_dmap.tasks lt ON lt.id = mt.legacy_id
 WHERE n.tenant_id = 1 AND n.deleted_at IS NULL AND n.status = 'COMPLETED' AND n.is_internal = 0 AND n.legacy_closed = 0
   AND COALESCE(lt.intimate_client, 0) = 0 AND lt.shared_with_client_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.issue_assignments li WHERE li.task_id = lt.id AND li.is_deleted = 0
                     AND (COALESCE(li.intimate_client, 0) <> 0 OR li.shared_with_client_at IS NOT NULL))
   AND NOT EXISTS (SELECT 1 FROM review_decisions d WHERE d.task_id = n.id AND d.stage = 'pmt')
   AND NOT EXISTS (SELECT 1 FROM change_requests c WHERE c.task_id = n.id AND c.deleted_at IS NULL)
   AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.task_id = n.id AND a.shared_with_pmt = 1 AND a.deleted_at IS NULL);
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'tasks', f.legacy_id, 'invalid_value', 'info', 'is_internal', '0',
       'Data fix P07c: completed in the old D-Map but never shared with the requester: shown as "Closed in old D-Map" (internal)', 'defaulted'
  FROM fx_p07c f;
INSERT INTO status_history (tenant_id, entity_type, entity_id, work_request_id, task_id, from_status, to_status, transition_code,
                            actor_type, reason, metadata, source, occurred_at)
SELECT 1, 'task', f.task_id, f.wr_id, f.task_id, 'COMPLETED', 'COMPLETED', 'legacy_data_fix', 'migration',
       'Old D-Map: closed without sharing it with the requester (Closed in old D-Map)', JSON_OBJECT('fix', 'P07c', 'internal', TRUE), 'migration', f.done_at
  FROM fx_p07c f;
UPDATE tasks n JOIN fx_p07c f ON f.task_id = n.id SET n.is_internal = 1, n.legacy_closed = 1;
SET @fix_p07c = (SELECT COUNT(*) FROM fx_p07c);

-- ---------- P07d (item 164, point 5): a change COMPLETED in the old D-Map without sharing it with the requester -> "Closed in old D-Map" ----------
DROP TEMPORARY TABLE IF EXISTS fx_p07d;
CREATE TEMPORARY TABLE fx_p07d (change_id INT PRIMARY KEY, legacy_id BIGINT, task_id INT, wr_id INT, done_at DATETIME(3));
INSERT INTO fx_p07d (change_id, legacy_id, task_id, wr_id, done_at)
SELECT c.id, mc.legacy_id, c.task_id, n.work_request_id, COALESCE(c.resolved_at, c.updated_at, UTC_TIMESTAMP(3))
  FROM change_requests c
  JOIN tasks n ON n.id = c.task_id AND n.deleted_at IS NULL
  JOIN legacy_id_mappings mc ON mc.tenant_id = 1 AND mc.legacy_table = 'issue_assignments' AND mc.target_table = 'change_requests' AND mc.target_id = c.id
  JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = mc.legacy_id
 WHERE c.tenant_id = 1 AND c.deleted_at IS NULL AND c.status = 'RESOLVED' AND c.legacy_closed = 0
   AND COALESCE(li.intimate_client, 0) = 0 AND li.shared_with_client_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM review_decisions d WHERE d.revision_id = c.revision_id AND d.stage = 'pmt')
   AND NOT EXISTS (SELECT 1 FROM attachments a JOIN submissions s ON s.id = a.submission_id
                    WHERE s.revision_id = c.revision_id AND a.shared_with_pmt = 1 AND a.deleted_at IS NULL);
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'issue_assignments', f.legacy_id, 'invalid_value', 'info', 'intimate_client', '0',
       'Data fix P07d: change completed in the old D-Map but never shared with the requester: shown as "Closed in old D-Map"', 'defaulted'
  FROM fx_p07d f;
INSERT INTO status_history (tenant_id, entity_type, entity_id, work_request_id, task_id, from_status, to_status, transition_code,
                            actor_type, reason, metadata, source, occurred_at)
SELECT 1, 'change_request', f.change_id, f.wr_id, f.task_id, 'RESOLVED', 'RESOLVED', 'legacy_data_fix', 'migration',
       'Old D-Map: change closed without sharing it with the requester (Closed in old D-Map)', JSON_OBJECT('fix', 'P07d'), 'migration', f.done_at
  FROM fx_p07d f;
UPDATE change_requests c JOIN fx_p07d f ON f.change_id = c.id SET c.legacy_closed = 1;
SET @fix_p07d = (SELECT COUNT(*) FROM fx_p07d);

-- ---------- P07e (item 164, point 5): a COMPLETED project where nothing was ever shared with the requester -> "Closed in old D-Map" ----------
-- every task that is not cancelled is internal from the old D-Map (P07a "done internally" or P07c "closed in old D-Map"); at least one task
DROP TEMPORARY TABLE IF EXISTS fx_p07e;
CREATE TEMPORARY TABLE fx_p07e (wr_id INT PRIMARY KEY, legacy_id BIGINT, done_at DATETIME(3));
INSERT INTO fx_p07e (wr_id, legacy_id, done_at)
SELECT w.id, mw.legacy_id, COALESCE(w.completed_at, w.updated_at, UTC_TIMESTAMP(3))
  FROM work_requests w
  JOIN legacy_id_mappings mw ON mw.tenant_id = 1 AND mw.legacy_table = 'work_requests' AND mw.target_table = 'work_requests' AND mw.target_id = w.id
 WHERE w.tenant_id = 1 AND w.deleted_at IS NULL AND w.status = 'COMPLETED' AND w.legacy_closed = 0
   AND EXISTS (SELECT 1 FROM tasks n WHERE n.work_request_id = w.id AND n.deleted_at IS NULL AND n.status = 'COMPLETED')
   AND NOT EXISTS (SELECT 1 FROM tasks n WHERE n.work_request_id = w.id AND n.deleted_at IS NULL AND n.status <> 'CANCELLED'
                     AND NOT (n.status = 'COMPLETED' AND n.is_internal = 1
                              AND EXISTS (SELECT 1 FROM legacy_id_mappings mt WHERE mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.target_table = 'tasks' AND mt.target_id = n.id)));
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'work_requests', f.legacy_id, 'invalid_value', 'info', 'status', 'completed',
       'Data fix P07e: project closed in the old D-Map and nothing of it was ever shared with the requester: shown as "Closed in old D-Map"', 'defaulted'
  FROM fx_p07e f;
INSERT INTO status_history (tenant_id, entity_type, entity_id, work_request_id, task_id, from_status, to_status, transition_code,
                            actor_type, reason, metadata, source, occurred_at)
SELECT 1, 'work_request', f.wr_id, f.wr_id, NULL, 'COMPLETED', 'COMPLETED', 'legacy_data_fix', 'migration',
       'Old D-Map: project closed and nothing of it was shared with the requester (Closed in old D-Map)', JSON_OBJECT('fix', 'P07e'), 'migration', f.done_at
  FROM fx_p07e f;
UPDATE work_requests w JOIN fx_p07e f ON f.wr_id = w.id SET w.legacy_closed = 1;
SET @fix_p07e = (SELECT COUNT(*) FROM fx_p07e);

-- ---------- P09 (item 218, user 2026-12-30): project Cancelled / Rejected but a task still open -> task CANCELLED ----------
-- Example WR-LEG-1536 / WR-LEG-1817: cancelled in the old D-Map, their tasks stayed "waiting for the requester", so they showed on
-- the requester's Home and got reminder mails. Same as cancelling a project in this D-Map: the task is CANCELLED (reason = the
-- project's), its artist rows RELEASED, its open changes CANCELLED. Runs last, so the P07 / P08 rules above stay as they were.
DROP TEMPORARY TABLE IF EXISTS fx_p09;
CREATE TEMPORARY TABLE fx_p09 (task_id INT PRIMARY KEY, legacy_id BIGINT, wr_id INT, old_status VARCHAR(40), wr_status VARCHAR(40), done_at DATETIME(3), why TEXT);
INSERT INTO fx_p09 (task_id, legacy_id, wr_id, old_status, wr_status, done_at, why)
SELECT n.id, mt.legacy_id, w.id, n.status, w.status, COALESCE(w.cancelled_at, w.updated_at, UTC_TIMESTAMP(3)),
       CONCAT('The project was ', IF(w.status = 'CANCELLED', 'cancelled', 'rejected'), ' in the old D-Map',
              IF(NULLIF(TRIM(w.cancel_reason), '') IS NULL, '', CONCAT(': ', TRIM(w.cancel_reason))))
  FROM tasks n
  JOIN work_requests w ON w.id = n.work_request_id AND w.deleted_at IS NULL AND w.status IN ('CANCELLED','REJECTED')
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.target_table = 'tasks' AND mt.target_id = n.id
 WHERE n.tenant_id = 1 AND n.deleted_at IS NULL AND n.status NOT IN ('COMPLETED','CANCELLED');

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'tasks', f.legacy_id, 'invalid_value', 'info', 'status', f.old_status,
       CONCAT('Data fix P09: the project was ', f.wr_status, ' but this task was still open: task set to CANCELLED'), 'defaulted'
  FROM fx_p09 f;
INSERT INTO status_history (tenant_id, entity_type, entity_id, work_request_id, task_id, from_status, to_status, transition_code,
                            actor_type, reason, metadata, source, occurred_at)
SELECT 1, 'task', f.task_id, f.wr_id, f.task_id, f.old_status, 'CANCELLED', 'legacy_data_fix', 'migration',
       LEFT(CONCAT('Old data fix: ', f.why, ', so this task is cancelled too'), 2000), JSON_OBJECT('fix', 'P09'), 'migration', f.done_at
  FROM fx_p09 f;
UPDATE task_assignments a JOIN fx_p09 f ON f.task_id = a.task_id
   SET a.status = 'RELEASED', a.released_at = COALESCE(a.released_at, f.done_at), a.release_reason = 'work request cancelled'
 WHERE a.status IN ('PENDING','ACCEPTED');
UPDATE change_requests c JOIN fx_p09 f ON f.task_id = c.task_id
   SET c.status = 'CANCELLED', c.cancelled_at = COALESCE(c.cancelled_at, f.done_at), c.cancel_reason = COALESCE(c.cancel_reason, f.why)
 WHERE c.deleted_at IS NULL AND c.status IN ('OPEN','ACCEPTED','IN_PROGRESS');
UPDATE tasks n JOIN fx_p09 f ON f.task_id = n.id
   SET n.status = 'CANCELLED', n.status_before_hold = NULL, n.cancelled_at = COALESCE(n.cancelled_at, f.done_at),
       n.cancel_reason = COALESCE(NULLIF(TRIM(n.cancel_reason), ''), f.why);
SET @fix_p09 = (SELECT COUNT(*) FROM fx_p09);


DROP TEMPORARY TABLE IF EXISTS fx_share;
DROP TEMPORARY TABLE IF EXISTS fx_p07;
DROP TEMPORARY TABLE IF EXISTS fx_p09;
DROP TEMPORARY TABLE IF EXISTS fx_p07c;
DROP TEMPORARY TABLE IF EXISTS fx_p07d;
DROP TEMPORARY TABLE IF EXISTS fx_p07e;
DROP TEMPORARY TABLE IF EXISTS fx_task;
DROP TEMPORARY TABLE IF EXISTS fx_wr;
DROP TEMPORARY TABLE IF EXISTS fx_date;
DROP TEMPORARY TABLE IF EXISTS fx_rev;
DROP TEMPORARY TABLE IF EXISTS fx_done;
DROP TEMPORARY TABLE IF EXISTS fx_fill;
DROP TEMPORARY TABLE IF EXISTS fx_se;

UPDATE migration_runs
   SET status = 'SUCCEEDED', finished_at = UTC_TIMESTAMP(3),
       summary = JSON_OBJECT('p07a_done_internally', @fix_p07a, 'p07b_last_change_closed', @fix_p07b, 'p07c_closed_in_old_dmap', @fix_p07c, 'p07d_changes_closed_in_old_dmap', @fix_p07d, 'p07e_projects_closed_in_old_dmap', @fix_p07e, 'p08_review_pending_tasks_completed', @fix_p08, 'p09_cancelled_project_tasks_cancelled', @fix_p09, 'p03_tasks_completed', @fix_p03, 'p02_projects_completed', @fix_p02, 'p05_projects_back_to_accepted', @fix_p05,
                             't04_end_dates_emptied', @fix_t04, 't06_start_dates_set', @fix_t06, 'r02_round_end_dates_set', @fix_r02,
                             'p06_rounds_closed', @fix_p06_rounds, 'p06_rounds_dates_filled', @fix_p06_dates, 'p06_tasks_touched', @fix_p06_tasks, 't07_start_after_end', @fix_t07,
                             'issues_this_run', (SELECT COUNT(*) FROM migration_issues WHERE run_id = @run))
 WHERE id = @run;

SELECT 'part 09 done' AS info, summary FROM migration_runs WHERE id = @run;
