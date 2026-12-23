-- =====================================================================
-- Legacy -> revamp migration, part 99: CHECK ONLY (changes nothing).
-- Run after parts 01-08. Shows three result tables in phpMyAdmin:
--   1. legacy rows vs migrated rows per table (difference should be 0, or explained by issues)
--   2. issue summary (what the admin may want to look at)
--   3. sanity checks: every line should say OK
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
USE alembicdigilabs_Digi_dmap_revamp;

-- 1. counts ------------------------------------------------------------
SELECT x.legacy_table, x.legacy_rows, x.migrated, x.legacy_rows - x.migrated AS difference,
       (SELECT COUNT(*) FROM migration_issues i WHERE i.legacy_table = x.legacy_table AND i.resolution = 'skipped' AND COALESCE(i.field_name, '') <> 'financial_year') AS skipped_reported
  FROM (
    SELECT 'users' legacy_table, (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.users) legacy_rows,
           (SELECT COUNT(*) FROM legacy_id_mappings WHERE legacy_table = 'users') migrated
    UNION ALL SELECT 'sales (field users)', (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.sales),
           (SELECT COUNT(*) FROM legacy_id_mappings WHERE legacy_table = 'sales' AND target_table = 'users')
    -- item 165: legacy rows = only the ones in this financial year's scope (last year's closed projects are not migrated on purpose)
    UNION ALL SELECT 'work_requests', (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.work_requests w WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'work_requests' AND sk.legacy_id = w.id AND sk.target_table = 'skipped_last_fy')),
           (SELECT COUNT(*) FROM legacy_id_mappings WHERE legacy_table = 'work_requests' AND target_table = 'work_requests')
    UNION ALL SELECT 'work_request_managers', (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.work_request_managers m WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'work_requests' AND sk.legacy_id = m.work_request_id AND sk.target_table = 'skipped_last_fy')),
           (SELECT COUNT(*) FROM legacy_id_mappings WHERE legacy_table = 'work_request_managers')
    UNION ALL SELECT 'work_request_deferrals', (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.work_request_deferrals d WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'work_requests' AND sk.legacy_id = d.work_request_id AND sk.target_table = 'skipped_last_fy')),
           (SELECT COUNT(*) FROM legacy_id_mappings WHERE legacy_table = 'work_request_deferrals')
    UNION ALL SELECT 'tasks', (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.tasks t WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'tasks' AND sk.legacy_id = t.id AND sk.target_table = 'skipped_last_fy')),
           (SELECT COUNT(*) FROM legacy_id_mappings WHERE legacy_table = 'tasks' AND target_table = 'tasks')
    UNION ALL SELECT 'task_assignments', (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.task_assignments a WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'tasks' AND sk.legacy_id = a.task_id AND sk.target_table = 'skipped_last_fy')),
           (SELECT COUNT(*) FROM legacy_id_mappings WHERE legacy_table = 'task_assignments')
    UNION ALL SELECT 'issue_assignments (changes)', (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.issue_assignments i WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'issue_assignments' AND sk.legacy_id = i.id AND sk.target_table = 'skipped_last_fy')),
           (SELECT COUNT(*) FROM legacy_id_mappings WHERE legacy_table = 'issue_assignments' AND target_table = 'change_requests')
    UNION ALL SELECT 'issue_user_assignments (artists only)',
           (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.issue_user_assignments u JOIN alembicdigilabs_Digi_dmap.issue_assignments i ON i.id = u.issue_assignment_id
             WHERE u.user_id <> i.requested_by_user_id AND NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'issue_assignments' AND sk.legacy_id = i.id AND sk.target_table = 'skipped_last_fy')),
           (SELECT COUNT(*) FROM legacy_id_mappings WHERE legacy_table = 'issue_user_assignments')
    UNION ALL SELECT 'files (all *_documents)',
           (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.work_request_documents d WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'work_requests' AND sk.legacy_id = d.work_request_id AND sk.target_table = 'skipped_last_fy'))
             + (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.task_documents d LEFT JOIN alembicdigilabs_Digi_dmap.task_assignments ta ON ta.id = d.task_assignment_id WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'tasks' AND sk.legacy_id = ta.task_id AND sk.target_table = 'skipped_last_fy'))
             + (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.issue_documents d LEFT JOIN alembicdigilabs_Digi_dmap.issue_user_assignments u ON u.id = d.issue_user_assignment_id WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'issue_assignments' AND sk.legacy_id = u.issue_assignment_id AND sk.target_table = 'skipped_last_fy')),
           (SELECT COUNT(*) FROM legacy_id_mappings WHERE target_table = 'attachments')
    UNION ALL SELECT 'history (all *_history)',
           (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.work_request_history h WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'work_requests' AND sk.legacy_id = h.work_request_id AND sk.target_table = 'skipped_last_fy'))
             + (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.task_history h WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'tasks' AND sk.legacy_id = h.task_id AND sk.target_table = 'skipped_last_fy'))
             + (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.issue_history h WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'issue_assignments' AND sk.legacy_id = h.issue_assignment_id AND sk.target_table = 'skipped_last_fy')),
           (SELECT COUNT(*) FROM audit_logs WHERE event_code = 'MIGRATION.LEGACY_EVENT')
    UNION ALL SELECT 'feedbacks', (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.feedbacks f WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'tasks' AND sk.legacy_id = f.task_id AND sk.target_table = 'skipped_last_fy')),
           (SELECT COUNT(*) FROM legacy_id_mappings WHERE legacy_table = 'feedbacks')
    UNION ALL SELECT 'leaves', (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.leaves),
           (SELECT COUNT(*) FROM legacy_id_mappings WHERE legacy_table = 'leaves')
    UNION ALL SELECT 'work_reports', (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.work_reports),
           (SELECT COUNT(*) FROM legacy_id_mappings WHERE legacy_table = 'work_reports')
    UNION ALL SELECT 'weekly_report_states', (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.weekly_report_states),
           (SELECT COUNT(*) FROM legacy_id_mappings WHERE legacy_table = 'weekly_report_states')
    UNION ALL SELECT 'activity', (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.activity),
           (SELECT COUNT(*) FROM legacy_id_mappings WHERE legacy_table = 'activity')
    UNION ALL SELECT 'master_data_requests', (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.master_data_requests),
           (SELECT COUNT(*) FROM legacy_id_mappings WHERE legacy_table = 'master_data_requests')
    UNION ALL SELECT 'pm_review_reminder_history', (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap.pm_review_reminder_history),
           (SELECT COUNT(*) FROM notifications WHERE dedupe_key LIKE 'legacy-pmrr-%')
  ) x;

-- 2. issues --------------------------------------------------------------
SELECT legacy_table, issue_type, severity, field_name, resolution, COUNT(*) AS how_many, MIN(message) AS example_message
  FROM migration_issues
 GROUP BY legacy_table, issue_type, severity, field_name, resolution
 ORDER BY FIELD(severity, 'error', 'warning', 'info'), how_many DESC;

-- 3. sanity checks ----------------------------------------------------------
SELECT 'every open task has exactly one open revision' AS check_name,
       IF((SELECT COUNT(*) FROM tasks n WHERE n.deleted_at IS NULL AND n.status NOT IN ('COMPLETED','CANCELLED')
             AND (SELECT COUNT(*) FROM task_revisions r WHERE r.task_id = n.id AND r.status = 'open') <> 1) = 0, 'OK', 'CHECK') AS result
UNION ALL
SELECT 'current revision of every task exists',
       IF((SELECT COUNT(*) FROM tasks n LEFT JOIN task_revisions r ON r.id = n.current_revision_id WHERE r.id IS NULL) = 0, 'OK', 'CHECK')
UNION ALL
SELECT 'no active artist on an old revision',
       IF((SELECT COUNT(*) FROM task_assignments a JOIN tasks n ON n.id = a.task_id
            WHERE a.status IN ('PENDING','ACCEPTED') AND a.revision_id <> n.current_revision_id) = 0, 'OK', 'CHECK')
UNION ALL
SELECT 'tasks waiting for PMT have a manager-approved delivery',
       IF((SELECT COUNT(*) FROM tasks n WHERE n.status = 'PMT_REVIEW'
             AND NOT EXISTS (SELECT 1 FROM review_decisions d WHERE d.submission_id = n.current_submission_id AND d.stage = 'manager' AND d.decision = 'approved')) = 0, 'OK', 'CHECK')
UNION ALL
SELECT 'tasks waiting for the manager have an open delivery',
       IF((SELECT COUNT(*) FROM tasks n WHERE n.status = 'MANAGER_REVIEW'
             AND (n.current_submission_id IS NULL
                  OR EXISTS (SELECT 1 FROM review_decisions d WHERE d.submission_id = n.current_submission_id AND d.stage = 'manager'))) = 0, 'OK', 'CHECK')
UNION ALL
SELECT 'the last run of every part finished',
       IF((SELECT COUNT(*) FROM migration_runs r
            WHERE r.id = (SELECT MAX(r2.id) FROM migration_runs r2 WHERE r2.source_label = r.source_label)
              AND r.status <> 'SUCCEEDED') = 0, 'OK', 'CHECK (a part stopped half way: run it again)')
UNION ALL
SELECT 'no password-like text left in migrated logs',
       IF((SELECT COUNT(*) FROM audit_logs WHERE source = 'migration'
             AND CONCAT_WS(' ', CAST(before_data AS CHAR), CAST(after_data AS CHAR), reason) REGEXP '(?i)password[^a-z]{0,3}[:=]') = 0, 'OK', 'CHECK');
