-- =====================================================================
-- 017_comment_reads.sql
-- Item 58 (user 2026-12-10): unread count for comments.
-- Read markers per user: "every comment up to last_read_comment_id is read".
--   work_request_id = 0 AND task_id = 0  -> all comments (set by "mark all read" / opening the Comments tab;
--                                           made on first use at the newest comment, so old comments never count)
--   work_request_id = X AND task_id = 0  -> the project page thread (all comments of project X)
--   work_request_id = X AND task_id = Y  -> the task page thread
-- Unread = comments by others on my work (see commentFeed.service, view "to_me") newer than every marker.
-- Private to the user. 0 = "none", so no foreign key on work_request_id / task_id.
-- =====================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS comment_reads (
  id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id            INT UNSIGNED NOT NULL,
  user_id              INT UNSIGNED NOT NULL,
  work_request_id      INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '0 = all comments',
  task_id              INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '0 = the whole project thread',
  last_read_comment_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
  updated_at           DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_comment_reads (user_id, work_request_id, task_id),
  CONSTRAINT fk_comment_reads_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_comment_reads_user   FOREIGN KEY (user_id)   REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Comment read markers per user (unread count, item 58)';
