-- =====================================================================
-- 022_whats_new.sql
-- Item 101 (user 2026-12-15): "What's new" window after an update, per role. The last release the person has
-- seen is kept on the user, so the window comes once per release on every device.
-- =====================================================================

ALTER TABLE users
  ADD COLUMN whats_new_seen VARCHAR(20) NULL COMMENT 'Last app version whose What''s new the person closed (item 101)';
