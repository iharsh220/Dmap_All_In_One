-- =====================================================================
-- 027_execution_schedule_brief.sql
-- Item 144 (user 2026-12-21):
--   work_requests.execution_date = the day the requester starts to use the work (field dispatch, digital activity)
--   work_requests.send_on        = a request saved now and sent to the creative team on this day (status DRAFT until then)
--   brief_receipts               = did this person (manager, creative lead, creative user) get the brief from the requester
-- =====================================================================

SET NAMES utf8mb4;

ALTER TABLE work_requests
  ADD COLUMN execution_date DATE NULL COMMENT 'The day the requester starts to use the work (item 144)' AFTER due_date,
  ADD COLUMN send_on DATE NULL COMMENT 'Scheduled request: sent to the creative team on this day (item 144)' AFTER execution_date,
  ADD KEY ix_wr_send_on (status, send_on);

CREATE TABLE IF NOT EXISTS brief_receipts (
  id               INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id        INT UNSIGNED NOT NULL,
  work_request_id  INT UNSIGNED NOT NULL,
  user_id          INT UNSIGNED NOT NULL,
  side             ENUM('manager','lead','artist') NOT NULL,
  received         TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '1 = got the brief, 0 = not yet',
  received_at      DATETIME(3)  NULL,
  answered_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_brief_receipts_person (work_request_id, user_id),
  KEY ix_brief_receipts_user (user_id),
  CONSTRAINT fk_brief_receipts_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_brief_receipts_wr FOREIGN KEY (work_request_id) REFERENCES work_requests (id),
  CONSTRAINT fk_brief_receipts_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Brief received from the requester, per person (item 144)';
