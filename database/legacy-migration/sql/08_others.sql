-- =====================================================================
-- Legacy -> revamp migration, part 08: the other modules. (docs/MIGRATION.md)
-- Needs parts 01-03 first.
--   feedbacks                  -> task_feedback
--   leaves / leave_history     -> leaves / data_imports (import_type 'leaves')
--   work_reports               -> work_reports
--   weekly_report_states       -> weekly_reports (week_start NULL = the division's saved state)
--   activity                   -> field_activities ('ALL' -> every level)
--   master_data_requests       -> master_data_requests (status in capitals)
--   pm_review_reminder_history -> notifications (channel email, source migration; sent = SENT,
--                                 queued = SKIPPED 'legacy_not_sent'), never sent again
-- Safe to run again: tables without a natural key are copied in ONE statement only while
-- nothing of that table was migrated yet (legacy_id_mappings); the mapping is then rebuilt
-- by pairing rows on their values. Notifications use dedupe_key 'legacy-pmrr-<id>'.
-- Time rule: see part 01 (TIMESTAMP as is; app DATETIME >= @ist_cut gets -5:30).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
SET time_zone = '+00:00';
USE alembicdigilabs_Digi_dmap_revamp;
SET @dmap_migration = 1;
SET @ist_cut = '2026-04-29 08:00:00';

-- an earlier run of this part that stopped half way (error / timeout) is closed as FAILED
UPDATE migration_runs SET status = 'FAILED', finished_at = UTC_TIMESTAMP(3) WHERE status = 'RUNNING' AND source_label = 'alembicdigilabs_Digi_dmap: 08 others';
INSERT INTO migration_runs (tenant_id, run_uuid, mode, source_label, tool_version, status, operator, started_at)
VALUES (1, UUID(), 'apply', 'alembicdigilabs_Digi_dmap: 08 others', 'sql-1.0', 'RUNNING', CURRENT_USER(), UTC_TIMESTAMP(3));
SET @run = LAST_INSERT_ID();

-- ================================================================ feedback
SET @done = (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'feedbacks');
INSERT INTO task_feedback (tenant_id, task_id, work_request_id, user_id, rating_functionality, rating_timeliness, rating_communication,
                           recommendation_score, rating_functionality_comment, rating_timeliness_comment, rating_communication_comment,
                           comments, question, created_at, updated_at, deleted_at)
SELECT 1, n.id, n.work_request_id, mu.target_id, f.rating_functionality, f.rating_timeliness, f.rating_communication, f.recommendation_score,
       f.rating_functionality_comment, f.rating_timeliness_comment, f.rating_communication_comment, f.comments, f.question,
       IF(f.created_at < @ist_cut, f.created_at, f.created_at - INTERVAL 330 MINUTE),
       IF(COALESCE(f.updated_at, f.created_at) < @ist_cut, COALESCE(f.updated_at, f.created_at), COALESCE(f.updated_at, f.created_at) - INTERVAL 330 MINUTE),
       IF(f.is_deleted = 1, IF(f.updated_at < @ist_cut, f.updated_at, f.updated_at - INTERVAL 330 MINUTE), NULL)
  FROM alembicdigilabs_Digi_dmap.feedbacks f
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.legacy_id = f.task_id AND mt.target_table = 'tasks'
  JOIN tasks n ON n.id = mt.target_id
  JOIN legacy_id_mappings mu ON mu.tenant_id = 1 AND mu.legacy_table = 'users' AND mu.legacy_id = f.user_id AND mu.target_table = 'users'
 WHERE @done = 0
 ORDER BY f.id;

INSERT IGNORE INTO legacy_id_mappings (tenant_id, legacy_table, legacy_id, target_table, target_id, run_id)
SELECT 1, 'feedbacks', l.id, 'task_feedback', n.id, @run FROM
  (SELECT f.id, mt.target_id task_id, mu.target_id user_id,
          ROW_NUMBER() OVER (PARTITION BY mt.target_id, mu.target_id ORDER BY f.id) rn
     FROM alembicdigilabs_Digi_dmap.feedbacks f
     JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.legacy_id = f.task_id AND mt.target_table = 'tasks'
     JOIN legacy_id_mappings mu ON mu.tenant_id = 1 AND mu.legacy_table = 'users' AND mu.legacy_id = f.user_id AND mu.target_table = 'users') l
  JOIN (SELECT id, task_id, user_id, ROW_NUMBER() OVER (PARTITION BY task_id, user_id ORDER BY id) rn FROM task_feedback) n
    ON n.task_id = l.task_id AND n.user_id = l.user_id AND n.rn = l.rn;

-- ================================================================ leaves
SET @done = (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'leaves');
INSERT INTO leaves (tenant_id, user_id, from_date, to_date, day_type, leave_type, inform_status, leave_reason, days_count, vertical,
                    remark, checker_remark, reason, import_id, created_by, updated_by, created_at, updated_at, deleted_at)
-- 2026-12-15 (live run): a value the new list does not know (empty, or added to the old app later) no longer stops the run:
-- the row comes with the default and the old value is listed in migration_issues (invalid_value, defaulted) below.
SELECT 1, mu.target_id, lv.from_date, lv.to_date,
       IF(lv.leave_day_type IN ('Full day','Half day','Short Hours','WFH','Optional Leave'), lv.leave_day_type, 'Full day'),
       IF(lv.leave_type IN ('Unplanned','Planned','Policy'), lv.leave_type, 'Unplanned'),
       IF(lv.status IN ('Inform','Not Inform','Same-day Info'), lv.status, 'Inform'),
       IF(lv.leave_reason IN ('Emergency','Medical','Family Emergency','Feeling not well','Go Early','Personal','Hospitalized','WFH','Short Leave','Optional','Sick Leave','Going Early','Reached late','FWFH','RWFH'), lv.leave_reason, 'Feeling not well'),
       lv.days_count,
       NULLIF(TRIM(lv.vertical), ''), lv.remark, lv.checker_remark, lv.reason, NULL, NULL, NULL,
       IF(lv.created_at < @ist_cut, lv.created_at, lv.created_at - INTERVAL 330 MINUTE),
       IF(COALESCE(lv.updated_at, lv.created_at) < @ist_cut, COALESCE(lv.updated_at, lv.created_at), COALESCE(lv.updated_at, lv.created_at) - INTERVAL 330 MINUTE),
       IF(lv.is_deleted = 1, IF(lv.updated_at < @ist_cut, lv.updated_at, lv.updated_at - INTERVAL 330 MINUTE), NULL)
  FROM alembicdigilabs_Digi_dmap.leaves lv
  JOIN legacy_id_mappings mu ON mu.tenant_id = 1 AND mu.legacy_table = 'users' AND mu.legacy_id = lv.user_id AND mu.target_table = 'users'
 WHERE @done = 0
 ORDER BY lv.id;

-- pair legacy and new rows on user + dates + day type (+ order for exact duplicates); only rows added by this migration
INSERT IGNORE INTO legacy_id_mappings (tenant_id, legacy_table, legacy_id, target_table, target_id, run_id)
SELECT 1, 'leaves', l.id, 'leaves', n.id, @run FROM
  (SELECT lv.id, mu.target_id user_id, lv.from_date, lv.to_date, IF(lv.leave_day_type IN ('Full day','Half day','Short Hours','WFH','Optional Leave'), lv.leave_day_type, 'Full day') dt,
          ROW_NUMBER() OVER (PARTITION BY mu.target_id, lv.from_date, lv.to_date, IF(lv.leave_day_type IN ('Full day','Half day','Short Hours','WFH','Optional Leave'), lv.leave_day_type, 'Full day') ORDER BY lv.id) rn
     FROM alembicdigilabs_Digi_dmap.leaves lv
     JOIN legacy_id_mappings mu ON mu.tenant_id = 1 AND mu.legacy_table = 'users' AND mu.legacy_id = lv.user_id AND mu.target_table = 'users') l
  JOIN (SELECT id, user_id, from_date, to_date, day_type,
               ROW_NUMBER() OVER (PARTITION BY user_id, from_date, to_date, day_type ORDER BY id) rn
          FROM leaves WHERE created_by IS NULL AND import_id IS NULL) n
    ON n.user_id = l.user_id AND n.from_date = l.from_date AND n.to_date = l.to_date AND n.day_type = l.dt AND n.rn = l.rn;

-- old values the new lists do not know: loaded with the default, listed here for the admin
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'leaves', x.id, 'invalid_value', 'info', x.f, LEFT(x.v, 500), CONCAT('Leave ', x.f, ': unknown value, loaded as "', x.d, '"'), 'defaulted'
  FROM (SELECT lv.id, 'leave_day_type' f, CAST(lv.leave_day_type AS CHAR) v, 'Full day' d FROM alembicdigilabs_Digi_dmap.leaves lv
         WHERE IF(lv.leave_day_type IN ('Full day','Half day','Short Hours','WFH','Optional Leave'), lv.leave_day_type, 'Full day') <> lv.leave_day_type OR lv.leave_day_type IS NULL
        UNION ALL SELECT lv.id, 'leave_type', CAST(lv.leave_type AS CHAR), 'Unplanned' FROM alembicdigilabs_Digi_dmap.leaves lv
         WHERE IF(lv.leave_type IN ('Unplanned','Planned','Policy'), lv.leave_type, 'Unplanned') <> lv.leave_type OR lv.leave_type IS NULL
        UNION ALL SELECT lv.id, 'status', CAST(lv.status AS CHAR), 'Inform' FROM alembicdigilabs_Digi_dmap.leaves lv
         WHERE IF(lv.status IN ('Inform','Not Inform','Same-day Info'), lv.status, 'Inform') <> lv.status OR lv.status IS NULL
        UNION ALL SELECT lv.id, 'leave_reason', CAST(lv.leave_reason AS CHAR), 'Feeling not well' FROM alembicdigilabs_Digi_dmap.leaves lv
         WHERE IF(lv.leave_reason IN ('Emergency','Medical','Family Emergency','Feeling not well','Go Early','Personal','Hospitalized','WFH','Short Leave','Optional','Sick Leave','Going Early','Reached late','FWFH','RWFH'), lv.leave_reason, 'Feeling not well') <> lv.leave_reason OR lv.leave_reason IS NULL) x
 WHERE @done = 0;

-- leave upload log
INSERT INTO data_imports (tenant_id, import_type, source_file, file_type, file_size_bytes, job_id, status, rows_total, rows_processed, rows_failed,
                          uploaded_by, started_at, finished_at, created_at)
SELECT 1, 'leaves', LEFT(h.source_file, 255), LEFT(h.file_type, 20), h.file_size, CONCAT('legacy-leave-history-', h.id),
       CASE h.status WHEN 'success' THEN 'SUCCESS' WHEN 'partial' THEN 'PARTIAL' ELSE 'FAILED' END,
       h.rows_processed, h.rows_processed, 0, NULL,
       IF(h.created_at < @ist_cut, h.created_at, h.created_at - INTERVAL 330 MINUTE),
       IF(h.created_at < @ist_cut, h.created_at, h.created_at - INTERVAL 330 MINUTE),
       IF(h.created_at < @ist_cut, h.created_at, h.created_at - INTERVAL 330 MINUTE)
  FROM alembicdigilabs_Digi_dmap.leave_history h
 WHERE NOT EXISTS (SELECT 1 FROM data_imports d WHERE d.job_id = CONCAT('legacy-leave-history-', h.id));

-- ================================================================ work reports
SET @done = (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'work_reports');
INSERT INTO work_reports (tenant_id, user_id, division_id, task_type_id, operational_task, vertical, work_name, work_type,
                          start_date, end_date, quantity, status, remark, created_at, updated_at)
SELECT 1, mu.target_id, (SELECT d.id FROM divisions d WHERE d.id = w.division_id),
       IF(w.work_type = 'Operational', NULL, (SELECT tt.id FROM task_types tt WHERE tt.id = w.task_type_id)),
       IF(w.work_type = 'Operational', LEFT(COALESCE(NULLIF(TRIM(w.task_type), ''), 'Other'), 100), NULL),
       LEFT(COALESCE(NULLIF(TRIM(w.vertical), ''), 'Operational'), 100), w.work_name,
       IF(w.work_type IN ('Task','Changes','Operational'), w.work_type, 'Task'),
       w.start_date, COALESCE(w.end_date, w.start_date), GREATEST(COALESCE(w.no_of_work, 0), 0), w.status, w.remark,
       w.created_at, COALESCE(w.updated_at, w.created_at)
  FROM alembicdigilabs_Digi_dmap.work_reports w
  JOIN legacy_id_mappings mu ON mu.tenant_id = 1 AND mu.legacy_table = 'users' AND mu.legacy_id = w.user_id AND mu.target_table = 'users'
 WHERE @done = 0
   AND (w.work_type = 'Operational' OR EXISTS (SELECT 1 FROM task_types tt WHERE tt.id = w.task_type_id))
 ORDER BY w.id;

INSERT IGNORE INTO legacy_id_mappings (tenant_id, legacy_table, legacy_id, target_table, target_id, run_id)
SELECT 1, 'work_reports', l.id, 'work_reports', n.id, @run FROM
  (SELECT w.id, mu.target_id user_id, w.start_date, ROW_NUMBER() OVER (PARTITION BY mu.target_id, w.start_date ORDER BY w.id) rn
     FROM alembicdigilabs_Digi_dmap.work_reports w
     JOIN legacy_id_mappings mu ON mu.tenant_id = 1 AND mu.legacy_table = 'users' AND mu.legacy_id = w.user_id AND mu.target_table = 'users'
    WHERE w.work_type = 'Operational' OR EXISTS (SELECT 1 FROM task_types tt WHERE tt.id = w.task_type_id)) l
  JOIN (SELECT id, user_id, start_date, ROW_NUMBER() OVER (PARTITION BY user_id, start_date ORDER BY id) rn FROM work_reports) n
    ON n.user_id = l.user_id AND n.start_date = l.start_date AND n.rn = l.rn;

-- ================================================================ weekly report states
INSERT INTO weekly_reports (tenant_id, division_id, week_start, state, updated_by, created_at, updated_at)
SELECT 1, ws.division_id, NULL, JSON_EXTRACT(ws.state, '$'),
       (SELECT x.target_id FROM legacy_id_mappings x WHERE x.tenant_id = 1 AND x.legacy_table = 'users' AND x.legacy_id = ws.updated_by AND x.target_table = 'users'),
       IF(ws.created_at < @ist_cut, ws.created_at, ws.created_at - INTERVAL 330 MINUTE),
       IF(COALESCE(ws.updated_at, ws.created_at) < @ist_cut, COALESCE(ws.updated_at, ws.created_at), COALESCE(ws.updated_at, ws.created_at) - INTERVAL 330 MINUTE)
  FROM alembicdigilabs_Digi_dmap.weekly_report_states ws
  JOIN divisions d ON d.id = ws.division_id
 WHERE JSON_VALID(ws.state)
   AND NOT EXISTS (SELECT 1 FROM weekly_reports w WHERE w.division_id = ws.division_id AND w.week_start IS NULL);

INSERT IGNORE INTO legacy_id_mappings (tenant_id, legacy_table, legacy_id, target_table, target_id, run_id)
SELECT 1, 'weekly_report_states', ws.id, 'weekly_reports', w.id, @run
  FROM alembicdigilabs_Digi_dmap.weekly_report_states ws JOIN weekly_reports w ON w.division_id = ws.division_id AND w.week_start IS NULL;

-- ================================================================ field activities
SET @done = (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'activity');
INSERT INTO field_activities (tenant_id, division_id, name, visible_to, start_date, end_date, activity_link, data_link, description, comment,
                              status, created_by, created_at, updated_at)
SELECT 1, a.division_id, LEFT(a.activity_name, 255), IF(a.visible_to = 'ALL', 'MR,AM,RM,ZM,NSM,HO', a.visible_to),
       a.start_date, a.end_date, NULLIF(TRIM(a.activity_link), ''), NULLIF(TRIM(a.data_link), ''), a.description, a.comment,
       IF(a.activity_status = 1, 'active', 'inactive'),
       (SELECT x.target_id FROM legacy_id_mappings x WHERE x.tenant_id = 1 AND x.legacy_table = 'users' AND x.legacy_id = a.created_user_id AND x.target_table = 'users'),
       IF(a.created_at < @ist_cut, a.created_at, a.created_at - INTERVAL 330 MINUTE),
       IF(COALESCE(a.updated_at, a.created_at) < @ist_cut, COALESCE(a.updated_at, a.created_at), COALESCE(a.updated_at, a.created_at) - INTERVAL 330 MINUTE)
  FROM alembicdigilabs_Digi_dmap.activity a
  JOIN divisions d ON d.id = a.division_id
 WHERE @done = 0
 ORDER BY a.id;

INSERT IGNORE INTO legacy_id_mappings (tenant_id, legacy_table, legacy_id, target_table, target_id, run_id)
SELECT 1, 'activity', l.id, 'field_activities', n.id, @run FROM
  (SELECT a.id, a.division_id, LEFT(a.activity_name, 255) name, ROW_NUMBER() OVER (PARTITION BY a.division_id, LEFT(a.activity_name, 255) ORDER BY a.id) rn
     FROM alembicdigilabs_Digi_dmap.activity a JOIN divisions d ON d.id = a.division_id) l
  JOIN (SELECT id, division_id, name, ROW_NUMBER() OVER (PARTITION BY division_id, name ORDER BY id) rn FROM field_activities) n
    ON n.division_id = l.division_id AND n.name = l.name AND n.rn = l.rn;

-- ================================================================ master data requests
SET @done = (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'master_data_requests');
INSERT INTO master_data_requests (tenant_id, requested_by, entity, action, target_id, target_label, title, details, status, admin_remark,
                                  resolved_by, resolved_at, created_at, updated_at)
SELECT 1, mu.target_id, r.entity, r.action, r.target_id, r.target_label, r.title, r.details, UPPER(r.status), r.admin_remark,
       (SELECT x.target_id FROM legacy_id_mappings x WHERE x.tenant_id = 1 AND x.legacy_table = 'users' AND x.legacy_id = r.resolved_by AND x.target_table = 'users'),
       IF(r.resolved_at < @ist_cut, r.resolved_at, r.resolved_at - INTERVAL 330 MINUTE),
       IF(r.created_at < @ist_cut, r.created_at, r.created_at - INTERVAL 330 MINUTE),
       IF(COALESCE(r.updated_at, r.created_at) < @ist_cut, COALESCE(r.updated_at, r.created_at), COALESCE(r.updated_at, r.created_at) - INTERVAL 330 MINUTE)
  FROM alembicdigilabs_Digi_dmap.master_data_requests r
  JOIN legacy_id_mappings mu ON mu.tenant_id = 1 AND mu.legacy_table = 'users' AND mu.legacy_id = r.requested_by AND mu.target_table = 'users'
 WHERE @done = 0
 ORDER BY r.id;

INSERT IGNORE INTO legacy_id_mappings (tenant_id, legacy_table, legacy_id, target_table, target_id, run_id)
SELECT 1, 'master_data_requests', l.id, 'master_data_requests', n.id, @run FROM
  (SELECT r.id, mu.target_id rb, r.title, ROW_NUMBER() OVER (PARTITION BY mu.target_id, r.title ORDER BY r.id) rn
     FROM alembicdigilabs_Digi_dmap.master_data_requests r
     JOIN legacy_id_mappings mu ON mu.tenant_id = 1 AND mu.legacy_table = 'users' AND mu.legacy_id = r.requested_by AND mu.target_table = 'users') l
  JOIN (SELECT id, requested_by, title, ROW_NUMBER() OVER (PARTITION BY requested_by, title ORDER BY id) rn FROM master_data_requests) n
    ON n.requested_by = l.rb AND n.title = l.title AND n.rn = l.rn;

-- ================================================================ PMT review reminder emails -> notifications (history only)
INSERT INTO notifications (tenant_id, recipient_user_id, event_code, channel, template_code, title, body, link_path, work_request_id, task_id,
                           change_request_id, payload, dedupe_key, status, skip_reason, sent_at, read_at, source, created_at)
-- item 127: the same event code as the new app's reminder, so the Dashboard reminder counters count the old ones too
SELECT 1, mu.target_id, 'PMT.REVIEW_PENDING_REMINDER', 'email', NULL,
       CONCAT('Reminder: ', GREATEST(COALESCE(r.items_count, 1), 1), ' item(s) waiting for your review'), NULL, NULL,
       mw.target_id, mt.target_id, mc.target_id,
       JSON_OBJECT('legacy_table', 'pm_review_reminder_history', 'legacy_id', r.id, 'reminder_type', r.reminder_type,
                   'items_count', r.items_count, 'legacy_email_status', r.email_status),
       CONCAT('legacy-pmrr-', r.id),
       IF(r.email_status = 'sent', 'SENT', 'SKIPPED'), IF(r.email_status = 'sent', NULL, 'legacy_not_sent'),
       IF(r.email_status = 'sent', IF(COALESCE(r.sent_at, r.created_at) < @ist_cut, COALESCE(r.sent_at, r.created_at), COALESCE(r.sent_at, r.created_at) - INTERVAL 330 MINUTE), NULL),
       NULL, 'migration',
       IF(r.created_at < @ist_cut, r.created_at, r.created_at - INTERVAL 330 MINUTE)
  FROM alembicdigilabs_Digi_dmap.pm_review_reminder_history r
  JOIN legacy_id_mappings mu ON mu.tenant_id = 1 AND mu.legacy_table = 'users' AND mu.legacy_id = r.user_id AND mu.target_table = 'users'
  LEFT JOIN legacy_id_mappings mw ON mw.tenant_id = 1 AND mw.legacy_table = 'work_requests' AND mw.legacy_id = r.work_request_id AND mw.target_table = 'work_requests'
  LEFT JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.legacy_id = r.task_id AND mt.target_table = 'tasks'
  LEFT JOIN legacy_id_mappings mc ON mc.tenant_id = 1 AND mc.legacy_table = 'issue_assignments' AND mc.legacy_id = r.issue_assignment_id AND mc.target_table = 'change_requests'
 WHERE NOT EXISTS (SELECT 1 FROM notifications n WHERE n.tenant_id = 1 AND n.dedupe_key = CONCAT('legacy-pmrr-', r.id));

-- ================================================================ report what was left out
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, x.t, x.id, 'orphan', 'warning', x.f, NULL, x.msg, 'skipped'
  FROM (SELECT 'feedbacks' t, f.id, 'task_id' f, 'Feedback not migrated: task or user not found' msg FROM alembicdigilabs_Digi_dmap.feedbacks f
         WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings m WHERE m.tenant_id = 1 AND m.legacy_table = 'feedbacks' AND m.legacy_id = f.id)
           AND NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'tasks' AND sk.legacy_id = f.task_id AND sk.target_table = 'skipped_last_fy')
        UNION ALL
        SELECT 'leaves', lv.id, 'user_id', 'Leave not migrated: user not found' FROM alembicdigilabs_Digi_dmap.leaves lv
         WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings m WHERE m.tenant_id = 1 AND m.legacy_table = 'leaves' AND m.legacy_id = lv.id)
        UNION ALL
        SELECT 'work_reports', w.id, 'task_type_id', 'Work report not migrated: user or task type not found' FROM alembicdigilabs_Digi_dmap.work_reports w
         WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings m WHERE m.tenant_id = 1 AND m.legacy_table = 'work_reports' AND m.legacy_id = w.id)
        UNION ALL
        SELECT 'weekly_report_states', ws.id, 'division_id', 'Weekly report state not migrated: division not found or state is not JSON' FROM alembicdigilabs_Digi_dmap.weekly_report_states ws
         WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings m WHERE m.tenant_id = 1 AND m.legacy_table = 'weekly_report_states' AND m.legacy_id = ws.id)
        UNION ALL
        SELECT 'activity', a.id, 'division_id', 'Field activity not migrated: division not found' FROM alembicdigilabs_Digi_dmap.activity a
         WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings m WHERE m.tenant_id = 1 AND m.legacy_table = 'activity' AND m.legacy_id = a.id)
        UNION ALL
        SELECT 'master_data_requests', r.id, 'requested_by', 'Master data request not migrated: user not found' FROM alembicdigilabs_Digi_dmap.master_data_requests r
         WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings m WHERE m.tenant_id = 1 AND m.legacy_table = 'master_data_requests' AND m.legacy_id = r.id)
       ) x
 WHERE NOT EXISTS (SELECT 1 FROM migration_issues i WHERE i.legacy_table = x.t AND i.legacy_id = x.id AND i.issue_type = 'orphan');

-- ---------------------------------------------------------------- finish
UPDATE migration_runs
   SET status = 'SUCCEEDED', finished_at = UTC_TIMESTAMP(3),
       summary = JSON_OBJECT(
         'feedback',             (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'feedbacks'),
         'leaves',               (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'leaves'),
         'leave_imports',        (SELECT COUNT(*) FROM data_imports WHERE job_id LIKE 'legacy-leave-history-%'),
         'work_reports',         (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'work_reports'),
         'weekly_reports',       (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'weekly_report_states'),
         'field_activities',     (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'activity'),
         'master_data_requests', (SELECT COUNT(*) FROM legacy_id_mappings WHERE tenant_id = 1 AND legacy_table = 'master_data_requests'),
         'reminder_emails',      (SELECT COUNT(*) FROM notifications WHERE dedupe_key LIKE 'legacy-pmrr-%'),
         'issues_this_run',      (SELECT COUNT(*) FROM migration_issues WHERE run_id = @run))
 WHERE id = @run;

SELECT 'part 08 done' AS info, summary FROM migration_runs WHERE id = @run;
