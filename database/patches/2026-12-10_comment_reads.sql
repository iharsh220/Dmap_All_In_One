-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Item 58 (user 2026-12-10): unread count for comments (Profile > Comments, menu badge, "New" tags).
-- Adds 1 table (comment_reads) + 1 log event code (COMMENT.READ). Changes no existing row.
-- Old comments do not count as unread: each user's counter starts at their first visit.
-- Safe to run more than once. Run in phpMyAdmin (SQL tab or Import).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. new table (only if missing)
CREATE TABLE IF NOT EXISTS alembicdigilabs_Digi_dmap_revamp.comment_reads (
  id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id            INT UNSIGNED NOT NULL,
  user_id              INT UNSIGNED NOT NULL,
  work_request_id      INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '0 = all comments',
  task_id              INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '0 = the whole project thread',
  last_read_comment_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
  updated_at           DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_comment_reads (user_id, work_request_id, task_id),
  CONSTRAINT fk_comment_reads_tenant FOREIGN KEY (tenant_id) REFERENCES alembicdigilabs_Digi_dmap_revamp.tenants (id),
  CONSTRAINT fk_comment_reads_user   FOREIGN KEY (user_id)   REFERENCES alembicdigilabs_Digi_dmap_revamp.users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Comment read markers per user (unread count, item 58)';

-- 2. log event code
INSERT INTO alembicdigilabs_Digi_dmap_revamp.audit_event_types (code, category, description, severity, log_table, is_sensitive, notify) VALUES
 ('COMMENT.READ', 'COMMENT', 'Comments marked as read (all, or one project / task thread) (item 58)', 'info', 'audit_logs', 0, 0)
ON DUPLICATE KEY UPDATE description = VALUES(description), severity = VALUES(severity), notify = VALUES(notify);

-- 3. check: expect 1 and 1
SELECT
  (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'comment_reads') AS comment_reads_table,
  (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types WHERE code = 'COMMENT.READ') AS comment_read_event;
