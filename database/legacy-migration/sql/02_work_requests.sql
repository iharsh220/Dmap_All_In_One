-- =====================================================================
-- Legacy -> revamp migration, part 02: work requests, their managers, deferrals.
-- (docs/MIGRATION.md).  Needs part 01 (users) first.
-- Reads  alembicdigilabs_Digi_dmap         (legacy, never changed)
-- Writes alembicdigilabs_Digi_dmap_revamp  (new)
-- Safe to run again: rows already migrated are skipped
-- (request_no 'WR-LEG-<legacy id>' / legacy_id_mappings / NOT EXISTS checks).
--
-- New ids are given by the new DB; legacy id -> new id is in legacy_id_mappings
-- (legacy_table 'work_requests'). The request number shows the legacy id: WR-LEG-1234.
--
-- Time rule (same as part 01): TIMESTAMP columns are copied as they are (UTC);
-- app-written DATETIME columns (requested_at, history / deferral times) are UTC before
-- @ist_cut and IST after it -> IST values get -5:30.
--
-- Status (docs/WORKFLOW.md section 7):
--   draft DRAFT, pending REQUESTED, accepted MANAGER_ACCEPTED, assigned / in_progress IN_PROGRESS,
--   completed COMPLETED, rejected REJECTED, deferred DEFERRED, cancelled CANCELLED.
-- Dates taken from work_request_history (legacy history starts 2026-07):
--   accepted_at  = first manager_accepted (NULL when there is no history row)
--   completed_at = last completed / auto_completed, else updated_at for completed requests
--   cancelled_at = last cancelled, else updated_at for cancelled requests
--   is_deleted   -> deleted_at = the 'deleted' history row, else updated_at; deleted_by = its actor
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
SET time_zone = '+00:00';
USE alembicdigilabs_Digi_dmap_revamp;
SET @dmap_migration = 1;
SET @ist_cut = '2026-04-29 08:00:00';

-- an earlier run of this part that stopped half way (error / timeout) is closed as FAILED
UPDATE migration_runs SET status = 'FAILED', finished_at = UTC_TIMESTAMP(3) WHERE status = 'RUNNING' AND source_label = 'alembicdigilabs_Digi_dmap: 02 work requests';
INSERT INTO migration_runs (tenant_id, run_uuid, mode, source_label, tool_version, status, operator, started_at)
VALUES (1, UUID(), 'apply', 'alembicdigilabs_Digi_dmap: 02 work requests', 'sql-1.0', 'RUNNING', CURRENT_USER(), UTC_TIMESTAMP(3));
SET @run = LAST_INSERT_ID();

-- ---------------------------------------------------------------- helper: history times per legacy request (UTC)
DROP TEMPORARY TABLE IF EXISTS mig_wr_hist;
CREATE TEMPORARY TABLE mig_wr_hist (
  wr_id INT PRIMARY KEY, accepted_at DATETIME NULL, completed_at DATETIME NULL, cancelled_at DATETIME NULL,
  deleted_at DATETIME NULL, deleted_by_legacy INT NULL
);
INSERT INTO mig_wr_hist (wr_id, accepted_at, completed_at, cancelled_at, deleted_at)
SELECT h.work_request_id,
       MIN(CASE WHEN h.action = 'manager_accepted' THEN h.created_at END),
       MAX(CASE WHEN h.action IN ('completed','auto_completed') THEN h.created_at END),
       MAX(CASE WHEN h.action = 'cancelled' THEN h.created_at END),
       MAX(CASE WHEN h.action = 'deleted' THEN h.created_at END)
  FROM alembicdigilabs_Digi_dmap.work_request_history h
 GROUP BY h.work_request_id;
UPDATE mig_wr_hist t
   SET t.deleted_by_legacy = (SELECT h.actor_id FROM alembicdigilabs_Digi_dmap.work_request_history h
                               WHERE h.work_request_id = t.wr_id AND h.action = 'deleted' ORDER BY h.id DESC LIMIT 1)
 WHERE t.deleted_at IS NOT NULL;
UPDATE mig_wr_hist
   SET accepted_at  = IF(accepted_at  < @ist_cut, accepted_at,  accepted_at  - INTERVAL 330 MINUTE),
       completed_at = IF(completed_at < @ist_cut, completed_at, completed_at - INTERVAL 330 MINUTE),
       cancelled_at = IF(cancelled_at < @ist_cut, cancelled_at, cancelled_at - INTERVAL 330 MINUTE),
       deleted_at   = IF(deleted_at   < @ist_cut, deleted_at,   deleted_at   - INTERVAL 330 MINUTE);

-- ---------------------------------------------------------------- helper: divisions per legacy request
-- requester division = the requester's first legacy division
-- handling division  = the request type's only division; when the type has several,
--                      the first division of the first manager that is one of them
DROP TEMPORARY TABLE IF EXISTS mig_wr_div;
CREATE TEMPORARY TABLE mig_wr_div (wr_id INT PRIMARY KEY, req_div INT UNSIGNED NULL, req_div_count INT NOT NULL DEFAULT 0, hand_div INT UNSIGNED NULL);
INSERT INTO mig_wr_div (wr_id, req_div, req_div_count, hand_div)
SELECT w.id,
       (SELECT ud.division_id FROM alembicdigilabs_Digi_dmap.user_divisions ud JOIN divisions d ON d.id = ud.division_id
         WHERE ud.user_id = w.user_id ORDER BY ud.id LIMIT 1),
       (SELECT COUNT(DISTINCT ud.division_id) FROM alembicdigilabs_Digi_dmap.user_divisions ud WHERE ud.user_id = w.user_id),
       CASE WHEN (SELECT COUNT(*) FROM request_type_divisions r WHERE r.tenant_id = 1 AND r.request_type_id = w.request_type_id) = 1
            THEN (SELECT r.division_id FROM request_type_divisions r WHERE r.tenant_id = 1 AND r.request_type_id = w.request_type_id)
            ELSE (SELECT ud.division_id FROM alembicdigilabs_Digi_dmap.work_request_managers m
                    JOIN alembicdigilabs_Digi_dmap.user_divisions ud ON ud.user_id = m.manager_id
                    JOIN request_type_divisions r ON r.tenant_id = 1 AND r.request_type_id = w.request_type_id AND r.division_id = ud.division_id
                   WHERE m.work_request_id = w.id ORDER BY m.id, ud.id LIMIT 1) END
  FROM alembicdigilabs_Digi_dmap.work_requests w;

-- ---------------------------------------------------------------- item 165: only this financial year's work (user 2026-12-23)
-- A project comes over when ANY of its tasks / changes is of this financial year (then with ALL its tasks and changes):
--   - still open (not completed / cancelled / rejected, or waiting for a manager / requester review / change), or
--   - its end date is on / after the year start, or
--   - no end date and it was created / started / had a history step on / after the year start.
-- A project without any task comes over when it was requested on / after the year start.
-- Everything else (last year's closed work) is NOT migrated: marked in legacy_id_mappings as target 'skipped_last_fy'
-- (cleared by the reset of every run) and listed once per project in the issues ("financial_year").
-- Year start: 1 Apr of the current financial year; npm run migrate:legacy -- --from YYYY-MM-DD sets another one.
SET @fy_start = COALESCE(NULLIF(@fy_start, ''), IF(MONTH(CURRENT_DATE()) >= 4, MAKEDATE(YEAR(CURRENT_DATE()), 1) + INTERVAL 3 MONTH,
                                                    MAKEDATE(YEAR(CURRENT_DATE()) - 1, 1) + INTERVAL 3 MONTH));
DROP TEMPORARY TABLE IF EXISTS mig_fy_task;
CREATE TEMPORARY TABLE mig_fy_task (task_id INT PRIMARY KEY, wr_id INT NOT NULL, keep_it TINYINT NOT NULL DEFAULT 0, KEY (wr_id));
INSERT INTO mig_fy_task (task_id, wr_id, keep_it)
SELECT t.id, t.work_request_id,
       IF(COALESCE(t.status, '') NOT IN ('completed','cancelled','rejected') OR COALESCE(t.review_stage, '') IN ('manager_review','pm_review','change_requested') OR t.end_date >= @fy_start
          OR (t.end_date IS NULL AND (t.created_at >= @fy_start OR t.start_date >= @fy_start
              OR EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.task_history h WHERE h.task_id = t.id AND h.created_at >= @fy_start))), 1, 0)
  FROM alembicdigilabs_Digi_dmap.tasks t
 WHERE COALESCE(t.is_deleted, 0) = 0;
UPDATE mig_fy_task f SET f.keep_it = 1
 WHERE f.keep_it = 0
   AND EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.issue_assignments i WHERE i.task_id = f.task_id AND COALESCE(i.is_deleted, 0) = 0
                 AND (COALESCE(i.status, '') NOT IN ('completed','cancelled','rejected') OR COALESCE(i.review_stage, '') IN ('manager_review','pm_review','change_requested') OR i.end_date >= @fy_start
                      OR (i.end_date IS NULL AND (i.created_at >= @fy_start OR i.start_date >= @fy_start
                          OR EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.issue_history h WHERE h.issue_assignment_id = i.id AND h.created_at >= @fy_start)))));
DROP TEMPORARY TABLE IF EXISTS mig_fy_wr;
CREATE TEMPORARY TABLE mig_fy_wr (wr_id INT PRIMARY KEY, tasks INT NOT NULL, kept INT NOT NULL);
INSERT INTO mig_fy_wr (wr_id, tasks, kept) SELECT wr_id, COUNT(*), SUM(keep_it) FROM mig_fy_task GROUP BY wr_id;

INSERT IGNORE INTO legacy_id_mappings (tenant_id, legacy_table, legacy_id, target_table, target_id, run_id)
SELECT 1, 'work_requests', w.id, 'skipped_last_fy', 0, @run
  FROM alembicdigilabs_Digi_dmap.work_requests w
  LEFT JOIN mig_fy_wr x ON x.wr_id = w.id
 WHERE ((x.wr_id IS NULL AND COALESCE(w.requested_at, w.created_at) < @fy_start) OR (x.wr_id IS NOT NULL AND x.kept = 0))
   AND NOT EXISTS (SELECT 1 FROM work_requests n WHERE n.tenant_id = 1 AND n.request_no = CONCAT('WR-LEG-', w.id));
INSERT IGNORE INTO legacy_id_mappings (tenant_id, legacy_table, legacy_id, target_table, target_id, run_id)
SELECT 1, 'tasks', t.id, 'skipped_last_fy', 0, @run
  FROM alembicdigilabs_Digi_dmap.tasks t
  JOIN legacy_id_mappings s ON s.tenant_id = 1 AND s.legacy_table = 'work_requests' AND s.legacy_id = t.work_request_id AND s.target_table = 'skipped_last_fy';
INSERT IGNORE INTO legacy_id_mappings (tenant_id, legacy_table, legacy_id, target_table, target_id, run_id)
SELECT 1, 'issue_assignments', i.id, 'skipped_last_fy', 0, @run
  FROM alembicdigilabs_Digi_dmap.issue_assignments i
  JOIN legacy_id_mappings s ON s.tenant_id = 1 AND s.legacy_table = 'tasks' AND s.legacy_id = i.task_id AND s.target_table = 'skipped_last_fy';
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'work_requests', s.legacy_id, 'info', 'info', 'financial_year', DATE_FORMAT(@fy_start, '%Y-%m-%d'),
       CONCAT('Not migrated: last financial year (every task / change ended before ', DATE_FORMAT(@fy_start, '%d %b %Y'),
              ', or no task and requested before it)'), 'skipped'
  FROM legacy_id_mappings s
 WHERE s.tenant_id = 1 AND s.legacy_table = 'work_requests' AND s.target_table = 'skipped_last_fy'
   AND NOT EXISTS (SELECT 1 FROM migration_issues mi WHERE mi.legacy_table = 'work_requests' AND mi.legacy_id = s.legacy_id AND mi.field_name = 'financial_year');

-- ---------------------------------------------------------------- work requests
INSERT INTO work_requests (tenant_id, public_id, request_no, requester_user_id, requester_division_id, handling_division_id, project_id,
                           request_type_id, project_type_id, title, brand, description, brief, priority, status,
                           requested_at, accepted_at, completed_at, cancelled_at, remarks, row_version,
                           created_by, updated_by, created_at, updated_at, deleted_at, deleted_by)
SELECT 1, UUID(), CONCAT('WR-LEG-', w.id), mu.target_id, dv.req_div, dv.hand_div, NULL,
       w.request_type_id, (SELECT pt.id FROM project_types pt WHERE pt.id = w.project_id),
       LEFT(TRIM(w.project_name), 255), NULLIF(LEFT(TRIM(w.brand), 100), ''), w.description,
       IF(w.about_project IS NOT NULL AND JSON_VALID(w.about_project), JSON_EXTRACT(w.about_project, '$'), NULL),
       COALESCE(w.priority, 'medium'),
       CASE w.status WHEN 'draft' THEN 'DRAFT' WHEN 'pending' THEN 'REQUESTED' WHEN 'accepted' THEN 'MANAGER_ACCEPTED'
                     WHEN 'assigned' THEN 'IN_PROGRESS' WHEN 'in_progress' THEN 'IN_PROGRESS' WHEN 'completed' THEN 'COMPLETED'
                     WHEN 'rejected' THEN 'REJECTED' WHEN 'deferred' THEN 'DEFERRED' WHEN 'cancelled' THEN 'CANCELLED' END,
       IF(w.requested_at < @ist_cut, w.requested_at, w.requested_at - INTERVAL 330 MINUTE),
       IF(w.status IN ('pending','draft','deferred'), NULL, hs.accepted_at),
       IF(w.status = 'completed', COALESCE(hs.completed_at, w.updated_at), NULL),
       IF(w.status = 'cancelled', COALESCE(hs.cancelled_at, w.updated_at), NULL),
       w.remarks, 1, mu.target_id, NULL, w.created_at, COALESCE(w.updated_at, w.created_at),
       IF(w.is_deleted = 1, COALESCE(hs.deleted_at, w.updated_at, w.created_at), NULL),
       IF(w.is_deleted = 1, (SELECT x.target_id FROM legacy_id_mappings x WHERE x.tenant_id = 1 AND x.legacy_table = 'users'
                                AND x.legacy_id = hs.deleted_by_legacy AND x.target_table = 'users'), NULL)
  FROM alembicdigilabs_Digi_dmap.work_requests w
  JOIN legacy_id_mappings mu ON mu.tenant_id = 1 AND mu.legacy_table = 'users' AND mu.legacy_id = w.user_id AND mu.target_table = 'users'
  JOIN request_types rt ON rt.id = w.request_type_id
  JOIN mig_wr_div dv ON dv.wr_id = w.id
  LEFT JOIN mig_wr_hist hs ON hs.wr_id = w.id
 WHERE NOT EXISTS (SELECT 1 FROM work_requests n WHERE n.tenant_id = 1 AND n.request_no = CONCAT('WR-LEG-', w.id))
   AND NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'work_requests' AND sk.legacy_id = w.id AND sk.target_table = 'skipped_last_fy');

INSERT IGNORE INTO legacy_id_mappings (tenant_id, legacy_table, legacy_id, target_table, target_id, run_id)
SELECT 1, 'work_requests', w.id, 'work_requests', n.id, @run
  FROM alembicdigilabs_Digi_dmap.work_requests w JOIN work_requests n ON n.tenant_id = 1 AND n.request_no = CONCAT('WR-LEG-', w.id);

-- requests that could not be copied (no requester / unknown request type)
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'work_requests', w.id, 'orphan', 'error',
       IF(NOT EXISTS (SELECT 1 FROM request_types rt WHERE rt.id = w.request_type_id), 'request_type_id', 'user_id'),
       CAST(IF(NOT EXISTS (SELECT 1 FROM request_types rt WHERE rt.id = w.request_type_id), w.request_type_id, w.user_id) AS CHAR),
       'Work request not migrated: requester or request type not found in the new DB', 'skipped'
  FROM alembicdigilabs_Digi_dmap.work_requests w
 WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings x WHERE x.tenant_id = 1 AND x.legacy_table = 'work_requests' AND x.legacy_id = w.id)
   AND NOT EXISTS (SELECT 1 FROM migration_issues mi WHERE mi.legacy_table = 'work_requests' AND mi.legacy_id = w.id AND mi.issue_type = 'orphan');

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'work_requests', w.id, 'info', 'info', 'requester_division_id', CAST(dv.req_div AS CHAR),
       CONCAT('Requester is in ', dv.req_div_count, ' legacy divisions: the first one was used as requester division'), 'defaulted'
  FROM alembicdigilabs_Digi_dmap.work_requests w JOIN mig_wr_div dv ON dv.wr_id = w.id
 WHERE dv.req_div_count > 1
   AND NOT EXISTS (SELECT 1 FROM migration_issues mi WHERE mi.legacy_table = 'work_requests' AND mi.legacy_id = w.id AND mi.field_name = 'requester_division_id')
   AND NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'work_requests' AND sk.legacy_id = w.id AND sk.target_table = 'skipped_last_fy');

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'work_requests', w.id, 'unmappable', 'warning', 'handling_division_id', CAST(w.request_type_id AS CHAR),
       'Handling division could not be worked out (request type in several divisions, no matching manager): set it in the request', 'pending'
  FROM alembicdigilabs_Digi_dmap.work_requests w JOIN mig_wr_div dv ON dv.wr_id = w.id
 WHERE dv.hand_div IS NULL
   AND NOT EXISTS (SELECT 1 FROM migration_issues mi WHERE mi.legacy_table = 'work_requests' AND mi.legacy_id = w.id AND mi.field_name = 'handling_division_id')
   AND NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'work_requests' AND sk.legacy_id = w.id AND sk.target_table = 'skipped_last_fy');

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'work_requests', w.id, 'invalid_value', 'warning', 'about_project', LEFT(w.about_project, 500),
       'about_project is not valid JSON: brief left empty', 'defaulted'
  FROM alembicdigilabs_Digi_dmap.work_requests w
 WHERE w.about_project IS NOT NULL AND JSON_VALID(w.about_project) = 0
   AND NOT EXISTS (SELECT 1 FROM migration_issues mi WHERE mi.legacy_table = 'work_requests' AND mi.legacy_id = w.id AND mi.field_name = 'about_project')
   AND NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'work_requests' AND sk.legacy_id = w.id AND sk.target_table = 'skipped_last_fy');

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'work_requests', w.id, 'orphan', 'warning', 'project_id', CAST(w.project_id AS CHAR),
       'Project type not found: left empty', 'defaulted'
  FROM alembicdigilabs_Digi_dmap.work_requests w
 WHERE w.project_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM project_types pt WHERE pt.id = w.project_id)
   AND NOT EXISTS (SELECT 1 FROM migration_issues mi WHERE mi.legacy_table = 'work_requests' AND mi.legacy_id = w.id AND mi.field_name = 'project_id')
   AND NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'work_requests' AND sk.legacy_id = w.id AND sk.target_table = 'skipped_last_fy');

-- ---------------------------------------------------------------- managers (legacy has no end dates: all active)
-- division = the request's handling division when the manager is a member there, else the manager's first division
INSERT INTO work_request_managers (tenant_id, work_request_id, manager_user_id, division_id, assigned_by, assigned_at)
SELECT 1, mw.target_id, mm.target_id,
       COALESCE((SELECT dm.division_id FROM division_members dm WHERE dm.user_id = mm.target_id AND dm.division_id = nw.handling_division_id
                  AND dm.valid_to IS NULL LIMIT 1),
                (SELECT dm.division_id FROM division_members dm WHERE dm.user_id = mm.target_id AND dm.valid_to IS NULL
                  ORDER BY dm.is_primary DESC, dm.id LIMIT 1)),
       NULL, COALESCE(m.created_at, nw.created_at)
  FROM alembicdigilabs_Digi_dmap.work_request_managers m
  JOIN legacy_id_mappings mw ON mw.tenant_id = 1 AND mw.legacy_table = 'work_requests' AND mw.legacy_id = m.work_request_id AND mw.target_table = 'work_requests'
  JOIN work_requests nw ON nw.id = mw.target_id
  JOIN legacy_id_mappings mm ON mm.tenant_id = 1 AND mm.legacy_table = 'users' AND mm.legacy_id = m.manager_id AND mm.target_table = 'users'
 WHERE m.id = (SELECT MIN(m2.id) FROM alembicdigilabs_Digi_dmap.work_request_managers m2
                WHERE m2.work_request_id = m.work_request_id AND m2.manager_id = m.manager_id)
   AND NOT EXISTS (SELECT 1 FROM work_request_managers x WHERE x.work_request_id = mw.target_id AND x.manager_user_id = mm.target_id);

INSERT IGNORE INTO legacy_id_mappings (tenant_id, legacy_table, legacy_id, target_table, target_id, run_id)
SELECT 1, 'work_request_managers', m.id, 'work_request_managers', x.id, @run
  FROM alembicdigilabs_Digi_dmap.work_request_managers m
  JOIN legacy_id_mappings mw ON mw.tenant_id = 1 AND mw.legacy_table = 'work_requests' AND mw.legacy_id = m.work_request_id AND mw.target_table = 'work_requests'
  JOIN legacy_id_mappings mm ON mm.tenant_id = 1 AND mm.legacy_table = 'users' AND mm.legacy_id = m.manager_id AND mm.target_table = 'users'
  JOIN work_request_managers x ON x.work_request_id = mw.target_id AND x.manager_user_id = mm.target_id;

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'work_request_managers', m.id, 'orphan', 'warning', 'manager_id', CAST(m.manager_id AS CHAR),
       'Manager row not migrated: request or manager not found (or a duplicate row)', 'skipped'
  FROM alembicdigilabs_Digi_dmap.work_request_managers m
 WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings x WHERE x.tenant_id = 1 AND x.legacy_table = 'work_request_managers' AND x.legacy_id = m.id)
   AND NOT EXISTS (SELECT 1 FROM migration_issues mi WHERE mi.legacy_table = 'work_request_managers' AND mi.legacy_id = m.id)
   AND NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'work_requests' AND sk.legacy_id = m.work_request_id AND sk.target_table = 'skipped_last_fy');

-- ---------------------------------------------------------------- deferrals
INSERT INTO work_request_deferrals (tenant_id, work_request_id, deferred_by, reason, message, old_request_type_id, new_request_type_id,
                                    old_project_type_id, new_project_type_id, deferred_at, resubmitted_at, resubmitted_by, resubmission_count)
SELECT 1, mw.target_id, mm.target_id, d.reason, d.message,
       (SELECT id FROM request_types WHERE id = d.old_request_type_id), (SELECT id FROM request_types WHERE id = d.new_request_type_id),
       (SELECT id FROM project_types WHERE id = d.old_project_type_id), (SELECT id FROM project_types WHERE id = d.new_project_type_id),
       IF(d.deferred_at < @ist_cut, d.deferred_at, d.deferred_at - INTERVAL 330 MINUTE),
       IF(d.client_resubmitted_at < @ist_cut, d.client_resubmitted_at, d.client_resubmitted_at - INTERVAL 330 MINUTE),
       (SELECT x.target_id FROM legacy_id_mappings x WHERE x.tenant_id = 1 AND x.legacy_table = 'users' AND x.legacy_id = d.resubmitted_by_user_id AND x.target_table = 'users'),
       LEAST(d.resubmission_count, 65535)
  FROM alembicdigilabs_Digi_dmap.work_request_deferrals d
  JOIN legacy_id_mappings mw ON mw.tenant_id = 1 AND mw.legacy_table = 'work_requests' AND mw.legacy_id = d.work_request_id AND mw.target_table = 'work_requests'
  JOIN legacy_id_mappings mm ON mm.tenant_id = 1 AND mm.legacy_table = 'users' AND mm.legacy_id = d.manager_id AND mm.target_table = 'users'
 WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings x WHERE x.tenant_id = 1 AND x.legacy_table = 'work_request_deferrals' AND x.legacy_id = d.id);

-- mapping: the new row of the same request, manager and time
INSERT IGNORE INTO legacy_id_mappings (tenant_id, legacy_table, legacy_id, target_table, target_id, run_id)
SELECT 1, 'work_request_deferrals', d.id, 'work_request_deferrals', MIN(n.id), @run
  FROM alembicdigilabs_Digi_dmap.work_request_deferrals d
  JOIN legacy_id_mappings mw ON mw.tenant_id = 1 AND mw.legacy_table = 'work_requests' AND mw.legacy_id = d.work_request_id AND mw.target_table = 'work_requests'
  JOIN legacy_id_mappings mm ON mm.tenant_id = 1 AND mm.legacy_table = 'users' AND mm.legacy_id = d.manager_id AND mm.target_table = 'users'
  JOIN work_request_deferrals n ON n.work_request_id = mw.target_id AND n.deferred_by = mm.target_id
                               AND n.deferred_at = IF(d.deferred_at < @ist_cut, d.deferred_at, d.deferred_at - INTERVAL 330 MINUTE)
 GROUP BY d.id;

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'work_request_deferrals', d.id, 'orphan', 'warning', 'work_request_id', CAST(d.work_request_id AS CHAR),
       'Deferral not migrated: request or manager not found', 'skipped'
  FROM alembicdigilabs_Digi_dmap.work_request_deferrals d
 WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings x WHERE x.tenant_id = 1 AND x.legacy_table = 'work_request_deferrals' AND x.legacy_id = d.id)
   AND NOT EXISTS (SELECT 1 FROM migration_issues mi WHERE mi.legacy_table = 'work_request_deferrals' AND mi.legacy_id = d.id)
   AND NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'work_requests' AND sk.legacy_id = d.work_request_id AND sk.target_table = 'skipped_last_fy');

-- ---------------------------------------------------------------- finish
DROP TEMPORARY TABLE IF EXISTS mig_wr_hist;
DROP TEMPORARY TABLE IF EXISTS mig_wr_div;
DROP TEMPORARY TABLE IF EXISTS mig_fy_task;
DROP TEMPORARY TABLE IF EXISTS mig_fy_wr;
UPDATE migration_runs
   SET status = 'SUCCEEDED', finished_at = UTC_TIMESTAMP(3),
       summary = JSON_OBJECT(
         'work_requests',          (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'work_requests' AND target_table = 'work_requests'),
         'financial_year_from',    DATE_FORMAT(@fy_start, '%Y-%m-%d'), -- item 165
         'skipped_last_fy_projects', (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'work_requests' AND target_table = 'skipped_last_fy'),
         'skipped_last_fy_tasks',  (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'tasks' AND target_table = 'skipped_last_fy'),
         'skipped_last_fy_changes', (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'issue_assignments' AND target_table = 'skipped_last_fy'),
         'work_request_managers',  (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'work_request_managers'),
         'work_request_deferrals', (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'work_request_deferrals'),
         'issues_this_run',        (SELECT COUNT(*) FROM migration_issues WHERE run_id = @run))
 WHERE id = @run;

SELECT 'part 02 done' AS info, summary FROM migration_runs WHERE id = @run;
