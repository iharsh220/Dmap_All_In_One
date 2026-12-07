-- =====================================================================
-- 008_notifications_jobs.sql
-- Transactional outbox, notifications, email delivery attempts,
-- background job runs and cron (scheduler) runs.
--
-- Flow: business transaction writes the change + outbox_jobs row in the
-- SAME DB transaction. A dispatcher moves pending outbox rows to Redis
-- (BullMQ). If Redis is down the row simply stays PENDING => nothing lost.
-- Each worker attempt is logged in job_runs; each email attempt in
-- notification_deliveries.
-- Legacy sources: pm_review_reminder_history, master_data_requests.email_status,
-- *.notification_alert counters.
-- =====================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS notification_templates (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id      INT UNSIGNED NULL COMMENT 'NULL = platform default; tenant row overrides',
  code           VARCHAR(80)  NOT NULL COMMENT 'e.g. task.assigned',
  channel        ENUM('email','in_app') NOT NULL DEFAULT 'email',
  subject        VARCHAR(255) NULL,
  template_file  VARCHAR(255) NULL COMMENT 'Handlebars file under email-templates/',
  body_inline    MEDIUMTEXT   NULL,
  is_active      TINYINT(1)   NOT NULL DEFAULT 1,
  tenant_key     INT UNSIGNED AS (IFNULL(tenant_id, 0)) STORED,
  updated_by     INT UNSIGNED NULL,
  created_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_notification_templates (tenant_key, code, channel),
  CONSTRAINT fk_nt_tenant     FOREIGN KEY (tenant_id)  REFERENCES tenants (id),
  CONSTRAINT fk_nt_updated_by FOREIGN KEY (updated_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id     INT UNSIGNED NOT NULL,
  event_code  VARCHAR(80)  NOT NULL,
  channel     ENUM('email','in_app') NOT NULL,
  is_enabled  TINYINT(1)   NOT NULL DEFAULT 1,
  updated_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id, event_code, channel),
  CONSTRAINT fk_np_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Transactional outbox (source of truth for every async side effect)
CREATE TABLE IF NOT EXISTS outbox_jobs (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id       INT UNSIGNED NOT NULL,
  job_type        VARCHAR(80)  NOT NULL COMMENT 'send_notification, recompute_report, purge_logs ...',
  aggregate_type  VARCHAR(40)  NULL,
  aggregate_id    BIGINT UNSIGNED NULL,
  payload         JSON         NOT NULL COMMENT 'IDs only; never secrets or file bytes',
  dedupe_key      VARCHAR(190) NOT NULL COMMENT 'Unique per logical job => no duplicates',
  status          ENUM('PENDING','DISPATCHED','PROCESSING','DONE','FAILED','DEAD') NOT NULL DEFAULT 'PENDING',
  priority        TINYINT UNSIGNED NOT NULL DEFAULT 5,
  attempts        SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  max_attempts    SMALLINT UNSIGNED NOT NULL DEFAULT 5,
  available_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT 'Next try time (back-off)',
  locked_by       VARCHAR(100) NULL COMMENT 'Worker id holding the row',
  locked_at       DATETIME(3)  NULL,
  queue_job_id    VARCHAR(100) NULL COMMENT 'BullMQ job id after dispatch',
  last_error      TEXT         NULL,
  correlation_id  CHAR(36)     NULL,
  created_by      INT UNSIGNED NULL,
  created_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  processed_at    DATETIME(3)  NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_outbox_dedupe (tenant_id, dedupe_key),
  KEY ix_outbox_pick (status, available_at, priority),
  KEY ix_outbox_aggregate (aggregate_type, aggregate_id),
  KEY ix_outbox_correlation (correlation_id),
  CONSTRAINT fk_outbox_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Transactional outbox';

-- In-app + email notifications, one row per recipient per event
CREATE TABLE IF NOT EXISTS notifications (
  id                BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id         INT UNSIGNED NOT NULL,
  recipient_user_id INT UNSIGNED NOT NULL,
  event_code        VARCHAR(80)  NOT NULL COMMENT 'audit_event_types.code that caused it',
  channel           ENUM('email','in_app') NOT NULL,
  template_code     VARCHAR(80)  NULL,
  title             VARCHAR(255) NOT NULL,
  body              TEXT         NULL,
  link_path         VARCHAR(500) NULL COMMENT 'Deep link under /digilabs/dmap',
  work_request_id   INT UNSIGNED NULL,
  task_id           INT UNSIGNED NULL,
  change_request_id INT UNSIGNED NULL,
  payload           JSON         NULL,
  dedupe_key        VARCHAR(190) NOT NULL,
  status            ENUM('PENDING','QUEUED','SENT','FAILED','SKIPPED','READ') NOT NULL DEFAULT 'PENDING',
  skip_reason       VARCHAR(100) NULL COMMENT 'opted_out, inactive_user, uat_environment ...',
  outbox_job_id     BIGINT UNSIGNED NULL,
  sent_at           DATETIME(3)  NULL,
  read_at           DATETIME(3)  NULL,
  correlation_id    CHAR(36)     NULL,
  source            ENUM('app','migration') NOT NULL DEFAULT 'app',
  created_at        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_notifications_dedupe (tenant_id, dedupe_key),
  KEY ix_notifications_inbox (recipient_user_id, channel, read_at, created_at),
  KEY ix_notifications_status (status, created_at),
  KEY ix_notifications_task (task_id),
  KEY ix_notifications_work_request (work_request_id),
  CONSTRAINT fk_notif_tenant    FOREIGN KEY (tenant_id)         REFERENCES tenants (id),
  CONSTRAINT fk_notif_recipient FOREIGN KEY (recipient_user_id) REFERENCES users (id),
  CONSTRAINT fk_notif_outbox    FOREIGN KEY (outbox_job_id)     REFERENCES outbox_jobs (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Notifications (legacy pm_review_reminder_history + notification_alert)';

-- Every email send attempt (success or failure). APPEND-ONLY.
CREATE TABLE IF NOT EXISTS notification_deliveries (
  id                  BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id           INT UNSIGNED NOT NULL,
  notification_id     BIGINT UNSIGNED NOT NULL,
  attempt_no          SMALLINT UNSIGNED NOT NULL,
  channel             ENUM('email','in_app') NOT NULL,
  recipient_masked    VARCHAR(190) NULL COMMENT 'e.g. ha***@alembic.co.in',
  provider            VARCHAR(40)  NULL COMMENT 'smtp, ses ...',
  provider_message_id VARCHAR(255) NULL,
  status              ENUM('SENT','FAILED','BOUNCED','DEFERRED') NOT NULL,
  smtp_code           VARCHAR(10)  NULL,
  error_message       VARCHAR(1000) NULL,
  duration_ms         INT UNSIGNED NULL,
  attempted_at        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_nd_attempt (notification_id, attempt_no),
  KEY ix_nd_status (tenant_id, status, attempted_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Email delivery log (append-only)';

-- Every background job execution attempt. APPEND-ONLY.
CREATE TABLE IF NOT EXISTS job_runs (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id      INT UNSIGNED NULL,
  outbox_job_id  BIGINT UNSIGNED NULL,
  queue_name     VARCHAR(60)  NOT NULL,
  job_name       VARCHAR(80)  NOT NULL,
  queue_job_id   VARCHAR(100) NULL,
  attempt_no     SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  worker_id      VARCHAR(100) NULL,
  status         ENUM('STARTED','SUCCEEDED','FAILED','RETRY_SCHEDULED','DEAD') NOT NULL,
  error_message  VARCHAR(2000) NULL,
  started_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  finished_at    DATETIME(3)  NULL,
  duration_ms    INT UNSIGNED NULL,
  correlation_id CHAR(36)     NULL,
  PRIMARY KEY (id),
  KEY ix_job_runs_outbox (outbox_job_id),
  KEY ix_job_runs_status (status, started_at),
  KEY ix_job_runs_name (job_name, started_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Worker execution log (append-only)';

-- Cron definitions (legacy: 00:01 task promotion, 09:00 PMT reminder)
CREATE TABLE IF NOT EXISTS scheduled_jobs (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id       INT UNSIGNED NULL COMMENT 'NULL = platform-wide',
  code            VARCHAR(80)  NOT NULL,
  description     VARCHAR(255) NULL,
  cron_expression VARCHAR(60)  NOT NULL,
  timezone        VARCHAR(64)  NOT NULL DEFAULT 'Asia/Kolkata',
  is_enabled      TINYINT(1)   NOT NULL DEFAULT 1,
  last_run_at     DATETIME(3)  NULL,
  next_run_at     DATETIME(3)  NULL,
  tenant_key      INT UNSIGNED AS (IFNULL(tenant_id, 0)) STORED,
  updated_by      INT UNSIGNED NULL,
  created_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_scheduled_jobs (tenant_key, code),
  CONSTRAINT fk_sj_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS scheduled_job_runs (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  scheduled_job_id INT UNSIGNED NOT NULL,
  run_key          VARCHAR(100) NOT NULL COMMENT 'code + slot time; unique => one run per slot across instances',
  status           ENUM('RUNNING','SUCCEEDED','FAILED','SKIPPED') NOT NULL DEFAULT 'RUNNING',
  items_processed  INT UNSIGNED NOT NULL DEFAULT 0,
  items_failed     INT UNSIGNED NOT NULL DEFAULT 0,
  summary          JSON         NULL,
  error_message    VARCHAR(2000) NULL,
  host             VARCHAR(100) NULL,
  started_at       DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  finished_at      DATETIME(3)  NULL,
  duration_ms      INT UNSIGNED NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_sjr_run_key (run_key),
  KEY ix_sjr_job (scheduled_job_id, started_at),
  CONSTRAINT fk_sjr_job FOREIGN KEY (scheduled_job_id) REFERENCES scheduled_jobs (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Cron execution log';
