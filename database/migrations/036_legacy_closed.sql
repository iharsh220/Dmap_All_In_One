-- =====================================================================
-- 036_legacy_closed.sql
-- Item 164 (user 2026-12-23): old D-Map work that was finished WITHOUT the requester ever getting it.
-- In the old D-Map a task was "shared with the client" only when intimate_client = 1 (date in shared_with_client_at).
-- A task the manager closed ("mark as complete" / approved) without sharing is migrated as internal work
-- (tasks.is_internal = 1) and marked here, so it shows "Closed in old D-Map" instead of "Done internally".
-- Set only by the legacy migration (part 09, fix P07). New work never sets it.
-- =====================================================================

SET NAMES utf8mb4;

ALTER TABLE tasks
  ADD COLUMN legacy_closed TINYINT(1) NOT NULL DEFAULT 0 COMMENT 'Item 164: closed in the old D-Map without the requester (shown as "Closed in old D-Map")' AFTER is_internal;
