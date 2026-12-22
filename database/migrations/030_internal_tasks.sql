-- =====================================================================
-- 030_internal_tasks.sql
-- Item 151 (user 2026-12-22): internal work of the creative team (for example backend + database of a website,
-- when the requester only needs the final URL). The manager approves it without the requester:
--   tasks.is_internal = 1 : "Internal work" ticked on Add task, or the manager chose "Approve only (internal)".
--   The requester (PMT) does not see internal tasks and gets no message about them. The final (not internal)
--   task goes to the requester as before, and changes come on that task.
-- =====================================================================

SET NAMES utf8mb4;

ALTER TABLE tasks
  ADD COLUMN is_internal TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Item 151: internal work, approved by the manager without the requester' AFTER notify_team;
