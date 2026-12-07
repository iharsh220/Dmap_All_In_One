-- =====================================================================
-- 007_operations_modules.sql
-- Supporting modules that exist in legacy DMap:
-- file imports, leaves, work reports, weekly reports, field activities,
-- doctors, master-data change requests.
-- Legacy sources: leaves, leave_history, master_card_history,
-- work_reports, weekly_report_states, activity, doctors,
-- master_data_requests, master_data_request_history.
-- =====================================================================

SET NAMES utf8mb4;

-- One table for every spreadsheet/CSV import (rate card, leaves, users ...)
CREATE TABLE IF NOT EXISTS data_imports (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id       INT UNSIGNED NOT NULL,
  import_type     ENUM('rate_card','leaves','users','doctors','field_users','other') NOT NULL,
  source_file     VARCHAR(255) NOT NULL,
  file_type       VARCHAR(20)  NULL,
  file_size_bytes BIGINT UNSIGNED NULL,
  checksum_sha256 CHAR(64)     NULL,
  job_id          VARCHAR(100) NULL COMMENT 'Background job id (progress stream)',
  status          ENUM('QUEUED','RUNNING','SUCCESS','PARTIAL','FAILED') NOT NULL DEFAULT 'QUEUED',
  rows_total      INT UNSIGNED NULL,
  rows_processed  INT UNSIGNED NOT NULL DEFAULT 0,
  rows_failed     INT UNSIGNED NOT NULL DEFAULT 0,
  error_summary   JSON         NULL COMMENT 'First N row errors (row no + message)',
  uploaded_by     INT UNSIGNED NULL,
  started_at      DATETIME(3)  NULL,
  finished_at     DATETIME(3)  NULL,
  created_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_data_imports_type (tenant_id, import_type, created_at),
  KEY ix_data_imports_job (job_id),
  CONSTRAINT fk_di_tenant      FOREIGN KEY (tenant_id)   REFERENCES tenants (id),
  CONSTRAINT fk_di_uploaded_by FOREIGN KEY (uploaded_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: master_card_history + leave_history';

ALTER TABLE rate_cards
  ADD CONSTRAINT fk_rate_cards_import FOREIGN KEY (import_id) REFERENCES data_imports (id);

CREATE TABLE IF NOT EXISTS leaves (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id      INT UNSIGNED NOT NULL,
  user_id        INT UNSIGNED NOT NULL,
  from_date      DATE         NOT NULL,
  to_date        DATE         NOT NULL,
  day_type       ENUM('Full day','Half day','Short Hours','WFH','Optional Leave') NOT NULL DEFAULT 'Full day',
  leave_type     ENUM('Unplanned','Planned') NOT NULL DEFAULT 'Unplanned',
  inform_status  ENUM('Inform','Not Inform') NOT NULL DEFAULT 'Inform',
  leave_reason   ENUM('Emergency','Medical','Family Emergency','Feeling not well','Go Early','Personal',
                      'Hospitalized','WFH','Short Leave','Optional','Sick Leave','Going Early',
                      'Reached late','FWFH','RWFH') NOT NULL DEFAULT 'Feeling not well',
  days_count     DECIMAL(4,1) NOT NULL DEFAULT 1.0,
  vertical       VARCHAR(100) NULL,
  remark         TEXT         NULL,
  checker_remark TEXT         NULL,
  reason         TEXT         NULL,
  import_id      INT UNSIGNED NULL,
  created_by     INT UNSIGNED NULL,
  updated_by     INT UNSIGNED NULL,
  created_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at     DATETIME(3)  NULL,
  PRIMARY KEY (id),
  KEY ix_leaves_user (user_id, from_date),
  KEY ix_leaves_dates (tenant_id, from_date, to_date),
  CONSTRAINT ck_leaves_dates CHECK (to_date >= from_date),
  CONSTRAINT fk_leaves_tenant     FOREIGN KEY (tenant_id)  REFERENCES tenants (id),
  CONSTRAINT fk_leaves_user       FOREIGN KEY (user_id)    REFERENCES users (id),
  CONSTRAINT fk_leaves_import     FOREIGN KEY (import_id)  REFERENCES data_imports (id),
  CONSTRAINT fk_leaves_created_by FOREIGN KEY (created_by) REFERENCES users (id),
  CONSTRAINT fk_leaves_updated_by FOREIGN KEY (updated_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: leaves (day/month/year columns dropped: derived from dates)';

CREATE TABLE IF NOT EXISTS work_reports (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id     INT UNSIGNED NOT NULL,
  user_id       INT UNSIGNED NOT NULL,
  division_id   INT UNSIGNED NULL COMMENT 'NULL = admin "Operational" vertical (legacy)',
  task_type_id  INT UNSIGNED NULL COMMENT 'NULL for work type Operational (operational_task set instead)',
  operational_task VARCHAR(100) NULL COMMENT 'Operational work: Meeting, MIS Report Creation, PPT Creation, R&D, Coordination',
  vertical      VARCHAR(100) NOT NULL,
  work_name     TEXT         NOT NULL,
  work_type     ENUM('Task','Changes','Operational') NOT NULL,
  start_date    DATE         NOT NULL,
  end_date      DATE         NOT NULL,
  quantity      INT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Legacy no_of_work',
  status        ENUM('Completed','Upcoming','Ongoing') NOT NULL,
  remark        TEXT         NULL,
  created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at    DATETIME(3)  NULL,
  PRIMARY KEY (id),
  KEY ix_work_reports_user (user_id, start_date),
  KEY ix_work_reports_division (tenant_id, division_id, start_date),
  KEY ix_work_reports_task_type (task_type_id),
  CONSTRAINT ck_work_reports_dates CHECK (end_date >= start_date),
  CONSTRAINT ck_work_reports_task CHECK ((task_type_id IS NULL) <> (operational_task IS NULL)),
  CONSTRAINT fk_wrep_tenant    FOREIGN KEY (tenant_id)    REFERENCES tenants (id),
  CONSTRAINT fk_wrep_user      FOREIGN KEY (user_id)      REFERENCES users (id),
  CONSTRAINT fk_wrep_division  FOREIGN KEY (division_id)  REFERENCES divisions (id),
  CONSTRAINT fk_wrep_task_type FOREIGN KEY (task_type_id) REFERENCES task_types (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: work_reports (employee_name/task_type text dropped: joined)';

CREATE TABLE IF NOT EXISTS weekly_reports (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id   INT UNSIGNED NOT NULL,
  division_id INT UNSIGNED NOT NULL,
  week_start  DATE         NULL COMMENT 'NULL = legacy single running state',
  state       JSON         NOT NULL,
  updated_by  INT UNSIGNED NULL,
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_weekly_reports (division_id, week_start),
  CONSTRAINT fk_wkr_tenant     FOREIGN KEY (tenant_id)   REFERENCES tenants (id),
  CONSTRAINT fk_wkr_division   FOREIGN KEY (division_id) REFERENCES divisions (id),
  CONSTRAINT fk_wkr_updated_by FOREIGN KEY (updated_by)  REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: weekly_report_states';

-- Field-force activities (legacy `activity`, visible to MR/AM/RM/ZM/NSM/HO)
CREATE TABLE IF NOT EXISTS field_activities (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id     INT UNSIGNED NOT NULL,
  division_id   INT UNSIGNED NOT NULL,
  name          VARCHAR(255) NOT NULL,
  visible_to    SET('MR','AM','RM','ZM','NSM','HO') NOT NULL COMMENT 'Legacy ALL = every level',
  start_date    DATE         NULL,
  end_date      DATE         NULL,
  activity_link VARCHAR(500) NULL,
  data_link     VARCHAR(500) NULL,
  description   TEXT         NULL,
  comment       TEXT         NULL,
  status        ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_by    INT UNSIGNED NULL,
  created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at    DATETIME(3)  NULL,
  PRIMARY KEY (id),
  KEY ix_field_activities_division (tenant_id, division_id, status, start_date),
  CONSTRAINT fk_fa_tenant     FOREIGN KEY (tenant_id)   REFERENCES tenants (id),
  CONSTRAINT fk_fa_division   FOREIGN KEY (division_id) REFERENCES divisions (id),
  CONSTRAINT fk_fa_created_by FOREIGN KEY (created_by)  REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: activity';

CREATE TABLE IF NOT EXISTS doctors (
  id                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id         INT UNSIGNED NOT NULL,
  division_id       INT UNSIGNED NOT NULL,
  name              VARCHAR(255) NOT NULL,
  pcode             VARCHAR(100) NULL,
  sap_code          VARCHAR(100) NULL,
  speciality        VARCHAR(255) NULL,
  prescriber_status VARCHAR(50)  NULL,
  import_id         INT UNSIGNED NULL,
  created_at        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at        DATETIME(3)  NULL,
  PRIMARY KEY (id),
  KEY ix_doctors_division (tenant_id, division_id),
  KEY ix_doctors_sap (tenant_id, sap_code),
  KEY ix_doctors_pcode (tenant_id, pcode),
  FULLTEXT KEY ft_doctors_search (name, speciality),
  CONSTRAINT fk_doctors_tenant   FOREIGN KEY (tenant_id)   REFERENCES tenants (id),
  CONSTRAINT fk_doctors_division FOREIGN KEY (division_id) REFERENCES divisions (id),
  CONSTRAINT fk_doctors_import   FOREIGN KEY (import_id)   REFERENCES data_imports (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: doctors';

-- Requests to admins to change master data (status changes -> status_history)
CREATE TABLE IF NOT EXISTS master_data_requests (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id     INT UNSIGNED NOT NULL,
  requested_by  INT UNSIGNED NOT NULL,
  entity        VARCHAR(40)  NOT NULL COMMENT 'division, task_type, user ...',
  action        ENUM('add','change','remove','other') NOT NULL DEFAULT 'other',
  target_id     INT UNSIGNED NULL,
  target_label  VARCHAR(255) NULL,
  title         VARCHAR(200) NOT NULL,
  details       TEXT         NULL,
  status        ENUM('PENDING','IN_PROGRESS','DONE','REJECTED') NOT NULL DEFAULT 'PENDING',
  admin_remark  TEXT         NULL,
  resolved_by   INT UNSIGNED NULL,
  resolved_at   DATETIME(3)  NULL,
  created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_mdr_status (tenant_id, status, created_at),
  KEY ix_mdr_requested_by (requested_by),
  CONSTRAINT fk_mdr_tenant       FOREIGN KEY (tenant_id)    REFERENCES tenants (id),
  CONSTRAINT fk_mdr_requested_by FOREIGN KEY (requested_by) REFERENCES users (id),
  CONSTRAINT fk_mdr_resolved_by  FOREIGN KEY (resolved_by)  REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: master_data_requests (+ history -> status_history)';
