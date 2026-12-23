-- =====================================================================
-- Legacy -> revamp migration, part 03: tasks, their first revision (R1),
-- the artist assignment on R1, task dependencies.  (docs/MIGRATION.md)
-- Needs parts 01 and 02 first.
-- Not here: change requests / later revisions (part 04), submissions, review
-- decisions and files (part 05: legacy task_review_history mixes task and change
-- reviews, so it is split by revision time windows once all revisions exist).
-- Safe to run again (task_no 'TSK-LEG-<legacy id>' / legacy_id_mappings / NOT EXISTS).
--
-- Time rule: see part 01 (TIMESTAMP as is; app DATETIME >= @ist_cut gets -5:30).
-- Status (docs/WORKFLOW.md section 7), first match wins:
--   cancelled                    -> CANCELLED
--   review_stage final_approved  -> COMPLETED
--   review_stage pm_review       -> PMT_REVIEW      (legacy keeps status 'completed' while waiting for the PMT)
--   review_stage manager_review  -> MANAGER_REVIEW
--   review_stage change_requested-> CHANGES_REQUESTED
--   completed (no review stage)  -> COMPLETED      (reported, 'info')
--   pending / assigned           -> ASSIGNED
--   accepted                     -> ARTIST_ACCEPTED
--   in_progress                  -> IN_PROGRESS
--   deferred                     -> ON_HOLD         (resumes to IN_PROGRESS)
--   anything else                -> UNASSIGNED      (reported)
-- created_by / responsible manager = actor of the task_history 'created' row,
-- else the request's first manager (legacy history starts 2026-07).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
SET time_zone = '+00:00';
USE alembicdigilabs_Digi_dmap_revamp;
SET @dmap_migration = 1;
SET @ist_cut = '2026-04-29 08:00:00';

-- an earlier run of this part that stopped half way (error / timeout) is closed as FAILED
UPDATE migration_runs SET status = 'FAILED', finished_at = UTC_TIMESTAMP(3) WHERE status = 'RUNNING' AND source_label = 'alembicdigilabs_Digi_dmap: 03 tasks';
INSERT INTO migration_runs (tenant_id, run_uuid, mode, source_label, tool_version, status, operator, started_at)
VALUES (1, UUID(), 'apply', 'alembicdigilabs_Digi_dmap: 03 tasks', 'sql-1.0', 'RUNNING', CURRENT_USER(), UTC_TIMESTAMP(3));
SET @run = LAST_INSERT_ID();

-- ---------------------------------------------------------------- helper: per legacy task
DROP TEMPORARY TABLE IF EXISTS mig_task;
CREATE TEMPORARY TABLE mig_task (
  task_id INT PRIMARY KEY, new_status VARCHAR(40) NOT NULL,
  creator_legacy INT NULL, accepted_at DATETIME NULL, approved_at DATETIME NULL, completed_hist DATETIME NULL,
  cancelled_at DATETIME NULL, deleted_at DATETIME NULL, deleted_by_legacy INT NULL,
  review_pm_at DATETIME NULL COMMENT 'item 146: last requester approval in task_review_history'
);
INSERT INTO mig_task (task_id, new_status)
SELECT t.id,
       CASE WHEN t.status = 'cancelled' THEN 'CANCELLED'
            WHEN t.review_stage = 'final_approved' THEN 'COMPLETED'
            WHEN t.review_stage = 'pm_review' THEN 'PMT_REVIEW'
            WHEN t.review_stage = 'manager_review' THEN 'MANAGER_REVIEW'
            WHEN t.review_stage = 'change_requested' THEN 'CHANGES_REQUESTED'
            WHEN t.status = 'completed' THEN 'COMPLETED'
            WHEN t.status IN ('pending','assigned') THEN 'ASSIGNED'
            WHEN t.status = 'accepted' THEN 'ARTIST_ACCEPTED'
            WHEN t.status = 'in_progress' THEN 'IN_PROGRESS'
            WHEN t.status = 'deferred' THEN 'ON_HOLD'
            ELSE 'UNASSIGNED' END
  FROM alembicdigilabs_Digi_dmap.tasks t;

UPDATE mig_task m
  JOIN (SELECT h.task_id,
               MIN(CASE WHEN h.action = 'accepted' THEN h.created_at END) acc,
               MAX(CASE WHEN h.action IN ('pm_approved','pm_approved_issue_linked_task') THEN h.created_at END) appr,
               MAX(CASE WHEN h.action = 'completed' THEN h.created_at END) comp,
               MAX(CASE WHEN h.action IN ('cancelled','cancelled_with_project') THEN h.created_at END) canc,
               MAX(CASE WHEN h.action = 'deleted' THEN h.created_at END) del
          FROM alembicdigilabs_Digi_dmap.task_history h GROUP BY h.task_id) x ON x.task_id = m.task_id
   SET m.accepted_at = x.acc, m.approved_at = x.appr, m.completed_hist = x.comp, m.cancelled_at = x.canc, m.deleted_at = x.del;
UPDATE mig_task m
   SET m.creator_legacy = (SELECT h.actor_id FROM alembicdigilabs_Digi_dmap.task_history h
                            WHERE h.task_id = m.task_id AND h.action = 'created' ORDER BY h.id LIMIT 1),
       m.deleted_by_legacy = (SELECT h.actor_id FROM alembicdigilabs_Digi_dmap.task_history h
                               WHERE h.task_id = m.task_id AND h.action = 'deleted' ORDER BY h.id DESC LIMIT 1);
-- item 146: the requester's last approval in the review table (older work has no history row for it).
-- task_review_history.created_at is a TIMESTAMP (a real instant, UTC here): copied as it is, no -5:30.
UPDATE mig_task m
  JOIN (SELECT task_id, MAX(created_at) at FROM alembicdigilabs_Digi_dmap.task_review_history
         WHERE reviewer_type = 'project_manager' AND action = 'approved' GROUP BY task_id) r ON r.task_id = m.task_id
   SET m.review_pm_at = r.at;
UPDATE mig_task
   SET accepted_at    = IF(accepted_at    < @ist_cut, accepted_at,    accepted_at    - INTERVAL 330 MINUTE),
       approved_at    = IF(approved_at    < @ist_cut, approved_at,    approved_at    - INTERVAL 330 MINUTE),
       completed_hist = IF(completed_hist < @ist_cut, completed_hist, completed_hist - INTERVAL 330 MINUTE),
       cancelled_at   = IF(cancelled_at   < @ist_cut, cancelled_at,   cancelled_at   - INTERVAL 330 MINUTE),
       deleted_at     = IF(deleted_at     < @ist_cut, deleted_at,     deleted_at     - INTERVAL 330 MINUTE);

-- ---------------------------------------------------------------- tasks
INSERT INTO tasks (tenant_id, public_id, task_no, work_request_id, handling_division_id, request_type_id, task_type_id, title, description,
                   status, status_before_hold, current_revision_no, responsible_manager_id, quantity, link, notify_team,
                   deadline, start_date, end_date, completed_at, cancelled_at, row_version, created_by, updated_by,
                   created_at, updated_at, deleted_at, deleted_by)
SELECT 1, UUID(), CONCAT('TSK-LEG-', t.id), nw.id, nw.handling_division_id, t.request_type_id, t.task_type_id,
       LEFT(TRIM(t.task_name), 255), t.description,
       mt.new_status, IF(mt.new_status = 'ON_HOLD', 'IN_PROGRESS', NULL), 1,
       COALESCE(cr.target_id, (SELECT wm.manager_user_id FROM work_request_managers wm WHERE wm.work_request_id = nw.id ORDER BY wm.id LIMIT 1)),
       GREATEST(COALESCE(t.task_count, 0), 0), NULLIF(TRIM(t.link), ''), COALESCE(t.intimate_team, 0),
       t.deadline, t.start_date, t.end_date,
       IF(mt.new_status = 'COMPLETED', COALESCE(mt.approved_at, mt.completed_hist, mt.review_pm_at, t.updated_at), NULL),
       IF(mt.new_status = 'CANCELLED', COALESCE(mt.cancelled_at, t.updated_at), NULL),
       1,
       COALESCE(cr.target_id, (SELECT wm.manager_user_id FROM work_request_managers wm WHERE wm.work_request_id = nw.id ORDER BY wm.id LIMIT 1)),
       NULL, COALESCE(t.created_at, nw.created_at), COALESCE(t.updated_at, t.created_at, nw.created_at),
       IF(t.is_deleted = 1, COALESCE(mt.deleted_at, t.updated_at, t.created_at), NULL),
       IF(t.is_deleted = 1, (SELECT x.target_id FROM legacy_id_mappings x WHERE x.tenant_id = 1 AND x.legacy_table = 'users'
                                AND x.legacy_id = mt.deleted_by_legacy AND x.target_table = 'users'), NULL)
  FROM alembicdigilabs_Digi_dmap.tasks t
  JOIN mig_task mt ON mt.task_id = t.id
  JOIN legacy_id_mappings mw ON mw.tenant_id = 1 AND mw.legacy_table = 'work_requests' AND mw.legacy_id = t.work_request_id AND mw.target_table = 'work_requests'
  JOIN work_requests nw ON nw.id = mw.target_id
  JOIN request_types rt ON rt.id = t.request_type_id
  JOIN task_types tt ON tt.id = t.task_type_id
  LEFT JOIN legacy_id_mappings cr ON cr.tenant_id = 1 AND cr.legacy_table = 'users' AND cr.legacy_id = mt.creator_legacy AND cr.target_table = 'users'
 WHERE NOT EXISTS (SELECT 1 FROM tasks n WHERE n.tenant_id = 1 AND n.task_no = CONCAT('TSK-LEG-', t.id));

INSERT IGNORE INTO legacy_id_mappings (tenant_id, legacy_table, legacy_id, target_table, target_id, run_id)
SELECT 1, 'tasks', t.id, 'tasks', n.id, @run
  FROM alembicdigilabs_Digi_dmap.tasks t JOIN tasks n ON n.tenant_id = 1 AND n.task_no = CONCAT('TSK-LEG-', t.id);

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'tasks', t.id, 'orphan', 'error', 'work_request_id', CAST(t.work_request_id AS CHAR),
       'Task not migrated: work request, request type or task type not found in the new DB', 'skipped'
  FROM alembicdigilabs_Digi_dmap.tasks t
 WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings x WHERE x.tenant_id = 1 AND x.legacy_table = 'tasks' AND x.legacy_id = t.id)
   AND NOT EXISTS (SELECT 1 FROM migration_issues mi WHERE mi.legacy_table = 'tasks' AND mi.legacy_id = t.id AND mi.issue_type = 'orphan');

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'tasks', t.id, IF(mt.new_status = 'UNASSIGNED', 'unmappable', 'info'), IF(mt.new_status = 'UNASSIGNED', 'warning', 'info'),
       'status', CONCAT(COALESCE(t.status, 'NULL'), ' / ', COALESCE(t.review_stage, 'NULL')),
       IF(mt.new_status = 'UNASSIGNED', 'Unknown legacy task status: set to UNASSIGNED, check the task',
          'Completed without a review stage in legacy: migrated as COMPLETED'), 'defaulted'
  FROM alembicdigilabs_Digi_dmap.tasks t JOIN mig_task mt ON mt.task_id = t.id
 WHERE (mt.new_status = 'UNASSIGNED' OR (t.status = 'completed' AND COALESCE(t.review_stage, 'not_started') = 'not_started'))
   AND NOT EXISTS (SELECT 1 FROM migration_issues mi WHERE mi.legacy_table = 'tasks' AND mi.legacy_id = t.id AND mi.field_name = 'status')
   AND NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'tasks' AND sk.legacy_id = t.id AND sk.target_table = 'skipped_last_fy');

-- ---------------------------------------------------------------- revision R1 (the original work)
INSERT INTO task_revisions (tenant_id, task_id, revision_no, origin, status, deadline, start_date, end_date, opened_by, opened_at, closed_at)
SELECT 1, n.id, 1, 'original',
       CASE n.status WHEN 'COMPLETED' THEN 'completed' WHEN 'CANCELLED' THEN 'cancelled' ELSE 'open' END,
       n.deadline, n.start_date, n.end_date, n.created_by, n.created_at, COALESCE(n.completed_at, n.cancelled_at)
  FROM legacy_id_mappings m JOIN tasks n ON n.id = m.target_id
 WHERE m.tenant_id = 1 AND m.legacy_table = 'tasks' AND m.target_table = 'tasks'
   AND NOT EXISTS (SELECT 1 FROM task_revisions r WHERE r.task_id = n.id AND r.revision_no = 1);

UPDATE tasks n
  JOIN legacy_id_mappings m ON m.tenant_id = 1 AND m.legacy_table = 'tasks' AND m.target_table = 'tasks' AND m.target_id = n.id
  JOIN task_revisions r ON r.task_id = n.id AND r.revision_no = 1
   SET n.current_revision_id = r.id
 WHERE n.current_revision_id IS NULL;

-- ---------------------------------------------------------------- artist assignment on R1
-- PENDING (not accepted yet) / ACCEPTED (working or in review) / COMPLETED / RELEASED (task cancelled)
INSERT INTO task_assignments (tenant_id, task_id, revision_id, assignee_user_id, assignment_role, status, assigned_by, assigned_at,
                              accepted_at, released_at, released_by, release_reason)
SELECT 1, n.id, r.id, mu.target_id, 'artist',
       CASE WHEN n.status IN ('ASSIGNED','UNASSIGNED') THEN 'PENDING' WHEN n.status = 'COMPLETED' THEN 'COMPLETED'
            WHEN n.status = 'CANCELLED' THEN 'RELEASED' ELSE 'ACCEPTED' END,
       n.created_by, COALESCE(a.created_at, n.created_at),
       IF(n.status IN ('ASSIGNED','UNASSIGNED'), NULL, mt.accepted_at),
       IF(n.status = 'CANCELLED', n.cancelled_at, NULL), NULL, IF(n.status = 'CANCELLED', 'task cancelled (legacy)', NULL)
  FROM alembicdigilabs_Digi_dmap.task_assignments a
  JOIN mig_task mt ON mt.task_id = a.task_id
  JOIN legacy_id_mappings m ON m.tenant_id = 1 AND m.legacy_table = 'tasks' AND m.legacy_id = a.task_id AND m.target_table = 'tasks'
  JOIN tasks n ON n.id = m.target_id
  JOIN task_revisions r ON r.task_id = n.id AND r.revision_no = 1
  JOIN legacy_id_mappings mu ON mu.tenant_id = 1 AND mu.legacy_table = 'users' AND mu.legacy_id = a.user_id AND mu.target_table = 'users'
 WHERE a.id = (SELECT MIN(a2.id) FROM alembicdigilabs_Digi_dmap.task_assignments a2 WHERE a2.task_id = a.task_id AND a2.user_id = a.user_id)
   AND NOT EXISTS (SELECT 1 FROM task_assignments x WHERE x.revision_id = r.id AND x.assignee_user_id = mu.target_id);

INSERT IGNORE INTO legacy_id_mappings (tenant_id, legacy_table, legacy_id, target_table, target_id, run_id)
SELECT 1, 'task_assignments', a.id, 'task_assignments', x.id, @run
  FROM alembicdigilabs_Digi_dmap.task_assignments a
  JOIN legacy_id_mappings m ON m.tenant_id = 1 AND m.legacy_table = 'tasks' AND m.legacy_id = a.task_id AND m.target_table = 'tasks'
  JOIN task_revisions r ON r.task_id = m.target_id AND r.revision_no = 1
  JOIN legacy_id_mappings mu ON mu.tenant_id = 1 AND mu.legacy_table = 'users' AND mu.legacy_id = a.user_id AND mu.target_table = 'users'
  JOIN task_assignments x ON x.revision_id = r.id AND x.assignee_user_id = mu.target_id;

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'task_assignments', a.id, 'orphan', 'warning', 'user_id', CAST(a.user_id AS CHAR),
       'Assignment not migrated: task or user not found (or a duplicate row)', 'skipped'
  FROM alembicdigilabs_Digi_dmap.task_assignments a
 WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings x WHERE x.tenant_id = 1 AND x.legacy_table = 'task_assignments' AND x.legacy_id = a.id)
   AND NOT EXISTS (SELECT 1 FROM migration_issues mi WHERE mi.legacy_table = 'task_assignments' AND mi.legacy_id = a.id)
   AND NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'tasks' AND sk.legacy_id = a.task_id AND sk.target_table = 'skipped_last_fy');

-- open work without an artist: the new app expects UNASSIGNED there
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'tasks', m.legacy_id, 'info', 'warning', 'assignee', n.status,
       'Open task has no artist in legacy: set to UNASSIGNED', 'defaulted'
  FROM legacy_id_mappings m JOIN tasks n ON n.id = m.target_id
 WHERE m.tenant_id = 1 AND m.legacy_table = 'tasks' AND m.target_table = 'tasks'
   AND n.status NOT IN ('UNASSIGNED','COMPLETED','CANCELLED')
   AND NOT EXISTS (SELECT 1 FROM task_assignments x WHERE x.task_id = n.id)
   AND NOT EXISTS (SELECT 1 FROM migration_issues mi WHERE mi.legacy_table = 'tasks' AND mi.legacy_id = m.legacy_id AND mi.field_name = 'assignee');
UPDATE tasks n
  JOIN legacy_id_mappings m ON m.tenant_id = 1 AND m.legacy_table = 'tasks' AND m.target_table = 'tasks' AND m.target_id = n.id
   SET n.status = 'UNASSIGNED', n.status_before_hold = NULL
 WHERE n.status NOT IN ('UNASSIGNED','COMPLETED','CANCELLED')
   AND NOT EXISTS (SELECT 1 FROM task_assignments x WHERE x.task_id = n.id);

-- ---------------------------------------------------------------- dependencies (empty in legacy today, kept for completeness)
INSERT INTO task_dependencies (tenant_id, task_id, depends_on_task_id, created_by, created_at)
SELECT 1, a.target_id, b.target_id, NULL, COALESCE(d.created_at, UTC_TIMESTAMP(3))
  FROM alembicdigilabs_Digi_dmap.task_dependencies d
  JOIN legacy_id_mappings a ON a.tenant_id = 1 AND a.legacy_table = 'tasks' AND a.legacy_id = d.task_id AND a.target_table = 'tasks'
  JOIN legacy_id_mappings b ON b.tenant_id = 1 AND b.legacy_table = 'tasks' AND b.legacy_id = d.dependency_task_id AND b.target_table = 'tasks'
 WHERE a.target_id <> b.target_id
   AND NOT EXISTS (SELECT 1 FROM task_dependencies x WHERE x.task_id = a.target_id AND x.depends_on_task_id = b.target_id);

-- ---------------------------------------------------------------- finish
DROP TEMPORARY TABLE IF EXISTS mig_task;
UPDATE migration_runs
   SET status = 'SUCCEEDED', finished_at = UTC_TIMESTAMP(3),
       summary = JSON_OBJECT(
         'tasks',            (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'tasks' AND target_table = 'tasks'),
         'task_assignments', (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'task_assignments'),
         'issues_this_run',  (SELECT COUNT(*) FROM migration_issues WHERE run_id = @run))
 WHERE id = @run;

SELECT 'part 03 done' AS info, summary FROM migration_runs WHERE id = @run;
