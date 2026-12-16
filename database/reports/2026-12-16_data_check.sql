-- D-Map: DATA CHECK report (2026-12-16). READ ONLY: only SELECT, nothing is changed.
-- User 2026-12-16: "data thoda proper nai ... old database ka project hi proper nai tha ... aise konse konse projects hai jisme gadbad hai"
-- Run in phpMyAdmin (SQL tab) on alembicdigilabs_Digi_dmap_revamp. Run QUERY A first (counts), then QUERY B (the full list;
-- phpMyAdmin: "Export" under the result -> CSV / Excel). Fixing is done by hand; this file changes nothing.
-- kind: "Wrong data" = something is really wrong (fix it); "Missing info" = the old D-Map did not keep it (old projects),
--       fill it only if you need it. Query A + B list "Wrong data" first.
-- Old projects have request numbers WR-LEG-<old id>; new ones WR-<year>-<no>.
--
-- What is checked (code  problem):
--   P01  Missing info  Project Completed but no completed date
--   P02  Wrong data    All tasks approved but project not Completed
--   P03  Wrong data    Project Completed but a task is still open
--   P04  Wrong data    All tasks cancelled but project still open
--   P05  Wrong data    Project in work but has no task
--   P06  Wrong data    Completed date is before the request date
--   P07  Missing info  Accepted date missing or before the request date
--   P08  Missing info  Project Cancelled but no cancelled date
--   P09  Wrong data    Needed-by date is before the request date
--   P10  Missing info  Project has no history (logs)
--   P11  Missing info  Project history does not end in its status
--   T01  Wrong data    Task start date is after its end date
--   T02  Wrong data    Task Completed but no end date
--   T03  Missing info  Task Completed but no completed time
--   T04  Wrong data    Task has an end date but was never submitted
--   T05  Missing info  Task worked on but no start date
--   T06  Wrong data    Task starts before the project was requested
--   T07  Wrong data    Task Completed with an end date in the future
--   T08  Missing info  Task end date and completed time differ by more than 1 day
--   T09  Wrong data    Task started after its deadline (late or wrong date)
--   T10  Wrong data    Task says assigned / in work but nobody is assigned
--   T11  Missing info  Task Cancelled but no cancelled date
--   T12  Missing info  Task has no history (logs)
--   T13  Missing info  Task history does not end in its status
--   R01  Wrong data    Change round start date is after its end date
--   R02  Missing info  Change round closed but no end date
--   C01  Wrong data    Change still open but its task is Completed
--   C02  Missing info  Change Resolved but no resolved date
--   (deleted projects / tasks are left out)

-- ===================== QUERY A: how many of each problem =====================
SELECT x.check_code, x.kind, x.problem, COUNT(*) AS rows_found, COUNT(DISTINCT x.project_no) AS projects,
       SUM(x.project_no LIKE 'WR-LEG-%') AS old_dmap_rows
  FROM (
SELECT 'P01' AS check_code, 'Missing info' AS kind, 'Project Completed but no completed date' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, 'completed_at is empty' AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND (wr.status = 'COMPLETED' AND wr.completed_at IS NULL)
UNION ALL
SELECT 'P02' AS check_code, 'Wrong data' AS kind, 'All tasks approved but project not Completed' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, CONCAT('every task Completed, project is ', wr.status) AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND (wr.status NOT IN ('COMPLETED','CANCELLED','REJECTED') AND EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.tasks t2 WHERE t2.work_request_id = wr.id AND t2.deleted_at IS NULL AND t2.status <> 'CANCELLED') AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.tasks t2 WHERE t2.work_request_id = wr.id AND t2.deleted_at IS NULL AND t2.status <> 'CANCELLED' AND t2.status <> 'COMPLETED'))
UNION ALL
SELECT 'P03' AS check_code, 'Wrong data' AS kind, 'Project Completed but a task is still open' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, CONCAT((SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.tasks t2 WHERE t2.work_request_id = wr.id AND t2.deleted_at IS NULL AND t2.status NOT IN ('COMPLETED','CANCELLED')), ' open task(s)') AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND (wr.status = 'COMPLETED' AND EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.tasks t2 WHERE t2.work_request_id = wr.id AND t2.deleted_at IS NULL AND t2.status NOT IN ('COMPLETED','CANCELLED')))
UNION ALL
SELECT 'P04' AS check_code, 'Wrong data' AS kind, 'All tasks cancelled but project still open' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, CONCAT('project is ', wr.status) AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND (wr.status NOT IN ('COMPLETED','CANCELLED','REJECTED') AND EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.tasks t2 WHERE t2.work_request_id = wr.id AND t2.deleted_at IS NULL) AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.tasks t2 WHERE t2.work_request_id = wr.id AND t2.deleted_at IS NULL AND t2.status <> 'CANCELLED'))
UNION ALL
SELECT 'P05' AS check_code, 'Wrong data' AS kind, 'Project in work but has no task' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, CONCAT('project is ', wr.status, ', 0 tasks') AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND (wr.status IN ('MANAGER_ACCEPTED','IN_PROGRESS','ON_HOLD','COMPLETED') AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.tasks t2 WHERE t2.work_request_id = wr.id AND t2.deleted_at IS NULL))
UNION ALL
SELECT 'P06' AS check_code, 'Wrong data' AS kind, 'Completed date is before the request date' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, CONCAT('requested ', IFNULL(DATE_FORMAT(COALESCE(wr.requested_at, wr.created_at), '%Y-%m-%d'), '-'), ', completed ', IFNULL(DATE_FORMAT(wr.completed_at, '%Y-%m-%d'), '-')) AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND (wr.completed_at IS NOT NULL AND wr.completed_at < COALESCE(wr.requested_at, wr.created_at))
UNION ALL
SELECT 'P07' AS check_code, 'Missing info' AS kind, 'Accepted date missing or before the request date' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, CONCAT('requested ', IFNULL(DATE_FORMAT(COALESCE(wr.requested_at, wr.created_at), '%Y-%m-%d'), '-'), ', accepted ', IFNULL(DATE_FORMAT(wr.accepted_at, '%Y-%m-%d'), '-')) AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND ((wr.accepted_at IS NOT NULL AND wr.accepted_at < COALESCE(wr.requested_at, wr.created_at)) OR (wr.accepted_at IS NULL AND wr.status IN ('MANAGER_ACCEPTED','IN_PROGRESS','ON_HOLD','COMPLETED')))
UNION ALL
SELECT 'P08' AS check_code, 'Missing info' AS kind, 'Project Cancelled but no cancelled date' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, 'cancelled_at is empty' AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND (wr.status = 'CANCELLED' AND wr.cancelled_at IS NULL)
UNION ALL
SELECT 'P09' AS check_code, 'Wrong data' AS kind, 'Needed-by date is before the request date' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, CONCAT('requested ', IFNULL(DATE_FORMAT(COALESCE(wr.requested_at, wr.created_at), '%Y-%m-%d'), '-'), ', needed by ', IFNULL(DATE_FORMAT(wr.due_date, '%Y-%m-%d'), '-')) AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND (wr.due_date IS NOT NULL AND wr.due_date < DATE(COALESCE(wr.requested_at, wr.created_at)))
UNION ALL
SELECT 'P10' AS check_code, 'Missing info' AS kind, 'Project has no history (logs)' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, 'no status_history rows' AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND (NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.status_history h WHERE h.entity_type = 'work_request' AND h.entity_id = wr.id))
UNION ALL
SELECT 'P11' AS check_code, 'Missing info' AS kind, 'Project history does not end in its status' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, CONCAT('last log says ', (SELECT h.to_status FROM alembicdigilabs_Digi_dmap_revamp.status_history h WHERE h.entity_type = 'work_request' AND h.entity_id = wr.id ORDER BY h.occurred_at DESC, h.id DESC LIMIT 1), ', project is ', wr.status) AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND (EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.status_history h WHERE h.entity_type = 'work_request' AND h.entity_id = wr.id) AND (SELECT h.to_status FROM alembicdigilabs_Digi_dmap_revamp.status_history h WHERE h.entity_type = 'work_request' AND h.entity_id = wr.id ORDER BY h.occurred_at DESC, h.id DESC LIMIT 1) <> wr.status)
UNION ALL
SELECT 'T01', 'Wrong data', 'Task start date is after its end date', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('start ', IFNULL(DATE_FORMAT(t.start_date, '%Y-%m-%d'), '-'), ', end ', IFNULL(DATE_FORMAT(t.end_date, '%Y-%m-%d'), '-'))
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.start_date IS NOT NULL AND t.end_date IS NOT NULL AND t.start_date > t.end_date)
UNION ALL
SELECT 'T02', 'Wrong data', 'Task Completed but no end date', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('completed at ', IFNULL(DATE_FORMAT(t.completed_at, '%Y-%m-%d'), '-'))
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.status = 'COMPLETED' AND t.end_date IS NULL)
UNION ALL
SELECT 'T03', 'Missing info', 'Task Completed but no completed time', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('end date ', IFNULL(DATE_FORMAT(t.end_date, '%Y-%m-%d'), '-'))
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.status = 'COMPLETED' AND t.completed_at IS NULL)
UNION ALL
SELECT 'T04', 'Wrong data', 'Task has an end date but was never submitted', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('status ', t.status, ', end ', IFNULL(DATE_FORMAT(t.end_date, '%Y-%m-%d'), '-'))
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.end_date IS NOT NULL AND t.status IN ('UNASSIGNED','ASSIGNED','ARTIST_ACCEPTED','IN_PROGRESS','ON_HOLD'))
UNION ALL
SELECT 'T05', 'Missing info', 'Task worked on but no start date', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('status ', t.status)
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.start_date IS NULL AND t.status IN ('IN_PROGRESS','MANAGER_REVIEW','MANAGER_REWORK','PMT_REVIEW','CHANGES_REQUESTED','CHANGE_ACCEPTED','COMPLETED'))
UNION ALL
SELECT 'T06', 'Wrong data', 'Task starts before the project was requested', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('requested ', IFNULL(DATE_FORMAT(COALESCE(wr.requested_at, wr.created_at), '%Y-%m-%d'), '-'), ', task start ', IFNULL(DATE_FORMAT(t.start_date, '%Y-%m-%d'), '-'))
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.start_date IS NOT NULL AND t.start_date < DATE(COALESCE(wr.requested_at, wr.created_at)))
UNION ALL
SELECT 'T07', 'Wrong data', 'Task Completed with an end date in the future', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('end ', IFNULL(DATE_FORMAT(t.end_date, '%Y-%m-%d'), '-'))
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.status = 'COMPLETED' AND t.end_date > CURDATE())
UNION ALL
SELECT 'T08', 'Missing info', 'Task end date and completed time differ by more than 1 day', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('end ', IFNULL(DATE_FORMAT(t.end_date, '%Y-%m-%d'), '-'), ', completed ', IFNULL(DATE_FORMAT(t.completed_at, '%Y-%m-%d'), '-'))
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.status = 'COMPLETED' AND t.end_date IS NOT NULL AND t.completed_at IS NOT NULL AND ABS(DATEDIFF(DATE(t.completed_at), t.end_date)) > 1)
UNION ALL
SELECT 'T09', 'Wrong data', 'Task started after its deadline (late or wrong date)', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('start ', IFNULL(DATE_FORMAT(t.start_date, '%Y-%m-%d'), '-'), ', deadline ', IFNULL(DATE_FORMAT(t.deadline, '%Y-%m-%d'), '-'))
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.deadline IS NOT NULL AND t.start_date IS NOT NULL AND t.deadline < t.start_date)
UNION ALL
SELECT 'T10', 'Wrong data', 'Task says assigned / in work but nobody is assigned', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('status ', t.status)
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.status NOT IN ('UNASSIGNED','CANCELLED','CHANGES_REQUESTED','CHANGE_ACCEPTED') AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.task_assignments a WHERE a.task_id = t.id))
UNION ALL
SELECT 'T11', 'Missing info', 'Task Cancelled but no cancelled date', wr.request_no, wr.title, wr.status, t.task_no, t.status, 'cancelled_at is empty'
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.status = 'CANCELLED' AND t.cancelled_at IS NULL)
UNION ALL
SELECT 'T12', 'Missing info', 'Task has no history (logs)', wr.request_no, wr.title, wr.status, t.task_no, t.status, 'no status_history rows'
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.status_history h WHERE h.entity_type = 'task' AND h.entity_id = t.id))
UNION ALL
SELECT 'T13', 'Missing info', 'Task history does not end in its status', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('last log says ', (SELECT h.to_status FROM alembicdigilabs_Digi_dmap_revamp.status_history h WHERE h.entity_type = 'task' AND h.entity_id = t.id ORDER BY h.occurred_at DESC, h.id DESC LIMIT 1), ', task is ', t.status)
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.status_history h WHERE h.entity_type = 'task' AND h.entity_id = t.id) AND (SELECT h.to_status FROM alembicdigilabs_Digi_dmap_revamp.status_history h WHERE h.entity_type = 'task' AND h.entity_id = t.id ORDER BY h.occurred_at DESC, h.id DESC LIMIT 1) <> t.status)
UNION ALL
SELECT 'R01', 'Wrong data', 'Change round start date is after its end date', wr.request_no, wr.title, wr.status, t.task_no, t.status, (SELECT GROUP_CONCAT(CONCAT('V', r.revision_no, ' start ', IFNULL(DATE_FORMAT(r.start_date, '%Y-%m-%d'), '-'), ' end ', IFNULL(DATE_FORMAT(r.end_date, '%Y-%m-%d'), '-')) SEPARATOR '; ') FROM alembicdigilabs_Digi_dmap_revamp.task_revisions r WHERE r.task_id = t.id AND r.start_date > r.end_date)
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.task_revisions r WHERE r.task_id = t.id AND r.start_date IS NOT NULL AND r.end_date IS NOT NULL AND r.start_date > r.end_date))
UNION ALL
SELECT 'R02', 'Missing info', 'Change round closed but no end date', wr.request_no, wr.title, wr.status, t.task_no, t.status, (SELECT GROUP_CONCAT(CONCAT('V', r.revision_no) SEPARATOR ', ') FROM alembicdigilabs_Digi_dmap_revamp.task_revisions r WHERE r.task_id = t.id AND r.status = 'completed' AND r.end_date IS NULL)
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.task_revisions r WHERE r.task_id = t.id AND r.status = 'completed' AND r.end_date IS NULL))
UNION ALL
SELECT 'C01', 'Wrong data', 'Change still open but its task is Completed', wr.request_no, wr.title, wr.status, t.task_no, t.status, (SELECT GROUP_CONCAT(CONCAT(c.change_no, ' ', c.status) SEPARATOR ', ') FROM alembicdigilabs_Digi_dmap_revamp.change_requests c WHERE c.task_id = t.id AND c.deleted_at IS NULL AND c.status IN ('OPEN','ACCEPTED','IN_PROGRESS'))
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.status = 'COMPLETED' AND EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.change_requests c WHERE c.task_id = t.id AND c.deleted_at IS NULL AND c.status IN ('OPEN','ACCEPTED','IN_PROGRESS')))
UNION ALL
SELECT 'C02', 'Missing info', 'Change Resolved but no resolved date', wr.request_no, wr.title, wr.status, t.task_no, t.status, (SELECT GROUP_CONCAT(c.change_no SEPARATOR ', ') FROM alembicdigilabs_Digi_dmap_revamp.change_requests c WHERE c.task_id = t.id AND c.deleted_at IS NULL AND c.status = 'RESOLVED' AND c.resolved_at IS NULL)
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.change_requests c WHERE c.task_id = t.id AND c.deleted_at IS NULL AND c.status = 'RESOLVED' AND c.resolved_at IS NULL))
) x
 GROUP BY x.check_code, x.kind, x.problem
 ORDER BY x.kind DESC, x.check_code;

-- ===================== QUERY B: the full list =====================
SELECT x.* FROM (
SELECT 'P01' AS check_code, 'Missing info' AS kind, 'Project Completed but no completed date' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, 'completed_at is empty' AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND (wr.status = 'COMPLETED' AND wr.completed_at IS NULL)
UNION ALL
SELECT 'P02' AS check_code, 'Wrong data' AS kind, 'All tasks approved but project not Completed' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, CONCAT('every task Completed, project is ', wr.status) AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND (wr.status NOT IN ('COMPLETED','CANCELLED','REJECTED') AND EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.tasks t2 WHERE t2.work_request_id = wr.id AND t2.deleted_at IS NULL AND t2.status <> 'CANCELLED') AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.tasks t2 WHERE t2.work_request_id = wr.id AND t2.deleted_at IS NULL AND t2.status <> 'CANCELLED' AND t2.status <> 'COMPLETED'))
UNION ALL
SELECT 'P03' AS check_code, 'Wrong data' AS kind, 'Project Completed but a task is still open' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, CONCAT((SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.tasks t2 WHERE t2.work_request_id = wr.id AND t2.deleted_at IS NULL AND t2.status NOT IN ('COMPLETED','CANCELLED')), ' open task(s)') AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND (wr.status = 'COMPLETED' AND EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.tasks t2 WHERE t2.work_request_id = wr.id AND t2.deleted_at IS NULL AND t2.status NOT IN ('COMPLETED','CANCELLED')))
UNION ALL
SELECT 'P04' AS check_code, 'Wrong data' AS kind, 'All tasks cancelled but project still open' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, CONCAT('project is ', wr.status) AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND (wr.status NOT IN ('COMPLETED','CANCELLED','REJECTED') AND EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.tasks t2 WHERE t2.work_request_id = wr.id AND t2.deleted_at IS NULL) AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.tasks t2 WHERE t2.work_request_id = wr.id AND t2.deleted_at IS NULL AND t2.status <> 'CANCELLED'))
UNION ALL
SELECT 'P05' AS check_code, 'Wrong data' AS kind, 'Project in work but has no task' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, CONCAT('project is ', wr.status, ', 0 tasks') AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND (wr.status IN ('MANAGER_ACCEPTED','IN_PROGRESS','ON_HOLD','COMPLETED') AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.tasks t2 WHERE t2.work_request_id = wr.id AND t2.deleted_at IS NULL))
UNION ALL
SELECT 'P06' AS check_code, 'Wrong data' AS kind, 'Completed date is before the request date' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, CONCAT('requested ', IFNULL(DATE_FORMAT(COALESCE(wr.requested_at, wr.created_at), '%Y-%m-%d'), '-'), ', completed ', IFNULL(DATE_FORMAT(wr.completed_at, '%Y-%m-%d'), '-')) AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND (wr.completed_at IS NOT NULL AND wr.completed_at < COALESCE(wr.requested_at, wr.created_at))
UNION ALL
SELECT 'P07' AS check_code, 'Missing info' AS kind, 'Accepted date missing or before the request date' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, CONCAT('requested ', IFNULL(DATE_FORMAT(COALESCE(wr.requested_at, wr.created_at), '%Y-%m-%d'), '-'), ', accepted ', IFNULL(DATE_FORMAT(wr.accepted_at, '%Y-%m-%d'), '-')) AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND ((wr.accepted_at IS NOT NULL AND wr.accepted_at < COALESCE(wr.requested_at, wr.created_at)) OR (wr.accepted_at IS NULL AND wr.status IN ('MANAGER_ACCEPTED','IN_PROGRESS','ON_HOLD','COMPLETED')))
UNION ALL
SELECT 'P08' AS check_code, 'Missing info' AS kind, 'Project Cancelled but no cancelled date' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, 'cancelled_at is empty' AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND (wr.status = 'CANCELLED' AND wr.cancelled_at IS NULL)
UNION ALL
SELECT 'P09' AS check_code, 'Wrong data' AS kind, 'Needed-by date is before the request date' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, CONCAT('requested ', IFNULL(DATE_FORMAT(COALESCE(wr.requested_at, wr.created_at), '%Y-%m-%d'), '-'), ', needed by ', IFNULL(DATE_FORMAT(wr.due_date, '%Y-%m-%d'), '-')) AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND (wr.due_date IS NOT NULL AND wr.due_date < DATE(COALESCE(wr.requested_at, wr.created_at)))
UNION ALL
SELECT 'P10' AS check_code, 'Missing info' AS kind, 'Project has no history (logs)' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, 'no status_history rows' AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND (NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.status_history h WHERE h.entity_type = 'work_request' AND h.entity_id = wr.id))
UNION ALL
SELECT 'P11' AS check_code, 'Missing info' AS kind, 'Project history does not end in its status' AS problem, wr.request_no AS project_no, wr.title AS project, wr.status AS project_status,
       '' AS task_no, '' AS task_status, CONCAT('last log says ', (SELECT h.to_status FROM alembicdigilabs_Digi_dmap_revamp.status_history h WHERE h.entity_type = 'work_request' AND h.entity_id = wr.id ORDER BY h.occurred_at DESC, h.id DESC LIMIT 1), ', project is ', wr.status) AS detail
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr WHERE wr.deleted_at IS NULL AND (EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.status_history h WHERE h.entity_type = 'work_request' AND h.entity_id = wr.id) AND (SELECT h.to_status FROM alembicdigilabs_Digi_dmap_revamp.status_history h WHERE h.entity_type = 'work_request' AND h.entity_id = wr.id ORDER BY h.occurred_at DESC, h.id DESC LIMIT 1) <> wr.status)
UNION ALL
SELECT 'T01', 'Wrong data', 'Task start date is after its end date', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('start ', IFNULL(DATE_FORMAT(t.start_date, '%Y-%m-%d'), '-'), ', end ', IFNULL(DATE_FORMAT(t.end_date, '%Y-%m-%d'), '-'))
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.start_date IS NOT NULL AND t.end_date IS NOT NULL AND t.start_date > t.end_date)
UNION ALL
SELECT 'T02', 'Wrong data', 'Task Completed but no end date', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('completed at ', IFNULL(DATE_FORMAT(t.completed_at, '%Y-%m-%d'), '-'))
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.status = 'COMPLETED' AND t.end_date IS NULL)
UNION ALL
SELECT 'T03', 'Missing info', 'Task Completed but no completed time', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('end date ', IFNULL(DATE_FORMAT(t.end_date, '%Y-%m-%d'), '-'))
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.status = 'COMPLETED' AND t.completed_at IS NULL)
UNION ALL
SELECT 'T04', 'Wrong data', 'Task has an end date but was never submitted', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('status ', t.status, ', end ', IFNULL(DATE_FORMAT(t.end_date, '%Y-%m-%d'), '-'))
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.end_date IS NOT NULL AND t.status IN ('UNASSIGNED','ASSIGNED','ARTIST_ACCEPTED','IN_PROGRESS','ON_HOLD'))
UNION ALL
SELECT 'T05', 'Missing info', 'Task worked on but no start date', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('status ', t.status)
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.start_date IS NULL AND t.status IN ('IN_PROGRESS','MANAGER_REVIEW','MANAGER_REWORK','PMT_REVIEW','CHANGES_REQUESTED','CHANGE_ACCEPTED','COMPLETED'))
UNION ALL
SELECT 'T06', 'Wrong data', 'Task starts before the project was requested', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('requested ', IFNULL(DATE_FORMAT(COALESCE(wr.requested_at, wr.created_at), '%Y-%m-%d'), '-'), ', task start ', IFNULL(DATE_FORMAT(t.start_date, '%Y-%m-%d'), '-'))
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.start_date IS NOT NULL AND t.start_date < DATE(COALESCE(wr.requested_at, wr.created_at)))
UNION ALL
SELECT 'T07', 'Wrong data', 'Task Completed with an end date in the future', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('end ', IFNULL(DATE_FORMAT(t.end_date, '%Y-%m-%d'), '-'))
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.status = 'COMPLETED' AND t.end_date > CURDATE())
UNION ALL
SELECT 'T08', 'Missing info', 'Task end date and completed time differ by more than 1 day', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('end ', IFNULL(DATE_FORMAT(t.end_date, '%Y-%m-%d'), '-'), ', completed ', IFNULL(DATE_FORMAT(t.completed_at, '%Y-%m-%d'), '-'))
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.status = 'COMPLETED' AND t.end_date IS NOT NULL AND t.completed_at IS NOT NULL AND ABS(DATEDIFF(DATE(t.completed_at), t.end_date)) > 1)
UNION ALL
SELECT 'T09', 'Wrong data', 'Task started after its deadline (late or wrong date)', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('start ', IFNULL(DATE_FORMAT(t.start_date, '%Y-%m-%d'), '-'), ', deadline ', IFNULL(DATE_FORMAT(t.deadline, '%Y-%m-%d'), '-'))
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.deadline IS NOT NULL AND t.start_date IS NOT NULL AND t.deadline < t.start_date)
UNION ALL
SELECT 'T10', 'Wrong data', 'Task says assigned / in work but nobody is assigned', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('status ', t.status)
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.status NOT IN ('UNASSIGNED','CANCELLED','CHANGES_REQUESTED','CHANGE_ACCEPTED') AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.task_assignments a WHERE a.task_id = t.id))
UNION ALL
SELECT 'T11', 'Missing info', 'Task Cancelled but no cancelled date', wr.request_no, wr.title, wr.status, t.task_no, t.status, 'cancelled_at is empty'
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.status = 'CANCELLED' AND t.cancelled_at IS NULL)
UNION ALL
SELECT 'T12', 'Missing info', 'Task has no history (logs)', wr.request_no, wr.title, wr.status, t.task_no, t.status, 'no status_history rows'
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.status_history h WHERE h.entity_type = 'task' AND h.entity_id = t.id))
UNION ALL
SELECT 'T13', 'Missing info', 'Task history does not end in its status', wr.request_no, wr.title, wr.status, t.task_no, t.status, CONCAT('last log says ', (SELECT h.to_status FROM alembicdigilabs_Digi_dmap_revamp.status_history h WHERE h.entity_type = 'task' AND h.entity_id = t.id ORDER BY h.occurred_at DESC, h.id DESC LIMIT 1), ', task is ', t.status)
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.status_history h WHERE h.entity_type = 'task' AND h.entity_id = t.id) AND (SELECT h.to_status FROM alembicdigilabs_Digi_dmap_revamp.status_history h WHERE h.entity_type = 'task' AND h.entity_id = t.id ORDER BY h.occurred_at DESC, h.id DESC LIMIT 1) <> t.status)
UNION ALL
SELECT 'R01', 'Wrong data', 'Change round start date is after its end date', wr.request_no, wr.title, wr.status, t.task_no, t.status, (SELECT GROUP_CONCAT(CONCAT('V', r.revision_no, ' start ', IFNULL(DATE_FORMAT(r.start_date, '%Y-%m-%d'), '-'), ' end ', IFNULL(DATE_FORMAT(r.end_date, '%Y-%m-%d'), '-')) SEPARATOR '; ') FROM alembicdigilabs_Digi_dmap_revamp.task_revisions r WHERE r.task_id = t.id AND r.start_date > r.end_date)
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.task_revisions r WHERE r.task_id = t.id AND r.start_date IS NOT NULL AND r.end_date IS NOT NULL AND r.start_date > r.end_date))
UNION ALL
SELECT 'R02', 'Missing info', 'Change round closed but no end date', wr.request_no, wr.title, wr.status, t.task_no, t.status, (SELECT GROUP_CONCAT(CONCAT('V', r.revision_no) SEPARATOR ', ') FROM alembicdigilabs_Digi_dmap_revamp.task_revisions r WHERE r.task_id = t.id AND r.status = 'completed' AND r.end_date IS NULL)
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.task_revisions r WHERE r.task_id = t.id AND r.status = 'completed' AND r.end_date IS NULL))
UNION ALL
SELECT 'C01', 'Wrong data', 'Change still open but its task is Completed', wr.request_no, wr.title, wr.status, t.task_no, t.status, (SELECT GROUP_CONCAT(CONCAT(c.change_no, ' ', c.status) SEPARATOR ', ') FROM alembicdigilabs_Digi_dmap_revamp.change_requests c WHERE c.task_id = t.id AND c.deleted_at IS NULL AND c.status IN ('OPEN','ACCEPTED','IN_PROGRESS'))
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (t.status = 'COMPLETED' AND EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.change_requests c WHERE c.task_id = t.id AND c.deleted_at IS NULL AND c.status IN ('OPEN','ACCEPTED','IN_PROGRESS')))
UNION ALL
SELECT 'C02', 'Missing info', 'Change Resolved but no resolved date', wr.request_no, wr.title, wr.status, t.task_no, t.status, (SELECT GROUP_CONCAT(c.change_no SEPARATOR ', ') FROM alembicdigilabs_Digi_dmap_revamp.change_requests c WHERE c.task_id = t.id AND c.deleted_at IS NULL AND c.status = 'RESOLVED' AND c.resolved_at IS NULL)
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id AND wr.deleted_at IS NULL
 WHERE t.deleted_at IS NULL AND (EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.change_requests c WHERE c.task_id = t.id AND c.deleted_at IS NULL AND c.status = 'RESOLVED' AND c.resolved_at IS NULL))
) x
 ORDER BY x.kind DESC, x.project_no, x.check_code, x.task_no;
