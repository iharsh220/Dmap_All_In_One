-- =====================================================================
-- 031_change_complexity.sql
-- Item 159 (user 2026-12-23): "complexity of task / changes should be mandatory to be put by CM".
--   change_requests.complexity: the difficulty of one change round, chosen by the manager when the change is
--   accepted / given (the task's difficulty comes pre-filled). NULL for changes made before this version
--   (old D-Map changes copied by the migration too).
-- =====================================================================

SET NAMES utf8mb4;

ALTER TABLE change_requests
  ADD COLUMN complexity ENUM('low','medium','high','ultra') NULL COMMENT 'Item 159: difficulty of this change round, set by the manager' AFTER quantity;
