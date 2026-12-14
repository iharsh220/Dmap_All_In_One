-- =====================================================================
-- READ-ONLY check 2026-12-14 (changes nothing): why does a Creative Lead not see "Add task" / templates?
-- Database: alembicdigilabs_Digi_dmap_revamp  (phpMyAdmin > SQL tab)
-- Row per Creative Lead grant: the division of the grant, whether it is active, and whether the role has task.create.
-- The lead sees the buttons only on projects of THAT division (handling division) with an active grant.
-- =====================================================================
SELECT u.id AS user_id, u.status AS user_status, d.name AS grant_division, g.scope_type,
       (g.revoked_at IS NULL AND g.valid_from <= UTC_TIMESTAMP(3) AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))) AS grant_active,
       EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.role_permissions rp
                 JOIN alembicdigilabs_Digi_dmap_revamp.permissions p ON p.id = rp.permission_id AND p.code = 'task.create'
                WHERE rp.role_id = r.id) AS role_has_task_create
  FROM alembicdigilabs_Digi_dmap_revamp.user_role_scopes g
  JOIN alembicdigilabs_Digi_dmap_revamp.roles r ON r.id = g.role_id AND r.code = 'CREATIVE_LEAD'
  JOIN alembicdigilabs_Digi_dmap_revamp.users u ON u.id = g.user_id
  LEFT JOIN alembicdigilabs_Digi_dmap_revamp.divisions d ON d.id = g.scope_id AND g.scope_type = 'division'
 ORDER BY u.id;
