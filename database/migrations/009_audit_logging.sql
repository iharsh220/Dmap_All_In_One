-- =====================================================================
-- 009_audit_logging.sql
-- "Har ek event ka log" - the complete logging layer.
--
--   audit_event_types  catalog of every event code the app may emit
--   audit_logs         business/audit trail: who did what, where, result,
--                      redacted before/after  (EVERY meaningful action)
--   auth_events        login/logout/failures/lockouts/password/token events
--   api_request_logs   every HTTP request (method, route, status, time)
--   data_access_logs   reads of sensitive records, downloads, exports, searches
--   security_events    denied permission, rate limit, CSRF, bad token, upload blocked
--   error_logs         server-side exceptions (redacted)
--   client_events      browser-side events: page views, UI errors
--   log_retention_policies / log_purge_runs   retention configuration + purge trail
--
-- Rules
--   * All log tables are APPEND-ONLY (triggers in 011). UPDATE is always
--     refused; DELETE only through sp_purge_logs (retention), which logs itself.
--   * No foreign keys: logs must outlive anything and inserts must be cheap.
--   * Never store passwords, tokens, cookies, secrets or file bytes.
--     The app redacts before insert (see docs/AUDIT_LOGGING.md).
--   * correlation_id ties together all rows written for one HTTP request
--     or one background job.
-- =====================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS audit_event_types (
  code         VARCHAR(80)  NOT NULL COMMENT 'CATEGORY.ACTION, e.g. TASK.ASSIGNED',
  category     VARCHAR(40)  NOT NULL,
  description  VARCHAR(255) NOT NULL,
  severity     ENUM('info','notice','warning','critical') NOT NULL DEFAULT 'info',
  log_table    ENUM('audit_logs','auth_events','data_access_logs','security_events') NOT NULL DEFAULT 'audit_logs',
  is_sensitive TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '1 = only auditors may read',
  notify       TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '1 = produces notifications',
  is_active    TINYINT(1)   NOT NULL DEFAULT 1,
  created_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (code),
  KEY ix_aet_category (category)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Catalog of every loggable event';

CREATE TABLE IF NOT EXISTS audit_logs (
  id                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id          INT UNSIGNED NULL,
  occurred_at        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  event_code         VARCHAR(80)  NOT NULL,
  category           VARCHAR(40)  NOT NULL,
  action             VARCHAR(40)  NOT NULL COMMENT 'create, update, delete, approve ...',
  outcome            ENUM('success','failure','denied','error') NOT NULL DEFAULT 'success',
  severity           ENUM('info','notice','warning','critical') NOT NULL DEFAULT 'info',
  -- actor (historical identity, never rewritten)
  actor_type         ENUM('user','system','scheduler','worker','migration','anonymous') NOT NULL DEFAULT 'user',
  actor_user_id      INT UNSIGNED NULL,
  actor_name         VARCHAR(150) NULL COMMENT 'Snapshot at event time',
  actor_role_code    VARCHAR(50)  NULL COMMENT 'Effective role used for the action',
  actor_scope_type   VARCHAR(20)  NULL,
  actor_scope_id     INT UNSIGNED NULL,
  impersonator_user_id INT UNSIGNED NULL COMMENT 'Admin acting on behalf (if ever enabled)',
  -- target
  entity_type        VARCHAR(40)  NULL,
  entity_id          BIGINT UNSIGNED NULL,
  entity_public_id   CHAR(36)     NULL,
  entity_label       VARCHAR(255) NULL COMMENT 'e.g. WR-2026-000123 / task title',
  -- scope anchors => a new division manager can see the history
  division_id        INT UNSIGNED NULL,
  project_id         INT UNSIGNED NULL,
  work_request_id    INT UNSIGNED NULL,
  task_id            INT UNSIGNED NULL,
  -- details (redacted)
  reason             TEXT         NULL,
  changed_fields     JSON         NULL COMMENT '["status","deadline"]',
  before_data        JSON         NULL,
  after_data         JSON         NULL,
  metadata           JSON         NULL,
  error_code         VARCHAR(60)  NULL,
  -- request context
  correlation_id     CHAR(36)     NULL,
  request_id         CHAR(36)     NULL,
  session_id         BIGINT UNSIGNED NULL COMMENT 'user_sessions.id',
  ip_address         VARCHAR(45)  NULL,
  user_agent         VARCHAR(500) NULL,
  http_method        VARCHAR(10)  NULL,
  http_route         VARCHAR(255) NULL COMMENT 'Route template, not raw URL',
  source             ENUM('app','migration','db_procedure') NOT NULL DEFAULT 'app',
  PRIMARY KEY (id),
  KEY ix_al_tenant_time (tenant_id, occurred_at),
  KEY ix_al_event (tenant_id, event_code, occurred_at),
  KEY ix_al_category (tenant_id, category, occurred_at),
  KEY ix_al_actor (actor_user_id, occurred_at),
  KEY ix_al_entity (entity_type, entity_id, occurred_at),
  KEY ix_al_division (division_id, occurred_at),
  KEY ix_al_work_request (work_request_id, occurred_at),
  KEY ix_al_task (task_id, occurred_at),
  KEY ix_al_outcome (tenant_id, outcome, occurred_at),
  KEY ix_al_correlation (correlation_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Append-only audit trail of every meaningful action';

CREATE TABLE IF NOT EXISTS auth_events (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id       INT UNSIGNED NULL,
  occurred_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  event_code      VARCHAR(80)  NOT NULL COMMENT 'AUTH.LOGIN_SUCCEEDED, AUTH.LOGIN_FAILED ...',
  outcome         ENUM('success','failure','denied','error') NOT NULL,
  user_id         INT UNSIGNED NULL COMMENT 'NULL when the email did not match a user',
  email_attempted VARCHAR(190) NULL COMMENT 'Lower-cased login name typed; never the password',
  failure_reason  ENUM('bad_password','unknown_user','locked','inactive','unverified','expired_password',
                       'mfa_failed','rate_limited','token_invalid','token_expired','token_reused','other') NULL,
  session_id      BIGINT UNSIGNED NULL,
  auth_method     ENUM('password','refresh_token','email_link','sso','api_key') NULL,
  ip_address      VARCHAR(45)  NULL,
  user_agent      VARCHAR(500) NULL,
  geo_hint        VARCHAR(100) NULL,
  correlation_id  CHAR(36)     NULL,
  metadata        JSON         NULL,
  PRIMARY KEY (id),
  KEY ix_ae_tenant_time (tenant_id, occurred_at),
  KEY ix_ae_user (user_id, occurred_at),
  KEY ix_ae_email (email_attempted, occurred_at),
  KEY ix_ae_ip (ip_address, occurred_at),
  KEY ix_ae_event (event_code, outcome, occurred_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Authentication events (append-only)';

CREATE TABLE IF NOT EXISTS api_request_logs (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id      INT UNSIGNED NULL,
  occurred_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  request_id     CHAR(36)     NOT NULL,
  correlation_id CHAR(36)     NULL,
  user_id        INT UNSIGNED NULL,
  session_id     BIGINT UNSIGNED NULL,
  http_method    VARCHAR(10)  NOT NULL,
  http_route     VARCHAR(255) NULL COMMENT 'Route template: /api/tasks/:id',
  http_path      VARCHAR(500) NOT NULL COMMENT 'Path WITHOUT query string',
  query_keys     VARCHAR(500) NULL COMMENT 'Only parameter names, values dropped',
  status_code    SMALLINT UNSIGNED NOT NULL,
  duration_ms    INT UNSIGNED NOT NULL,
  request_bytes  INT UNSIGNED NULL,
  response_bytes INT UNSIGNED NULL,
  ip_address     VARCHAR(45)  NULL,
  user_agent     VARCHAR(500) NULL,
  error_code     VARCHAR(60)  NULL,
  server_host    VARCHAR(100) NULL,
  PRIMARY KEY (id),
  KEY ix_arl_time (tenant_id, occurred_at),
  KEY ix_arl_user (user_id, occurred_at),
  KEY ix_arl_status (status_code, occurred_at),
  KEY ix_arl_route (http_route, occurred_at),
  KEY ix_arl_request (request_id),
  KEY ix_arl_correlation (correlation_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Every API call (append-only, short retention)';

CREATE TABLE IF NOT EXISTS data_access_logs (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id       INT UNSIGNED NULL,
  occurred_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  event_code      VARCHAR(80)  NOT NULL,
  access_type     ENUM('view','download','export','search','print','share') NOT NULL,
  outcome         ENUM('success','failure','denied','error') NOT NULL DEFAULT 'success',
  user_id         INT UNSIGNED NULL,
  user_role_code  VARCHAR(50)  NULL,
  resource_type   VARCHAR(40)  NOT NULL COMMENT 'work_request, task, attachment, report, audit_log, user ...',
  resource_id     BIGINT UNSIGNED NULL,
  division_id     INT UNSIGNED NULL,
  work_request_id INT UNSIGNED NULL,
  task_id         INT UNSIGNED NULL,
  record_count    INT UNSIGNED NULL COMMENT 'Rows exported / results returned',
  export_format   ENUM('xlsx','csv','pdf','json','zip') NULL,
  filters         JSON         NULL COMMENT 'Redacted filter/search criteria',
  bytes_sent      BIGINT UNSIGNED NULL,
  ip_address      VARCHAR(45)  NULL,
  user_agent      VARCHAR(500) NULL,
  correlation_id  CHAR(36)     NULL,
  PRIMARY KEY (id),
  KEY ix_dal_tenant_time (tenant_id, occurred_at),
  KEY ix_dal_user (user_id, occurred_at),
  KEY ix_dal_resource (resource_type, resource_id, occurred_at),
  KEY ix_dal_type (tenant_id, access_type, occurred_at),
  KEY ix_dal_work_request (work_request_id, occurred_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Sensitive reads, downloads, exports, searches (append-only)';

CREATE TABLE IF NOT EXISTS security_events (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id      INT UNSIGNED NULL,
  occurred_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  event_code     VARCHAR(80)  NOT NULL,
  severity       ENUM('info','notice','warning','critical') NOT NULL DEFAULT 'warning',
  user_id        INT UNSIGNED NULL,
  ip_address     VARCHAR(45)  NULL,
  user_agent     VARCHAR(500) NULL,
  http_method    VARCHAR(10)  NULL,
  http_route     VARCHAR(255) NULL,
  permission_code VARCHAR(80) NULL COMMENT 'Missing permission for PERMISSION_DENIED',
  resource_type  VARCHAR(40)  NULL,
  resource_id    BIGINT UNSIGNED NULL,
  details        JSON         NULL,
  correlation_id CHAR(36)     NULL,
  PRIMARY KEY (id),
  KEY ix_se_time (tenant_id, occurred_at),
  KEY ix_se_event (event_code, occurred_at),
  KEY ix_se_user (user_id, occurred_at),
  KEY ix_se_ip (ip_address, occurred_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Denied access, rate limits, CSRF, tampering (append-only)';

CREATE TABLE IF NOT EXISTS error_logs (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id      INT UNSIGNED NULL,
  occurred_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  level          ENUM('warn','error','fatal') NOT NULL DEFAULT 'error',
  source         ENUM('api','worker','scheduler','migration','db') NOT NULL DEFAULT 'api',
  error_code     VARCHAR(60)  NULL,
  error_class    VARCHAR(100) NULL,
  message        VARCHAR(2000) NOT NULL,
  stack          TEXT         NULL COMMENT 'Redacted stack trace',
  user_id        INT UNSIGNED NULL,
  http_method    VARCHAR(10)  NULL,
  http_route     VARCHAR(255) NULL,
  request_id     CHAR(36)     NULL,
  correlation_id CHAR(36)     NULL,
  server_host    VARCHAR(100) NULL,
  fingerprint    CHAR(64)     NULL COMMENT 'sha256(error_class+message template) for grouping',
  PRIMARY KEY (id),
  KEY ix_el_time (tenant_id, occurred_at),
  KEY ix_el_level (level, occurred_at),
  KEY ix_el_fingerprint (fingerprint, occurred_at),
  KEY ix_el_correlation (correlation_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Server errors (append-only)';

CREATE TABLE IF NOT EXISTS client_events (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id      INT UNSIGNED NULL,
  occurred_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  received_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  user_id        INT UNSIGNED NULL,
  session_id     BIGINT UNSIGNED NULL,
  event_name     VARCHAR(80)  NOT NULL COMMENT 'page_view, ui_error, filter_applied, export_clicked ...',
  page_path      VARCHAR(500) NULL,
  element        VARCHAR(150) NULL,
  viewport       VARCHAR(20)  NULL COMMENT 'e.g. 390x844',
  details        JSON         NULL,
  ip_address     VARCHAR(45)  NULL,
  user_agent     VARCHAR(500) NULL,
  PRIMARY KEY (id),
  KEY ix_ce_time (tenant_id, occurred_at),
  KEY ix_ce_user (user_id, occurred_at),
  KEY ix_ce_event (event_name, occurred_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Browser events (append-only, short retention)';

-- Retention: how long each log table is kept per tenant.
CREATE TABLE IF NOT EXISTS log_retention_policies (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id      INT UNSIGNED NOT NULL,
  log_table      ENUM('audit_logs','auth_events','api_request_logs','data_access_logs','security_events',
                      'error_logs','client_events','job_runs','notification_deliveries','scheduled_job_runs') NOT NULL,
  retain_days    INT UNSIGNED NOT NULL,
  legal_hold     TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '1 = never purge',
  batch_size     INT UNSIGNED NOT NULL DEFAULT 5000,
  last_purged_at DATETIME(3)  NULL,
  updated_by     INT UNSIGNED NULL,
  created_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_lrp (tenant_id, log_table),
  CONSTRAINT ck_lrp_days CHECK (retain_days >= 30),
  CONSTRAINT fk_lrp_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Retention configuration (changes audited)';

CREATE TABLE IF NOT EXISTS log_purge_runs (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id     INT UNSIGNED NOT NULL,
  log_table     VARCHAR(40)  NOT NULL,
  cutoff_before DATETIME(3)  NOT NULL,
  rows_deleted  INT UNSIGNED NOT NULL DEFAULT 0,
  status        ENUM('RUNNING','SUCCEEDED','FAILED','SKIPPED_LEGAL_HOLD') NOT NULL DEFAULT 'RUNNING',
  requested_by  INT UNSIGNED NULL,
  started_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  finished_at   DATETIME(3)  NULL,
  error_message VARCHAR(1000) NULL,
  PRIMARY KEY (id),
  KEY ix_lpr_tenant (tenant_id, log_table, started_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Proof of every retention purge (append-only)';

-- Every workflow transition must point at a catalogued audit event
ALTER TABLE workflow_transitions
  ADD CONSTRAINT fk_wt_audit_event FOREIGN KEY (audit_event_code) REFERENCES audit_event_types (code);
