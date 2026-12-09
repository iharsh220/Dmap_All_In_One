-- =====================================================================
-- 005_workflow_core.sql
-- PMT -> Manager -> Artist -> Manager -> PMT workflow.
--
-- Identity rules (requirement 3):
--   * A task keeps ONE id for its whole life.
--   * Every PMT change request opens a new task_revision (R1 = original,
--     R2, R3 ... = change requests). Legacy V1/V2/V3 map to revision_no.
--   * Every artist hand-in is a new submission row inside the revision
--     (manager rework => submission_no 2, 3 ...). Submissions are immutable.
--   * Every manager/PMT decision is a review_decisions row, one per
--     (submission, stage) => duplicate approvals are impossible.
--   * Every status change is a status_history row (append-only).
--
-- Legacy sources: work_requests, work_request_managers,
-- work_request_deferrals, tasks, task_assignments, task_dependencies,
-- task_review_history, issue_assignments, issue_assignment_types,
-- issue_user_assignments, task_history, work_request_history, issue_history.
-- =====================================================================

SET NAMES utf8mb4;

-- ---------------------------------------------------------------------
-- State machine definition (data-driven; the API enforces it and the
-- seed 002_workflow_definitions.sql fills it).
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS workflow_states (
  entity_type  ENUM('work_request','task','change_request') NOT NULL,
  code         VARCHAR(40)  NOT NULL,
  label        VARCHAR(80)  NOT NULL,
  description  VARCHAR(255) NULL,
  is_initial   TINYINT(1)   NOT NULL DEFAULT 0,
  is_terminal  TINYINT(1)   NOT NULL DEFAULT 0,
  waiting_on   ENUM('pmt','manager','artist','system','none') NOT NULL DEFAULT 'none'
                 COMMENT 'Whose queue the record sits in',
  badge_color  VARCHAR(20)  NULL,
  sort_order   SMALLINT     NOT NULL DEFAULT 0,
  PRIMARY KEY (entity_type, code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Allowed statuses per entity';

CREATE TABLE IF NOT EXISTS workflow_transitions (
  id               INT UNSIGNED NOT NULL AUTO_INCREMENT,
  entity_type      ENUM('work_request','task','change_request') NOT NULL,
  transition_code  VARCHAR(50)  NOT NULL,
  from_state       VARCHAR(40)  NULL COMMENT 'NULL = creation',
  to_state         VARCHAR(40)  NOT NULL,
  permission_code  VARCHAR(80)  NULL COMMENT 'permissions.code required; NULL = system only',
  actor_kind       ENUM('pmt','manager','artist','admin','system') NOT NULL,
  requires_reason  TINYINT(1)   NOT NULL DEFAULT 0,
  notify_target    ENUM('pmt','manager','artist','all_parties','none') NOT NULL DEFAULT 'none',
  audit_event_code VARCHAR(80)  NOT NULL,
  description      VARCHAR(255) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_workflow_transitions (entity_type, transition_code, from_state, to_state),
  KEY ix_wt_from (entity_type, from_state),
  CONSTRAINT fk_wt_to_state FOREIGN KEY (entity_type, to_state) REFERENCES workflow_states (entity_type, code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Allowed transitions; anything not listed is rejected';

-- ---------------------------------------------------------------------
-- projects: optional grouping of work requests under a business division
-- (brand / campaign). Legacy had only free-text project_name + brand.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS projects (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id    INT UNSIGNED NOT NULL,
  public_id    CHAR(36)     NOT NULL,
  division_id  INT UNSIGNED NOT NULL,
  code         VARCHAR(40)  NULL,
  name         VARCHAR(200) NOT NULL,
  brand        VARCHAR(100) NULL,
  description  TEXT         NULL,
  status       ENUM('active','on_hold','closed','archived') NOT NULL DEFAULT 'active',
  starts_on    DATE         NULL,
  ends_on      DATE         NULL,
  created_by   INT UNSIGNED NULL,
  updated_by   INT UNSIGNED NULL,
  created_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at   DATETIME(3)  NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_projects_public_id (public_id),
  UNIQUE KEY uq_projects_code (tenant_id, code),
  KEY ix_projects_division (tenant_id, division_id, status),
  FULLTEXT KEY ft_projects_search (name, brand),
  CONSTRAINT fk_projects_tenant     FOREIGN KEY (tenant_id)   REFERENCES tenants (id),
  CONSTRAINT fk_projects_division   FOREIGN KEY (division_id) REFERENCES divisions (id),
  CONSTRAINT fk_projects_created_by FOREIGN KEY (created_by)  REFERENCES users (id),
  CONSTRAINT fk_projects_updated_by FOREIGN KEY (updated_by)  REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='New: division/brand project container';

-- ---------------------------------------------------------------------
-- work_requests (raised by PMT)
-- requester_division_id = PMT side (business division) -> PMT scope
-- handling_division_id  = creative division that executes -> manager scope
-- Both are stored so access checks are one indexed lookup and so a new
-- manager of the division sees all historical requests immediately.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS work_requests (
  id                    INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id             INT UNSIGNED NOT NULL,
  public_id             CHAR(36)     NOT NULL,
  request_no            VARCHAR(30)  NOT NULL COMMENT 'Human readable, e.g. WR-2026-000123',
  requester_user_id     INT UNSIGNED NOT NULL COMMENT 'Historical actor: never rewritten',
  requester_division_id INT UNSIGNED NULL,
  handling_division_id  INT UNSIGNED NULL,
  project_id            INT UNSIGNED NULL,
  request_type_id       INT UNSIGNED NOT NULL,
  project_type_id       INT UNSIGNED NULL,
  title                 VARCHAR(255) NOT NULL COMMENT 'Legacy: project_name',
  brand                 VARCHAR(100) NULL,
  description           TEXT         NOT NULL,
  brief                 JSON         NULL COMMENT 'Legacy about_project (devices, audience ...)',
  priority              ENUM('low','medium','high','critical') NOT NULL DEFAULT 'medium',
  status                ENUM('DRAFT','REQUESTED','DEFERRED','MANAGER_ACCEPTED','IN_PROGRESS','ON_HOLD',
                             'COMPLETED','REJECTED','CANCELLED') NOT NULL DEFAULT 'REQUESTED',
  status_before_hold    VARCHAR(40)  NULL COMMENT 'Restored on resume (item 45)',
  requested_at          DATETIME(3)  NULL,
  accepted_at           DATETIME(3)  NULL,
  completed_at          DATETIME(3)  NULL,
  cancelled_at          DATETIME(3)  NULL,
  cancel_reason         TEXT         NULL,
  due_date              DATE         NULL,
  remarks               TEXT         NULL,
  row_version           INT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'Optimistic locking',
  created_by            INT UNSIGNED NULL,
  updated_by            INT UNSIGNED NULL,
  created_at            DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at            DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at            DATETIME(3)  NULL,
  deleted_by            INT UNSIGNED NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_work_requests_public_id (public_id),
  UNIQUE KEY uq_work_requests_no (tenant_id, request_no),
  KEY ix_wr_handling (tenant_id, handling_division_id, status, created_at),
  KEY ix_wr_requester_div (tenant_id, requester_division_id, status, created_at),
  KEY ix_wr_requester (requester_user_id, status),
  KEY ix_wr_status (tenant_id, status, created_at),
  KEY ix_wr_project (project_id),
  KEY ix_wr_request_type (request_type_id),
  KEY ix_wr_project_type (project_type_id),
  FULLTEXT KEY ft_wr_search (title, brand, description),
  CONSTRAINT fk_wr_tenant        FOREIGN KEY (tenant_id)             REFERENCES tenants (id),
  CONSTRAINT fk_wr_requester     FOREIGN KEY (requester_user_id)     REFERENCES users (id),
  CONSTRAINT fk_wr_req_division  FOREIGN KEY (requester_division_id) REFERENCES divisions (id),
  CONSTRAINT fk_wr_hand_division FOREIGN KEY (handling_division_id)  REFERENCES divisions (id),
  CONSTRAINT fk_wr_project       FOREIGN KEY (project_id)            REFERENCES projects (id),
  CONSTRAINT fk_wr_request_type  FOREIGN KEY (request_type_id)       REFERENCES request_types (id),
  CONSTRAINT fk_wr_project_type  FOREIGN KEY (project_type_id)       REFERENCES project_types (id),
  CONSTRAINT fk_wr_created_by    FOREIGN KEY (created_by)            REFERENCES users (id),
  CONSTRAINT fk_wr_updated_by    FOREIGN KEY (updated_by)            REFERENCES users (id),
  CONSTRAINT fk_wr_deleted_by    FOREIGN KEY (deleted_by)            REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: work_requests';

-- Managers operationally responsible for a request (several allowed).
-- Effective-dated: release keeps the row (history), handover links rows.
CREATE TABLE IF NOT EXISTS work_request_managers (
  id               INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id        INT UNSIGNED NOT NULL,
  work_request_id  INT UNSIGNED NOT NULL,
  manager_user_id  INT UNSIGNED NOT NULL,
  division_id      INT UNSIGNED NULL COMMENT 'Division in which the manager acts',
  assigned_by      INT UNSIGNED NULL COMMENT 'NULL = routed by system',
  assigned_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  released_at      DATETIME(3)  NULL,
  released_by      INT UNSIGNED NULL,
  release_reason   VARCHAR(255) NULL,
  handover_id      INT UNSIGNED NULL,
  active_key       TINYINT(1) AS (IF(released_at IS NULL, 1, NULL)) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uq_wrm_active (work_request_id, manager_user_id, active_key),
  KEY ix_wrm_manager (manager_user_id, released_at),
  KEY ix_wrm_division (division_id),
  CONSTRAINT fk_wrm_tenant       FOREIGN KEY (tenant_id)       REFERENCES tenants (id),
  CONSTRAINT fk_wrm_work_request FOREIGN KEY (work_request_id) REFERENCES work_requests (id),
  CONSTRAINT fk_wrm_manager      FOREIGN KEY (manager_user_id) REFERENCES users (id),
  CONSTRAINT fk_wrm_division     FOREIGN KEY (division_id)     REFERENCES divisions (id),
  CONSTRAINT fk_wrm_assigned_by  FOREIGN KEY (assigned_by)     REFERENCES users (id),
  CONSTRAINT fk_wrm_released_by  FOREIGN KEY (released_by)     REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: work_request_managers';

CREATE TABLE IF NOT EXISTS work_request_deferrals (
  id                       INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id                INT UNSIGNED NOT NULL,
  work_request_id          INT UNSIGNED NOT NULL,
  deferred_by              INT UNSIGNED NOT NULL,
  reason                   ENUM('insufficient_details','incorrect_request_type','other') NOT NULL,
  message                  TEXT         NULL,
  old_request_type_id      INT UNSIGNED NULL,
  new_request_type_id      INT UNSIGNED NULL,
  old_project_type_id      INT UNSIGNED NULL,
  new_project_type_id      INT UNSIGNED NULL,
  deferred_at              DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  resubmitted_at           DATETIME(3)  NULL,
  resubmitted_by           INT UNSIGNED NULL,
  resubmission_count       SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  KEY ix_wrd_work_request (work_request_id, deferred_at),
  CONSTRAINT fk_wrd_tenant         FOREIGN KEY (tenant_id)           REFERENCES tenants (id),
  CONSTRAINT fk_wrd_work_request   FOREIGN KEY (work_request_id)     REFERENCES work_requests (id),
  CONSTRAINT fk_wrd_deferred_by    FOREIGN KEY (deferred_by)         REFERENCES users (id),
  CONSTRAINT fk_wrd_resubmitted_by FOREIGN KEY (resubmitted_by)      REFERENCES users (id),
  CONSTRAINT fk_wrd_old_rt         FOREIGN KEY (old_request_type_id) REFERENCES request_types (id),
  CONSTRAINT fk_wrd_new_rt         FOREIGN KEY (new_request_type_id) REFERENCES request_types (id),
  CONSTRAINT fk_wrd_old_pt         FOREIGN KEY (old_project_type_id) REFERENCES project_types (id),
  CONSTRAINT fk_wrd_new_pt         FOREIGN KEY (new_project_type_id) REFERENCES project_types (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: work_request_deferrals';

-- ---------------------------------------------------------------------
-- tasks
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tasks (
  id                      INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id               INT UNSIGNED NOT NULL,
  public_id               CHAR(36)     NOT NULL,
  task_no                 VARCHAR(30)  NOT NULL COMMENT 'e.g. TSK-2026-000456',
  work_request_id         INT UNSIGNED NOT NULL,
  handling_division_id    INT UNSIGNED NULL COMMENT 'Copied from request for scope filtering',
  request_type_id         INT UNSIGNED NOT NULL,
  task_type_id            INT UNSIGNED NOT NULL,
  title                   VARCHAR(255) NOT NULL,
  description             TEXT         NULL,
  status                  ENUM('UNASSIGNED','ASSIGNED','ARTIST_ACCEPTED','IN_PROGRESS','MANAGER_REVIEW',
                               'MANAGER_REWORK','PMT_REVIEW','CHANGES_REQUESTED','CHANGE_ACCEPTED',
                               'ON_HOLD','COMPLETED','CANCELLED') NOT NULL DEFAULT 'ASSIGNED',
  status_before_hold      VARCHAR(40)  NULL COMMENT 'Restored on resume',
  current_revision_no     SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  current_revision_id     INT UNSIGNED NULL,
  current_submission_id   BIGINT UNSIGNED NULL COMMENT 'Only this submission may be reviewed (stale-submission guard)',
  responsible_manager_id  INT UNSIGNED NULL COMMENT 'Operational responsibility; changes by reassignment/handover',
  quantity                INT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Legacy task_count',
  complexity              ENUM('low','medium','high','ultra') NULL COMMENT 'Item 46: picked by the manager on create (required for new tasks); NULL = older task',
  link                    VARCHAR(500) NULL,
  notify_team             TINYINT(1)   NOT NULL DEFAULT 0 COMMENT 'Legacy intimate_team',
  deadline                DATE         NULL,
  start_date              DATE         NULL,
  end_date                DATE         NULL,
  completed_at            DATETIME(3)  NULL,
  cancelled_at            DATETIME(3)  NULL,
  cancel_reason           TEXT         NULL,
  row_version             INT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'Optimistic locking',
  created_by              INT UNSIGNED NULL,
  updated_by              INT UNSIGNED NULL,
  created_at              DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at              DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at              DATETIME(3)  NULL,
  deleted_by              INT UNSIGNED NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_tasks_public_id (public_id),
  UNIQUE KEY uq_tasks_no (tenant_id, task_no),
  KEY ix_tasks_work_request (work_request_id, status),
  KEY ix_tasks_division (tenant_id, handling_division_id, status, deadline),
  KEY ix_tasks_manager (responsible_manager_id, status),
  KEY ix_tasks_status_start (tenant_id, status, start_date),
  KEY ix_tasks_task_type (task_type_id),
  KEY ix_tasks_request_type (request_type_id),
  FULLTEXT KEY ft_tasks_search (title, description),
  CONSTRAINT fk_tasks_tenant       FOREIGN KEY (tenant_id)              REFERENCES tenants (id),
  CONSTRAINT fk_tasks_work_request FOREIGN KEY (work_request_id)        REFERENCES work_requests (id),
  CONSTRAINT fk_tasks_division     FOREIGN KEY (handling_division_id)   REFERENCES divisions (id),
  CONSTRAINT fk_tasks_request_type FOREIGN KEY (request_type_id)        REFERENCES request_types (id),
  CONSTRAINT fk_tasks_task_type    FOREIGN KEY (task_type_id)           REFERENCES task_types (id),
  CONSTRAINT fk_tasks_manager      FOREIGN KEY (responsible_manager_id) REFERENCES users (id),
  CONSTRAINT fk_tasks_created_by   FOREIGN KEY (created_by)             REFERENCES users (id),
  CONSTRAINT fk_tasks_updated_by   FOREIGN KEY (updated_by)             REFERENCES users (id),
  CONSTRAINT fk_tasks_deleted_by   FOREIGN KEY (deleted_by)             REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: tasks';

CREATE TABLE IF NOT EXISTS task_dependencies (
  id                 INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id          INT UNSIGNED NOT NULL,
  task_id            INT UNSIGNED NOT NULL,
  depends_on_task_id INT UNSIGNED NOT NULL,
  created_by         INT UNSIGNED NULL,
  created_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_task_dependencies (task_id, depends_on_task_id),
  KEY ix_task_dependencies_dep (depends_on_task_id),
  CONSTRAINT ck_task_dependencies_self CHECK (task_id <> depends_on_task_id),
  CONSTRAINT fk_td_tenant     FOREIGN KEY (tenant_id)          REFERENCES tenants (id),
  CONSTRAINT fk_td_task       FOREIGN KEY (task_id)            REFERENCES tasks (id),
  CONSTRAINT fk_td_depends_on FOREIGN KEY (depends_on_task_id) REFERENCES tasks (id),
  CONSTRAINT fk_td_created_by FOREIGN KEY (created_by)         REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: task_dependencies';

-- Revision cycles of a task. R1 = original; R2+ = opened by a change request.
CREATE TABLE IF NOT EXISTS task_revisions (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id     INT UNSIGNED NOT NULL,
  task_id       INT UNSIGNED NOT NULL,
  revision_no   SMALLINT UNSIGNED NOT NULL,
  origin        ENUM('original','change_request') NOT NULL,
  status        ENUM('open','completed','cancelled') NOT NULL DEFAULT 'open',
  deadline      DATE         NULL,
  start_date    DATE         NULL,
  end_date      DATE         NULL,
  opened_by     INT UNSIGNED NULL,
  opened_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  closed_at     DATETIME(3)  NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_task_revisions (task_id, revision_no),
  KEY ix_task_revisions_status (tenant_id, status),
  CONSTRAINT ck_task_revisions_origin CHECK ((revision_no = 1 AND origin = 'original')
                                          OR (revision_no > 1 AND origin = 'change_request')),
  CONSTRAINT fk_tr_tenant    FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_tr_task      FOREIGN KEY (task_id)   REFERENCES tasks (id),
  CONSTRAINT fk_tr_opened_by FOREIGN KEY (opened_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: task V1 + issue_assignments V2, V3 ...';

ALTER TABLE tasks
  ADD CONSTRAINT fk_tasks_current_revision FOREIGN KEY (current_revision_id) REFERENCES task_revisions (id);

-- Change requests (legacy issue_assignments). Each opens a task revision.
CREATE TABLE IF NOT EXISTS change_requests (
  id                  INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id           INT UNSIGNED NOT NULL,
  public_id           CHAR(36)     NOT NULL,
  change_no           VARCHAR(30)  NOT NULL COMMENT 'e.g. CR-2026-000078',
  task_id             INT UNSIGNED NOT NULL,
  work_request_id     INT UNSIGNED NOT NULL COMMENT 'Denormalized for scope filtering',
  revision_id         INT UNSIGNED NOT NULL COMMENT 'Revision this change request opened',
  parent_change_request_id INT UNSIGNED NULL COMMENT 'Legacy issue_assignments.issue_id',
  origin              ENUM('pmt_review','post_completion','manager_initiated') NOT NULL DEFAULT 'pmt_review',
  requested_by        INT UNSIGNED NOT NULL,
  reason              TEXT         NOT NULL COMMENT 'Mandatory (requirement 3)',
  description         TEXT         NULL,
  link                VARCHAR(500) NULL,
  quantity            INT UNSIGNED NOT NULL DEFAULT 0 COMMENT 'Legacy task_count',
  notify_team         TINYINT(1)   NOT NULL DEFAULT 0,
  deadline            DATE         NULL,
  status              ENUM('OPEN','ACCEPTED','IN_PROGRESS','RESOLVED','REJECTED','CANCELLED') NOT NULL DEFAULT 'OPEN',
  accepted_by         INT UNSIGNED NULL,
  accepted_at         DATETIME(3)  NULL,
  resolved_at         DATETIME(3)  NULL,
  cancelled_at        DATETIME(3)  NULL,
  cancel_reason       TEXT         NULL,
  row_version         INT UNSIGNED NOT NULL DEFAULT 1,
  created_at          DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at          DATETIME(3)  NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_change_requests_public_id (public_id),
  UNIQUE KEY uq_change_requests_no (tenant_id, change_no),
  UNIQUE KEY uq_change_requests_revision (revision_id),
  KEY ix_cr_task (task_id, status),
  KEY ix_cr_work_request (work_request_id, status),
  KEY ix_cr_status (tenant_id, status, created_at),
  KEY ix_cr_parent (parent_change_request_id),
  FULLTEXT KEY ft_cr_search (reason, description),
  CONSTRAINT ck_cr_reason CHECK (CHAR_LENGTH(TRIM(reason)) > 0),
  CONSTRAINT fk_cr_tenant       FOREIGN KEY (tenant_id)                REFERENCES tenants (id),
  CONSTRAINT fk_cr_task         FOREIGN KEY (task_id)                  REFERENCES tasks (id),
  CONSTRAINT fk_cr_work_request FOREIGN KEY (work_request_id)          REFERENCES work_requests (id),
  CONSTRAINT fk_cr_revision     FOREIGN KEY (revision_id)              REFERENCES task_revisions (id),
  CONSTRAINT fk_cr_parent       FOREIGN KEY (parent_change_request_id) REFERENCES change_requests (id),
  CONSTRAINT fk_cr_requested_by FOREIGN KEY (requested_by)             REFERENCES users (id),
  CONSTRAINT fk_cr_accepted_by  FOREIGN KEY (accepted_by)              REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: issue_assignments';

CREATE TABLE IF NOT EXISTS change_request_types (
  change_request_id INT UNSIGNED NOT NULL,
  change_type_id    INT UNSIGNED NOT NULL,
  created_at        DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (change_request_id, change_type_id),
  KEY ix_crt_change_type (change_type_id),
  CONSTRAINT fk_crt_change_request FOREIGN KEY (change_request_id) REFERENCES change_requests (id),
  CONSTRAINT fk_crt_change_type    FOREIGN KEY (change_type_id)    REFERENCES change_types (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: issue_assignment_types';

-- Who works on a task in a given revision. Rows are never deleted:
-- reassignment ends the old row (released_*) and inserts a new one.
CREATE TABLE IF NOT EXISTS task_assignments (
  id              INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id       INT UNSIGNED NOT NULL,
  task_id         INT UNSIGNED NOT NULL,
  revision_id     INT UNSIGNED NOT NULL,
  assignee_user_id INT UNSIGNED NOT NULL,
  assignment_role ENUM('artist','delegated_manager') NOT NULL DEFAULT 'artist',
  status          ENUM('PENDING','ACCEPTED','DECLINED','RELEASED','COMPLETED') NOT NULL DEFAULT 'PENDING',
  assigned_by     INT UNSIGNED NULL,
  assigned_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  accepted_at     DATETIME(3)  NULL,
  declined_at     DATETIME(3)  NULL,
  decline_reason  VARCHAR(500) NULL,
  released_at     DATETIME(3)  NULL,
  released_by     INT UNSIGNED NULL,
  release_reason  VARCHAR(500) NULL,
  handover_id     INT UNSIGNED NULL,
  active_key      TINYINT(1) AS (IF(status IN ('PENDING','ACCEPTED'), 1, NULL)) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uq_task_assignments_active (revision_id, assignee_user_id, active_key),
  KEY ix_ta_assignee (assignee_user_id, status),
  KEY ix_ta_task (task_id, revision_id, status),
  CONSTRAINT fk_ta_tenant      FOREIGN KEY (tenant_id)        REFERENCES tenants (id),
  CONSTRAINT fk_ta_task        FOREIGN KEY (task_id)          REFERENCES tasks (id),
  CONSTRAINT fk_ta_revision    FOREIGN KEY (revision_id)      REFERENCES task_revisions (id),
  CONSTRAINT fk_ta_assignee    FOREIGN KEY (assignee_user_id) REFERENCES users (id),
  CONSTRAINT fk_ta_assigned_by FOREIGN KEY (assigned_by)      REFERENCES users (id),
  CONSTRAINT fk_ta_released_by FOREIGN KEY (released_by)      REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: task_assignments + issue_user_assignments';

-- Artist deliverable hand-ins. IMMUTABLE (trigger in 011).
CREATE TABLE IF NOT EXISTS submissions (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id        INT UNSIGNED NOT NULL,
  public_id        CHAR(36)     NOT NULL,
  task_id          INT UNSIGNED NOT NULL,
  revision_id      INT UNSIGNED NOT NULL,
  work_request_id  INT UNSIGNED NOT NULL COMMENT 'Denormalized for scope filtering',
  submission_no    SMALLINT UNSIGNED NOT NULL COMMENT '1,2,3 within the revision (manager rework)',
  version_label    VARCHAR(20)  NOT NULL COMMENT 'e.g. R2.S1 shown in UI',
  submitted_by     INT UNSIGNED NOT NULL,
  comments         TEXT         NULL,
  link             VARCHAR(500) NULL,
  submitted_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  idempotency_key  VARCHAR(100) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_submissions_public_id (public_id),
  UNIQUE KEY uq_submissions_no (revision_id, submission_no),
  UNIQUE KEY uq_submissions_idem (task_id, idempotency_key),
  KEY ix_submissions_task (task_id, submitted_at),
  KEY ix_submissions_work_request (work_request_id),
  KEY ix_submissions_submitter (submitted_by, submitted_at),
  CONSTRAINT fk_sub_tenant       FOREIGN KEY (tenant_id)       REFERENCES tenants (id),
  CONSTRAINT fk_sub_task         FOREIGN KEY (task_id)         REFERENCES tasks (id),
  CONSTRAINT fk_sub_revision     FOREIGN KEY (revision_id)     REFERENCES task_revisions (id),
  CONSTRAINT fk_sub_work_request FOREIGN KEY (work_request_id) REFERENCES work_requests (id),
  CONSTRAINT fk_sub_submitted_by FOREIGN KEY (submitted_by)    REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='New: versioned submissions (legacy overwrote tasks columns)';

ALTER TABLE tasks
  ADD CONSTRAINT fk_tasks_current_submission FOREIGN KEY (current_submission_id) REFERENCES submissions (id);

-- Metrics reported with a submission (replaces 15 fixed legacy columns)
CREATE TABLE IF NOT EXISTS submission_metrics (
  submission_id BIGINT UNSIGNED NOT NULL,
  metric_id     INT UNSIGNED    NOT NULL,
  value_num     DECIMAL(14,2)   NOT NULL DEFAULT 0,
  PRIMARY KEY (submission_id, metric_id),
  KEY ix_submission_metrics_metric (metric_id),
  CONSTRAINT fk_sm_submission FOREIGN KEY (submission_id) REFERENCES submissions (id),
  CONSTRAINT fk_sm_metric     FOREIGN KEY (metric_id)     REFERENCES metric_definitions (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Manager / PMT decisions. IMMUTABLE. One decision per submission per stage.
CREATE TABLE IF NOT EXISTS review_decisions (
  id                 BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id          INT UNSIGNED NOT NULL,
  task_id            INT UNSIGNED NOT NULL,
  revision_id        INT UNSIGNED NOT NULL,
  submission_id      BIGINT UNSIGNED NOT NULL,
  work_request_id    INT UNSIGNED NOT NULL,
  stage              ENUM('manager','pmt') NOT NULL,
  decision           ENUM('approved','rejected','changes_requested') NOT NULL,
  reason             TEXT         NULL,
  reviewer_user_id   INT UNSIGNED NOT NULL,
  reviewer_role_code VARCHAR(50)  NULL COMMENT 'Effective role at decision time',
  change_request_id  INT UNSIGNED NULL COMMENT 'Set when PMT decision opened a change request',
  idempotency_key    VARCHAR(100) NULL,
  share_link         TINYINT(1)   NULL COMMENT 'Manager approval: link sent to the PMT (item 25); NULL = old row, shared',
  share_note         TINYINT(1)   NULL COMMENT 'Manager approval: artist note sent to the PMT (item 25); NULL = old row, shared',
  decided_at         DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_review_once_per_stage (submission_id, stage),
  KEY ix_rd_task (task_id, decided_at),
  KEY ix_rd_reviewer (reviewer_user_id, decided_at),
  KEY ix_rd_work_request (work_request_id),
  CONSTRAINT ck_rd_stage_decision CHECK ((stage = 'manager' AND decision IN ('approved','rejected'))
                                      OR (stage = 'pmt' AND decision IN ('approved','changes_requested'))),
  CONSTRAINT ck_rd_reason CHECK (decision = 'approved' OR CHAR_LENGTH(TRIM(IFNULL(reason, ''))) > 0),
  CONSTRAINT fk_rd_tenant         FOREIGN KEY (tenant_id)         REFERENCES tenants (id),
  CONSTRAINT fk_rd_task           FOREIGN KEY (task_id)           REFERENCES tasks (id),
  CONSTRAINT fk_rd_revision       FOREIGN KEY (revision_id)       REFERENCES task_revisions (id),
  CONSTRAINT fk_rd_submission     FOREIGN KEY (submission_id)     REFERENCES submissions (id),
  CONSTRAINT fk_rd_work_request   FOREIGN KEY (work_request_id)   REFERENCES work_requests (id),
  CONSTRAINT fk_rd_reviewer       FOREIGN KEY (reviewer_user_id)  REFERENCES users (id),
  CONSTRAINT fk_rd_change_request FOREIGN KEY (change_request_id) REFERENCES change_requests (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: task_review_history (+ review/review_stage columns)';

-- Every status change of every workflow entity. APPEND-ONLY.
-- No FKs on purpose: history must survive anything and inserts stay cheap.
CREATE TABLE IF NOT EXISTS status_history (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id        INT UNSIGNED NOT NULL,
  entity_type      ENUM('work_request','task','change_request','task_assignment','task_revision',
                        'handover','master_data_request','leave','user') NOT NULL,
  entity_id        BIGINT UNSIGNED NOT NULL,
  work_request_id  INT UNSIGNED NULL COMMENT 'Scope anchor for visibility',
  task_id          INT UNSIGNED NULL,
  division_id      INT UNSIGNED NULL COMMENT 'Handling division at the time',
  from_status      VARCHAR(40)  NULL,
  to_status        VARCHAR(40)  NOT NULL,
  transition_code  VARCHAR(50)  NOT NULL,
  actor_user_id    INT UNSIGNED NULL COMMENT 'NULL = system/scheduler',
  actor_type       ENUM('user','system','scheduler','migration') NOT NULL DEFAULT 'user',
  actor_role_code  VARCHAR(50)  NULL,
  actor_scope_type VARCHAR(20)  NULL,
  actor_scope_id   INT UNSIGNED NULL,
  reason           TEXT         NULL,
  metadata         JSON         NULL,
  correlation_id   CHAR(36)     NULL,
  source           ENUM('app','migration') NOT NULL DEFAULT 'app',
  occurred_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_sh_entity (entity_type, entity_id, occurred_at),
  KEY ix_sh_work_request (work_request_id, occurred_at),
  KEY ix_sh_task (task_id, occurred_at),
  KEY ix_sh_actor (actor_user_id, occurred_at),
  KEY ix_sh_division (tenant_id, division_id, occurred_at),
  KEY ix_sh_correlation (correlation_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Workflow transition log (append-only)';

-- ---------------------------------------------------------------------
-- Manager succession / handover (requirement 4)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS handovers (
  id                   INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id            INT UNSIGNED NOT NULL,
  public_id            CHAR(36)     NOT NULL,
  from_user_id         INT UNSIGNED NOT NULL,
  to_user_id           INT UNSIGNED NOT NULL,
  scope_type           ENUM('tenant','department','division','project') NOT NULL DEFAULT 'division',
  scope_id             INT UNSIGNED NOT NULL DEFAULT 0,
  reason               VARCHAR(500) NOT NULL,
  revoke_source_access TINYINT(1)   NOT NULL DEFAULT 1,
  status               ENUM('DRAFT','COMPLETED','CANCELLED') NOT NULL DEFAULT 'DRAFT',
  items_total          INT UNSIGNED NOT NULL DEFAULT 0,
  items_transferred    INT UNSIGNED NOT NULL DEFAULT 0,
  initiated_by         INT UNSIGNED NOT NULL,
  completed_by         INT UNSIGNED NULL,
  created_at           DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  completed_at         DATETIME(3)  NULL,
  cancelled_at         DATETIME(3)  NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_handovers_public_id (public_id),
  KEY ix_handovers_from (from_user_id, status),
  KEY ix_handovers_to (to_user_id, status),
  CONSTRAINT ck_handovers_users CHECK (from_user_id <> to_user_id),
  CONSTRAINT fk_ho_tenant       FOREIGN KEY (tenant_id)    REFERENCES tenants (id),
  CONSTRAINT fk_ho_from         FOREIGN KEY (from_user_id) REFERENCES users (id),
  CONSTRAINT fk_ho_to           FOREIGN KEY (to_user_id)   REFERENCES users (id),
  CONSTRAINT fk_ho_initiated_by FOREIGN KEY (initiated_by) REFERENCES users (id),
  CONSTRAINT fk_ho_completed_by FOREIGN KEY (completed_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='New: audited transfer of pending responsibilities';

CREATE TABLE IF NOT EXISTS handover_items (
  id                INT UNSIGNED NOT NULL AUTO_INCREMENT,
  handover_id       INT UNSIGNED NOT NULL,
  item_type         ENUM('work_request_manager','task_responsibility','task_assignment','change_request') NOT NULL,
  work_request_id   INT UNSIGNED NULL,
  task_id           INT UNSIGNED NULL,
  change_request_id INT UNSIGNED NULL,
  source_row_id     INT UNSIGNED NULL COMMENT 'work_request_managers.id / task_assignments.id that was released',
  new_row_id        INT UNSIGNED NULL COMMENT 'Row created for the new owner',
  status            ENUM('PENDING','TRANSFERRED','SKIPPED') NOT NULL DEFAULT 'PENDING',
  note              VARCHAR(255) NULL,
  processed_at      DATETIME(3)  NULL,
  PRIMARY KEY (id),
  KEY ix_hi_handover (handover_id, status),
  KEY ix_hi_task (task_id),
  KEY ix_hi_work_request (work_request_id),
  CONSTRAINT fk_hi_handover       FOREIGN KEY (handover_id)       REFERENCES handovers (id),
  CONSTRAINT fk_hi_work_request   FOREIGN KEY (work_request_id)   REFERENCES work_requests (id),
  CONSTRAINT fk_hi_task           FOREIGN KEY (task_id)           REFERENCES tasks (id),
  CONSTRAINT fk_hi_change_request FOREIGN KEY (change_request_id) REFERENCES change_requests (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE work_request_managers
  ADD CONSTRAINT fk_wrm_handover FOREIGN KEY (handover_id) REFERENCES handovers (id);
ALTER TABLE task_assignments
  ADD CONSTRAINT fk_ta_handover FOREIGN KEY (handover_id) REFERENCES handovers (id);
ALTER TABLE user_role_scopes
  ADD CONSTRAINT fk_urs_handover FOREIGN KEY (handover_id) REFERENCES handovers (id);
