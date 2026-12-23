-- =====================================================================
-- 032_change_requester_check.sql
-- Item 160 (user 2026-12-23): the manager can raise a change on work that was already sent to the requester
-- (origin 'manager_initiated'). The requester must say whether the change is genuine (a window on every page
-- until they answer). Work may start at once. "Not genuine": not started = the change is cancelled; started =
-- the manager decides to cancel or continue.
-- =====================================================================

SET NAMES utf8mb4;

ALTER TABLE change_requests
  ADD COLUMN requester_check      ENUM('waiting','genuine','not_genuine') NULL COMMENT 'Item 160: manager-raised change: the requester''s answer (NULL = not needed)' AFTER complexity,
  ADD COLUMN requester_check_by   INT UNSIGNED NULL COMMENT 'Item 160: who answered' AFTER requester_check,
  ADD COLUMN requester_check_at   DATETIME(3)  NULL COMMENT 'Item 160: when the requester answered' AFTER requester_check_by,
  ADD COLUMN requester_check_note VARCHAR(500) NULL COMMENT 'Item 160: why not genuine' AFTER requester_check_at,
  ADD COLUMN dispute_decision     ENUM('continue','cancel') NULL COMMENT 'Item 160: the manager''s decision after "not genuine"' AFTER requester_check_note,
  ADD COLUMN dispute_decided_by   INT UNSIGNED NULL AFTER dispute_decision,
  ADD COLUMN dispute_decided_at   DATETIME(3)  NULL AFTER dispute_decided_by,
  ADD COLUMN dispute_note         VARCHAR(500) NULL AFTER dispute_decided_at,
  ADD KEY ix_cr_requester_check (requester_check);
