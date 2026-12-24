-- =====================================================================
-- D-Map 0.124.0 (item 173): order of "What type of work do you need?"
--   Design, Video, Web, Shoot, Content, Consulting
-- For a database ALREADY IN USE. Run it after 2026-12-24_keep_signed_in.sql (any time; no new version needed for it).
-- phpMyAdmin > Import (or the SQL tab). It is safe to run it more than once.
-- It changes ONLY request_types.sort_order, and only where it is still 0 (an order set by the admin in
-- Dashboard > Master data stays). Names, descriptions and every project / task stay as they are.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

UPDATE alembicdigilabs_Digi_dmap_revamp.request_types
   SET sort_order = CASE
         WHEN name LIKE '%shoot%'   THEN 4
         WHEN name LIKE 'design%'   THEN 1
         WHEN name LIKE 'video%'    THEN 2
         WHEN name LIKE 'web%'      THEN 3
         WHEN name LIKE 'content%'  THEN 5
         WHEN name LIKE 'consult%'  THEN 6
         ELSE 99 END
 WHERE tenant_id = 1 AND sort_order = 0;

-- CHECK: expect the list in this order: Design & Graphics 1, Video & Animation 2, Web & Digital Solutions 3,
-- Photo, Video & Audio Shoot 4, Content Writing 5, Consulting & Advisory 6
SELECT id, name, sort_order, status
  FROM alembicdigilabs_Digi_dmap_revamp.request_types
 WHERE tenant_id = 1
 ORDER BY sort_order, name;
