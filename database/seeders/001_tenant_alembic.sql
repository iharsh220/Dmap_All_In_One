-- =====================================================================
-- 001_tenant_alembic.sql  - first SaaS tenant + its settings/modules
-- Idempotent: safe to run again (INSERT IGNORE / ON DUPLICATE KEY).
-- =====================================================================
SET NAMES utf8mb4;

INSERT IGNORE INTO tenants (id, public_id, code, name, status, plan_code, timezone, locale)
VALUES (1, UUID(), 'alembic', 'Alembic Digilabs', 'active', 'enterprise', 'Asia/Kolkata', 'en-IN');

INSERT INTO tenant_settings (tenant_id, setting_key, setting_value, description) VALUES
 (1, 'app.base_path',              JSON_QUOTE('/digilabs/dmap'), 'Frontend mount path'),
 (1, 'api.base_path',              JSON_QUOTE('/api'),           'Backend mount path'),
 (1, 'auth.max_failed_logins',     '5',     'Lock account after N failed logins'),
 (1, 'auth.lock_minutes',          '30',    'Lock duration'),
 (1, 'auth.force_password_change', 'false', 'Force a password change for temporary or expired passwords (D-036: off)'),
 (1, 'auth.password_expiry_days',  '90',    'Password age in days (only enforced when auth.force_password_change is true)'),
 (1, 'auth.password_history_count','5',     'Last N passwords cannot be reused'),
 (1, 'auth.session_idle_minutes',  '60',    'Idle timeout'),
 (1, 'auth.max_sessions',          '5',     'Max devices signed in at once; the next login is blocked until one is logged out (D-030)'),
 (1, 'auth.refresh_token_days',    '7',     'Refresh token lifetime'),
 (1, 'auth.allowed_email_domains', '["alembic.co.in"]', 'Only these email domains may sign in / be registered (legacy rule); [] = any'),
 (1, 'upload.max_file_mb',         '100',   'Max single upload size in MB (item 111: 100 for everyone)'),
 (1, 'files.expire_days',         '60',    'Project files are deleted this many days after the project ended (item 60)'),
 (1, 'files.expire_warn_days',    '7',     'Warn the PMT + managers this many days before (item 60)'),
 (1, 'files.expire_mode',         JSON_QUOTE('dry_run'), 'dry_run = only list what would be deleted (job run summary); on = delete (item 60)'),
 (1, 'upload.allowed_extensions',  '["pdf","png","jpg","jpeg","gif","svg","webp","mp4","mov","mp3","wav","zip","psd","ai","indd","xlsx","xls","csv","docx","pptx","html","txt"]', 'Upload allow-list'),
 (1, 'workflow.creative_lead_can_review', 'true', 'Legacy parity: role 3 had manager routes (confirm)'),
 (1, 'workflow.pmt_scope',         JSON_QUOTE('requester_division'), 'Legacy parity: requester or colleague in requester division'),
 (1, 'notify.pmt_review_reminder_enabled', 'true', 'PMT not-approved reminder 09:00 + 17:00 (item 33)'),
 (1, 'notify.deadline_alerts_enabled', 'true', 'Deadline close / overdue alerts (item 34)'),
 (1, 'notify.deadline_alert_days_before', '1', 'Alert this many days before a deadline (0 = only on the day)'),
 (1, 'notify.pending_reminders_enabled', 'true', 'Not accepted / not reviewed / new request reminders (item 35)'),
 (1, 'notify.skip_old_items', 'true', 'No single reminder about old D-Map work that nobody has touched here (B-44)'),
 (1, 'notify.reminder_after_hours', '24', 'Remind when something waits longer than this'),
 (1, 'workflow.hold_max_days', '30', 'Alert when a task / project is on hold this long (item 45)'),
 (1, 'workflow.hold_max_extensions', '3', 'How many times "Keep on hold" may be used per item; then resume or cancel'),
 (1, 'notify.escalate_after_days', '3', 'After this many days the Creative Lead of the team is reminded too'),
 (1, 'auth.link_expiry_minutes',  '30', 'Emailed links (sign-up, forgot password, invite) expire after this many minutes'),
 (1, 'notify.environment_mail_block', 'true', 'Block real email outside production'),
 (1, 'audit.log_reads_of_sensitive', 'true', 'Write data_access_logs for sensitive views'),
 (1, 'audit.log_api_requests',     'true',  'Write api_request_logs'),
 (1, 'audit.log_client_events',    'true',  'Accept browser events'),
 (1, 'push.enabled',                'true',  'Item 163: send every bell notification as a push alert to the devices where people turned alerts on (false = bell only)'),
 (1, 'help.auto_show',             'true',  'Item 162: help tips open by themselves on the first visit of a page (false = only with the ? button)'),
 (1, 'help.contacts',               '{"message": "Facing an issue with D-Map? Please contact us. We are happy to help.", "contacts": [{"name": "Kiran", "role": "Manager", "email": "", "phone": "", "whatsapp": ""}, {"name": "Gautam", "role": "", "email": "", "phone": "", "whatsapp": ""}, {"name": "Harsh", "role": "", "email": "", "phone": "", "whatsapp": ""}]}', 'Item 166: "Help required" popup: message + people to contact for a D-Map issue (admin edits it in the popup)'),
 (1, 'review.response_days',       '7',     'Item 161: working days the requester has to answer shared work; then a window blocks every page'),
 (1, 'review.block_enabled',       'true',  'Item 161: block the requester after review.response_days (false = reminders only)'),
 (1, 'review.response_start_at',   JSON_QUOTE(DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%d %H:%i:%s')), 'Item 161: only work shared after this UTC time counts (set once, when the version went live)')
ON DUPLICATE KEY UPDATE description = VALUES(description);

INSERT INTO tenant_features (tenant_id, feature_code, is_enabled) VALUES
 (1, 'work_requests', 1), (1, 'change_requests', 1), (1, 'handover', 1),
 (1, 'leaves', 1), (1, 'work_reports', 1), (1, 'weekly_reports', 1),
 (1, 'rate_cards', 1), (1, 'feedback', 1), (1, 'field_force', 1),
 (1, 'doctors', 1), (1, 'master_data_requests', 1), (1, 'reports', 1)
ON DUPLICATE KEY UPDATE is_enabled = is_enabled;

INSERT IGNORE INTO id_sequences (tenant_id, sequence_name, period_key, next_value) VALUES
 (1, 'work_request', 'ALL', 1),
 (1, 'task', 'ALL', 1),
 (1, 'change_request', 'ALL', 1);
