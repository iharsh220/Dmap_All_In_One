-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Items 26-28 (user 2026-12-08): the project manager gives a task to a manager of another
-- Digilabs division (task manager), who assigns one of their own artists; the task can be
-- given back. Either manager's approval is enough. Logged as TASK.DELEGATED / TASK.GIVEN_BACK.
-- Adds 2 event codes + 6 workflow steps; changes no user, no project and no task.
-- No new table or column: tasks.handling_division_id / responsible_manager_id and
-- work_request_managers.division_id already exist.
-- Safe to run more than once. Run in phpMyAdmin (SQL tab or Import).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('TASK.DELEGATED',  'TASK', 'Task given to a manager of another division (task manager)', 'notice', 'audit_logs', 0, 1),
 ('TASK.GIVEN_BACK', 'TASK', 'Delegated task given back to the project team',              'notice', 'audit_logs', 0, 1)
ON DUPLICATE KEY UPDATE description = VALUES(description), severity = VALUES(severity), notify = VALUES(notify);

INSERT INTO alembicdigilabs_Digi_dmap_revamp.workflow_transitions
 (entity_type, transition_code, from_state, to_state, permission_code, actor_kind, requires_reason, notify_target, audit_event_code, description)
VALUES
 ('task', 'delegate',  'UNASSIGNED',      'UNASSIGNED',      'task.assign', 'manager', 0, 'none', 'TASK.DELEGATED',  'Give the task to a manager of another division (item 26)'),
 ('task', 'delegate',  'ASSIGNED',        'UNASSIGNED',      'task.assign', 'manager', 0, 'none', 'TASK.DELEGATED',  'Give the task to a manager of another division (item 26)'),
 ('task', 'delegate',  'CHANGE_ACCEPTED', 'CHANGE_ACCEPTED', 'task.assign', 'manager', 0, 'none', 'TASK.DELEGATED',  'Give the change to a manager of another division (item 26)'),
 ('task', 'give_back', 'UNASSIGNED',      'UNASSIGNED',      'task.assign', 'manager', 0, 'none', 'TASK.GIVEN_BACK', 'Delegated task back to the project team (item 26)'),
 ('task', 'give_back', 'ASSIGNED',        'UNASSIGNED',      'task.assign', 'manager', 0, 'none', 'TASK.GIVEN_BACK', 'Delegated task back to the project team (item 26)'),
 ('task', 'give_back', 'CHANGE_ACCEPTED', 'CHANGE_ACCEPTED', 'task.assign', 'manager', 0, 'none', 'TASK.GIVEN_BACK', 'Delegated task back to the project team (item 26)')
ON DUPLICATE KEY UPDATE permission_code = VALUES(permission_code), notify_target = VALUES(notify_target),
  audit_event_code = VALUES(audit_event_code), description = VALUES(description);

-- check: event codes = 2, delegate steps = 3, give back steps = 3
SELECT 'event codes' AS item, COUNT(*) AS found FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types
 WHERE code IN ('TASK.DELEGATED', 'TASK.GIVEN_BACK')
UNION ALL
SELECT 'delegate steps', COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.workflow_transitions
 WHERE entity_type = 'task' AND transition_code = 'delegate'
UNION ALL
SELECT 'give back steps', COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.workflow_transitions
 WHERE entity_type = 'task' AND transition_code = 'give_back';
