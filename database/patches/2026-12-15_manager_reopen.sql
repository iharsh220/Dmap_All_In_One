-- =====================================================================
-- Patch 2026-12-15: item 97, the manager / Creative Lead reopens a completed project (or adds a task to it)
-- Database: alembicdigilabs_Digi_dmap_revamp  (phpMyAdmin > SQL tab or Import)
-- User: "project complete hone ke baad bhi manager and creative lead task bana sakte hai and project open kar sakte hai".
-- Adds ONE workflow step: work_request manager_reopen COMPLETED -> IN_PROGRESS (right task.create = manager + lead of the
-- project's team, reason required, the PMT gets a mail, logged as WORK_REQUEST.REOPENED). Nothing else changes.
-- Safe to run more than once.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO alembicdigilabs_Digi_dmap_revamp.workflow_transitions
  (entity_type, transition_code, from_state, to_state, permission_code, actor_kind, requires_reason, notify_target, audit_event_code, description)
SELECT 'work_request', 'manager_reopen', 'COMPLETED', 'IN_PROGRESS', 'task.create', 'manager', 1, 'pmt', 'WORK_REQUEST.REOPENED',
       'Manager / Creative Lead reopens a completed project, or adds a task to it (item 97); the PMT is told'
  FROM DUAL
 WHERE NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.workflow_transitions
                    WHERE entity_type = 'work_request' AND transition_code = 'manager_reopen');

-- check: 1 row
SELECT transition_code, from_state, to_state, permission_code, requires_reason, notify_target
  FROM alembicdigilabs_Digi_dmap_revamp.workflow_transitions
 WHERE entity_type = 'work_request' AND transition_code = 'manager_reopen';
