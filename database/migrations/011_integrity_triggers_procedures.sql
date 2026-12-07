-- =====================================================================
-- 011_integrity_triggers_procedures.sql
-- Database-level guarantees that do not depend on application code:
--   1. Log tables are append-only (UPDATE refused, DELETE only by
--      sp_purge_logs which sets @dmap_retention_purge = 1).
--   2. Workflow history (status_history, review_decisions, submissions,
--      comment_versions) can never be changed or deleted.
--   3. Business records are soft-deleted only (no hard DELETE).
--   4. A review can only be recorded for the task's CURRENT submission
--      and in the matching stage => no stale or out-of-order approvals.
--   5. Comments keep every previous body.
--
-- Session flags (user variables):
--   @dmap_retention_purge = 1  set only inside sp_purge_logs
--   @dmap_migration       = 1  set only by the legacy import tool so it
--                              can insert historical reviews
-- Defence in depth: also apply database/grants.sql so the application
-- DB user has no DELETE privilege on log tables at all.
-- Requires DELIMITER support (mysql CLI, phpMyAdmin, HeidiSQL, DBeaver).
-- =====================================================================

SET NAMES utf8mb4;

DELIMITER $$

-- ---------- 1. append-only log tables --------------------------------
DROP TRIGGER IF EXISTS trg_audit_logs_bu $$
CREATE TRIGGER trg_audit_logs_bu BEFORE UPDATE ON audit_logs FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_logs is append-only'; END $$
DROP TRIGGER IF EXISTS trg_audit_logs_bd $$
CREATE TRIGGER trg_audit_logs_bd BEFORE DELETE ON audit_logs FOR EACH ROW
BEGIN IF IFNULL(@dmap_retention_purge, 0) <> 1 THEN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'audit_logs rows can only be removed by sp_purge_logs'; END IF; END $$

DROP TRIGGER IF EXISTS trg_auth_events_bu $$
CREATE TRIGGER trg_auth_events_bu BEFORE UPDATE ON auth_events FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'auth_events is append-only'; END $$
DROP TRIGGER IF EXISTS trg_auth_events_bd $$
CREATE TRIGGER trg_auth_events_bd BEFORE DELETE ON auth_events FOR EACH ROW
BEGIN IF IFNULL(@dmap_retention_purge, 0) <> 1 THEN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'auth_events rows can only be removed by sp_purge_logs'; END IF; END $$

DROP TRIGGER IF EXISTS trg_api_request_logs_bu $$
CREATE TRIGGER trg_api_request_logs_bu BEFORE UPDATE ON api_request_logs FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'api_request_logs is append-only'; END $$
DROP TRIGGER IF EXISTS trg_api_request_logs_bd $$
CREATE TRIGGER trg_api_request_logs_bd BEFORE DELETE ON api_request_logs FOR EACH ROW
BEGIN IF IFNULL(@dmap_retention_purge, 0) <> 1 THEN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'api_request_logs rows can only be removed by sp_purge_logs'; END IF; END $$

DROP TRIGGER IF EXISTS trg_data_access_logs_bu $$
CREATE TRIGGER trg_data_access_logs_bu BEFORE UPDATE ON data_access_logs FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'data_access_logs is append-only'; END $$
DROP TRIGGER IF EXISTS trg_data_access_logs_bd $$
CREATE TRIGGER trg_data_access_logs_bd BEFORE DELETE ON data_access_logs FOR EACH ROW
BEGIN IF IFNULL(@dmap_retention_purge, 0) <> 1 THEN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'data_access_logs rows can only be removed by sp_purge_logs'; END IF; END $$

DROP TRIGGER IF EXISTS trg_security_events_bu $$
CREATE TRIGGER trg_security_events_bu BEFORE UPDATE ON security_events FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'security_events is append-only'; END $$
DROP TRIGGER IF EXISTS trg_security_events_bd $$
CREATE TRIGGER trg_security_events_bd BEFORE DELETE ON security_events FOR EACH ROW
BEGIN IF IFNULL(@dmap_retention_purge, 0) <> 1 THEN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'security_events rows can only be removed by sp_purge_logs'; END IF; END $$

DROP TRIGGER IF EXISTS trg_error_logs_bu $$
CREATE TRIGGER trg_error_logs_bu BEFORE UPDATE ON error_logs FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'error_logs is append-only'; END $$
DROP TRIGGER IF EXISTS trg_error_logs_bd $$
CREATE TRIGGER trg_error_logs_bd BEFORE DELETE ON error_logs FOR EACH ROW
BEGIN IF IFNULL(@dmap_retention_purge, 0) <> 1 THEN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'error_logs rows can only be removed by sp_purge_logs'; END IF; END $$

DROP TRIGGER IF EXISTS trg_client_events_bu $$
CREATE TRIGGER trg_client_events_bu BEFORE UPDATE ON client_events FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'client_events is append-only'; END $$
DROP TRIGGER IF EXISTS trg_client_events_bd $$
CREATE TRIGGER trg_client_events_bd BEFORE DELETE ON client_events FOR EACH ROW
BEGIN IF IFNULL(@dmap_retention_purge, 0) <> 1 THEN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'client_events rows can only be removed by sp_purge_logs'; END IF; END $$

DROP TRIGGER IF EXISTS trg_job_runs_bu $$
CREATE TRIGGER trg_job_runs_bu BEFORE UPDATE ON job_runs FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'job_runs is append-only'; END $$
DROP TRIGGER IF EXISTS trg_job_runs_bd $$
CREATE TRIGGER trg_job_runs_bd BEFORE DELETE ON job_runs FOR EACH ROW
BEGIN IF IFNULL(@dmap_retention_purge, 0) <> 1 THEN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'job_runs rows can only be removed by sp_purge_logs'; END IF; END $$

DROP TRIGGER IF EXISTS trg_notification_deliveries_bu $$
CREATE TRIGGER trg_notification_deliveries_bu BEFORE UPDATE ON notification_deliveries FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'notification_deliveries is append-only'; END $$
DROP TRIGGER IF EXISTS trg_notification_deliveries_bd $$
CREATE TRIGGER trg_notification_deliveries_bd BEFORE DELETE ON notification_deliveries FOR EACH ROW
BEGIN IF IFNULL(@dmap_retention_purge, 0) <> 1 THEN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'notification_deliveries rows can only be removed by sp_purge_logs'; END IF; END $$

DROP TRIGGER IF EXISTS trg_log_purge_runs_bu $$
CREATE TRIGGER trg_log_purge_runs_bu BEFORE UPDATE ON log_purge_runs FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'log_purge_runs is append-only'; END $$
DROP TRIGGER IF EXISTS trg_log_purge_runs_bd $$
CREATE TRIGGER trg_log_purge_runs_bd BEFORE DELETE ON log_purge_runs FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'log_purge_runs is permanent'; END $$

-- ---------- 2. immutable workflow history ----------------------------
DROP TRIGGER IF EXISTS trg_status_history_bu $$
CREATE TRIGGER trg_status_history_bu BEFORE UPDATE ON status_history FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'status_history is immutable'; END $$
DROP TRIGGER IF EXISTS trg_status_history_bd $$
CREATE TRIGGER trg_status_history_bd BEFORE DELETE ON status_history FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'status_history is immutable'; END $$

DROP TRIGGER IF EXISTS trg_review_decisions_bu $$
CREATE TRIGGER trg_review_decisions_bu BEFORE UPDATE ON review_decisions FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'review_decisions is immutable'; END $$
DROP TRIGGER IF EXISTS trg_review_decisions_bd $$
CREATE TRIGGER trg_review_decisions_bd BEFORE DELETE ON review_decisions FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'review_decisions is immutable'; END $$

DROP TRIGGER IF EXISTS trg_submissions_bu $$
CREATE TRIGGER trg_submissions_bu BEFORE UPDATE ON submissions FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'submissions are immutable; create a new submission'; END $$
DROP TRIGGER IF EXISTS trg_submissions_bd $$
CREATE TRIGGER trg_submissions_bd BEFORE DELETE ON submissions FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'submissions are immutable'; END $$

DROP TRIGGER IF EXISTS trg_comment_versions_bu $$
CREATE TRIGGER trg_comment_versions_bu BEFORE UPDATE ON comment_versions FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'comment_versions is immutable'; END $$
DROP TRIGGER IF EXISTS trg_comment_versions_bd $$
CREATE TRIGGER trg_comment_versions_bd BEFORE DELETE ON comment_versions FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'comment_versions is immutable'; END $$

-- ---------- 3. soft delete only --------------------------------------
DROP TRIGGER IF EXISTS trg_users_bd $$
CREATE TRIGGER trg_users_bd BEFORE DELETE ON users FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'users are soft-deleted (set deleted_at)'; END $$

DROP TRIGGER IF EXISTS trg_work_requests_bd $$
CREATE TRIGGER trg_work_requests_bd BEFORE DELETE ON work_requests FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'work_requests are soft-deleted (set deleted_at)'; END $$

DROP TRIGGER IF EXISTS trg_tasks_bd $$
CREATE TRIGGER trg_tasks_bd BEFORE DELETE ON tasks FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'tasks are soft-deleted (set deleted_at)'; END $$

DROP TRIGGER IF EXISTS trg_change_requests_bd $$
CREATE TRIGGER trg_change_requests_bd BEFORE DELETE ON change_requests FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'change_requests are soft-deleted (set deleted_at)'; END $$

DROP TRIGGER IF EXISTS trg_attachments_bd $$
CREATE TRIGGER trg_attachments_bd BEFORE DELETE ON attachments FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'attachments are soft-deleted (set deleted_at)'; END $$

DROP TRIGGER IF EXISTS trg_comments_bd $$
CREATE TRIGGER trg_comments_bd BEFORE DELETE ON comments FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'comments are hidden, not deleted (set hidden_at)'; END $$

DROP TRIGGER IF EXISTS trg_user_role_scopes_bd $$
CREATE TRIGGER trg_user_role_scopes_bd BEFORE DELETE ON user_role_scopes FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'role grants are revoked, not deleted (set revoked_at)'; END $$

DROP TRIGGER IF EXISTS trg_task_assignments_bd $$
CREATE TRIGGER trg_task_assignments_bd BEFORE DELETE ON task_assignments FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'task_assignments are released, not deleted'; END $$

DROP TRIGGER IF EXISTS trg_work_request_managers_bd $$
CREATE TRIGGER trg_work_request_managers_bd BEFORE DELETE ON work_request_managers FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'work_request_managers are released, not deleted'; END $$

-- Uploaded file identity cannot change once uploaded
DROP TRIGGER IF EXISTS trg_attachments_bu $$
CREATE TRIGGER trg_attachments_bu BEFORE UPDATE ON attachments FOR EACH ROW
BEGIN
  IF OLD.upload_status = 'UPLOADED' AND (
       NOT (OLD.storage_key <=> NEW.storage_key)
    OR NOT (OLD.checksum_sha256 <=> NEW.checksum_sha256)
    OR NOT (OLD.original_name <=> NEW.original_name)
    OR NOT (OLD.work_request_id <=> NEW.work_request_id)
    OR NOT (OLD.submission_id <=> NEW.submission_id)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'uploaded file identity is immutable; upload a new attachment';
  END IF;
END $$

-- ---------- 5. comments keep their history ---------------------------
DROP TRIGGER IF EXISTS trg_comments_bu $$
CREATE TRIGGER trg_comments_bu BEFORE UPDATE ON comments FOR EACH ROW
BEGIN
  IF NOT (OLD.author_user_id <=> NEW.author_user_id)
     OR NOT (OLD.work_request_id <=> NEW.work_request_id)
     OR NOT (OLD.created_at <=> NEW.created_at) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'comment author/target/time are immutable';
  END IF;
  IF NOT (OLD.body <=> NEW.body) THEN
    IF NEW.edit_count <> OLD.edit_count + 1 OR NOT EXISTS (
         SELECT 1 FROM comment_versions cv
          WHERE cv.comment_id = OLD.id AND cv.version_no = NEW.edit_count) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'insert comment_versions row and increment edit_count before editing a comment';
    END IF;
  END IF;
END $$

-- ---------- 4. stale / out-of-order review guard ---------------------
DROP TRIGGER IF EXISTS trg_review_decisions_bi $$
CREATE TRIGGER trg_review_decisions_bi BEFORE INSERT ON review_decisions FOR EACH ROW
BEGIN
  DECLARE v_current BIGINT UNSIGNED;
  DECLARE v_status  VARCHAR(40);
  DECLARE v_sub_task INT UNSIGNED;

  SELECT task_id INTO v_sub_task FROM submissions WHERE id = NEW.submission_id;
  IF v_sub_task IS NULL OR v_sub_task <> NEW.task_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'submission does not belong to this task';
  END IF;

  IF IFNULL(@dmap_migration, 0) <> 1 THEN
    SELECT current_submission_id, status INTO v_current, v_status FROM tasks WHERE id = NEW.task_id;
    IF NOT (v_current <=> NEW.submission_id) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'stale submission: only the latest submission can be reviewed';
    END IF;
    IF NEW.stage = 'manager' AND v_status <> 'MANAGER_REVIEW' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'task is not waiting for manager review';
    END IF;
    IF NEW.stage = 'pmt' AND v_status <> 'PMT_REVIEW' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'task is not waiting for PMT review';
    END IF;
    IF NEW.stage = 'pmt' AND NOT EXISTS (
         SELECT 1 FROM review_decisions r
          WHERE r.submission_id = NEW.submission_id AND r.stage = 'manager' AND r.decision = 'approved') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'PMT cannot review before manager approval';
    END IF;
  END IF;
END $$

-- ---------- retention purge procedure --------------------------------
-- CALL sp_purge_logs(1, 'api_request_logs', <admin user id>);
-- Deletes rows older than the tenant policy in batches, then records
-- log_purge_runs + an audit_logs entry. Legal hold => nothing deleted.
DROP PROCEDURE IF EXISTS sp_purge_logs $$
CREATE PROCEDURE sp_purge_logs(IN p_tenant_id INT UNSIGNED, IN p_log_table VARCHAR(40), IN p_requested_by INT UNSIGNED)
BEGIN
  DECLARE v_days INT UNSIGNED;
  DECLARE v_hold TINYINT;
  DECLARE v_batch INT UNSIGNED;
  DECLARE v_cutoff DATETIME(3);
  DECLARE v_started DATETIME(3) DEFAULT UTC_TIMESTAMP(3);
  DECLARE v_total INT UNSIGNED DEFAULT 0;
  DECLARE v_rows INT DEFAULT 1;
  DECLARE v_time_col VARCHAR(30);
  DECLARE v_tenant_filter VARCHAR(60);

  DECLARE EXIT HANDLER FOR SQLEXCEPTION
  BEGIN
    SET @dmap_retention_purge = 0;
    INSERT INTO log_purge_runs (tenant_id, log_table, cutoff_before, rows_deleted, status, requested_by, started_at, finished_at, error_message)
    VALUES (p_tenant_id, p_log_table, IFNULL(v_cutoff, v_started), v_total, 'FAILED', p_requested_by, v_started, UTC_TIMESTAMP(3), 'SQL exception during purge');
    RESIGNAL;
  END;

  SELECT retain_days, legal_hold, batch_size INTO v_days, v_hold, v_batch
    FROM log_retention_policies WHERE tenant_id = p_tenant_id AND log_table = p_log_table;

  IF v_days IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'no retention policy for this tenant/table';
  END IF;

  SET v_cutoff = UTC_TIMESTAMP(3) - INTERVAL v_days DAY;

  IF v_hold = 1 THEN
    INSERT INTO log_purge_runs (tenant_id, log_table, cutoff_before, rows_deleted, status, requested_by, started_at, finished_at)
    VALUES (p_tenant_id, p_log_table, v_cutoff, 0, 'SKIPPED_LEGAL_HOLD', p_requested_by, v_started, UTC_TIMESTAMP(3));
  ELSE
    SET v_time_col = CASE p_log_table
        WHEN 'job_runs' THEN 'started_at'
        WHEN 'scheduled_job_runs' THEN 'started_at'
        WHEN 'notification_deliveries' THEN 'attempted_at'
        ELSE 'occurred_at' END;
    SET v_tenant_filter = IF(p_log_table = 'scheduled_job_runs', '1=1', CONCAT('tenant_id = ', p_tenant_id));

    -- whitelist: only these tables can ever be purged
    IF p_log_table NOT IN ('audit_logs','auth_events','api_request_logs','data_access_logs','security_events',
                           'error_logs','client_events','job_runs','notification_deliveries','scheduled_job_runs') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'table is not purgeable';
    END IF;

    SET @dmap_purge_sql = CONCAT('DELETE FROM ', p_log_table, ' WHERE ', v_tenant_filter,
                                 ' AND ', v_time_col, ' < ? LIMIT ', v_batch);
    SET @dmap_purge_cutoff = v_cutoff;
    PREPARE stmt_purge FROM @dmap_purge_sql;
    SET @dmap_retention_purge = 1;
    WHILE v_rows > 0 DO
      EXECUTE stmt_purge USING @dmap_purge_cutoff;
      SET v_rows = ROW_COUNT();
      SET v_total = v_total + GREATEST(v_rows, 0);
    END WHILE;
    SET @dmap_retention_purge = 0;
    DEALLOCATE PREPARE stmt_purge;

    INSERT INTO log_purge_runs (tenant_id, log_table, cutoff_before, rows_deleted, status, requested_by, started_at, finished_at)
    VALUES (p_tenant_id, p_log_table, v_cutoff, v_total, 'SUCCEEDED', p_requested_by, v_started, UTC_TIMESTAMP(3));
    UPDATE log_retention_policies SET last_purged_at = UTC_TIMESTAMP(3)
     WHERE tenant_id = p_tenant_id AND log_table = p_log_table;
  END IF;

  INSERT INTO audit_logs (tenant_id, event_code, category, action, outcome, severity, actor_type, actor_user_id,
                          entity_type, metadata, source)
  VALUES (p_tenant_id, 'AUDIT.LOGS_PURGED', 'AUDIT', 'purge', 'success', 'notice',
          IF(p_requested_by IS NULL, 'scheduler', 'user'), p_requested_by, 'log_table',
          JSON_OBJECT('log_table', p_log_table, 'cutoff_before', DATE_FORMAT(v_cutoff, '%Y-%m-%d %H:%i:%s'),
                      'rows_deleted', v_total, 'legal_hold', v_hold), 'db_procedure');
END $$

DELIMITER ;
