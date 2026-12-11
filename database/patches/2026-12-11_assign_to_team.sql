-- =====================================================================
-- Patch 2026-12-11: a manager can give a task to anyone of the own team, or to themself
-- Database: alembicdigilabs_Digi_dmap_revamp  (phpMyAdmin > SQL tab or Import)
-- User: "manager task self assign bhi kar sakte hai and apni team ko sab ko de sakte hai, chahe vo manager ho ya lead".
-- Gives the roles MANAGER and CREATIVE_LEAD the 4 "do the work" rights: task.accept, task.decline, task.start, task.submit.
-- Only the person a task is assigned to can use them on that task (the app checks it), so nobody gets more
-- access to other people's tasks. Changes only role_permissions (adds 8 rows). Safe to run more than once.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.role_permissions (role_id, permission_id)
SELECT r.id, p.id
  FROM alembicdigilabs_Digi_dmap_revamp.roles r
  JOIN alembicdigilabs_Digi_dmap_revamp.permissions p ON p.code IN ('task.accept','task.decline','task.start','task.submit')
 WHERE r.tenant_id IS NULL AND r.code IN ('MANAGER','CREATIVE_LEAD');

-- check: MANAGER 4, CREATIVE_LEAD 4 (ARTIST 4 as before)
SELECT r.code AS role, COUNT(*) AS work_rights
  FROM alembicdigilabs_Digi_dmap_revamp.role_permissions rp
  JOIN alembicdigilabs_Digi_dmap_revamp.roles r ON r.id = rp.role_id
  JOIN alembicdigilabs_Digi_dmap_revamp.permissions p ON p.id = rp.permission_id
 WHERE r.tenant_id IS NULL AND r.code IN ('MANAGER','CREATIVE_LEAD','ARTIST')
   AND p.code IN ('task.accept','task.decline','task.start','task.submit')
 GROUP BY r.code ORDER BY r.code;
