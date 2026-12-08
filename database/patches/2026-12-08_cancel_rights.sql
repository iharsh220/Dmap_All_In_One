-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Cancel rights (user 2026-12-08, D-040):
-- 1. MANAGER may cancel a project (work_request.cancel) and a change (change_request.cancel).
--    (PMT already had both; Creative Lead gets them while covering absent managers.)
-- 2. New step "Take back this change": the PMT (or manager) withdraws a change asked AFTER
--    completion, before the manager accepted it -> the task is completed again.
-- 3. Soft delete rights (D-040): work_request.delete + task.delete for MANAGER and the admins.
--    Delete only sets deleted_at (never a real DELETE). PMT and artists cannot delete.
-- Adds only; changes no user, no project and no task.
-- Safe to run more than once. Run in phpMyAdmin (SQL tab or Import).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
SET time_zone = '+00:00';

INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM alembicdigilabs_Digi_dmap_revamp.roles r
  JOIN alembicdigilabs_Digi_dmap_revamp.permissions p ON p.code IN ('work_request.cancel', 'change_request.cancel')
 WHERE r.code = 'MANAGER';

INSERT INTO alembicdigilabs_Digi_dmap_revamp.workflow_transitions
 (entity_type, transition_code, from_state, to_state, permission_code, actor_kind, requires_reason, notify_target, audit_event_code, description)
VALUES ('task', 'withdraw_change', 'CHANGES_REQUESTED', 'COMPLETED', 'change_request.cancel', 'pmt', 1, 'manager', 'CHANGE_REQUEST.CANCELLED',
        'Take back a change asked after completion, before the manager accepts it (user 2026-12-08)')
ON DUPLICATE KEY UPDATE to_state = VALUES(to_state), permission_code = VALUES(permission_code), requires_reason = VALUES(requires_reason),
  description = VALUES(description);

INSERT INTO alembicdigilabs_Digi_dmap_revamp.permissions (code, module, name, is_sensitive) VALUES
 ('work_request.delete', 'work_request', 'Soft-delete a project (project manager, admin)', 1),
 ('task.delete',         'task',         'Soft-delete a task (project / task manager, admin)', 1)
ON DUPLICATE KEY UPDATE name = VALUES(name);

INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM alembicdigilabs_Digi_dmap_revamp.roles r
  JOIN alembicdigilabs_Digi_dmap_revamp.permissions p ON p.code IN ('work_request.delete', 'task.delete')
 WHERE r.code IN ('MANAGER', 'TENANT_ADMIN', 'PLATFORM_ADMIN') AND r.tenant_id IS NULL;

-- check: manager cancel rights = 2, take back step = 1, delete rights = 6 (2 x manager, tenant admin, platform admin)
SELECT 'manager cancel rights' AS item, COUNT(*) AS found
  FROM alembicdigilabs_Digi_dmap_revamp.role_permissions rp
  JOIN alembicdigilabs_Digi_dmap_revamp.roles r ON r.id = rp.role_id AND r.code = 'MANAGER'
  JOIN alembicdigilabs_Digi_dmap_revamp.permissions p ON p.id = rp.permission_id AND p.code IN ('work_request.cancel', 'change_request.cancel')
UNION ALL
SELECT 'take back step', COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.workflow_transitions WHERE entity_type = 'task' AND transition_code = 'withdraw_change'
UNION ALL
SELECT 'delete rights', COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.role_permissions rp
  JOIN alembicdigilabs_Digi_dmap_revamp.roles r ON r.id = rp.role_id AND r.code IN ('MANAGER', 'TENANT_ADMIN', 'PLATFORM_ADMIN') AND r.tenant_id IS NULL
  JOIN alembicdigilabs_Digi_dmap_revamp.permissions p ON p.id = rp.permission_id AND p.code IN ('work_request.delete', 'task.delete');
