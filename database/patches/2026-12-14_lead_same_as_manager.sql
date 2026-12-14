-- =====================================================================
-- Patch 2026-12-14: the Creative Lead gets the same rights as the manager
-- Database: alembicdigilabs_Digi_dmap_revamp  (phpMyAdmin > SQL tab or Import)
-- User: "jo rights manager ko hai same creative lead ko hai".
-- Copies every permission of the role MANAGER to the role CREATIVE_LEAD (only adds rows to role_permissions;
-- nothing is removed; the scope stays the lead's own division). Rights the lead gets now, among others:
-- reject / cancel / delete projects and tasks, cancel changes, give a project to another manager, moderate comments,
-- export reports, manage weekly reports, view the logs. Safe to run more than once.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.role_permissions (role_id, permission_id)
SELECT l.id, rp.permission_id
  FROM alembicdigilabs_Digi_dmap_revamp.roles l
  JOIN alembicdigilabs_Digi_dmap_revamp.roles m ON m.tenant_id IS NULL AND m.code = 'MANAGER'
  JOIN alembicdigilabs_Digi_dmap_revamp.role_permissions rp ON rp.role_id = m.id
 WHERE l.tenant_id IS NULL AND l.code = 'CREATIVE_LEAD';

-- check: missing_for_lead must be 0 (the manager's rights the lead does not have)
SELECT COUNT(*) AS missing_for_lead
  FROM alembicdigilabs_Digi_dmap_revamp.role_permissions rp
  JOIN alembicdigilabs_Digi_dmap_revamp.roles m ON m.id = rp.role_id AND m.tenant_id IS NULL AND m.code = 'MANAGER'
 WHERE NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.role_permissions x
                     JOIN alembicdigilabs_Digi_dmap_revamp.roles l ON l.id = x.role_id AND l.tenant_id IS NULL AND l.code = 'CREATIVE_LEAD'
                    WHERE x.permission_id = rp.permission_id);
