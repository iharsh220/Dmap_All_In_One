-- =====================================================================
-- 006_metrics_templates_jobs_retention.sql
-- Delivery metrics, email templates (legacy files kept), cron jobs,
-- log retention defaults. Idempotent.
-- =====================================================================
SET NAMES utf8mb4;

-- ------------------------------------------- metrics (legacy columns)
INSERT INTO metric_definitions (tenant_id, code, label, value_type, unit, legacy_column, sort_order) VALUES
 (1,'options_provided',      'No. of options provided',          'integer', 'count',   'no_of_options_provided',     10),
 (1,'words_written',         'No. of words written',             'integer', 'words',   'no_of_words_written',        20),
 (1,'options_submitted',     'Options submitted',                'integer', 'count',   'options_submitted',          30),
 (1,'concept_work',          'Concept work done',                'boolean', NULL,      'concept_work',               40),
 (1,'concepts',              'No. of concepts',                  'integer', 'count',   'no_of_concepts',             50),
 (1,'resize_work',           'Resize work done',                 'boolean', NULL,      'resize_work',                60),
 (1,'resizes',               'No. of resizes',                   'integer', 'count',   'no_of_resize',               70),
 (1,'duration_minutes',      'Duration (minutes)',               'integer', 'minutes', 'duration_minutes',           80),
 (1,'duration_seconds',      'Duration (seconds)',               'integer', 'seconds', 'duration_seconds',           90),
 (1,'product_shoot',         'Product shoot done',               'boolean', NULL,      'product_shoot',             100),
 (1,'products_shot',         'No. of products shot',             'integer', 'count',   'no_of_products_shot',       110),
 (1,'shoot_setup',           'Shoot setup done',                 'boolean', NULL,      'shoot_setup',               120),
 (1,'responsive_screen',     'Responsive screen work done',      'boolean', NULL,      'responsive_screen',         130),
 (1,'responsive_screens',    'No. of responsive screens',        'integer', 'count',   'no_of_responsive_screen',   140),
 (1,'media_files',           'No. of images / videos / audio',   'integer', 'count',   'no_of_images_videos_audio', 150),
 (1,'scene_work',            'Scenes',                           'boolean', NULL,      NULL,                        160), -- item 144
 (1,'scenes',                'No. of scenes',                    'integer', 'count',   NULL,                        170),
 (1,'voice_over',            'Voice over',                       'boolean', NULL,      NULL,                        180),
 (1,'voice_overs',           'No. of voice overs',               'integer', 'count',   NULL,                        190)
ON DUPLICATE KEY UPDATE label = VALUES(label), legacy_column = VALUES(legacy_column);

-- --------------------------------- email templates (platform defaults)
-- template_file = existing legacy Handlebars file (copied in backend phase)
INSERT INTO notification_templates (tenant_id, code, channel, subject, template_file) VALUES
 (NULL,'auth.email_verification',      'email','Verify your D-Map email',                 'emailVerification.html'),
 (NULL,'auth.password_reset',          'email','Reset your D-Map password',               'passwordReset.html'),
 (NULL,'user.registered',              'email','Welcome to D-Map',                        'registrationSuccess.html'),
 (NULL,'work_request.created',         'email','New work request: {{request_no}}',        'workRequestManagerNotification.html'),
 (NULL,'work_request.confirmation',    'email','We received your request {{request_no}}', 'workRequestUserConfirmation.html'),
 (NULL,'work_request.accepted',        'email','Request accepted: {{request_no}}',        'workRequestAcceptanceNotification.html'),
 (NULL,'work_request.deferred',        'email','Request needs more details: {{request_no}}','workRequestDeferNotification.html'),
 (NULL,'work_request.transferred',     'email','Request transferred: {{request_no}}',     'workRequestTransferNotification.html'),
 (NULL,'work_request.completed',       'email','Request completed: {{request_no}}',       'workRequestCompletionNotification.html'),
 (NULL,'work_request.cancelled',       'email','Request cancelled: {{request_no}}',       'projectCancelled.html'),
 (NULL,'task.assigned',                'email','Task assigned: {{task_no}}',              'taskAssignmentNotification.html'),
 (NULL,'task.submitted',               'email','Submission ready for review: {{task_no}}','taskReviewNotification.html'),
 (NULL,'review.manager_approved',      'email','Ready for your review: {{task_no}}',      'clientReviewNotification.html'),
 (NULL,'review.manager_rejected',      'email','Rework needed: {{task_no}}',              'taskReviewNotification.html'),
 (NULL,'review.pmt_approved',          'email','Task approved: {{task_no}}',              'taskCompletionNotification.html'),
 (NULL,'review.pmt_changes_requested', 'email','Changes requested: {{task_no}}',          'issueAssignmentNotification.html'),
 (NULL,'change_request.accepted',      'email','Change accepted: {{change_no}}',          'issueAcceptanceNotification.html'),
 (NULL,'change_request.cancelled',     'email','Change cancelled: {{change_no}}',         'issueCancellationNotification.html'),
 (NULL,'pmt.review_pending_reminder',  'email','Items waiting for your review',           'pmReviewPendingReminder.html'),
 (NULL,'leave.applied',                'email','{{title}} - D-Map Leave',                 'leaveApplied.html'),
 (NULL,'master_data.request',          'email','Master data request: {{title}}',          'masterDataRequest.html'),
 (NULL,'access.granted',               'email','Your D-Map access changed',               NULL),
 (NULL,'access.handover_completed',    'email','Responsibilities handed over to you',     NULL),
 (NULL,'auth.account_locked',          'email','Your D-Map account was locked',           NULL)
ON DUPLICATE KEY UPDATE subject = VALUES(subject), template_file = VALUES(template_file);

-- -------------------------------------------------------- cron jobs
INSERT INTO scheduled_jobs (tenant_id, code, description, cron_expression, timezone, is_enabled) VALUES
 (NULL,'task_auto_start',         'Move ARTIST_ACCEPTED tasks to IN_PROGRESS when start_date <= today (legacy 00:01)', '1 0 * * *',   'Asia/Kolkata', 1),
 (NULL,'pmt_review_reminder',     'PMT has not approved: reminder with the list, Mon-Sat 09:00 + 17:00 (item 33)',      '0 9,17 * * 1-6', 'Asia/Kolkata', 1),
 (NULL,'deadline_alerts',         'Task / project due today or tomorrow, overdue every day (item 34)',                  '30 9 * * 1-6', 'Asia/Kolkata', 1),
 (NULL,'hold_check',              'On hold for 30 days: alert the managers to resume / cancel / keep on hold (item 45)', '15 9 * * 1-6', 'Asia/Kolkata', 1),
 (NULL,'pending_reminders',       'Not accepted / not reviewed / new request waiting; Creative Lead after N days (item 35)', '0 10 * * 1-6', 'Asia/Kolkata', 1),
 (NULL,'daily_digest',            'Mon-Sat 09:00: one morning mail per manager / lead with the team\'s day (item 80)', '0 9 * * 1-6', 'Asia/Kolkata', 1),
 (NULL,'monthly_summary',         '1st of the month 09:00: last month\'s summary, Super Admin = company, each manager = their division (item 179)', '0 9 1 * *', 'Asia/Kolkata', 1),
 (NULL,'sla_alerts',              'Mon-Sat 11:00: a step waits longer than its limit (by How planned) -> the next level is told (item 82)', '0 11 * * 1-6', 'Asia/Kolkata', 1),
 (NULL,'artist_overdue_weekly',   'Monday 10:00: one mail per artist with their overdue tasks + changes (item 75)', '0 10 * * 1', 'Asia/Kolkata', 1),
 (NULL,'scheduled_requests',      'Every day 08:00: send the requests that were scheduled for today (item 144)', '0 8 * * *', 'Asia/Kolkata', 1),
 (NULL,'file_expiry',             'Delete project files N days after the project ended + warn 7 days before (item 60)', '20 2 * * *', 'Asia/Kolkata', 1),
 (NULL,'outbox_dispatch_sweep',   'Re-dispatch outbox rows left PENDING (Redis outage recovery)',                        '* * * * *',   'UTC', 1),
 (NULL,'role_grant_expiry',       'Log ACCESS.GRANT_EXPIRED for grants past valid_to',                                   '*/15 * * * *','UTC', 1),
 (NULL,'session_cleanup',         'Mark expired sessions',                                                               '0 3 * * *',   'UTC', 1),
 (NULL,'idempotency_cleanup',     'Delete expired idempotency keys',                                                     '15 3 * * *',  'UTC', 1),
 (NULL,'upload_cleanup',          'Delete unfinished upload parts after 24 hours, forget upload rows after 30 days (item 191)', '45 * * * *', 'UTC', 1),
 (NULL,'log_retention_purge',     'CALL sp_purge_logs for every policy',                                                 '30 2 * * *',  'UTC', 1)
ON DUPLICATE KEY UPDATE description = VALUES(description), cron_expression = VALUES(cron_expression);

-- -------------------------------------------------- log retention
INSERT INTO log_retention_policies (tenant_id, log_table, retain_days) VALUES
 (1,'audit_logs',              2555),  -- 7 years
 (1,'auth_events',              730),
 (1,'data_access_logs',         730),
 (1,'security_events',          730),
 (1,'notification_deliveries',  365),
 (1,'scheduled_job_runs',       365),
 (1,'error_logs',               180),
 (1,'job_runs',                 180),
 (1,'api_request_logs',          90),
 (1,'client_events',             90)
ON DUPLICATE KEY UPDATE log_table = log_table;
