-- =====================================================================
-- D-Map 0.106.0 (item 151): internal work of the creative team. For a database ALREADY IN USE.
-- Run it AFTER 2026-12-22_feedback_ask_manager_away.sql and BEFORE you start the new version.
-- phpMyAdmin > Import (or the SQL tab). It is safe to run it more than once.
-- It ADDS: 1 column tasks.is_internal (0 for every task that is there), 2 workflow steps, 2 log events.
-- It changes no user, project, task, change, file or feedback.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. tasks.is_internal (only when missing)
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'tasks' AND COLUMN_NAME = 'is_internal') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.tasks ADD COLUMN is_internal TINYINT(1) NOT NULL DEFAULT 0 COMMENT ''Item 151: internal work, approved by the manager without the requester'' AFTER notify_team', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- 2. log events (before the steps that use them)
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('REVIEW.APPROVED_INTERNAL', 'REVIEW', 'Manager approved internal work: completed without the requester (item 151)', 'info', 'audit_logs', 0, 1),
 ('REVIEW.SENT_TO_REQUESTER', 'REVIEW', 'Internal task sent to the requester later (item 151)', 'info', 'audit_logs', 0, 1)
ON DUPLICATE KEY UPDATE category = VALUES(category), description = VALUES(description), severity = VALUES(severity), log_table = VALUES(log_table), is_sensitive = VALUES(is_sensitive), notify = VALUES(notify);

-- 3. workflow steps
INSERT INTO alembicdigilabs_Digi_dmap_revamp.workflow_transitions (entity_type, transition_code, from_state, to_state, permission_code, actor_kind, requires_reason, notify_target, audit_event_code, description) VALUES
 ('task', 'manager_complete',  'MANAGER_REVIEW', 'COMPLETED',  'review.manager_decide', 'manager', 0, 'artist', 'REVIEW.APPROVED_INTERNAL', 'Internal work: approved and completed without the requester (item 151)'),
 ('task', 'send_to_requester', 'COMPLETED',      'PMT_REVIEW', 'review.manager_decide', 'manager', 0, 'pmt',    'REVIEW.SENT_TO_REQUESTER', 'Internal task sent to the requester later (item 151)')
ON DUPLICATE KEY UPDATE permission_code = VALUES(permission_code), actor_kind = VALUES(actor_kind), requires_reason = VALUES(requires_reason),
  notify_target = VALUES(notify_target), audit_event_code = VALUES(audit_event_code), description = VALUES(description);

-- 4. migration list
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by) VALUES ('migrations/030_internal_tasks.sql', 'b1d0057df3d06f15ec9d5820ab2c23908bbab45423954ddc2a0839ea2c4d45f6', 'phpMyAdmin patch');

-- CHECK: expect column_added = 1, internal_tasks = 0 (nothing changed), steps = 2, events = 2, migration = 1
SELECT
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'tasks' AND COLUMN_NAME = 'is_internal') AS column_added,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.tasks WHERE is_internal = 1) AS internal_tasks,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.workflow_transitions WHERE entity_type = 'task' AND transition_code IN ('manager_complete','send_to_requester')) AS steps,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code IN ('REVIEW.APPROVED_INTERNAL','REVIEW.SENT_TO_REQUESTER')) AS events,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/030_internal_tasks.sql') AS migration;
