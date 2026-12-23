-- =====================================================================
-- 033_review_waits.sql
-- Item 161 (user 2026-12-23): work shared with the requester (task status PMT_REVIEW) must get an answer
-- (approve / ask changes / hold) within 7 working days. Reminders say how many days are left; after the 7th working
-- day a window on every page blocks the requester until they answer. Only shares made in this D-Map after this
-- version went live count (tenant setting review.response_start_at). The manager or the admin can give extra days.
-- One row per task and share (since = when the work came to the requester): extra days given + when the block started.
-- =====================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS review_waits (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id     INT UNSIGNED NOT NULL,
  task_id       INT UNSIGNED NOT NULL,
  since         DATETIME(3)  NOT NULL COMMENT 'UTC time the work came to the requester (status_history to PMT_REVIEW)',
  extra_days    INT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Working days added by a manager / admin (with reason, logged)',
  paused_at     DATETIME(3)  NULL COMMENT 'When the requester was first blocked for this share (logged once)',
  created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_review_waits_share (task_id, since),
  KEY ix_review_waits_tenant (tenant_id, paused_at),
  CONSTRAINT fk_review_waits_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_review_waits_task   FOREIGN KEY (task_id)   REFERENCES tasks (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Item 161: requester answer window per share';
