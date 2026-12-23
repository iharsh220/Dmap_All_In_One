-- =====================================================================
-- 037_legacy_closed_projects_changes.sql
-- Item 164 (user 2026-12-23, point 5: "keep it on project level also"): the "Closed in old D-Map" mark also on
-- - a project the old D-Map closed while nothing of it was ever shared with the requester (work_requests.legacy_closed)
-- - a change the old D-Map completed without sharing it with the requester (change_requests.legacy_closed)
-- Set only by the legacy migration (part 09, fixes P07d / P07e). New work never sets it.
-- =====================================================================

SET NAMES utf8mb4;

ALTER TABLE work_requests
  ADD COLUMN legacy_closed TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Item 164: closed in the old D-Map, nothing ever shared with the requester (shown as "Closed in old D-Map")' AFTER status;

ALTER TABLE change_requests
  ADD COLUMN legacy_closed TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Item 164: change completed in the old D-Map without sharing it with the requester (shown as "Closed in old D-Map")' AFTER status;
