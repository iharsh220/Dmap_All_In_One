-- =====================================================================
-- D-Map 0.153.0 (item 218, issue 3): a project is Cancelled / Rejected but a task of it is still open.
-- Seen on live: WR-LEG-1536 and WR-LEG-1817 were cancelled in the old D-Map; their tasks TSK-LEG-1972 and TSK-LEG-2151
-- stayed "waiting for the requester", so they showed on the requester's Home and reminder mails went out.
-- For a database ALREADY IN USE. phpMyAdmin > Import (or the SQL tab). Safe to run more than once (it only touches rows still wrong).
-- What it does, the same as cancelling a project in D-Map:
--   * every open task of a Cancelled / Rejected project -> CANCELLED (reason = the project's)
--   * its artist rows -> RELEASED, its open changes -> CANCELLED
--   * one "Old data fix" step per task in the task's Updates (status_history, transition legacy_data_fix)
-- It sends no email or bell. It does not touch the project itself, users, files or completed / cancelled tasks.
-- The same fix runs in the legacy migration (part 09, P09).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
SET time_zone = '+00:00';

START TRANSACTION;

-- 1. the "Old data fix" step in the task's Updates (written first, while the task is still open)
INSERT INTO alembicdigilabs_Digi_dmap_revamp.status_history
       (tenant_id, entity_type, entity_id, work_request_id, task_id, division_id, from_status, to_status, transition_code,
        actor_type, reason, metadata, source, occurred_at)
SELECT n.tenant_id, 'task', n.id, w.id, n.id, n.handling_division_id, n.status, 'CANCELLED', 'legacy_data_fix', 'migration',
       LEFT(CONCAT('Old data fix: the project was ', IF(w.status = 'CANCELLED', 'cancelled', 'rejected'), ', so this task is cancelled too',
                   IF(NULLIF(TRIM(w.cancel_reason), '') IS NULL, '', CONCAT(' (', TRIM(w.cancel_reason), ')'))), 2000),
       JSON_OBJECT('fix', 'P09', 'patch', '2026-12-30_cancelled_project_tasks', 'project_status', w.status), 'migration', UTC_TIMESTAMP(3)
  FROM alembicdigilabs_Digi_dmap_revamp.tasks n
  JOIN alembicdigilabs_Digi_dmap_revamp.work_requests w ON w.id = n.work_request_id
 WHERE n.deleted_at IS NULL AND n.status NOT IN ('COMPLETED','CANCELLED')
   AND w.deleted_at IS NULL AND w.status IN ('CANCELLED','REJECTED');

-- 2. artist rows released
UPDATE alembicdigilabs_Digi_dmap_revamp.task_assignments a
  JOIN alembicdigilabs_Digi_dmap_revamp.tasks n ON n.id = a.task_id
  JOIN alembicdigilabs_Digi_dmap_revamp.work_requests w ON w.id = n.work_request_id
   SET a.status = 'RELEASED', a.released_at = UTC_TIMESTAMP(3), a.release_reason = 'work request cancelled'
 WHERE a.status IN ('PENDING','ACCEPTED')
   AND n.deleted_at IS NULL AND n.status NOT IN ('COMPLETED','CANCELLED')
   AND w.deleted_at IS NULL AND w.status IN ('CANCELLED','REJECTED');

-- 3. open changes cancelled
UPDATE alembicdigilabs_Digi_dmap_revamp.change_requests c
  JOIN alembicdigilabs_Digi_dmap_revamp.tasks n ON n.id = c.task_id
  JOIN alembicdigilabs_Digi_dmap_revamp.work_requests w ON w.id = n.work_request_id
   SET c.status = 'CANCELLED', c.cancelled_at = UTC_TIMESTAMP(3),
       c.cancel_reason = COALESCE(NULLIF(TRIM(c.cancel_reason), ''), 'The project was cancelled'), c.row_version = c.row_version + 1
 WHERE c.deleted_at IS NULL AND c.status IN ('OPEN','ACCEPTED','IN_PROGRESS')
   AND n.deleted_at IS NULL AND n.status NOT IN ('COMPLETED','CANCELLED')
   AND w.deleted_at IS NULL AND w.status IN ('CANCELLED','REJECTED');

-- 4. the task itself (last: after this the rows above no longer match, so a second run changes nothing)
UPDATE alembicdigilabs_Digi_dmap_revamp.tasks n
  JOIN alembicdigilabs_Digi_dmap_revamp.work_requests w ON w.id = n.work_request_id
   SET n.status = 'CANCELLED', n.status_before_hold = NULL, n.cancelled_at = UTC_TIMESTAMP(3),
       n.cancel_reason = COALESCE(NULLIF(TRIM(n.cancel_reason), ''), LEFT(CONCAT('The project was ', IF(w.status = 'CANCELLED', 'cancelled', 'rejected'),
                                  IF(NULLIF(TRIM(w.cancel_reason), '') IS NULL, '', CONCAT(': ', TRIM(w.cancel_reason)))), 2000)),
       n.row_version = n.row_version + 1
 WHERE n.deleted_at IS NULL AND n.status NOT IN ('COMPLETED','CANCELLED')
   AND w.deleted_at IS NULL AND w.status IN ('CANCELLED','REJECTED');

COMMIT;

-- CHECK: expect open_tasks_in_cancelled_projects = 0 (fixed_steps = how many tasks this patch has fixed so far, 2 on live)
SELECT
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.tasks n
     JOIN alembicdigilabs_Digi_dmap_revamp.work_requests w ON w.id = n.work_request_id
    WHERE n.deleted_at IS NULL AND n.status NOT IN ('COMPLETED','CANCELLED')
      AND w.deleted_at IS NULL AND w.status IN ('CANCELLED','REJECTED')) AS open_tasks_in_cancelled_projects,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.status_history
    WHERE transition_code = 'legacy_data_fix' AND JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.patch')) = '2026-12-30_cancelled_project_tasks') AS fixed_steps;
