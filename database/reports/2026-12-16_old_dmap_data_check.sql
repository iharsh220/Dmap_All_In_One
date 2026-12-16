-- D-Map: OLD D-Map DATA CHECK (2026-12-16). READ ONLY: only SELECT, nothing is changed.
-- User 2026-12-16: "old me thik karunga tab jake new me migration proper hoga".
-- Run in phpMyAdmin (SQL tab) on the OLD database alembicdigilabs_Digi_dmap (names are written in full).
-- QUERY A first (how many), then QUERY B (the list; "Export" under the result -> CSV / Excel).
-- Same "Wrong data" checks as database/reports/2026-12-16_data_check.sql (new DB), with the old ids:
--   old_project_id = work_requests.id  (new app: WR-LEG-<id>)
--   old_task_id    = tasks.id          (new app: TSK-LEG-<id>)
--   old_change_id  = issue_assignments.id
-- Task status words (as the migration reads them): done / in review / change asked / in work / cancelled.
-- User 2026-12-16: "Migration mein auto-fix": the old database is NOT changed. P02, P03, P05, T04, T06, R02 are fixed by the
-- migration (part 09_data_fixes, logged in migration_issues as "Data fix ..."). Left for a person: T09 (only where a date was typed
-- wrong; a late task is fine) and T01 / T02 / T07 / P04 if they ever show up. Deleted projects / tasks are left out.
--
-- Checks:
--   P02  All tasks done but project not Completed                -> Nothing to do: the migration fixes it (part 09_data_fixes): project set to Completed
--   P03  Project Completed but a task is still open              -> Nothing to do: the migration fixes it (part 09_data_fixes): the open task is taken as approved
--   P04  All tasks cancelled but project still open              -> Cancel the project (or add the real task)
--   P05  Project in work but has no task                         -> Nothing to do: the migration fixes it (part 09_data_fixes): back to Accepted (completed ones: add the task or leave)
--   T01  Task start date is after its end date                   -> Correct start_date or end_date (table in detail)
--   T02  Task done but no end date                               -> Fill end_date (the day it was submitted; table in detail)
--   T04  Task has an end date but was never submitted            -> Nothing to do: the migration fixes it (part 09_data_fixes): end date emptied
--   T06  Task starts before the project was requested            -> Nothing to do: the migration fixes it (part 09_data_fixes): start date = request day
--   T07  Task done with an end date in the future                -> Correct end_date (table in detail)
--   T09  Task started after its deadline (late or wrong date)    -> Only if a date was typed wrong: correct start_date or deadline (table in detail; a late task is fine)
--   W01  Task finished but work count is 0                       -> Fill tasks.task_count (pages / items made in V1)
--   W02  Change finished but work count is 0                     -> Fill issue_assignments.task_count of that change
--   R02  Change round closed but no end date                     -> Nothing to do: the migration fixes it (part 09_data_fixes): end date = its submit day

-- ===================== QUERY A: how many of each problem =====================
SELECT x.check_code, x.problem, COUNT(*) AS rows_found, COUNT(DISTINCT x.old_project_id) AS projects, MIN(x.what_to_do) AS what_to_do
  FROM (
SELECT 'P02' AS check_code, 'All tasks done but project not Completed' AS problem, w.id AS old_project_id, w.project_name AS project, w.status AS project_status,
       NULL AS old_task_id, '' AS task, '' AS task_status, NULL AS old_change_id, CONCAT('project is ', w.status, ', every task done') AS detail, 'Nothing to do: the migration fixes it (part 09_data_fixes): project set to Completed' AS what_to_do
  FROM alembicdigilabs_Digi_dmap.work_requests w WHERE w.is_deleted = 0 AND (w.status NOT IN ('completed','cancelled','rejected') AND EXISTS (SELECT 1 FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk WHERE tk.work_request_id = w.id AND tk.state <> 'cancelled') AND NOT EXISTS (SELECT 1 FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk WHERE tk.work_request_id = w.id AND tk.state NOT IN ('cancelled','done')))
UNION ALL
SELECT 'P03' AS check_code, 'Project Completed but a task is still open' AS problem, w.id AS old_project_id, w.project_name AS project, w.status AS project_status,
       NULL AS old_task_id, '' AS task, '' AS task_status, NULL AS old_change_id, CONCAT('open task id(s): ', (SELECT GROUP_CONCAT(CONCAT(tk.id, ' ', tk.state) SEPARATOR ', ') FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk WHERE tk.work_request_id = w.id AND tk.state NOT IN ('cancelled','done'))) AS detail, 'Nothing to do: the migration fixes it (part 09_data_fixes): the open task is taken as approved' AS what_to_do
  FROM alembicdigilabs_Digi_dmap.work_requests w WHERE w.is_deleted = 0 AND (w.status = 'completed' AND EXISTS (SELECT 1 FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk WHERE tk.work_request_id = w.id AND tk.state NOT IN ('cancelled','done')))
UNION ALL
SELECT 'P04' AS check_code, 'All tasks cancelled but project still open' AS problem, w.id AS old_project_id, w.project_name AS project, w.status AS project_status,
       NULL AS old_task_id, '' AS task, '' AS task_status, NULL AS old_change_id, CONCAT('project is ', w.status) AS detail, 'Cancel the project (or add the real task)' AS what_to_do
  FROM alembicdigilabs_Digi_dmap.work_requests w WHERE w.is_deleted = 0 AND (w.status NOT IN ('completed','cancelled','rejected') AND EXISTS (SELECT 1 FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk WHERE tk.work_request_id = w.id) AND NOT EXISTS (SELECT 1 FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk WHERE tk.work_request_id = w.id AND tk.state <> 'cancelled'))
UNION ALL
SELECT 'P05' AS check_code, 'Project in work but has no task' AS problem, w.id AS old_project_id, w.project_name AS project, w.status AS project_status,
       NULL AS old_task_id, '' AS task, '' AS task_status, NULL AS old_change_id, CONCAT('project is ', w.status, ', 0 tasks') AS detail, 'Nothing to do: the migration fixes it (part 09_data_fixes): back to Accepted (completed ones: add the task or leave)' AS what_to_do
  FROM alembicdigilabs_Digi_dmap.work_requests w WHERE w.is_deleted = 0 AND (w.status IN ('assigned','in_progress','completed') AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.tasks t WHERE t.work_request_id = w.id AND t.is_deleted = 0))
UNION ALL
SELECT 'T01', 'Task start date is after its end date', w.id, w.project_name, w.status, tk.id, tk.task_name, CONCAT(tk.status, IF(tk.review_stage IS NULL OR tk.review_stage = 'not_started', '', CONCAT(' / ', tk.review_stage)), IF(tk.li_status IS NULL, '', CONCAT(' (latest change ', tk.li_version, ': ', tk.li_status, ')'))), NULL, CONCAT('start ', IFNULL(DATE_FORMAT(tk.e_start, '%Y-%m-%d'), '-'), ', end ', IFNULL(DATE_FORMAT(tk.e_end, '%Y-%m-%d'), '-'), ' | fix in ', tk.fix_in), 'Correct start_date or end_date (table in detail)'
  FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk JOIN alembicdigilabs_Digi_dmap.work_requests w ON w.id = tk.work_request_id AND w.is_deleted = 0 WHERE (tk.e_start IS NOT NULL AND tk.e_end IS NOT NULL AND tk.e_start > tk.e_end)
UNION ALL
SELECT 'T02', 'Task done but no end date', w.id, w.project_name, w.status, tk.id, tk.task_name, CONCAT(tk.status, IF(tk.review_stage IS NULL OR tk.review_stage = 'not_started', '', CONCAT(' / ', tk.review_stage)), IF(tk.li_status IS NULL, '', CONCAT(' (latest change ', tk.li_version, ': ', tk.li_status, ')'))), NULL, CONCAT('end_date is empty | fix in ', tk.fix_in), 'Fill end_date (the day it was submitted; table in detail)'
  FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk JOIN alembicdigilabs_Digi_dmap.work_requests w ON w.id = tk.work_request_id AND w.is_deleted = 0 WHERE (tk.state = 'done' AND tk.e_end IS NULL)
UNION ALL
SELECT 'T04', 'Task has an end date but was never submitted', w.id, w.project_name, w.status, tk.id, tk.task_name, CONCAT(tk.status, IF(tk.review_stage IS NULL OR tk.review_stage = 'not_started', '', CONCAT(' / ', tk.review_stage)), IF(tk.li_status IS NULL, '', CONCAT(' (latest change ', tk.li_version, ': ', tk.li_status, ')'))), NULL, CONCAT('end ', IFNULL(DATE_FORMAT(tk.e_end, '%Y-%m-%d'), '-'), ' | fix in ', tk.fix_in), 'Nothing to do: the migration fixes it (part 09_data_fixes): end date emptied'
  FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk JOIN alembicdigilabs_Digi_dmap.work_requests w ON w.id = tk.work_request_id AND w.is_deleted = 0 WHERE (tk.e_end IS NOT NULL AND tk.state = 'in work')
UNION ALL
SELECT 'T06', 'Task starts before the project was requested', w.id, w.project_name, w.status, tk.id, tk.task_name, CONCAT(tk.status, IF(tk.review_stage IS NULL OR tk.review_stage = 'not_started', '', CONCAT(' / ', tk.review_stage)), IF(tk.li_status IS NULL, '', CONCAT(' (latest change ', tk.li_version, ': ', tk.li_status, ')'))), NULL, CONCAT('requested ', IFNULL(DATE_FORMAT(COALESCE(w.requested_at, w.created_at), '%Y-%m-%d'), '-'), ', start ', IFNULL(DATE_FORMAT(tk.e_start, '%Y-%m-%d'), '-'), ' | fix in ', tk.fix_in), 'Nothing to do: the migration fixes it (part 09_data_fixes): start date = request day'
  FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk JOIN alembicdigilabs_Digi_dmap.work_requests w ON w.id = tk.work_request_id AND w.is_deleted = 0 WHERE (tk.e_start IS NOT NULL AND tk.e_start < DATE(COALESCE(w.requested_at, w.created_at)))
UNION ALL
SELECT 'T07', 'Task done with an end date in the future', w.id, w.project_name, w.status, tk.id, tk.task_name, CONCAT(tk.status, IF(tk.review_stage IS NULL OR tk.review_stage = 'not_started', '', CONCAT(' / ', tk.review_stage)), IF(tk.li_status IS NULL, '', CONCAT(' (latest change ', tk.li_version, ': ', tk.li_status, ')'))), NULL, CONCAT('end ', IFNULL(DATE_FORMAT(tk.e_end, '%Y-%m-%d'), '-'), ' | fix in ', tk.fix_in), 'Correct end_date (table in detail)'
  FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk JOIN alembicdigilabs_Digi_dmap.work_requests w ON w.id = tk.work_request_id AND w.is_deleted = 0 WHERE (tk.state = 'done' AND tk.e_end > CURDATE())
UNION ALL
SELECT 'T09', 'Task started after its deadline (late or wrong date)', w.id, w.project_name, w.status, tk.id, tk.task_name, CONCAT(tk.status, IF(tk.review_stage IS NULL OR tk.review_stage = 'not_started', '', CONCAT(' / ', tk.review_stage)), IF(tk.li_status IS NULL, '', CONCAT(' (latest change ', tk.li_version, ': ', tk.li_status, ')'))), NULL, CONCAT('start ', IFNULL(DATE_FORMAT(tk.e_start, '%Y-%m-%d'), '-'), ', deadline ', IFNULL(DATE_FORMAT(tk.e_deadline, '%Y-%m-%d'), '-'), ' | fix in ', tk.fix_in), 'Only if a date was typed wrong: correct start_date or deadline (table in detail; a late task is fine)'
  FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk JOIN alembicdigilabs_Digi_dmap.work_requests w ON w.id = tk.work_request_id AND w.is_deleted = 0 WHERE (tk.e_deadline IS NOT NULL AND tk.e_start IS NOT NULL AND tk.e_deadline < tk.e_start)
UNION ALL
SELECT 'R02', 'Change round closed but no end date', w.id, w.project_name, w.status, t.id, t.task_name, t.status, i.id,
       CONCAT('change ', i.version, ' is ', i.status, IF(i.review_stage IS NULL, '', CONCAT(' / ', i.review_stage))), 'Nothing to do: the migration fixes it (part 09_data_fixes): end date = its submit day'
  FROM alembicdigilabs_Digi_dmap.issue_assignments i JOIN alembicdigilabs_Digi_dmap.tasks t ON t.id = i.task_id AND t.is_deleted = 0 JOIN alembicdigilabs_Digi_dmap.work_requests w ON w.id = t.work_request_id AND w.is_deleted = 0
 WHERE i.is_deleted = 0 AND i.status NOT IN ('cancelled','rejected') AND i.end_date IS NULL AND (
     (i.status = 'completed' AND COALESCE(i.review_stage, 'not_started') IN ('final_approved','not_started'))
  OR EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.issue_assignments i3 WHERE i3.task_id = i.task_id AND i3.is_deleted = 0 AND i3.status NOT IN ('cancelled','rejected')
             AND (i3.created_at > i.created_at OR (i3.created_at = i.created_at AND i3.id > i.id))))
UNION ALL
SELECT 'R02', 'Change round closed but no end date', w.id, w.project_name, w.status, t.id, t.task_name, t.status, NULL,
       'V1 (the task itself) was followed by a change but has no end date', 'Nothing to do: the migration fixes it (part 09_data_fixes): end date = its submit day'
  FROM alembicdigilabs_Digi_dmap.tasks t JOIN alembicdigilabs_Digi_dmap.work_requests w ON w.id = t.work_request_id AND w.is_deleted = 0
 WHERE t.is_deleted = 0 AND t.status <> 'cancelled' AND t.end_date IS NULL
   AND EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.issue_assignments i WHERE i.task_id = t.id AND i.is_deleted = 0 AND i.status NOT IN ('cancelled','rejected'))
UNION ALL
SELECT 'W01', 'Task finished but work count is 0', w.id, w.project_name, w.status, t.id, t.task_name, t.status, NULL,
       CONCAT('task_count = ', COALESCE(t.task_count, 'empty')), 'Fill tasks.task_count (how many pages / items the artist made in V1)'
  FROM alembicdigilabs_Digi_dmap.tasks t JOIN alembicdigilabs_Digi_dmap.work_requests w ON w.id = t.work_request_id AND w.is_deleted = 0
 WHERE t.is_deleted = 0 AND t.status <> 'cancelled' AND COALESCE(t.task_count, 0) = 0
   AND (t.status = 'completed' OR EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.issue_assignments i WHERE i.task_id = t.id AND i.is_deleted = 0 AND i.status NOT IN ('cancelled','rejected')))
UNION ALL
SELECT 'W02', 'Change finished but work count is 0', w.id, w.project_name, w.status, t.id, t.task_name, t.status, i.id,
       CONCAT('change ', i.version, ' task_count = ', COALESCE(i.task_count, 'empty')), 'Fill issue_assignments.task_count of this change (how many pages / items were changed)'
  FROM alembicdigilabs_Digi_dmap.issue_assignments i JOIN alembicdigilabs_Digi_dmap.tasks t ON t.id = i.task_id AND t.is_deleted = 0 JOIN alembicdigilabs_Digi_dmap.work_requests w ON w.id = t.work_request_id AND w.is_deleted = 0
 WHERE i.is_deleted = 0 AND i.status NOT IN ('cancelled','rejected') AND COALESCE(i.task_count, 0) = 0 AND (
     (i.status = 'completed' AND COALESCE(i.review_stage, 'not_started') IN ('final_approved','not_started'))
  OR EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.issue_assignments i3 WHERE i3.task_id = i.task_id AND i3.is_deleted = 0 AND i3.status NOT IN ('cancelled','rejected')
             AND (i3.created_at > i.created_at OR (i3.created_at = i.created_at AND i3.id > i.id))))
) x
 GROUP BY x.check_code, x.problem
 ORDER BY x.check_code;

-- ===================== QUERY B: the full list =====================
SELECT x.* FROM (
SELECT 'P02' AS check_code, 'All tasks done but project not Completed' AS problem, w.id AS old_project_id, w.project_name AS project, w.status AS project_status,
       NULL AS old_task_id, '' AS task, '' AS task_status, NULL AS old_change_id, CONCAT('project is ', w.status, ', every task done') AS detail, 'Nothing to do: the migration fixes it (part 09_data_fixes): project set to Completed' AS what_to_do
  FROM alembicdigilabs_Digi_dmap.work_requests w WHERE w.is_deleted = 0 AND (w.status NOT IN ('completed','cancelled','rejected') AND EXISTS (SELECT 1 FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk WHERE tk.work_request_id = w.id AND tk.state <> 'cancelled') AND NOT EXISTS (SELECT 1 FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk WHERE tk.work_request_id = w.id AND tk.state NOT IN ('cancelled','done')))
UNION ALL
SELECT 'P03' AS check_code, 'Project Completed but a task is still open' AS problem, w.id AS old_project_id, w.project_name AS project, w.status AS project_status,
       NULL AS old_task_id, '' AS task, '' AS task_status, NULL AS old_change_id, CONCAT('open task id(s): ', (SELECT GROUP_CONCAT(CONCAT(tk.id, ' ', tk.state) SEPARATOR ', ') FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk WHERE tk.work_request_id = w.id AND tk.state NOT IN ('cancelled','done'))) AS detail, 'Nothing to do: the migration fixes it (part 09_data_fixes): the open task is taken as approved' AS what_to_do
  FROM alembicdigilabs_Digi_dmap.work_requests w WHERE w.is_deleted = 0 AND (w.status = 'completed' AND EXISTS (SELECT 1 FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk WHERE tk.work_request_id = w.id AND tk.state NOT IN ('cancelled','done')))
UNION ALL
SELECT 'P04' AS check_code, 'All tasks cancelled but project still open' AS problem, w.id AS old_project_id, w.project_name AS project, w.status AS project_status,
       NULL AS old_task_id, '' AS task, '' AS task_status, NULL AS old_change_id, CONCAT('project is ', w.status) AS detail, 'Cancel the project (or add the real task)' AS what_to_do
  FROM alembicdigilabs_Digi_dmap.work_requests w WHERE w.is_deleted = 0 AND (w.status NOT IN ('completed','cancelled','rejected') AND EXISTS (SELECT 1 FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk WHERE tk.work_request_id = w.id) AND NOT EXISTS (SELECT 1 FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk WHERE tk.work_request_id = w.id AND tk.state <> 'cancelled'))
UNION ALL
SELECT 'P05' AS check_code, 'Project in work but has no task' AS problem, w.id AS old_project_id, w.project_name AS project, w.status AS project_status,
       NULL AS old_task_id, '' AS task, '' AS task_status, NULL AS old_change_id, CONCAT('project is ', w.status, ', 0 tasks') AS detail, 'Nothing to do: the migration fixes it (part 09_data_fixes): back to Accepted (completed ones: add the task or leave)' AS what_to_do
  FROM alembicdigilabs_Digi_dmap.work_requests w WHERE w.is_deleted = 0 AND (w.status IN ('assigned','in_progress','completed') AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.tasks t WHERE t.work_request_id = w.id AND t.is_deleted = 0))
UNION ALL
SELECT 'T01', 'Task start date is after its end date', w.id, w.project_name, w.status, tk.id, tk.task_name, CONCAT(tk.status, IF(tk.review_stage IS NULL OR tk.review_stage = 'not_started', '', CONCAT(' / ', tk.review_stage)), IF(tk.li_status IS NULL, '', CONCAT(' (latest change ', tk.li_version, ': ', tk.li_status, ')'))), NULL, CONCAT('start ', IFNULL(DATE_FORMAT(tk.e_start, '%Y-%m-%d'), '-'), ', end ', IFNULL(DATE_FORMAT(tk.e_end, '%Y-%m-%d'), '-'), ' | fix in ', tk.fix_in), 'Correct start_date or end_date (table in detail)'
  FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk JOIN alembicdigilabs_Digi_dmap.work_requests w ON w.id = tk.work_request_id AND w.is_deleted = 0 WHERE (tk.e_start IS NOT NULL AND tk.e_end IS NOT NULL AND tk.e_start > tk.e_end)
UNION ALL
SELECT 'T02', 'Task done but no end date', w.id, w.project_name, w.status, tk.id, tk.task_name, CONCAT(tk.status, IF(tk.review_stage IS NULL OR tk.review_stage = 'not_started', '', CONCAT(' / ', tk.review_stage)), IF(tk.li_status IS NULL, '', CONCAT(' (latest change ', tk.li_version, ': ', tk.li_status, ')'))), NULL, CONCAT('end_date is empty | fix in ', tk.fix_in), 'Fill end_date (the day it was submitted; table in detail)'
  FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk JOIN alembicdigilabs_Digi_dmap.work_requests w ON w.id = tk.work_request_id AND w.is_deleted = 0 WHERE (tk.state = 'done' AND tk.e_end IS NULL)
UNION ALL
SELECT 'T04', 'Task has an end date but was never submitted', w.id, w.project_name, w.status, tk.id, tk.task_name, CONCAT(tk.status, IF(tk.review_stage IS NULL OR tk.review_stage = 'not_started', '', CONCAT(' / ', tk.review_stage)), IF(tk.li_status IS NULL, '', CONCAT(' (latest change ', tk.li_version, ': ', tk.li_status, ')'))), NULL, CONCAT('end ', IFNULL(DATE_FORMAT(tk.e_end, '%Y-%m-%d'), '-'), ' | fix in ', tk.fix_in), 'Nothing to do: the migration fixes it (part 09_data_fixes): end date emptied'
  FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk JOIN alembicdigilabs_Digi_dmap.work_requests w ON w.id = tk.work_request_id AND w.is_deleted = 0 WHERE (tk.e_end IS NOT NULL AND tk.state = 'in work')
UNION ALL
SELECT 'T06', 'Task starts before the project was requested', w.id, w.project_name, w.status, tk.id, tk.task_name, CONCAT(tk.status, IF(tk.review_stage IS NULL OR tk.review_stage = 'not_started', '', CONCAT(' / ', tk.review_stage)), IF(tk.li_status IS NULL, '', CONCAT(' (latest change ', tk.li_version, ': ', tk.li_status, ')'))), NULL, CONCAT('requested ', IFNULL(DATE_FORMAT(COALESCE(w.requested_at, w.created_at), '%Y-%m-%d'), '-'), ', start ', IFNULL(DATE_FORMAT(tk.e_start, '%Y-%m-%d'), '-'), ' | fix in ', tk.fix_in), 'Nothing to do: the migration fixes it (part 09_data_fixes): start date = request day'
  FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk JOIN alembicdigilabs_Digi_dmap.work_requests w ON w.id = tk.work_request_id AND w.is_deleted = 0 WHERE (tk.e_start IS NOT NULL AND tk.e_start < DATE(COALESCE(w.requested_at, w.created_at)))
UNION ALL
SELECT 'T07', 'Task done with an end date in the future', w.id, w.project_name, w.status, tk.id, tk.task_name, CONCAT(tk.status, IF(tk.review_stage IS NULL OR tk.review_stage = 'not_started', '', CONCAT(' / ', tk.review_stage)), IF(tk.li_status IS NULL, '', CONCAT(' (latest change ', tk.li_version, ': ', tk.li_status, ')'))), NULL, CONCAT('end ', IFNULL(DATE_FORMAT(tk.e_end, '%Y-%m-%d'), '-'), ' | fix in ', tk.fix_in), 'Correct end_date (table in detail)'
  FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk JOIN alembicdigilabs_Digi_dmap.work_requests w ON w.id = tk.work_request_id AND w.is_deleted = 0 WHERE (tk.state = 'done' AND tk.e_end > CURDATE())
UNION ALL
SELECT 'T09', 'Task started after its deadline (late or wrong date)', w.id, w.project_name, w.status, tk.id, tk.task_name, CONCAT(tk.status, IF(tk.review_stage IS NULL OR tk.review_stage = 'not_started', '', CONCAT(' / ', tk.review_stage)), IF(tk.li_status IS NULL, '', CONCAT(' (latest change ', tk.li_version, ': ', tk.li_status, ')'))), NULL, CONCAT('start ', IFNULL(DATE_FORMAT(tk.e_start, '%Y-%m-%d'), '-'), ', deadline ', IFNULL(DATE_FORMAT(tk.e_deadline, '%Y-%m-%d'), '-'), ' | fix in ', tk.fix_in), 'Only if a date was typed wrong: correct start_date or deadline (table in detail; a late task is fine)'
  FROM (SELECT t.id, t.task_name, t.work_request_id, t.status, t.review_stage, t.start_date, t.end_date, t.deadline,
         li.status AS li_status, li.review_stage AS li_stage, li.version AS li_version, li.id AS li_id,
         -- a task with changes takes its dates from its latest change (migration 04_changes)
         IF(li.id IS NULL, t.start_date, li.start_date) AS e_start, IF(li.id IS NULL, t.end_date, li.end_date) AS e_end,
         IF(li.id IS NULL, t.deadline, COALESCE(li.deadline, t.deadline)) AS e_deadline,
         IF(li.id IS NULL, 'tasks', CONCAT('issue_assignments id ', li.id, ' (latest change ', li.version, ')')) AS fix_in,
         CASE
           WHEN t.status = 'cancelled' THEN 'cancelled'
           WHEN li.id IS NOT NULL THEN
             CASE WHEN li.status = 'completed' AND COALESCE(li.review_stage, 'not_started') IN ('final_approved','not_started') THEN 'done'
                  WHEN li.status IN ('m_pending','m_accepted') THEN 'change asked'
                  WHEN li.status IN ('u_pending','u_accepted','on_hold') THEN 'in work'
                  WHEN COALESCE(li.review_stage, 'not_started') IN ('manager_review','pm_review') THEN 'in review'
                  ELSE 'in work' END
           WHEN t.review_stage = 'final_approved' THEN 'done'
           WHEN t.review_stage IN ('pm_review','manager_review') THEN 'in review'
           WHEN t.review_stage = 'change_requested' THEN 'change asked'
           WHEN t.status = 'completed' THEN 'done'
           ELSE 'in work' END AS state
    FROM alembicdigilabs_Digi_dmap.tasks t
    LEFT JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = (SELECT i2.id FROM alembicdigilabs_Digi_dmap.issue_assignments i2 WHERE i2.task_id = t.id AND i2.is_deleted = 0
      AND i2.status NOT IN ('cancelled','rejected') ORDER BY i2.created_at DESC, i2.id DESC LIMIT 1)
   WHERE t.is_deleted = 0) tk JOIN alembicdigilabs_Digi_dmap.work_requests w ON w.id = tk.work_request_id AND w.is_deleted = 0 WHERE (tk.e_deadline IS NOT NULL AND tk.e_start IS NOT NULL AND tk.e_deadline < tk.e_start)
UNION ALL
SELECT 'R02', 'Change round closed but no end date', w.id, w.project_name, w.status, t.id, t.task_name, t.status, i.id,
       CONCAT('change ', i.version, ' is ', i.status, IF(i.review_stage IS NULL, '', CONCAT(' / ', i.review_stage))), 'Nothing to do: the migration fixes it (part 09_data_fixes): end date = its submit day'
  FROM alembicdigilabs_Digi_dmap.issue_assignments i JOIN alembicdigilabs_Digi_dmap.tasks t ON t.id = i.task_id AND t.is_deleted = 0 JOIN alembicdigilabs_Digi_dmap.work_requests w ON w.id = t.work_request_id AND w.is_deleted = 0
 WHERE i.is_deleted = 0 AND i.status NOT IN ('cancelled','rejected') AND i.end_date IS NULL AND (
     (i.status = 'completed' AND COALESCE(i.review_stage, 'not_started') IN ('final_approved','not_started'))
  OR EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.issue_assignments i3 WHERE i3.task_id = i.task_id AND i3.is_deleted = 0 AND i3.status NOT IN ('cancelled','rejected')
             AND (i3.created_at > i.created_at OR (i3.created_at = i.created_at AND i3.id > i.id))))
UNION ALL
SELECT 'R02', 'Change round closed but no end date', w.id, w.project_name, w.status, t.id, t.task_name, t.status, NULL,
       'V1 (the task itself) was followed by a change but has no end date', 'Nothing to do: the migration fixes it (part 09_data_fixes): end date = its submit day'
  FROM alembicdigilabs_Digi_dmap.tasks t JOIN alembicdigilabs_Digi_dmap.work_requests w ON w.id = t.work_request_id AND w.is_deleted = 0
 WHERE t.is_deleted = 0 AND t.status <> 'cancelled' AND t.end_date IS NULL
   AND EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.issue_assignments i WHERE i.task_id = t.id AND i.is_deleted = 0 AND i.status NOT IN ('cancelled','rejected'))
UNION ALL
SELECT 'W01', 'Task finished but work count is 0', w.id, w.project_name, w.status, t.id, t.task_name, t.status, NULL,
       CONCAT('task_count = ', COALESCE(t.task_count, 'empty')), 'Fill tasks.task_count (how many pages / items the artist made in V1)'
  FROM alembicdigilabs_Digi_dmap.tasks t JOIN alembicdigilabs_Digi_dmap.work_requests w ON w.id = t.work_request_id AND w.is_deleted = 0
 WHERE t.is_deleted = 0 AND t.status <> 'cancelled' AND COALESCE(t.task_count, 0) = 0
   AND (t.status = 'completed' OR EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.issue_assignments i WHERE i.task_id = t.id AND i.is_deleted = 0 AND i.status NOT IN ('cancelled','rejected')))
UNION ALL
SELECT 'W02', 'Change finished but work count is 0', w.id, w.project_name, w.status, t.id, t.task_name, t.status, i.id,
       CONCAT('change ', i.version, ' task_count = ', COALESCE(i.task_count, 'empty')), 'Fill issue_assignments.task_count of this change (how many pages / items were changed)'
  FROM alembicdigilabs_Digi_dmap.issue_assignments i JOIN alembicdigilabs_Digi_dmap.tasks t ON t.id = i.task_id AND t.is_deleted = 0 JOIN alembicdigilabs_Digi_dmap.work_requests w ON w.id = t.work_request_id AND w.is_deleted = 0
 WHERE i.is_deleted = 0 AND i.status NOT IN ('cancelled','rejected') AND COALESCE(i.task_count, 0) = 0 AND (
     (i.status = 'completed' AND COALESCE(i.review_stage, 'not_started') IN ('final_approved','not_started'))
  OR EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.issue_assignments i3 WHERE i3.task_id = i.task_id AND i3.is_deleted = 0 AND i3.status NOT IN ('cancelled','rejected')
             AND (i3.created_at > i.created_at OR (i3.created_at = i.created_at AND i3.id > i.id))))
) x
 ORDER BY x.old_project_id, x.check_code, x.old_task_id;
