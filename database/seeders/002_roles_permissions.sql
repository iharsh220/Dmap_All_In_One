-- =====================================================================
-- 002_roles_permissions.sql - system roles, permission catalog, matrix
-- System roles: tenant_id NULL, is_system 1. Tenants may add custom roles.
-- Idempotent.
-- =====================================================================
SET NAMES utf8mb4;

-- ---------------------------------------------------------------- roles
INSERT INTO roles (tenant_id, code, name, description, is_system, allowed_scope_types, priority) VALUES
 (NULL, 'PLATFORM_ADMIN', 'Platform Admin', 'SaaS operator; manages tenants',                     1, 'platform',                       1),
 (NULL, 'TENANT_ADMIN',   'Admin',          'Organization administrator (legacy Super Admin)',     1, 'tenant',                         10),
 (NULL, 'PMT',            'PMT',            'Requester / product-marketing team member',           1, 'tenant,department,division,project', 30),
 (NULL, 'MANAGER',        'Manager',        'Creative manager of a division',                      1, 'tenant,division,project',        20),
 (NULL, 'CREATIVE_HEAD',  'Creative Head',  'Manager rights in all verticals (item 105)',          1, 'tenant',                         15),
 (NULL, 'CREATIVE_LEAD',  'Creative Lead',  'Backup for creative managers',                        1, 'division,project',               25),
 (NULL, 'ARTIST',         'Artist / User',  'Creative user who executes tasks',                    1, 'division,project',               40),
 (NULL, 'AUDITOR',        'Auditor',        'Read-only access including audit logs',               1, 'tenant,department,division',     50),
 (NULL, 'VIEWER',         'Viewer',         'Read-only business view (e.g. leadership)',           1, 'tenant,department,division,project', 60),
 (NULL, 'FIELD_USER',     'Field User',     'Field force (MR/AM/RM/ZM) - activities only',         1, 'division',                       70)
ON DUPLICATE KEY UPDATE name = VALUES(name), description = VALUES(description),
                        allowed_scope_types = VALUES(allowed_scope_types), priority = VALUES(priority);

-- ---------------------------------------------------------- permissions
INSERT INTO permissions (code, module, name, is_sensitive) VALUES
 ('dashboard.view',              'dashboard',     'View dashboard', 0),
 ('search.global',               'search',        'Use global search (results still scope-filtered)', 0),
 ('project.view',                'project',       'View projects', 0),
 ('project.manage',              'project',       'Create / edit / archive projects', 0),
 ('work_request.view',           'work_request',  'View work requests', 0),
 ('work_request.create',         'work_request',  'Raise a work request', 0),
 ('work_request.update_own',     'work_request',  'Edit own request before acceptance', 0),
 ('work_request.cancel',         'work_request',  'Cancel a work request', 0),
 ('work_request.resubmit',       'work_request',  'Resubmit a deferred request', 0),
 ('work_request.accept',         'work_request',  'Accept a request (manager)', 0),
 ('work_request.defer',          'work_request',  'Defer a request back to PMT', 0),
 ('work_request.reject',         'work_request',  'Reject a request', 0),
 ('work_request.assign_manager', 'work_request',  'Add / release request managers', 0),
 ('task.view',                   'task',          'View tasks', 0),
 ('task.create',                 'task',          'Create tasks', 0),
 ('task.update',                 'task',          'Edit task details / dates', 0),
 ('task.assign',                 'task',          'Assign task to artist', 0),
 ('task.reassign',               'task',          'Reassign task', 0),
 ('task.accept',                 'task',          'Accept an assigned task (artist)', 0),
 ('task.decline',                'task',          'Decline an assigned task (artist)', 0),
 ('task.start',                  'task',          'Start work', 0),
 ('task.submit',                 'task',          'Submit deliverables', 0),
 ('task.hold',                   'task',          'Put task on hold / resume', 0),
 ('task.cancel',                 'task',          'Cancel a task', 0),
 ('task.delete',                 'task',          'Soft-delete a task (project / task manager, admin)', 1),
 ('work_request.delete',         'work_request',  'Soft-delete a project (project manager, admin)', 1),
 ('review.manager_decide',       'review',        'Manager approve / reject submission', 0),
 ('review.pmt_decide',           'review',        'PMT final approve / request changes', 0),
 ('change_request.create',       'change_request','Raise change request', 0),
 ('change_request.accept',       'change_request','Accept change request (manager)', 0),
 ('change_request.cancel',       'change_request','Cancel change request', 0),
 ('comment.view',                'comment',       'Read comments', 0),
 ('comment.create',              'comment',       'Write comments', 0),
 ('comment.view_internal',       'comment',       'Read internal creative-team comments', 0),
 ('comment.moderate',            'comment',       'Hide comments', 0),
 ('attachment.view',             'attachment',    'List attachments', 0),
 ('attachment.upload',           'attachment',    'Upload files', 0),
 ('attachment.download',         'attachment',    'Download files', 0),
 ('attachment.share_with_pmt',   'attachment',    'Share files with PMT', 0),
 ('attachment.delete',           'attachment',    'Soft-delete files', 0),
 ('feedback.create',             'feedback',      'Give task feedback', 0),
 ('feedback.view',               'feedback',      'Read feedback', 0),
 ('report.view',                 'report',        'View reports', 0),
 ('report.export',               'report',        'Export reports (logged)', 0),
 ('handover.manage',             'access',        'Run manager handover', 1),
 ('user.view',                   'user',          'View users', 0),
 ('user.manage',                 'user',          'Create / edit / deactivate users', 1),
 ('user.unlock',                 'user',          'Unlock users', 1),
 ('user.reset_password',         'user',          'Send password reset', 1),
 ('role.view',                   'access',        'View roles and grants', 0),
 ('role.manage',                 'access',        'Create / edit roles and role permissions', 1),
 ('access.grant',                'access',        'Grant scoped roles', 1),
 ('access.revoke',               'access',        'Revoke scoped roles', 1),
 ('org.manage',                  'org',           'Manage departments, divisions, locations, designations', 1),
 ('catalog.manage',              'catalog',       'Manage request/project/task/change types', 0),
 ('rate_card.view',              'rate_card',     'View rate card', 0),
 ('rate_card.manage',            'rate_card',     'Import / edit rate card', 0),
 ('leave.apply',                 'leave',         'Record / edit own leaves', 0),
 ('leave.view',                  'leave',         'View leaves', 0),
 ('leave.manage',                'leave',         'Import / edit leaves', 0),
 ('work_report.view',            'work_report',   'View work reports', 0),
 ('work_report.create',          'work_report',   'Log own work report', 0),
 ('work_report.manage',          'work_report',   'Edit any work report', 0),
 ('weekly_report.view',          'weekly_report', 'View weekly report', 0),
 ('weekly_report.manage',        'weekly_report', 'Edit weekly report', 0),
 ('field_activity.view',         'field',         'View field activities', 0),
 ('field_activity.manage',       'field',         'Manage field activities', 0),
 ('doctor.view',                 'field',         'View doctors', 0),
 ('doctor.manage',               'field',         'Import / edit doctors', 0),
 ('master_data_request.create',  'master_data',   'Ask admin for master-data change', 0),
 ('master_data_request.resolve', 'master_data',   'Resolve master-data requests', 0),
 ('notification.view_own',       'notification',  'Read own notifications', 0),
 ('notification.template_manage','notification',  'Edit email templates', 1),
 ('audit.view',                  'audit',         'Search audit logs (scope-filtered)', 1),
 ('audit.export',                'audit',         'Export audit logs', 1),
 ('audit.retention_manage',      'audit',         'Change log retention', 1),
 ('security_log.view',           'audit',         'View auth / security / API logs', 1),
 ('settings.view',               'settings',      'View tenant settings', 0),
 ('settings.manage',             'settings',      'Change tenant settings', 1),
 ('job.view',                    'system',        'View jobs, outbox, deliveries', 0),
 ('job.retry',                   'system',        'Retry failed jobs', 1),
 ('migration.run',               'system',        'Run legacy migration', 1),
 ('tenant.manage',               'platform',      'Manage tenants (platform only)', 1)
ON DUPLICATE KEY UPDATE module = VALUES(module), name = VALUES(name), is_sensitive = VALUES(is_sensitive);

-- ------------------------------------------------------- role matrix
-- helper: grant a comma separated list of permission codes to a system role
-- PLATFORM_ADMIN: everything
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
 WHERE r.tenant_id IS NULL AND r.code = 'PLATFORM_ADMIN';

-- TENANT_ADMIN: everything except platform tenant management
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
 WHERE r.tenant_id IS NULL AND r.code = 'TENANT_ADMIN' AND p.code <> 'tenant.manage';

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
  ON FIND_IN_SET(p.code, CASE r.code
   WHEN 'PMT' THEN
     'dashboard.view,search.global,project.view,project.manage,work_request.view,work_request.create,work_request.update_own,work_request.cancel,work_request.resubmit,task.view,review.pmt_decide,change_request.create,change_request.cancel,comment.view,comment.create,attachment.view,attachment.upload,attachment.download,feedback.create,feedback.view,report.view,report.export,master_data_request.create,notification.view_own'
   WHEN 'MANAGER' THEN
     'dashboard.view,work_request.cancel,change_request.cancel,work_request.delete,task.delete,search.global,project.view,work_request.view,work_request.accept,work_request.defer,work_request.reject,work_request.assign_manager,task.view,task.create,task.update,task.assign,task.reassign,task.hold,task.cancel,review.manager_decide,change_request.accept,comment.view,comment.create,comment.view_internal,comment.moderate,attachment.view,attachment.upload,attachment.download,attachment.share_with_pmt,feedback.view,report.view,report.export,user.view,leave.apply,leave.view,leave.manage,work_report.view,work_report.create,work_report.manage,weekly_report.view,weekly_report.manage,rate_card.view,master_data_request.create,notification.view_own,audit.view'
   WHEN 'CREATIVE_LEAD' THEN
     'dashboard.view,search.global,project.view,work_request.view,work_request.accept,work_request.defer,task.view,task.create,task.update,task.assign,task.reassign,task.hold,review.manager_decide,change_request.accept,comment.view,comment.create,comment.view_internal,attachment.view,attachment.upload,attachment.download,attachment.share_with_pmt,feedback.view,report.view,user.view,leave.apply,leave.view,leave.manage,work_report.view,work_report.create,work_report.manage,weekly_report.view,rate_card.view,master_data_request.create,notification.view_own'
   WHEN 'ARTIST' THEN
     'dashboard.view,search.global,work_request.view,task.view,task.accept,task.decline,task.start,task.submit,comment.view,comment.create,comment.view_internal,attachment.view,attachment.upload,attachment.download,leave.apply,work_report.view,work_report.create,master_data_request.create,notification.view_own'
   WHEN 'AUDITOR' THEN
     'dashboard.view,search.global,project.view,work_request.view,task.view,comment.view,comment.view_internal,attachment.view,attachment.download,feedback.view,report.view,report.export,user.view,role.view,rate_card.view,leave.apply,leave.view,work_report.view,weekly_report.view,audit.view,audit.export,security_log.view,settings.view,job.view,notification.view_own'
   WHEN 'VIEWER' THEN
     'dashboard.view,search.global,project.view,work_request.view,task.view,comment.view,attachment.view,attachment.download,feedback.view,report.view,notification.view_own'
   WHEN 'FIELD_USER' THEN
     'dashboard.view,field_activity.view,doctor.view,notification.view_own'
   ELSE '' END) > 0
 WHERE r.tenant_id IS NULL;

-- user 2026-12-11: a manager can give a task to anyone of the own team (manager, lead, artist) or to themself,
-- so MANAGER + CREATIVE_LEAD may also accept / start / submit / decline. Only the person the task is assigned to
-- can do these steps (checked in the app), so this does not let them act on other people's tasks.
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('task.accept','task.decline','task.start','task.submit')
 WHERE r.tenant_id IS NULL AND r.code IN ('MANAGER','CREATIVE_LEAD');

-- user 2026-12-14: "jo rights manager ko hai same creative lead ko hai": the Creative Lead gets every right of the
-- manager (patch 2026-12-14_lead_same_as_manager.sql). Kept last so it also copies the rights given above.
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT l.id, rp.permission_id
  FROM roles l
  JOIN roles m ON m.tenant_id IS NULL AND m.code = 'MANAGER'
  JOIN role_permissions rp ON rp.role_id = m.id
 WHERE l.tenant_id IS NULL AND l.code IN ('CREATIVE_LEAD','CREATIVE_HEAD'); -- item 105 (T2): the Creative Head too, in every vertical
