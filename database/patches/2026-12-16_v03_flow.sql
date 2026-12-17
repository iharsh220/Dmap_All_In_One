-- =====================================================================
-- D-Map V03 (item 105, version 0.77.0). Patch for a database that is ALREADY IN USE. Run it BEFORE you start the new version.
-- phpMyAdmin > Import (or the SQL tab). It is safe to run it more than once.
-- It ADDS: columns on task_revisions, review_decisions, qc_feedback, raw_file_requests; the table submission_corrections;
--   the role Creative Head with the rights of a manager; 4 log events.
-- It REPLACES: the list of workflow steps (workflow_transitions), the names of the steps, and one trigger on attachments.
-- It changes no user, no project, no task and no file.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. new columns (each ALTER runs only when its column is missing)
SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'task_revisions' AND COLUMN_NAME = 'expected_deadline') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.task_revisions ADD COLUMN expected_deadline DATE NULL COMMENT ''Wished by the project manager for a sister vertical (item 105)'' AFTER deadline, ADD COLUMN first_deadline DATE NULL COMMENT ''The deadline before it was moved the first time; NULL = never moved'' AFTER expected_deadline, ADD COLUMN deadline_moves SMALLINT UNSIGNED NOT NULL DEFAULT 0 COMMENT ''How often the deadline was moved'' AFTER first_deadline, ADD COLUMN tat_days SMALLINT UNSIGNED NULL COMMENT ''Linked work: working days after the work before it is approved'' AFTER deadline_moves', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'review_decisions' AND COLUMN_NAME = 'decision_no') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.review_decisions ADD COLUMN decision_no TINYINT UNSIGNED NOT NULL DEFAULT 1 COMMENT ''2+ = decided again after the change was cancelled (item 105)'' AFTER stage, DROP INDEX uq_review_once_per_stage, ADD UNIQUE KEY uq_review_once_per_stage (submission_id, stage, decision_no)', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'qc_feedback' AND COLUMN_NAME = 'later_count') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.qc_feedback ADD COLUMN later_count SMALLINT UNSIGNED NOT NULL DEFAULT 0 COMMENT ''Pressed "Later" on the pop-up (item 105)'' AFTER asked_at, ADD COLUMN later_at DATETIME(3) NULL AFTER later_count', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

SET @sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'raw_file_requests' AND COLUMN_NAME = 'seen_at') = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.raw_file_requests ADD COLUMN seen_at DATETIME(3) NULL COMMENT ''The requester opened it: leaves My work (item 105)'' AFTER shared_at', 'SELECT 1');
PREPARE st FROM @sql; EXECUTE st; DEALLOCATE PREPARE st;

-- 2. numbers corrected by the approver
CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.submission_corrections (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id       INT UNSIGNED NOT NULL,
  task_id         INT UNSIGNED NOT NULL,
  submission_id   BIGINT UNSIGNED NOT NULL,
  field_code      VARCHAR(60)  NOT NULL COMMENT 'quantity or a metric_definitions.code',
  field_label     VARCHAR(150) NOT NULL,
  old_value       DECIMAL(14,2) NULL,
  new_value       DECIMAL(14,2) NOT NULL,
  reason          VARCHAR(500) NULL,
  corrected_by    INT UNSIGNED NOT NULL,
  corrected_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_subcorr_submission (submission_id, id),
  KEY ix_subcorr_task (task_id),
  CONSTRAINT fk_subcorr_tenant     FOREIGN KEY (tenant_id)     REFERENCES alembicdigilabs_Digi_dmap_revamp.tenants (id),
  CONSTRAINT fk_subcorr_task       FOREIGN KEY (task_id)       REFERENCES alembicdigilabs_Digi_dmap_revamp.tasks (id),
  CONSTRAINT fk_subcorr_submission FOREIGN KEY (submission_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.submissions (id),
  CONSTRAINT fk_subcorr_user       FOREIGN KEY (corrected_by)  REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Item 105: numbers corrected by the approver (the last row per field counts)';

-- 3. a file uploaded before "Send work" gets its delivery once, then it is locked as before
DELIMITER $$
DROP TRIGGER IF EXISTS alembicdigilabs_Digi_dmap_revamp.trg_attachments_bu $$
CREATE TRIGGER alembicdigilabs_Digi_dmap_revamp.trg_attachments_bu BEFORE UPDATE ON alembicdigilabs_Digi_dmap_revamp.attachments FOR EACH ROW
BEGIN
  IF OLD.upload_status = 'UPLOADED' AND (
       NOT (OLD.storage_key <=> NEW.storage_key)
    OR NOT (OLD.checksum_sha256 <=> NEW.checksum_sha256)
    OR NOT (OLD.original_name <=> NEW.original_name)
    OR NOT (OLD.work_request_id <=> NEW.work_request_id)
    OR (OLD.submission_id IS NOT NULL AND NOT (OLD.submission_id <=> NEW.submission_id))) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'uploaded file identity is immutable; upload a new attachment';
  END IF;
END $$
DELIMITER ;

-- 4. log events
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('TASK.DEADLINE_CHANGED',         'TASK', 'Deadline of a task / change moved, with the reason (item 105)', 'notice', 'audit_logs', 0, 1),
 ('SUBMISSION.CORRECTED',          'TASK', 'The approver corrected a number of the submitted work (item 105)', 'notice', 'audit_logs', 0, 1),
 ('QC.LATER',                      'TASK', 'QC pop-up closed with "Later" (item 105)',          'info',    'audit_logs', 0, 0),
 ('RAW_FILE.OPENED',               'TASK', 'The requester opened the raw file (item 105)',      'info',    'audit_logs', 0, 0)
ON DUPLICATE KEY UPDATE category = VALUES(category), description = VALUES(description),
  severity = VALUES(severity), log_table = VALUES(log_table), is_sensitive = VALUES(is_sensitive), notify = VALUES(notify);

-- 5. role Creative Head = the rights of a manager, in every vertical
INSERT INTO alembicdigilabs_Digi_dmap_revamp.roles (tenant_id, code, name, description, is_system, allowed_scope_types, priority)
SELECT NULL, 'CREATIVE_HEAD', 'Creative Head', 'Manager rights in all verticals (item 105)', 1, 'tenant', 15 FROM DUAL
 WHERE NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.roles WHERE tenant_id IS NULL AND code = 'CREATIVE_HEAD');
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.role_permissions (role_id, permission_id)
SELECT h.id, rp.permission_id FROM alembicdigilabs_Digi_dmap_revamp.roles h JOIN alembicdigilabs_Digi_dmap_revamp.roles m ON m.tenant_id IS NULL AND m.code = 'MANAGER'
  JOIN alembicdigilabs_Digi_dmap_revamp.role_permissions rp ON rp.role_id = m.id WHERE h.tenant_id IS NULL AND h.code = 'CREATIVE_HEAD';

-- 6. names of the steps + the allowed steps (all or nothing)
START TRANSACTION;
INSERT INTO alembicdigilabs_Digi_dmap_revamp.workflow_states (entity_type, code, label, is_initial, is_terminal, waiting_on, badge_color, sort_order) VALUES
 ('work_request','DRAFT',             'Draft',              1,0,'pmt',    'gray',   10),
 ('work_request','REQUESTED',         'Waiting for manager',          1,0,'manager','blue',   20),
 ('work_request','DEFERRED',          'More details needed',    0,0,'pmt',    'amber',  30),
 ('work_request','MANAGER_ACCEPTED',  'Accepted',           0,0,'manager','indigo', 40),
 ('work_request','IN_PROGRESS',       'Work going on',        0,0,'none',   'violet', 50),
 ('work_request','ON_HOLD',           'On hold',            0,0,'manager','amber',  55),
 ('work_request','COMPLETED',         'Completed',          0,1,'none',   'green',  60),
 ('work_request','REJECTED',          'Not accepted',           0,1,'none',   'red',    70),
 ('work_request','CANCELLED',         'Cancelled',          0,1,'none',   'gray',   80),

 ('task','UNASSIGNED',        'Nobody chosen yet',               1,0,'manager','gray',   10),
 ('task','ASSIGNED',          'Given',                 1,0,'artist', 'blue',   20),
 ('task','ARTIST_ACCEPTED',   'Accepted',       0,0,'artist', 'indigo', 30),
 ('task','IN_PROGRESS',       'Work going on',              0,0,'artist', 'violet', 40),
 ('task','MANAGER_REVIEW',    'Manager is checking',           0,0,'manager','amber',  50),
 ('task','MANAGER_REWORK',    'To be fixed',         0,0,'artist', 'orange', 60),
 ('task','PMT_REVIEW',        'Requester is checking',               0,0,'pmt',    'amber',  70),
 ('task','CHANGES_REQUESTED', 'Change asked',        0,0,'manager','orange', 80),
 ('task','CHANGE_ACCEPTED',   'Change accepted',          0,0,'manager','indigo', 90),
 ('task','ON_HOLD',           'On hold',                  0,0,'none',   'gray',  100),
 ('task','COMPLETED',         'Completed',                0,1,'none',   'green', 110),
 ('task','CANCELLED',         'Cancelled',                0,1,'none',   'gray',  120),

 ('change_request','OPEN',        'Open',           1,0,'manager','blue',   10),
 ('change_request','ACCEPTED',    'Accepted',       0,0,'manager','indigo', 20),
 ('change_request','IN_PROGRESS', 'In progress',    0,0,'artist', 'violet', 30),
 ('change_request','RESOLVED',    'Resolved',       0,1,'none',   'green',  40),
 ('change_request','REJECTED',    'Rejected',       0,1,'none',   'red',    50),
 ('change_request','CANCELLED',   'Cancelled',      0,1,'none',   'gray',   60)
ON DUPLICATE KEY UPDATE label = VALUES(label), is_initial = VALUES(is_initial), is_terminal = VALUES(is_terminal),
  waiting_on = VALUES(waiting_on), badge_color = VALUES(badge_color), sort_order = VALUES(sort_order);

-- -------------------------------------------------------- transitions
DELETE FROM alembicdigilabs_Digi_dmap_revamp.workflow_transitions;

INSERT INTO alembicdigilabs_Digi_dmap_revamp.workflow_transitions
 (entity_type, transition_code, from_state, to_state, permission_code, actor_kind, requires_reason, notify_target, audit_event_code, description) VALUES
-- work request ---------------------------------------------------------
 ('work_request','save_draft',   NULL,               'DRAFT',            'work_request.create',  'pmt',    0,'none',       'WORK_REQUEST.DRAFT_SAVED','PMT saves without sending'),
 ('work_request','create',       NULL,               'REQUESTED',        'work_request.create',  'pmt',    0,'manager',    'WORK_REQUEST.CREATED',    'PMT raises request; routed to handling division managers'),
 ('work_request','submit_draft', 'DRAFT',            'REQUESTED',        'work_request.create',  'pmt',    0,'manager',    'WORK_REQUEST.SUBMITTED',  NULL),
 ('work_request','accept',       'REQUESTED',        'MANAGER_ACCEPTED', 'work_request.accept',  'manager',0,'pmt',        'WORK_REQUEST.ACCEPTED',   NULL),
 ('work_request','defer',        'REQUESTED',        'DEFERRED',         'work_request.defer',   'manager',1,'pmt',        'WORK_REQUEST.DEFERRED',   'Insufficient details / wrong request type'),
 ('work_request','resubmit',     'DEFERRED',         'REQUESTED',        'work_request.resubmit','pmt',    0,'manager',    'WORK_REQUEST.RESUBMITTED',NULL),
 ('work_request','reject',       'REQUESTED',        'REJECTED',         'work_request.reject',  'manager',1,'pmt',        'WORK_REQUEST.REJECTED',   NULL),
 ('work_request','start',        'MANAGER_ACCEPTED', 'IN_PROGRESS',      NULL,                   'system', 0,'none',       'WORK_REQUEST.STARTED',    'When the first task is created'),
 ('work_request','complete',     'IN_PROGRESS',      'COMPLETED',        NULL,                   'system', 0,'pmt',        'WORK_REQUEST.COMPLETED',  'When every non-cancelled task is COMPLETED'),
 ('work_request','manager_reopen','COMPLETED',       'IN_PROGRESS',      'task.create',          'manager',1,'pmt',        'WORK_REQUEST.REOPENED',   'Manager / Creative Lead reopens a completed project, or adds a task to it (item 97); the PMT is told'),
 ('work_request','reopen',       'COMPLETED',        'IN_PROGRESS',      NULL,                   'system', 0,'manager',    'WORK_REQUEST.REOPENED',   'Change request on a completed task'),
 ('work_request','cancel',       'DRAFT',            'CANCELLED',        'work_request.cancel',  'pmt',    1,'all_parties','WORK_REQUEST.CANCELLED',  NULL),
 ('work_request','cancel',       'REQUESTED',        'CANCELLED',        'work_request.cancel',  'pmt',    1,'all_parties','WORK_REQUEST.CANCELLED',  NULL),
 ('work_request','cancel',       'DEFERRED',         'CANCELLED',        'work_request.cancel',  'pmt',    1,'all_parties','WORK_REQUEST.CANCELLED',  NULL),
 ('work_request','cancel',       'MANAGER_ACCEPTED', 'CANCELLED',        'work_request.cancel',  'pmt',    1,'all_parties','WORK_REQUEST.CANCELLED',  NULL),
 ('work_request','hold',         'MANAGER_ACCEPTED', 'ON_HOLD',          'task.hold',            'manager',1,'all_parties','WORK_REQUEST.HELD',       'Holds every open task too (item 45)'),
 ('work_request','hold',         'IN_PROGRESS',      'ON_HOLD',          'task.hold',            'manager',1,'all_parties','WORK_REQUEST.HELD',       'Holds every open task too (item 45)'),
 ('work_request','resume',       'ON_HOLD',          'MANAGER_ACCEPTED', 'task.hold',            'manager',0,'all_parties','WORK_REQUEST.RESUMED',    'to = status_before_hold; resumes the tasks the hold stopped'),
 ('work_request','resume',       'ON_HOLD',          'IN_PROGRESS',      'task.hold',            'manager',0,'all_parties','WORK_REQUEST.RESUMED',    'to = status_before_hold; resumes the tasks the hold stopped'),
 ('work_request','keep_hold',    'ON_HOLD',          'ON_HOLD',          'task.hold',            'manager',1,'all_parties','WORK_REQUEST.HOLD_EXTENDED','Keep on hold after the 30-day check (max 3 times, item 45)'),
 ('work_request','cancel',       'ON_HOLD',          'CANCELLED',        'work_request.cancel',  'manager',1,'all_parties','WORK_REQUEST.CANCELLED',  'Cancels open tasks too'),
 ('work_request','cancel',       'IN_PROGRESS',      'CANCELLED',        'work_request.cancel',  'pmt',    1,'all_parties','WORK_REQUEST.CANCELLED',  'Cancels open tasks too (legacy projectCancellationService - verify)'),
-- task -----------------------------------------------------------------
 ('task','create_unassigned', NULL,              'UNASSIGNED',       'task.create',           'manager',0,'none',       'TASK.DRAFT_CREATED',    NULL),
 ('task','create_assign',   NULL,                'ASSIGNED',         'task.create',           'manager',0,'artist',     'TASK.ASSIGNED',         'Create + assign in one step'),
 ('task','assign',          'UNASSIGNED',        'ASSIGNED',         'task.assign',           'manager',0,'artist',     'TASK.ASSIGNED',         NULL),
 ('task','artist_accept',   'ASSIGNED',          'ARTIST_ACCEPTED',  'task.accept',           'artist', 0,'manager',    'TASK.ACCEPTED',         NULL),
 ('task','artist_decline',  'ASSIGNED',          'UNASSIGNED',       'task.decline',          'artist', 1,'manager',    'TASK.DECLINED',         NULL),
 ('task','reassign',        'ASSIGNED',          'ASSIGNED',         'task.reassign',         'manager',1,'artist',     'TASK.REASSIGNED',       NULL),
 ('task','reassign',        'ARTIST_ACCEPTED',   'ASSIGNED',         'task.reassign',         'manager',1,'artist',     'TASK.REASSIGNED',       NULL),
 ('task','reassign',        'IN_PROGRESS',       'ASSIGNED',         'task.reassign',         'manager',1,'artist',     'TASK.REASSIGNED',       NULL),
 ('task','reassign',        'MANAGER_REWORK',    'ASSIGNED',         'task.reassign',         'manager',1,'artist',     'TASK.REASSIGNED',       NULL),
 ('task','start',           'ARTIST_ACCEPTED',   'IN_PROGRESS',      'task.start',            'artist', 0,'all_parties','TASK.STARTED',          NULL),
 ('task','auto_start',      'ARTIST_ACCEPTED',   'IN_PROGRESS',      NULL,                    'system', 0,'all_parties','TASK.STARTED',          'Daily 00:01 job when start_date <= today (legacy parity)'),
 ('task','submit',          'IN_PROGRESS',       'MANAGER_REVIEW',   'task.submit',           'artist', 0,'manager',    'TASK.SUBMITTED',        'Creates submission row'),
 ('task','submit',          'MANAGER_REWORK',    'MANAGER_REVIEW',   'task.submit',           'artist', 0,'manager',    'TASK.SUBMITTED',        'Rework => next submission_no'),
 ('task','manager_approve', 'MANAGER_REVIEW',    'PMT_REVIEW',       'review.manager_decide', 'manager',0,'pmt',        'REVIEW.MANAGER_APPROVED',NULL),
 ('task','manager_reject',  'MANAGER_REVIEW',    'MANAGER_REWORK',   'review.manager_decide', 'manager',1,'artist',     'REVIEW.MANAGER_REJECTED',NULL),
 ('task','pmt_approve',     'PMT_REVIEW',        'COMPLETED',        'review.pmt_decide',     'pmt',    0,'all_parties','REVIEW.PMT_APPROVED',   'Final approval'),
 ('task','pmt_request_changes','PMT_REVIEW',     'CHANGES_REQUESTED','review.pmt_decide',     'pmt',    1,'manager',    'REVIEW.PMT_CHANGES_REQUESTED','Opens change request + new revision'),
 ('task','post_completion_change','COMPLETED',   'CHANGES_REQUESTED','change_request.create', 'pmt',    1,'manager',    'CHANGE_REQUEST.CREATED','Legacy: changes raised on completed tasks'),
 ('task','withdraw_change', 'CHANGES_REQUESTED', 'COMPLETED', 'change_request.cancel', 'pmt', 1,'manager', 'CHANGE_REQUEST.CANCELLED','Cancel a change until the artist starts (item 105, C5)'),
 ('task','withdraw_change', 'CHANGES_REQUESTED', 'PMT_REVIEW', 'change_request.cancel', 'pmt', 1,'manager', 'CHANGE_REQUEST.CANCELLED','Cancel a change until the artist starts (item 105, C5)'),
 ('task','withdraw_change', 'CHANGE_ACCEPTED', 'COMPLETED', 'change_request.cancel', 'pmt', 1,'manager', 'CHANGE_REQUEST.CANCELLED','Cancel a change until the artist starts (item 105, C5)'),
 ('task','withdraw_change', 'CHANGE_ACCEPTED', 'PMT_REVIEW', 'change_request.cancel', 'pmt', 1,'manager', 'CHANGE_REQUEST.CANCELLED','Cancel a change until the artist starts (item 105, C5)'),
 ('task','withdraw_change', 'ASSIGNED', 'COMPLETED', 'change_request.cancel', 'pmt', 1,'manager', 'CHANGE_REQUEST.CANCELLED','Cancel a change until the artist starts (item 105, C5)'),
 ('task','withdraw_change', 'ASSIGNED', 'PMT_REVIEW', 'change_request.cancel', 'pmt', 1,'manager', 'CHANGE_REQUEST.CANCELLED','Cancel a change until the artist starts (item 105, C5)'),
 ('task','withdraw_change', 'ARTIST_ACCEPTED', 'COMPLETED', 'change_request.cancel', 'pmt', 1,'manager', 'CHANGE_REQUEST.CANCELLED','Cancel a change until the artist starts (item 105, C5)'),
 ('task','withdraw_change', 'ARTIST_ACCEPTED', 'PMT_REVIEW', 'change_request.cancel', 'pmt', 1,'manager', 'CHANGE_REQUEST.CANCELLED','Cancel a change until the artist starts (item 105, C5)'),
 ('task','pmt_hold', 'PMT_REVIEW', 'ON_HOLD', 'change_request.cancel', 'pmt', 1,'manager', 'TASK.HELD','The requester puts a delivered task on hold (item 105, C6)'),
 ('task','pmt_resume', 'ON_HOLD', 'PMT_REVIEW', 'change_request.cancel', 'pmt', 0,'manager', 'TASK.RESUMED','The requester resumes a task they put on hold (item 105, C6)'),
 ('task','pmt_hold', 'COMPLETED', 'ON_HOLD', 'change_request.cancel', 'pmt', 1,'manager', 'TASK.HELD','The requester puts a delivered task on hold (item 105, C6)'),
 ('task','pmt_resume', 'ON_HOLD', 'COMPLETED', 'change_request.cancel', 'pmt', 0,'manager', 'TASK.RESUMED','The requester resumes a task they put on hold (item 105, C6)'),
 ('task','resume', 'ON_HOLD', 'COMPLETED', 'task.hold', 'manager', 0,'all_parties', 'TASK.RESUMED','to = status_before_hold (held by the requester, item 105)'),
 ('task','delegate', 'CHANGES_REQUESTED', 'CHANGES_REQUESTED', 'task.assign', 'manager', 0,'none', 'TASK.DELEGATED','Send a new change to a sister vertical (item 105)'),
 ('task','give_back', 'CHANGES_REQUESTED', 'CHANGES_REQUESTED', 'task.assign', 'manager', 0,'none', 'TASK.GIVEN_BACK','New change back to the project team (item 105)'),
 ('task','delegate',        'UNASSIGNED',        'UNASSIGNED',       'task.assign',           'manager',0,'none',       'TASK.DELEGATED',        'Give the task to a manager of another division (item 26)'),
 ('task','delegate',        'ASSIGNED',          'UNASSIGNED',       'task.assign',           'manager',0,'none',       'TASK.DELEGATED',        'Give the task to a manager of another division (item 26)'),
 ('task','delegate',        'CHANGE_ACCEPTED',   'CHANGE_ACCEPTED',  'task.assign',           'manager',0,'none',       'TASK.DELEGATED',        'Give the change to a manager of another division (item 26)'),
 ('task','give_back',       'UNASSIGNED',        'UNASSIGNED',       'task.assign',           'manager',0,'none',       'TASK.GIVEN_BACK',       'Delegated task back to the project team (item 26)'),
 ('task','give_back',       'ASSIGNED',          'UNASSIGNED',       'task.assign',           'manager',0,'none',       'TASK.GIVEN_BACK',       'Delegated task back to the project team (item 26)'),
 ('task','give_back',       'CHANGE_ACCEPTED',   'CHANGE_ACCEPTED',  'task.assign',           'manager',0,'none',       'TASK.GIVEN_BACK',       'Delegated task back to the project team (item 26)'),
 ('task','accept_change',   'CHANGES_REQUESTED', 'CHANGE_ACCEPTED',  'change_request.accept', 'manager',0,'pmt',        'CHANGE_REQUEST.ACCEPTED',NULL),
 ('task','assign_change',   'CHANGE_ACCEPTED',   'ASSIGNED',         'task.assign',           'manager',0,'artist',     'TASK.ASSIGNED',         'Same or different artist'),
 ('task','hold',            'UNASSIGNED',        'ON_HOLD',          'task.hold',             'manager',1,'all_parties','TASK.HELD',             NULL),
 ('task','hold',            'ASSIGNED',          'ON_HOLD',          'task.hold',             'manager',1,'all_parties','TASK.HELD',             NULL),
 ('task','hold',            'ARTIST_ACCEPTED',   'ON_HOLD',          'task.hold',             'manager',1,'all_parties','TASK.HELD',             NULL),
 ('task','hold',            'IN_PROGRESS',       'ON_HOLD',          'task.hold',             'manager',1,'all_parties','TASK.HELD',             NULL),
 ('task','hold',            'MANAGER_REWORK',    'ON_HOLD',          'task.hold',             'manager',1,'all_parties','TASK.HELD',             NULL),
 ('task','hold',            'CHANGE_ACCEPTED',   'ON_HOLD',          'task.hold',             'manager',1,'all_parties','TASK.HELD',             NULL),
 ('task','hold',            'MANAGER_REVIEW',    'ON_HOLD',          'task.hold',             'manager',1,'all_parties','TASK.HELD',             'item 45: project hold stops every open task'),
 ('task','hold',            'PMT_REVIEW',        'ON_HOLD',          'task.hold',             'manager',1,'all_parties','TASK.HELD',             'item 45: project hold stops every open task'),
 ('task','hold',            'CHANGES_REQUESTED', 'ON_HOLD',          'task.hold',             'manager',1,'all_parties','TASK.HELD',             'item 45: project hold stops every open task'),
 ('task','resume',          'ON_HOLD',           'MANAGER_REVIEW',   'task.hold',             'manager',0,'all_parties','TASK.RESUMED',          'to = status_before_hold'),
 ('task','resume',          'ON_HOLD',           'PMT_REVIEW',       'task.hold',             'manager',0,'all_parties','TASK.RESUMED',          'to = status_before_hold'),
 ('task','resume',          'ON_HOLD',           'CHANGES_REQUESTED','task.hold',             'manager',0,'all_parties','TASK.RESUMED',          'to = status_before_hold'),
 ('task','keep_hold',       'ON_HOLD',           'ON_HOLD',          'task.hold',             'manager',1,'all_parties','TASK.HOLD_EXTENDED',    'Keep on hold after the 30-day check (max 3 times, item 45)'),
 ('task','resume',          'ON_HOLD',           'UNASSIGNED',       'task.hold',             'manager',0,'all_parties','TASK.RESUMED',          'to = status_before_hold'),
 ('task','resume',          'ON_HOLD',           'ASSIGNED',         'task.hold',             'manager',0,'all_parties','TASK.RESUMED',          'to = status_before_hold'),
 ('task','resume',          'ON_HOLD',           'ARTIST_ACCEPTED',  'task.hold',             'manager',0,'all_parties','TASK.RESUMED',          'to = status_before_hold'),
 ('task','resume',          'ON_HOLD',           'IN_PROGRESS',      'task.hold',             'manager',0,'all_parties','TASK.RESUMED',          'to = status_before_hold'),
 ('task','resume',          'ON_HOLD',           'MANAGER_REWORK',   'task.hold',             'manager',0,'all_parties','TASK.RESUMED',          'to = status_before_hold'),
 ('task','resume',          'ON_HOLD',           'CHANGE_ACCEPTED',  'task.hold',             'manager',0,'all_parties','TASK.RESUMED',          'to = status_before_hold'),
 ('task','cancel',          'UNASSIGNED',        'CANCELLED',        'task.cancel',           'manager',1,'all_parties','TASK.CANCELLED',        NULL),
 ('task','cancel',          'ASSIGNED',          'CANCELLED',        'task.cancel',           'manager',1,'all_parties','TASK.CANCELLED',        NULL),
 ('task','cancel',          'ARTIST_ACCEPTED',   'CANCELLED',        'task.cancel',           'manager',1,'all_parties','TASK.CANCELLED',        NULL),
 ('task','cancel',          'IN_PROGRESS',       'CANCELLED',        'task.cancel',           'manager',1,'all_parties','TASK.CANCELLED',        NULL),
 ('task','cancel',          'MANAGER_REVIEW',    'CANCELLED',        'task.cancel',           'manager',1,'all_parties','TASK.CANCELLED',        NULL),
 ('task','cancel',          'MANAGER_REWORK',    'CANCELLED',        'task.cancel',           'manager',1,'all_parties','TASK.CANCELLED',        NULL),
 ('task','cancel',          'PMT_REVIEW',        'CANCELLED',        'task.cancel',           'manager',1,'all_parties','TASK.CANCELLED',        NULL),
 ('task','cancel',          'CHANGES_REQUESTED', 'CANCELLED',        'task.cancel',           'manager',1,'all_parties','TASK.CANCELLED',        NULL),
 ('task','cancel',          'CHANGE_ACCEPTED',   'CANCELLED',        'task.cancel',           'manager',1,'all_parties','TASK.CANCELLED',        NULL),
 ('task','cancel',          'ON_HOLD',           'CANCELLED',        'task.cancel',           'manager',1,'all_parties','TASK.CANCELLED',        NULL),
-- change request -------------------------------------------------------
 ('change_request','create',   NULL,          'OPEN',        'change_request.create', 'pmt',    1,'manager',    'CHANGE_REQUEST.CREATED',  NULL),
 ('change_request','accept',   'OPEN',        'ACCEPTED',    'change_request.accept', 'manager',0,'pmt',        'CHANGE_REQUEST.ACCEPTED', NULL),
 ('change_request','reject',   'OPEN',        'REJECTED',    'change_request.accept', 'manager',1,'pmt',        'CHANGE_REQUEST.REJECTED', 'Legacy issue status rejected - confirm allowed'),
 ('change_request','start',    'ACCEPTED',    'IN_PROGRESS', NULL,                    'system', 0,'none',       'CHANGE_REQUEST.STARTED',  'When artist accepts the revision'),
 ('change_request','resolve',  'IN_PROGRESS', 'RESOLVED',    NULL,                    'system', 0,'all_parties','CHANGE_REQUEST.RESOLVED', 'PMT approved or raised the next change'),
 ('change_request','cancel',   'OPEN',        'CANCELLED',   'change_request.cancel', 'pmt',    1,'all_parties','CHANGE_REQUEST.CANCELLED',NULL),
 ('change_request','cancel',   'ACCEPTED',    'CANCELLED',   'change_request.cancel', 'pmt',    1,'all_parties','CHANGE_REQUEST.CANCELLED',NULL),
 ('change_request','cancel',   'IN_PROGRESS', 'CANCELLED',   'change_request.cancel', 'pmt',    1,'all_parties','CHANGE_REQUEST.CANCELLED',NULL);
COMMIT;

-- 7. migration list
INSERT IGNORE INTO alembicdigilabs_Digi_dmap_revamp.schema_migrations (version, checksum, applied_by) VALUES ('migrations/025_v03_flow.sql', 'e71f164085b36fba24575835351600a566b6c5d16b8f67481095f1780cded096', 'phpMyAdmin patch');

-- CHECK: expect columns_added = 8, corrections_table = 1, trigger_ok = 1, events = 4, head_rights_missing = 0, steps = 100, step_names = 27, migration = 1
SELECT
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND ((TABLE_NAME = 'task_revisions' AND COLUMN_NAME IN ('expected_deadline','first_deadline','deadline_moves','tat_days'))
     OR (TABLE_NAME = 'review_decisions' AND COLUMN_NAME = 'decision_no') OR (TABLE_NAME = 'qc_feedback' AND COLUMN_NAME IN ('later_count','later_at')) OR (TABLE_NAME = 'raw_file_requests' AND COLUMN_NAME = 'seen_at'))) AS columns_added,
  (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'submission_corrections') AS corrections_table,
  (SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TRIGGER_NAME = 'trg_attachments_bu' AND ACTION_STATEMENT LIKE '%OLD.submission_id IS NOT NULL%') AS trigger_ok,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code IN ('TASK.DEADLINE_CHANGED','SUBMISSION.CORRECTED','QC.LATER','RAW_FILE.OPENED')) AS events,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.roles m JOIN alembicdigilabs_Digi_dmap_revamp.role_permissions mp ON mp.role_id = m.id JOIN alembicdigilabs_Digi_dmap_revamp.roles h ON h.tenant_id IS NULL AND h.code = 'CREATIVE_HEAD'
     LEFT JOIN alembicdigilabs_Digi_dmap_revamp.role_permissions hp ON hp.role_id = h.id AND hp.permission_id = mp.permission_id WHERE m.tenant_id IS NULL AND m.code = 'MANAGER' AND hp.role_id IS NULL) AS head_rights_missing,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.workflow_transitions) AS steps,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.workflow_states) AS step_names,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.schema_migrations WHERE version = 'migrations/025_v03_flow.sql') AS migration;
