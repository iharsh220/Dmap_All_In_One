-- =====================================================================
-- 004_workflow_definitions.sql - state machine (requirement 3)
-- The API reads these rows; a transition that is not here is refused
-- and logged as SECURITY.INVALID_TRANSITION.
-- Idempotent (states upsert; transitions replaced).
-- =====================================================================
SET NAMES utf8mb4;

-- ------------------------------------------------------------- states
INSERT INTO workflow_states (entity_type, code, label, is_initial, is_terminal, waiting_on, badge_color, sort_order) VALUES
 ('work_request','DRAFT',             'Draft',              1,0,'pmt',    'gray',   10),
 ('work_request','REQUESTED',         'Requested',          1,0,'manager','blue',   20),
 ('work_request','DEFERRED',          'Deferred to PMT',    0,0,'pmt',    'amber',  30),
 ('work_request','MANAGER_ACCEPTED',  'Accepted',           0,0,'manager','indigo', 40),
 ('work_request','IN_PROGRESS',       'In progress',        0,0,'none',   'violet', 50),
 ('work_request','COMPLETED',         'Completed',          0,1,'none',   'green',  60),
 ('work_request','REJECTED',          'Rejected',           0,1,'none',   'red',    70),
 ('work_request','CANCELLED',         'Cancelled',          0,1,'none',   'gray',   80),

 ('task','UNASSIGNED',        'Unassigned',               1,0,'manager','gray',   10),
 ('task','ASSIGNED',          'Assigned',                 1,0,'artist', 'blue',   20),
 ('task','ARTIST_ACCEPTED',   'Accepted by artist',       0,0,'artist', 'indigo', 30),
 ('task','IN_PROGRESS',       'In progress',              0,0,'artist', 'violet', 40),
 ('task','MANAGER_REVIEW',    'Manager review',           0,0,'manager','amber',  50),
 ('task','MANAGER_REWORK',    'Rework (manager)',         0,0,'artist', 'orange', 60),
 ('task','PMT_REVIEW',        'PMT review',               0,0,'pmt',    'amber',  70),
 ('task','CHANGES_REQUESTED', 'Changes requested',        0,0,'manager','orange', 80),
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
DELETE FROM workflow_transitions;

INSERT INTO workflow_transitions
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
 ('work_request','reopen',       'COMPLETED',        'IN_PROGRESS',      NULL,                   'system', 0,'manager',    'WORK_REQUEST.REOPENED',   'Change request on a completed task'),
 ('work_request','cancel',       'DRAFT',            'CANCELLED',        'work_request.cancel',  'pmt',    1,'all_parties','WORK_REQUEST.CANCELLED',  NULL),
 ('work_request','cancel',       'REQUESTED',        'CANCELLED',        'work_request.cancel',  'pmt',    1,'all_parties','WORK_REQUEST.CANCELLED',  NULL),
 ('work_request','cancel',       'DEFERRED',         'CANCELLED',        'work_request.cancel',  'pmt',    1,'all_parties','WORK_REQUEST.CANCELLED',  NULL),
 ('work_request','cancel',       'MANAGER_ACCEPTED', 'CANCELLED',        'work_request.cancel',  'pmt',    1,'all_parties','WORK_REQUEST.CANCELLED',  NULL),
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
 ('task','start',           'ARTIST_ACCEPTED',   'IN_PROGRESS',      'task.start',            'artist', 0,'none',       'TASK.STARTED',          NULL),
 ('task','auto_start',      'ARTIST_ACCEPTED',   'IN_PROGRESS',      NULL,                    'system', 0,'none',       'TASK.STARTED',          'Daily 00:01 job when start_date <= today (legacy parity)'),
 ('task','submit',          'IN_PROGRESS',       'MANAGER_REVIEW',   'task.submit',           'artist', 0,'manager',    'TASK.SUBMITTED',        'Creates submission row'),
 ('task','submit',          'MANAGER_REWORK',    'MANAGER_REVIEW',   'task.submit',           'artist', 0,'manager',    'TASK.SUBMITTED',        'Rework => next submission_no'),
 ('task','manager_approve', 'MANAGER_REVIEW',    'PMT_REVIEW',       'review.manager_decide', 'manager',0,'pmt',        'REVIEW.MANAGER_APPROVED',NULL),
 ('task','manager_reject',  'MANAGER_REVIEW',    'MANAGER_REWORK',   'review.manager_decide', 'manager',1,'artist',     'REVIEW.MANAGER_REJECTED',NULL),
 ('task','pmt_approve',     'PMT_REVIEW',        'COMPLETED',        'review.pmt_decide',     'pmt',    0,'all_parties','REVIEW.PMT_APPROVED',   'Final approval'),
 ('task','pmt_request_changes','PMT_REVIEW',     'CHANGES_REQUESTED','review.pmt_decide',     'pmt',    1,'manager',    'REVIEW.PMT_CHANGES_REQUESTED','Opens change request + new revision'),
 ('task','post_completion_change','COMPLETED',   'CHANGES_REQUESTED','change_request.create', 'pmt',    1,'manager',    'CHANGE_REQUEST.CREATED','Legacy: changes raised on completed tasks'),
 ('task','withdraw_change', 'CHANGES_REQUESTED', 'COMPLETED',        'change_request.cancel', 'pmt',    1,'manager',    'CHANGE_REQUEST.CANCELLED','Take back a change asked after completion, before the manager accepts it (user 2026-12-08)'),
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
