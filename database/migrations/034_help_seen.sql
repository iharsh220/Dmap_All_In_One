-- =====================================================================
-- 034_help_seen.sql
-- Item 162 (user 2026-12-23, point 4 of the suggestion list): short help tips per page for people new to D-Map.
-- The tips of a page open by themselves the first time a person opens that page; the "?" button shows them again.
-- users.help_seen = JSON list of the page keys whose tips the person finished or skipped (every device).
-- =====================================================================

SET NAMES utf8mb4;

ALTER TABLE users
  ADD COLUMN help_seen TEXT NULL COMMENT 'Item 162: JSON list of page keys whose help tips the person has seen' AFTER whats_new_seen;
