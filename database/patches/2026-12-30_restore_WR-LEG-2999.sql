-- =====================================================================
-- D-Map 0.153.0 (item 218, issue 2): put WR-LEG-2999 / TSK-LEG-3747 back to Completed.
-- What happened on live (2026-12-29): the requester asked Change 4 on the completed task (the project reopened by itself), then
-- 16 seconds later cancelled the WHOLE project to drop that change. The project and the task became Cancelled, so they could not
-- ask a change again. User decision (2026-12-30): back to Completed, Change 4 stays Cancelled.
-- For a database ALREADY IN USE. phpMyAdmin > Import (or the SQL tab). Safe to run more than once: it acts only while the task and
-- the project are still Cancelled and the task has a completed version before Change 4.
-- What it does (the same as "Cancel this change" would have done):
--   * task: COMPLETED again, on its last completed version (V before Change 4), with its old completion date; cancel date / reason cleared
--   * project: COMPLETED again, with its old completion date (else the task's); cancel date / reason cleared
--   * one "Old data fix" step each in the task's and the project's Updates (status_history, transition legacy_data_fix)
--   * Change 4 and its round stay Cancelled. No email or bell is sent.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
SET time_zone = '+00:00';

-- the rows (NULL when already fixed or not in the expected state -> every step below changes nothing)
SET @t = (SELECT n.id FROM alembicdigilabs_Digi_dmap_revamp.tasks n
            JOIN alembicdigilabs_Digi_dmap_revamp.work_requests w ON w.id = n.work_request_id
           WHERE n.task_no = 'TSK-LEG-3747' AND w.request_no = 'WR-LEG-2999' AND n.tenant_id = w.tenant_id
             AND n.status = 'CANCELLED' AND w.status = 'CANCELLED' AND n.deleted_at IS NULL AND w.deleted_at IS NULL LIMIT 1);
SET @rev = (SELECT r.id FROM alembicdigilabs_Digi_dmap_revamp.task_revisions r
             WHERE r.task_id = @t AND r.status = 'completed'
               AND r.revision_no < (SELECT n.current_revision_no FROM alembicdigilabs_Digi_dmap_revamp.tasks n WHERE n.id = @t)
             ORDER BY r.revision_no DESC LIMIT 1);
SET @t = IF(@rev IS NULL, NULL, @t);
SET @w = (SELECT n.work_request_id FROM alembicdigilabs_Digi_dmap_revamp.tasks n WHERE n.id = @t);
SET @revno = (SELECT r.revision_no FROM alembicdigilabs_Digi_dmap_revamp.task_revisions r WHERE r.id = @rev);
SET @sub = (SELECT s.id FROM alembicdigilabs_Digi_dmap_revamp.submissions s WHERE s.revision_id = @rev ORDER BY s.submission_no DESC LIMIT 1);
SET @done = COALESCE((SELECT n.completed_at FROM alembicdigilabs_Digi_dmap_revamp.tasks n WHERE n.id = @t),
                     (SELECT MAX(d.decided_at) FROM alembicdigilabs_Digi_dmap_revamp.review_decisions d
                       WHERE d.revision_id = @rev AND d.stage = 'pmt' AND d.decision = 'approved'),
                     (SELECT r.closed_at FROM alembicdigilabs_Digi_dmap_revamp.task_revisions r WHERE r.id = @rev));
SET @wdone = COALESCE((SELECT w.completed_at FROM alembicdigilabs_Digi_dmap_revamp.work_requests w WHERE w.id = @w), @done);

START TRANSACTION;

-- 1. the "Old data fix" steps (written first, while both are still Cancelled)
INSERT INTO alembicdigilabs_Digi_dmap_revamp.status_history
       (tenant_id, entity_type, entity_id, work_request_id, task_id, division_id, from_status, to_status, transition_code,
        actor_type, reason, metadata, source, occurred_at)
SELECT n.tenant_id, 'task', n.id, n.work_request_id, n.id, n.handling_division_id, 'CANCELLED', 'COMPLETED', 'legacy_data_fix', 'migration',
       CONCAT('Old data fix: the project was cancelled only to drop a new change. The task is back to Completed (V', @revno, '); the change stays cancelled'),
       JSON_OBJECT('fix', 'item 218', 'patch', '2026-12-30_restore_WR-LEG-2999', 'version', @revno), 'migration', UTC_TIMESTAMP(3)
  FROM alembicdigilabs_Digi_dmap_revamp.tasks n WHERE n.id = @t;
INSERT INTO alembicdigilabs_Digi_dmap_revamp.status_history
       (tenant_id, entity_type, entity_id, work_request_id, task_id, division_id, from_status, to_status, transition_code,
        actor_type, reason, metadata, source, occurred_at)
SELECT w.tenant_id, 'work_request', w.id, w.id, NULL, w.handling_division_id, 'CANCELLED', 'COMPLETED', 'legacy_data_fix', 'migration',
       'Old data fix: the project was cancelled only to drop a new change. It is back to Completed; the change stays cancelled',
       JSON_OBJECT('fix', 'item 218', 'patch', '2026-12-30_restore_WR-LEG-2999'), 'migration', UTC_TIMESTAMP(3)
  FROM alembicdigilabs_Digi_dmap_revamp.work_requests w WHERE w.id = @w;

-- 2. the task, on its last completed version
UPDATE alembicdigilabs_Digi_dmap_revamp.tasks n
   SET n.status = 'COMPLETED', n.status_before_hold = NULL, n.current_revision_no = @revno, n.current_revision_id = @rev,
       n.current_submission_id = @sub, n.completed_at = @done, n.cancelled_at = NULL, n.cancel_reason = NULL, n.row_version = n.row_version + 1
 WHERE n.id = @t;

-- 3. the project
UPDATE alembicdigilabs_Digi_dmap_revamp.work_requests w
   SET w.status = 'COMPLETED', w.status_before_hold = NULL, w.completed_at = @wdone, w.cancelled_at = NULL, w.cancel_reason = NULL,
       w.row_version = w.row_version + 1
 WHERE w.id = @w;

COMMIT;

-- CHECK: expect task_status = COMPLETED, project_status = COMPLETED, change_4 = CANCELLED, fixed_steps = 2
SELECT n.task_no, n.status AS task_status, CONCAT('V', n.current_revision_no) AS version, n.completed_at AS task_completed_at,
       w.request_no, w.status AS project_status, w.completed_at AS project_completed_at,
       (SELECT c.status FROM alembicdigilabs_Digi_dmap_revamp.change_requests c WHERE c.task_id = n.id ORDER BY c.change_no DESC LIMIT 1) AS change_4,
       (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.status_history h
         WHERE h.transition_code = 'legacy_data_fix' AND JSON_UNQUOTE(JSON_EXTRACT(h.metadata, '$.patch')) = '2026-12-30_restore_WR-LEG-2999') AS fixed_steps
  FROM alembicdigilabs_Digi_dmap_revamp.tasks n
  JOIN alembicdigilabs_Digi_dmap_revamp.work_requests w ON w.id = n.work_request_id
 WHERE n.task_no = 'TSK-LEG-3747' AND w.request_no = 'WR-LEG-2999';
