-- =====================================================================
-- Patch 2026-12-10 (dates): fill the REAL start / end dates of tasks + changes (item 68 + 69)
-- Database: alembicdigilabs_Digi_dmap_revamp  (phpMyAdmin > SQL tab). Safe to run again.
-- Needed only for rows made BEFORE v0.53.0 (from v0.53.0 the app writes them itself).
-- If you ran the reset patch and have no tasks yet, you can skip this file.
--
-- Rule (user 2026-12-10):
--   start = the day work started (Start pressed / 00:01 auto start), even if the planned start was later
--   end   = the day that round was submitted (approved or not)
--   task  = round 1; every change = its own round (task_revisions)
--   the end is never before the start
-- Times in the log are UTC; dates are India dates (+5:30).
-- A row with no start / submit in the log keeps what it has (old legacy rows).
-- No table or column is added.
-- =====================================================================

SET NAMES utf8mb4;

-- 1. every round: start = first Start of that round, end = last submission of that round
UPDATE alembicdigilabs_Digi_dmap_revamp.task_revisions r
   SET r.start_date = COALESCE((
         SELECT DATE(DATE_ADD(MIN(sh.occurred_at), INTERVAL 330 MINUTE))
           FROM alembicdigilabs_Digi_dmap_revamp.status_history sh
          WHERE sh.entity_type = 'task' AND sh.entity_id = r.task_id
            AND sh.transition_code IN ('start', 'auto_start')
            AND sh.occurred_at >= r.opened_at
            AND (r.closed_at IS NULL OR sh.occurred_at <= r.closed_at)), r.start_date),
       r.end_date = COALESCE((
         SELECT DATE(DATE_ADD(MAX(s.submitted_at), INTERVAL 330 MINUTE))
           FROM alembicdigilabs_Digi_dmap_revamp.submissions s
          WHERE s.revision_id = r.id), r.end_date);

-- 2. the end is never before the start
UPDATE alembicdigilabs_Digi_dmap_revamp.task_revisions
   SET start_date = end_date
 WHERE start_date IS NOT NULL AND end_date IS NOT NULL AND start_date > end_date;

-- 3. the task row = its round 1
UPDATE alembicdigilabs_Digi_dmap_revamp.tasks t
  JOIN alembicdigilabs_Digi_dmap_revamp.task_revisions r ON r.task_id = t.id AND r.revision_no = 1
   SET t.start_date = COALESCE(r.start_date, t.start_date),
       t.end_date   = COALESCE(r.end_date, t.end_date);

UPDATE alembicdigilabs_Digi_dmap_revamp.tasks
   SET start_date = end_date
 WHERE start_date IS NOT NULL AND end_date IS NOT NULL AND start_date > end_date;

-- 4. check: both numbers must be 0 (no end before its start)
SELECT
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.tasks          WHERE start_date > end_date) AS tasks_end_before_start_0,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.task_revisions WHERE start_date > end_date) AS changes_end_before_start_0;
