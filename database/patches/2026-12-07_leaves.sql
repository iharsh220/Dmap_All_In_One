-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Leaves API (phase 2f, docs/LEAVES.md, decision D-027):
-- 1. day type 'Optional Leave' (legacy value, was missing)
-- 2. new permission leave.apply (record / edit own leaves) for MANAGER, CREATIVE_LEAD,
--    ARTIST, AUDITOR; leave.manage (team leaves) for MANAGER and CREATIVE_LEAD
--    (TENANT_ADMIN / PLATFORM_ADMIN get every permission)
-- 3. "Leave applied" email subject
-- Safe to run more than once. Run in phpMyAdmin (SQL tab or Import).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
SET time_zone = '+00:00';

ALTER TABLE alembicdigilabs_Digi_dmap_revamp.leaves
  MODIFY day_type ENUM('Full day','Half day','Short Hours','WFH','Optional Leave') NOT NULL DEFAULT 'Full day';

INSERT INTO alembicdigilabs_Digi_dmap_revamp.permissions (code, module, name, is_sensitive)
VALUES ('leave.apply', 'leave', 'Record / edit own leaves', 0)
ON DUPLICATE KEY UPDATE name = VALUES(name);

INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM alembicdigilabs_Digi_dmap_revamp.roles r JOIN alembicdigilabs_Digi_dmap_revamp.permissions p
    ON (p.code = 'leave.apply'  AND r.code IN ('PLATFORM_ADMIN','TENANT_ADMIN','MANAGER','CREATIVE_LEAD','ARTIST','AUDITOR'))
    OR (p.code = 'leave.manage' AND r.code IN ('MANAGER','CREATIVE_LEAD'))
 WHERE r.tenant_id IS NULL;

UPDATE alembicdigilabs_Digi_dmap_revamp.notification_templates
   SET subject = '{{title}} - D-Map Leave'
 WHERE tenant_id IS NULL AND code = 'leave.applied' AND channel = 'email';
