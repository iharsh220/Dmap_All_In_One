-- =====================================================================
-- Legacy -> revamp migration, part 04: changes (legacy issue_assignments)
--   -> task_revisions R2, R3 ... + change_requests + change_request_types
--   + artist assignments on those revisions; then each task's current state.
-- (docs/MIGRATION.md). Needs parts 01-03 first.
-- Safe to run again (change_no 'CR-LEG-<legacy id>' / legacy_id_mappings / NOT EXISTS).
--
-- Revision number = 1 + position of the issue among the task's issues by (created_at, id).
-- The legacy "version" label (V2, V3 ...) is not used: 5 tasks have two issues with the same label.
--
-- Status of one issue (legacy status / review_stage):          change request | task (latest issue only) | artist
--   m_pending                                                   OPEN           | CHANGES_REQUESTED        | PENDING
--   m_accepted                                                  ACCEPTED       | CHANGE_ACCEPTED          | PENDING
--   u_pending                                                   IN_PROGRESS    | ASSIGNED                 | PENDING
--   u_accepted                                                  IN_PROGRESS    | ARTIST_ACCEPTED          | ACCEPTED
--   in_progress / completed + manager_review                    IN_PROGRESS    | MANAGER_REVIEW           | ACCEPTED
--   in_progress / completed + pm_review                         IN_PROGRESS    | PMT_REVIEW               | ACCEPTED
--   in_progress (other stage)                                   IN_PROGRESS    | IN_PROGRESS              | ACCEPTED
--   on_hold                                                     IN_PROGRESS    | ON_HOLD                  | ACCEPTED
--   completed + final_approved / not_started                    RESOLVED       | COMPLETED                | COMPLETED
--   rejected                                                    REJECTED       | (task row kept)          | RELEASED
--   cancelled (or is_deleted)                                   CANCELLED      | (task row kept)          | RELEASED
-- An issue that a later issue of the same task replaced is closed: RESOLVED (when it was
-- still open) + revision completed + artist COMPLETED.
-- "Latest issue" = newest issue of the task that is not cancelled / rejected / deleted; it decides the
-- task's status and current revision (not for cancelled tasks). R1 is closed when a task has changes.
-- Artist = issue_user_assignments rows of anyone other than the requester (legacy also kept
-- a row for the PMT who attached files: those 36 rows are not assignments).
-- origin: 'pmt_review' when the PMT asked for it while reviewing (task_review_history
-- project_manager change_request from stage pm_review within 10 minutes), else 'post_completion'
-- (legacy PMT change requests from stage final_approved = changes on finished work).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
SET time_zone = '+00:00';
USE alembicdigilabs_Digi_dmap_revamp;
SET @dmap_migration = 1;
SET @ist_cut = '2026-04-29 08:00:00';

-- an earlier run of this part that stopped half way (error / timeout) is closed as FAILED
UPDATE migration_runs SET status = 'FAILED', finished_at = UTC_TIMESTAMP(3) WHERE status = 'RUNNING' AND source_label = 'alembicdigilabs_Digi_dmap: 04 changes';
INSERT INTO migration_runs (tenant_id, run_uuid, mode, source_label, tool_version, status, operator, started_at)
VALUES (1, UUID(), 'apply', 'alembicdigilabs_Digi_dmap: 04 changes', 'sql-1.0', 'RUNNING', CURRENT_USER(), UTC_TIMESTAMP(3));
SET @run = LAST_INSERT_ID();

-- ---------------------------------------------------------------- helper: one row per legacy issue
DROP TEMPORARY TABLE IF EXISTS mig_issue;
CREATE TEMPORARY TABLE mig_issue (
  issue_id INT PRIMARY KEY, task_id INT NOT NULL, rev_no SMALLINT UNSIGNED NOT NULL, live_rank INT NULL,
  is_latest TINYINT NOT NULL DEFAULT 0, superseded TINYINT NOT NULL DEFAULT 0,
  cr_status VARCHAR(20) NOT NULL, task_status VARCHAR(40) NULL, asg_status VARCHAR(20) NOT NULL,
  origin VARCHAR(20) NOT NULL DEFAULT 'post_completion',
  accepted_by_legacy INT NULL, accepted_at DATETIME NULL, resolved_hist DATETIME NULL, cancelled_hist DATETIME NULL,
  artist_accepted_at DATETIME NULL, next_opened_at DATETIME NULL
);
INSERT INTO mig_issue (issue_id, task_id, rev_no, live_rank, cr_status, task_status, asg_status)
SELECT i.id, i.task_id,
       1 + ROW_NUMBER() OVER (PARTITION BY i.task_id ORDER BY i.created_at, i.id),
       IF(i.is_deleted = 1 OR i.status IN ('cancelled','rejected'), NULL, 1),
       CASE WHEN i.is_deleted = 1 OR i.status = 'cancelled' THEN 'CANCELLED'
            WHEN i.status = 'rejected' THEN 'REJECTED'
            WHEN i.status = 'm_pending' THEN 'OPEN'
            WHEN i.status = 'm_accepted' THEN 'ACCEPTED'
            WHEN i.status = 'completed' AND COALESCE(i.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'RESOLVED'
            ELSE 'IN_PROGRESS' END,
       CASE WHEN i.is_deleted = 1 OR i.status IN ('cancelled','rejected') THEN NULL
            WHEN i.status = 'm_pending' THEN 'CHANGES_REQUESTED'
            WHEN i.status = 'm_accepted' THEN 'CHANGE_ACCEPTED'
            WHEN i.status = 'u_pending' THEN 'ASSIGNED'
            WHEN i.status = 'u_accepted' THEN 'ARTIST_ACCEPTED'
            WHEN i.status = 'on_hold' THEN 'ON_HOLD'
            WHEN i.review_stage = 'manager_review' THEN 'MANAGER_REVIEW'
            WHEN i.review_stage = 'pm_review' THEN 'PMT_REVIEW'
            WHEN i.status = 'completed' THEN 'COMPLETED'
            ELSE 'IN_PROGRESS' END,
       CASE WHEN i.is_deleted = 1 OR i.status IN ('cancelled','rejected') THEN 'RELEASED'
            WHEN i.status IN ('m_pending','m_accepted','u_pending') THEN 'PENDING'
            WHEN i.status = 'completed' AND COALESCE(i.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'COMPLETED'
            ELSE 'ACCEPTED' END
  FROM alembicdigilabs_Digi_dmap.issue_assignments i
 WHERE i.task_id IS NOT NULL;

-- newest live issue per task (MySQL cannot open a temporary table twice in one query: use a copy)
DROP TEMPORARY TABLE IF EXISTS mig_issue_latest;
CREATE TEMPORARY TABLE mig_issue_latest (task_id INT PRIMARY KEY, rev_no SMALLINT UNSIGNED NOT NULL);
INSERT INTO mig_issue_latest SELECT task_id, MAX(rev_no) FROM mig_issue WHERE live_rank IS NOT NULL GROUP BY task_id;
UPDATE mig_issue m JOIN mig_issue_latest l ON l.task_id = m.task_id AND l.rev_no = m.rev_no SET m.is_latest = 1;
UPDATE mig_issue m JOIN mig_issue_latest l ON l.task_id = m.task_id AND l.rev_no > m.rev_no
   SET m.superseded = 1
 WHERE m.cr_status NOT IN ('CANCELLED','REJECTED');
UPDATE mig_issue m JOIN mig_issue_latest l ON l.task_id = m.task_id AND l.rev_no > m.rev_no
   SET m.cr_status = 'RESOLVED', m.asg_status = 'COMPLETED'
 WHERE m.superseded = 1;

-- times from issue_history (UTC rule) + who accepted
UPDATE mig_issue m
  JOIN (SELECT h.issue_assignment_id iid,
               MIN(CASE WHEN h.action = 'manager_accepted' OR (h.action = 'accepted' AND h.actor_type = 'manager') THEN h.created_at END) acc,
               MIN(CASE WHEN h.action = 'accepted' AND h.actor_type = 'user' THEN h.created_at END) art,
               MAX(CASE WHEN h.action IN ('pm_approved','approved_with_later_version') THEN h.created_at END) res,
               MAX(CASE WHEN h.action = 'manager_cancelled' THEN h.created_at END) canc
          FROM alembicdigilabs_Digi_dmap.issue_history h GROUP BY h.issue_assignment_id) x ON x.iid = m.issue_id
   SET m.accepted_at = IF(x.acc < @ist_cut, x.acc, x.acc - INTERVAL 330 MINUTE),
       m.artist_accepted_at = IF(x.art < @ist_cut, x.art, x.art - INTERVAL 330 MINUTE),
       m.resolved_hist = IF(x.res < @ist_cut, x.res, x.res - INTERVAL 330 MINUTE),
       m.cancelled_hist = IF(x.canc < @ist_cut, x.canc, x.canc - INTERVAL 330 MINUTE);
UPDATE mig_issue m
   SET m.accepted_by_legacy = (SELECT h.actor_id FROM alembicdigilabs_Digi_dmap.issue_history h
                                WHERE h.issue_assignment_id = m.issue_id
                                  AND (h.action = 'manager_accepted' OR (h.action = 'accepted' AND h.actor_type = 'manager'))
                                ORDER BY h.id LIMIT 1);
-- PMT asked for it during review?
UPDATE mig_issue m JOIN alembicdigilabs_Digi_dmap.issue_assignments i ON i.id = m.issue_id
   SET m.origin = 'pmt_review'
 WHERE EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.task_review_history r
                WHERE r.task_id = i.task_id AND r.reviewer_type = 'project_manager' AND r.action = 'change_request' AND r.previous_stage = 'pm_review'
                  AND r.created_at BETWEEN i.created_at - INTERVAL 10 MINUTE AND i.created_at + INTERVAL 10 MINUTE);
-- when the next revision was opened (closes a replaced one)
UPDATE mig_issue m
   SET m.next_opened_at = (SELECT MIN(i2.created_at) FROM alembicdigilabs_Digi_dmap.issue_assignments i2
                            JOIN alembicdigilabs_Digi_dmap.issue_assignments i1 ON i1.id = m.issue_id
                           WHERE i2.task_id = i1.task_id AND (i2.created_at, i2.id) > (i1.created_at, i1.id));

-- ---------------------------------------------------------------- revisions R2, R3 ...
INSERT INTO task_revisions (tenant_id, task_id, revision_no, origin, status, deadline, start_date, end_date, opened_by, opened_at, closed_at)
SELECT 1, mt.target_id, mi.rev_no, 'change_request',
       CASE WHEN mi.cr_status IN ('CANCELLED','REJECTED') THEN 'cancelled' WHEN mi.cr_status = 'RESOLVED' THEN 'completed' ELSE 'open' END,
       i.deadline, i.start_date, i.end_date, mu.target_id, i.created_at,
       CASE WHEN mi.cr_status IN ('CANCELLED','REJECTED') THEN COALESCE(mi.cancelled_hist, i.updated_at)
            WHEN mi.cr_status = 'RESOLVED' THEN COALESCE(mi.resolved_hist, mi.next_opened_at, i.updated_at) END
  FROM alembicdigilabs_Digi_dmap.issue_assignments i
  JOIN mig_issue mi ON mi.issue_id = i.id
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.legacy_id = i.task_id AND mt.target_table = 'tasks'
  LEFT JOIN legacy_id_mappings mu ON mu.tenant_id = 1 AND mu.legacy_table = 'users' AND mu.legacy_id = i.requested_by_user_id AND mu.target_table = 'users'
 WHERE NOT EXISTS (SELECT 1 FROM task_revisions r WHERE r.task_id = mt.target_id AND r.revision_no = mi.rev_no);

-- ---------------------------------------------------------------- change requests
INSERT INTO change_requests (tenant_id, public_id, change_no, task_id, work_request_id, revision_id, parent_change_request_id, origin,
                             requested_by, reason, description, link, quantity, notify_team, deadline, status,
                             accepted_by, accepted_at, resolved_at, cancelled_at, cancel_reason, row_version, created_at, updated_at, deleted_at)
SELECT 1, UUID(), CONCAT('CR-LEG-', i.id), n.id, n.work_request_id, r.id, NULL, mi.origin,
       mu.target_id, i.description, NULL, NULLIF(TRIM(i.link), ''), GREATEST(COALESCE(i.task_count, 0), 0), COALESCE(i.intimate_team, 0),
       i.deadline, mi.cr_status,
       IF(mi.cr_status = 'OPEN', NULL, ma.target_id), IF(mi.cr_status = 'OPEN', NULL, mi.accepted_at),
       IF(mi.cr_status = 'RESOLVED', COALESCE(mi.resolved_hist, mi.next_opened_at, i.updated_at), NULL),
       IF(mi.cr_status IN ('CANCELLED','REJECTED'), COALESCE(mi.cancelled_hist, i.updated_at), NULL),
       IF(i.is_deleted = 1, 'deleted in legacy', NULL),
       1, i.created_at, COALESCE(i.updated_at, i.created_at), IF(i.is_deleted = 1, COALESCE(i.updated_at, i.created_at), NULL)
  FROM alembicdigilabs_Digi_dmap.issue_assignments i
  JOIN mig_issue mi ON mi.issue_id = i.id
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.legacy_id = i.task_id AND mt.target_table = 'tasks'
  JOIN tasks n ON n.id = mt.target_id
  JOIN task_revisions r ON r.task_id = n.id AND r.revision_no = mi.rev_no
  JOIN legacy_id_mappings mu ON mu.tenant_id = 1 AND mu.legacy_table = 'users' AND mu.legacy_id = i.requested_by_user_id AND mu.target_table = 'users'
  LEFT JOIN legacy_id_mappings ma ON ma.tenant_id = 1 AND ma.legacy_table = 'users' AND ma.legacy_id = mi.accepted_by_legacy AND ma.target_table = 'users'
 WHERE NULLIF(TRIM(i.description), '') IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM change_requests c WHERE c.tenant_id = 1 AND c.change_no = CONCAT('CR-LEG-', i.id));

INSERT IGNORE INTO legacy_id_mappings (tenant_id, legacy_table, legacy_id, target_table, target_id, run_id)
SELECT 1, 'issue_assignments', i.id, 'change_requests', c.id, @run
  FROM alembicdigilabs_Digi_dmap.issue_assignments i JOIN change_requests c ON c.tenant_id = 1 AND c.change_no = CONCAT('CR-LEG-', i.id);
INSERT IGNORE INTO legacy_id_mappings (tenant_id, legacy_table, legacy_id, target_table, target_id, run_id)
SELECT 1, 'issue_assignments', i.id, 'task_revisions', c.revision_id, @run
  FROM alembicdigilabs_Digi_dmap.issue_assignments i JOIN change_requests c ON c.tenant_id = 1 AND c.change_no = CONCAT('CR-LEG-', i.id);

-- parent (legacy issue_id: the change this one continues)
UPDATE change_requests c
  JOIN legacy_id_mappings m ON m.tenant_id = 1 AND m.legacy_table = 'issue_assignments' AND m.target_table = 'change_requests' AND m.target_id = c.id
  JOIN alembicdigilabs_Digi_dmap.issue_assignments i ON i.id = m.legacy_id
  JOIN legacy_id_mappings p ON p.tenant_id = 1 AND p.legacy_table = 'issue_assignments' AND p.legacy_id = i.issue_id AND p.target_table = 'change_requests'
   SET c.parent_change_request_id = p.target_id
 WHERE c.parent_change_request_id IS NULL;

-- change types
INSERT INTO change_request_types (change_request_id, change_type_id, created_at)
SELECT m.target_id, x.issue_register_id, COALESCE(MIN(x.created_at), UTC_TIMESTAMP(3))
  FROM alembicdigilabs_Digi_dmap.issue_assignment_types x
  JOIN legacy_id_mappings m ON m.tenant_id = 1 AND m.legacy_table = 'issue_assignments' AND m.legacy_id = x.issue_assignment_id AND m.target_table = 'change_requests'
  JOIN change_types ct ON ct.id = x.issue_register_id
 WHERE NOT EXISTS (SELECT 1 FROM change_request_types y WHERE y.change_request_id = m.target_id AND y.change_type_id = x.issue_register_id)
 GROUP BY m.target_id, x.issue_register_id;

-- ---------------------------------------------------------------- artist assignments on R2, R3 ...
INSERT INTO task_assignments (tenant_id, task_id, revision_id, assignee_user_id, assignment_role, status, assigned_by, assigned_at,
                              accepted_at, released_at, released_by, release_reason)
SELECT 1, c.task_id, c.revision_id, mu.target_id, 'artist', mi.asg_status, c.accepted_by, COALESCE(u.created_at, c.created_at),
       IF(mi.asg_status IN ('ACCEPTED','COMPLETED'), mi.artist_accepted_at, NULL),
       IF(mi.asg_status = 'RELEASED', COALESCE(c.cancelled_at, c.updated_at), NULL), NULL,
       IF(mi.asg_status = 'RELEASED', 'change cancelled (legacy)', NULL)
  FROM alembicdigilabs_Digi_dmap.issue_user_assignments u
  JOIN alembicdigilabs_Digi_dmap.issue_assignments i ON i.id = u.issue_assignment_id
  JOIN mig_issue mi ON mi.issue_id = i.id
  JOIN legacy_id_mappings mc ON mc.tenant_id = 1 AND mc.legacy_table = 'issue_assignments' AND mc.legacy_id = i.id AND mc.target_table = 'change_requests'
  JOIN change_requests c ON c.id = mc.target_id
  JOIN legacy_id_mappings mu ON mu.tenant_id = 1 AND mu.legacy_table = 'users' AND mu.legacy_id = u.user_id AND mu.target_table = 'users'
 WHERE u.user_id <> i.requested_by_user_id
   AND u.id = (SELECT MIN(u2.id) FROM alembicdigilabs_Digi_dmap.issue_user_assignments u2
                WHERE u2.issue_assignment_id = u.issue_assignment_id AND u2.user_id = u.user_id)
   AND NOT EXISTS (SELECT 1 FROM task_assignments x WHERE x.revision_id = c.revision_id AND x.assignee_user_id = mu.target_id);

INSERT IGNORE INTO legacy_id_mappings (tenant_id, legacy_table, legacy_id, target_table, target_id, run_id)
SELECT 1, 'issue_user_assignments', u.id, 'task_assignments', x.id, @run
  FROM alembicdigilabs_Digi_dmap.issue_user_assignments u
  JOIN legacy_id_mappings mc ON mc.tenant_id = 1 AND mc.legacy_table = 'issue_assignments' AND mc.legacy_id = u.issue_assignment_id AND mc.target_table = 'change_requests'
  JOIN change_requests c ON c.id = mc.target_id
  JOIN legacy_id_mappings mu ON mu.tenant_id = 1 AND mu.legacy_table = 'users' AND mu.legacy_id = u.user_id AND mu.target_table = 'users'
  JOIN task_assignments x ON x.revision_id = c.revision_id AND x.assignee_user_id = mu.target_id;

-- ---------------------------------------------------------------- each task's current state (from its newest live change)
-- R1 and older revisions are finished once a later change exists
UPDATE task_revisions r
  JOIN tasks n ON n.id = r.task_id
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.target_table = 'tasks' AND mt.target_id = n.id
  JOIN mig_issue_latest l ON l.task_id = mt.legacy_id
  LEFT JOIN task_revisions r2 ON r2.task_id = r.task_id AND r2.revision_no = r.revision_no + 1
   SET r.status = 'completed', r.closed_at = COALESCE(r.closed_at, r2.opened_at)
 WHERE r.revision_no < l.rev_no AND r.status = 'open';
UPDATE task_assignments a
  JOIN task_revisions r ON r.id = a.revision_id
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.target_table = 'tasks' AND mt.target_id = r.task_id
  JOIN mig_issue_latest l ON l.task_id = mt.legacy_id
   SET a.status = 'COMPLETED'
 WHERE r.revision_no < l.rev_no AND a.status IN ('PENDING','ACCEPTED');

UPDATE tasks n
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.target_table = 'tasks' AND mt.target_id = n.id
  JOIN mig_issue mi ON mi.task_id = mt.legacy_id AND mi.is_latest = 1
  JOIN task_revisions r ON r.task_id = n.id AND r.revision_no = mi.rev_no
  JOIN change_requests c ON c.revision_id = r.id
   SET n.status = IF(n.status = 'CANCELLED', 'CANCELLED', mi.task_status),
       n.status_before_hold = IF(n.status <> 'CANCELLED' AND mi.task_status = 'ON_HOLD', 'IN_PROGRESS', NULL),
       n.current_revision_no = r.revision_no, n.current_revision_id = r.id,
       n.deadline = COALESCE(r.deadline, n.deadline), n.start_date = r.start_date, n.end_date = r.end_date,
       n.completed_at = IF(n.status <> 'CANCELLED' AND mi.task_status = 'COMPLETED', COALESCE(c.resolved_at, n.completed_at), NULL)
 WHERE n.current_revision_id <> r.id;

-- open change work without an artist (manager has not assigned yet is fine: CHANGES_REQUESTED / CHANGE_ACCEPTED)
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'issue_assignments', mi.issue_id, 'info', 'warning', 'assignee', n.status,
       'Change is in work but has no artist in legacy: task set to CHANGE_ACCEPTED (manager assigns again)', 'defaulted'
  FROM mig_issue mi
  JOIN legacy_id_mappings mc ON mc.tenant_id = 1 AND mc.legacy_table = 'issue_assignments' AND mc.legacy_id = mi.issue_id AND mc.target_table = 'change_requests'
  JOIN change_requests c ON c.id = mc.target_id
  JOIN tasks n ON n.id = c.task_id AND n.current_revision_id = c.revision_id
 WHERE mi.is_latest = 1 AND n.status IN ('ASSIGNED','ARTIST_ACCEPTED','IN_PROGRESS','MANAGER_REVIEW','PMT_REVIEW','ON_HOLD')
   AND NOT EXISTS (SELECT 1 FROM task_assignments a WHERE a.revision_id = c.revision_id)
   AND NOT EXISTS (SELECT 1 FROM migration_issues x WHERE x.legacy_table = 'issue_assignments' AND x.legacy_id = mi.issue_id AND x.field_name = 'assignee');
UPDATE tasks n
  JOIN change_requests c ON c.revision_id = n.current_revision_id
  JOIN legacy_id_mappings mc ON mc.tenant_id = 1 AND mc.legacy_table = 'issue_assignments' AND mc.target_table = 'change_requests' AND mc.target_id = c.id
   SET n.status = 'CHANGE_ACCEPTED', n.status_before_hold = NULL, c.status = 'ACCEPTED'
 WHERE n.status IN ('ASSIGNED','ARTIST_ACCEPTED','IN_PROGRESS','MANAGER_REVIEW','PMT_REVIEW','ON_HOLD')
   AND NOT EXISTS (SELECT 1 FROM task_assignments a WHERE a.revision_id = c.revision_id);

-- ---------------------------------------------------------------- report
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'issue_assignments', i.id, IF(mt.target_id IS NULL, 'orphan', 'invalid_value'), 'error', IF(mt.target_id IS NULL, 'task_id', 'description'),
       CAST(i.task_id AS CHAR), 'Change not migrated: task or requester not found, or no description', 'skipped'
  FROM alembicdigilabs_Digi_dmap.issue_assignments i
  LEFT JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.legacy_id = i.task_id AND mt.target_table = 'tasks'
 WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings x WHERE x.tenant_id = 1 AND x.legacy_table = 'issue_assignments' AND x.legacy_id = i.id AND x.target_table = 'change_requests')
   AND NOT EXISTS (SELECT 1 FROM migration_issues mi WHERE mi.legacy_table = 'issue_assignments' AND mi.legacy_id = i.id AND mi.severity = 'error')
   AND NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'issue_assignments' AND sk.legacy_id = i.id AND sk.target_table = 'skipped_last_fy');

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'issue_assignments', i.id, 'duplicate', 'info', 'version', i.version,
       CONCAT('Task ', i.task_id, ' has two changes labelled ', i.version, ': numbered by time (R', mi.rev_no, ')'), 'defaulted'
  FROM alembicdigilabs_Digi_dmap.issue_assignments i JOIN mig_issue mi ON mi.issue_id = i.id
 WHERE EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.issue_assignments j WHERE j.task_id = i.task_id AND j.version = i.version AND j.id <> i.id)
   AND NOT EXISTS (SELECT 1 FROM migration_issues x WHERE x.legacy_table = 'issue_assignments' AND x.legacy_id = i.id AND x.field_name = 'version')
   AND NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'issue_assignments' AND sk.legacy_id = i.id AND sk.target_table = 'skipped_last_fy');

-- ---------------------------------------------------------------- finish
DROP TEMPORARY TABLE IF EXISTS mig_issue;
DROP TEMPORARY TABLE IF EXISTS mig_issue_latest;
UPDATE migration_runs
   SET status = 'SUCCEEDED', finished_at = UTC_TIMESTAMP(3),
       summary = JSON_OBJECT(
         'change_requests',   (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'issue_assignments' AND target_table = 'change_requests'),
         'change_assignments',(SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'issue_user_assignments'),
         'change_types',      (SELECT COUNT(*) FROM change_request_types),
         'issues_this_run',   (SELECT COUNT(*) FROM migration_issues WHERE run_id = @run))
 WHERE id = @run;

SELECT 'part 04 done' AS info, summary FROM migration_runs WHERE id = @run;
