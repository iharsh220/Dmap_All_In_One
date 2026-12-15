-- =====================================================================
-- 024_leave_values_from_old_dmap.sql
-- 2026-12-15 (live legacy migration run): the old D-Map has two leave values the new lists did not have:
--   leave_type 'Policy' (90 leaves) and inform status 'Same-day Info' (494 leaves). Added so they come over as they are.
-- =====================================================================

ALTER TABLE leaves
  MODIFY leave_type    ENUM('Unplanned','Planned','Policy') NOT NULL DEFAULT 'Unplanned',
  MODIFY inform_status ENUM('Inform','Not Inform','Same-day Info') NOT NULL DEFAULT 'Inform';
