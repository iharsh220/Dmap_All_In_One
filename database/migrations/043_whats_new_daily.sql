-- =====================================================================
-- 043_whats_new_daily.sql
-- Item 223 (user 2026-12-31): "whats new ek aisi cheez hai jo bar bar aayega to koi bhi irritate hoga ... ek hi baar dikhao login
-- par or morning 9 baje ... uske baad na dikhe jab tak new update na aaye". The What's new window comes at most once a day:
-- the India day it was last shown is kept on the user (a restart or another device does not show it again).
-- (Showcase, built with it, was removed the same day at the user's request: no tables for it.)
-- Live DB: patch 2026-12-31_whats_new_daily.sql.
-- =====================================================================

ALTER TABLE users
  ADD COLUMN whats_new_shown_on DATE NULL COMMENT 'Item 223: India day the What''s new popup was last shown (at most once a day)' AFTER whats_new_seen;
