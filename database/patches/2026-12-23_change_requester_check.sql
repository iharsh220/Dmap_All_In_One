-- =====================================================================
-- D-Map 0.111.0 (item 160): the manager raises a change on work sent to the requester; the requester confirms it.
-- For a database ALREADY IN USE. Run it AFTER 2026-12-23_change_complexity.sql and BEFORE you start the new version.
-- phpMyAdmin > Import (or the SQL tab). It is safe to run it more than once.
-- It ADDS: 8 columns on change_requests (all empty for every change that is there), 4 log events, 8 workflow steps.
-- It changes no user, project, task, change or file.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. change_requests: the requester's answer + the manager's decision (only when missing)
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'change_requests' AND COLUMN_NAME = 'requester_check') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.change_requests
     ADD COLUMN requester_check      ENUM(''waiting'',''genuine'',''not_genuine'') NULL COMMENT ''Item 160: manager-raised change: the requester''''s answer (NULL = not needed)'' AFTER complexity,
     ADD COLUMN requester_check_by   INT UNSIGNED NULL COMMENT ''Item 160: who answered'' AFTER requester_check,
     ADD COLUMN requester_check_at   DATETIME(3)  NULL COMMENT ''Item 160: when the requester answered'' AFTER requester_check_by,
     ADD COLUMN requester_check_note VARCHAR(500) NULL COMMENT ''Item 160: why not genuine'' AFTER requester_check_at,
     ADD COLUMN dispute_decision     ENUM(''continue'',''cancel'') NULL COMMENT ''Item 160: the manager''''s decision after "not genuine"'' AFTER requester_check_note,
     ADD COLUMN dispute_decided_by   INT UNSIGNED NULL AFTER dispute_decision,
     ADD COLUMN dispute_decided_at   DATETIME(3)  NULL AFTER dispute_decided_by,
     ADD COLUMN dispute_note         VARCHAR(500) NULL AFTER dispute_decided_at,
     ADD KEY ix_cr_requester_check (requester_check)', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- 2. log events (before the steps that use them)
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('CHANGE_REQUEST.RAISED_BY_MANAGER', 'CHANGE_REQUEST', 'Manager raised a change on work sent to the requester; the requester must confirm it (item 160)', 'notice', 'audit_logs', 0, 1),
 ('CHANGE_REQUEST.REQUESTER_CONFIRMED', 'CHANGE_REQUEST', 'Requester confirmed that a change raised by the manager is genuine (item 160)', 'info', 'audit_logs', 0, 1),
 ('CHANGE_REQUEST.REQUESTER_DISPUTED', 'CHANGE_REQUEST', 'Requester said a change raised by the manager is not genuine (item 160)', 'warning', 'audit_logs', 0, 1),
 ('CHANGE_REQUEST.DISPUTE_DECIDED', 'CHANGE_REQUEST', 'Manager decided to continue or cancel a change the requester said is not genuine (item 160)', 'notice', 'audit_logs', 0, 1)
ON DUPLICATE KEY UPDATE category = VALUES(category), description = VALUES(description), severity = VALUES(severity), log_table = VALUES(log_table), is_sensitive = VALUES(is_sensitive), notify = VALUES(notify);

-- 3. workflow steps
INSERT INTO alembicdigilabs_Digi_dmap_revamp.workflow_transitions (entity_type, transition_code, from_state, to_state, permission_code, actor_kind, requires_reason, notify_target, audit_event_code, description) VALUES
 ('task', 'manager_raise_change', 'PMT_REVIEW',     'CHANGES_REQUESTED', 'review.manager_decide', 'manager', 1, 'pmt',         'CHANGE_REQUEST.RAISED_BY_MANAGER', 'Manager raises a change on work sent to the requester; the requester confirms it (item 160)'),
 ('task', 'manager_raise_change', 'COMPLETED',      'CHANGES_REQUESTED', 'review.manager_decide', 'manager', 1, 'pmt',         'CHANGE_REQUEST.RAISED_BY_MANAGER', 'Manager raises a change on work sent to the requester; the requester confirms it (item 160)'),
 ('task', 'stop_change',          'IN_PROGRESS',    'COMPLETED',         'review.manager_decide', 'manager', 1, 'all_parties', 'CHANGE_REQUEST.CANCELLED',         'Manager stops a started change the requester said is not genuine (item 160)'),
 ('task', 'stop_change',          'IN_PROGRESS',    'PMT_REVIEW',        'review.manager_decide', 'manager', 1, 'all_parties', 'CHANGE_REQUEST.CANCELLED',         'Manager stops a started change the requester said is not genuine (item 160)'),
 ('task', 'stop_change',          'MANAGER_REVIEW', 'COMPLETED',         'review.manager_decide', 'manager', 1, 'all_parties', 'CHANGE_REQUEST.CANCELLED',         'Manager stops a started change the requester said is not genuine (item 160)'),
 ('task', 'stop_change',          'MANAGER_REVIEW', 'PMT_REVIEW',        'review.manager_decide', 'manager', 1, 'all_parties', 'CHANGE_REQUEST.CANCELLED',         'Manager stops a started change the requester said is not genuine (item 160)'),
 ('task', 'stop_change',          'MANAGER_REWORK', 'COMPLETED',         'review.manager_decide', 'manager', 1, 'all_parties', 'CHANGE_REQUEST.CANCELLED',         'Manager stops a started change the requester said is not genuine (item 160)'),
 ('task', 'stop_change',          'MANAGER_REWORK', 'PMT_REVIEW',        'review.manager_decide', 'manager', 1, 'all_parties', 'CHANGE_REQUEST.CANCELLED',         'Manager stops a started change the requester said is not genuine (item 160)')
ON DUPLICATE KEY UPDATE permission_code = VALUES(permission_code), actor_kind = VALUES(actor_kind), requires_reason = VALUES(requires_reason),
  notify_target = VALUES(notify_target), audit_event_code = VALUES(audit_event_code), description = VALUES(description);

-- 4. migration list
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by) VALUES ('migrations/032_change_requester_check.sql', 'fb1efcfa9c2ed4ebec65edb10ef92ba09c90d042f68a986c67619f0ab3e6cd50', 'phpMyAdmin patch');

-- CHECK: expect columns_added = 8, changes_waiting = 0 (nothing changed), steps = 8, events = 4, migration = 1
SELECT
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'change_requests'
     AND COLUMN_NAME IN ('requester_check','requester_check_by','requester_check_at','requester_check_note','dispute_decision','dispute_decided_by','dispute_decided_at','dispute_note')) AS columns_added,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.change_requests WHERE requester_check IS NOT NULL) AS changes_waiting,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.workflow_transitions WHERE entity_type = 'task' AND transition_code IN ('manager_raise_change','stop_change')) AS steps,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code IN ('CHANGE_REQUEST.RAISED_BY_MANAGER','CHANGE_REQUEST.REQUESTER_CONFIRMED','CHANGE_REQUEST.REQUESTER_DISPUTED','CHANGE_REQUEST.DISPUTE_DECIDED')) AS events,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/032_change_requester_check.sql') AS migration;
