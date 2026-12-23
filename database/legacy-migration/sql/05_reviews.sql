-- =====================================================================
-- Legacy -> revamp migration, part 05: submissions, review decisions, delivery metrics.
-- (docs/MIGRATION.md). Needs parts 01-04 first.
-- Legacy had no submissions table (the artist's work overwrote the task / issue row),
-- so submissions are rebuilt from the review trail:
--   * one submission per legacy MANAGER review row (each manager decision reviewed one delivery);
--     submitted_at = the artist's last 'submitted' history event of that revision before the
--     decision (history starts 2026-07), else the decision time;
--   * a revision that was delivered (finished, or waiting for review now) but has no manager
--     review row gets one submission marked "migrated";
--   * a task waiting for MANAGER review whose last submission was already decided gets one
--     open submission (the one the manager reviews next).
-- task_review_history mixes task and change reviews (no issue id): each row belongs to the
-- revision that was open at its time (R1 from the start, R(n) from the change's creation).
-- Decisions (inserted with @dmap_migration = 1, so the live-workflow checks are skipped):
--   manager approved -> manager / approved;  manager change_request -> manager / rejected
--   PMT approved     -> pmt / approved;      PMT change_request from pm_review -> pmt / changes_requested
--   PMT change_request from final_approved = a change on finished work: no decision (part 04 has the change)
--   A PMT row goes to the newest manager-approved submission of its revision before it;
--   only the first PMT row per submission is kept (the rest are reported).
-- Tasks waiting for PMT review whose submission has no manager approval in legacy get a
-- manager approval marked "migrated" (else the new app could never let the PMT decide).
-- Metrics (the 15 legacy delivery columns) go to the newest submission of each revision:
-- R1 from tasks, R(n) from the change (issue_assignments). Only non-zero values are stored.
-- Safe to run again (submissions.idempotency_key 'legacy-...' / unique decision per stage).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
SET time_zone = '+00:00';
USE alembicdigilabs_Digi_dmap_revamp;
SET @dmap_migration = 1;
SET @ist_cut = '2026-04-29 08:00:00';

-- an earlier run of this part that stopped half way (error / timeout) is closed as FAILED
UPDATE migration_runs SET status = 'FAILED', finished_at = UTC_TIMESTAMP(3) WHERE status = 'RUNNING' AND source_label = 'alembicdigilabs_Digi_dmap: 05 reviews';
INSERT INTO migration_runs (tenant_id, run_uuid, mode, source_label, tool_version, status, operator, started_at)
VALUES (1, UUID(), 'apply', 'alembicdigilabs_Digi_dmap: 05 reviews', 'sql-1.0', 'RUNNING', CURRENT_USER(), UTC_TIMESTAMP(3));
SET @run = LAST_INSERT_ID();

-- ---------------------------------------------------------------- helper: revision time windows
DROP TEMPORARY TABLE IF EXISTS mig_rev;
CREATE TEMPORARY TABLE mig_rev (
  revision_id INT UNSIGNED PRIMARY KEY, task_id INT UNSIGNED NOT NULL, legacy_task_id INT NOT NULL, rev_no SMALLINT UNSIGNED NOT NULL,
  opened_at DATETIME(3) NOT NULL, next_opened_at DATETIME(3) NULL, work_request_id INT UNSIGNED NOT NULL,
  artist_id INT UNSIGNED NULL, fallback_user INT UNSIGNED NULL,
  KEY (legacy_task_id, rev_no)
);
INSERT INTO mig_rev (revision_id, task_id, legacy_task_id, rev_no, opened_at, next_opened_at, work_request_id, artist_id, fallback_user)
SELECT r.id, r.task_id, mt.legacy_id, r.revision_no, r.opened_at, r2.opened_at, n.work_request_id,
       (SELECT a.assignee_user_id FROM task_assignments a WHERE a.revision_id = r.id AND a.assignment_role = 'artist' ORDER BY a.id LIMIT 1),
       COALESCE(n.responsible_manager_id, n.created_by)
  FROM task_revisions r
  JOIN tasks n ON n.id = r.task_id
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.target_table = 'tasks' AND mt.target_id = n.id
  LEFT JOIN task_revisions r2 ON r2.task_id = r.task_id AND r2.revision_no = r.revision_no + 1;

-- artist 'submitted' events (UTC), per legacy task
DROP TEMPORARY TABLE IF EXISTS mig_submit_evt;
CREATE TEMPORARY TABLE mig_submit_evt (legacy_task_id INT NOT NULL, at DATETIME NOT NULL, KEY (legacy_task_id, at));
INSERT INTO mig_submit_evt
SELECT h.task_id, IF(h.created_at < @ist_cut, h.created_at, h.created_at - INTERVAL 330 MINUTE)
  FROM alembicdigilabs_Digi_dmap.task_history h WHERE h.action = 'submitted'
UNION ALL
SELECT i.task_id, IF(h.created_at < @ist_cut, h.created_at, h.created_at - INTERVAL 330 MINUTE)
  FROM alembicdigilabs_Digi_dmap.issue_history h JOIN alembicdigilabs_Digi_dmap.issue_assignments i ON i.id = h.issue_assignment_id
 WHERE h.action = 'submitted' AND i.task_id IS NOT NULL;

-- ---------------------------------------------------------------- helper: review rows -> revision
DROP TEMPORARY TABLE IF EXISTS mig_review;
CREATE TEMPORARY TABLE mig_review (
  review_id INT PRIMARY KEY, revision_id INT UNSIGNED NOT NULL, task_id INT UNSIGNED NOT NULL, stage VARCHAR(10) NOT NULL,
  decision VARCHAR(20) NOT NULL, reviewer INT UNSIGNED NOT NULL, at DATETIME(3) NOT NULL, comments TEXT NULL,
  sub_no SMALLINT UNSIGNED NULL, submission_id BIGINT UNSIGNED NULL, KEY (revision_id, at)
);
INSERT INTO mig_review (review_id, revision_id, task_id, stage, decision, reviewer, at, comments)
SELECT rh.id,
       -- a PMT change request opens the next revision in the same second: it belongs to the revision before
       (SELECT v.revision_id FROM mig_rev v WHERE v.legacy_task_id = rh.task_id
           AND (v.rev_no = 1 OR v.opened_at <= rh.created_at
                 - INTERVAL IF(rh.reviewer_type = 'project_manager' AND rh.action = 'change_request', 600, 0) SECOND)
         ORDER BY v.rev_no DESC LIMIT 1),
       mt.target_id,
       IF(rh.reviewer_type = 'manager', 'manager', 'pmt'),
       CASE WHEN rh.action = 'approved' THEN 'approved' WHEN rh.reviewer_type = 'manager' THEN 'rejected' ELSE 'changes_requested' END,
       mu.target_id, rh.created_at, NULLIF(TRIM(rh.comments), '')
  FROM alembicdigilabs_Digi_dmap.task_review_history rh
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.legacy_id = rh.task_id AND mt.target_table = 'tasks'
  JOIN legacy_id_mappings mu ON mu.tenant_id = 1 AND mu.legacy_table = 'users' AND mu.legacy_id = rh.reviewer_id AND mu.target_table = 'users'
 WHERE NOT (rh.reviewer_type = 'project_manager' AND rh.action = 'change_request' AND COALESCE(rh.previous_stage, '') <> 'pm_review');

-- number the manager reviews inside each revision (= submission number)
DROP TEMPORARY TABLE IF EXISTS mig_review_no;
CREATE TEMPORARY TABLE mig_review_no (review_id INT PRIMARY KEY, sub_no SMALLINT UNSIGNED NOT NULL);
INSERT INTO mig_review_no
SELECT review_id, ROW_NUMBER() OVER (PARTITION BY revision_id ORDER BY at, review_id) FROM mig_review WHERE stage = 'manager';
UPDATE mig_review m JOIN mig_review_no x ON x.review_id = m.review_id SET m.sub_no = x.sub_no;

-- the artist's last comment and output link per revision (legacy kept one per task / change: "Output Link"; item 139). Submissions cannot be
-- changed after insert (trigger), so it is worked out first and written into the newest submission.
DROP TEMPORARY TABLE IF EXISTS mig_rev_note;
CREATE TEMPORARY TABLE mig_rev_note (revision_id INT UNSIGNED PRIMARY KEY, comments TEXT NULL, link VARCHAR(500) NULL,
                                     max_sub SMALLINT UNSIGNED NOT NULL DEFAULT 0, pending TINYINT NOT NULL DEFAULT 0);
INSERT INTO mig_rev_note (revision_id, comments, link)
SELECT v.revision_id, NULLIF(LEFT(TRIM(t.comments), 5000), ''), NULLIF(TRIM(t.link), '')
  FROM mig_rev v JOIN alembicdigilabs_Digi_dmap.tasks t ON t.id = v.legacy_task_id WHERE v.rev_no = 1;
INSERT INTO mig_rev_note (revision_id, comments, link)
SELECT c.revision_id, NULLIF(LEFT(TRIM(i.comments), 5000), ''), NULLIF(TRIM(i.link), '')
  FROM change_requests c
  JOIN legacy_id_mappings mc ON mc.tenant_id = 1 AND mc.legacy_table = 'issue_assignments' AND mc.target_table = 'change_requests' AND mc.target_id = c.id
  JOIN alembicdigilabs_Digi_dmap.issue_assignments i ON i.id = mc.legacy_id;
UPDATE mig_rev_note rn JOIN (SELECT revision_id, MAX(sub_no) mx FROM mig_review WHERE stage = 'manager' GROUP BY revision_id) x
    ON x.revision_id = rn.revision_id SET rn.max_sub = x.mx;
-- an open delivery is added below for tasks waiting for the manager whose last delivery was already decided
UPDATE mig_rev_note rn JOIN tasks n ON n.current_revision_id = rn.revision_id
   SET rn.pending = 1 WHERE n.status = 'MANAGER_REVIEW' AND rn.max_sub > 0;

-- ---------------------------------------------------------------- submissions (one per manager review)
INSERT INTO submissions (tenant_id, public_id, task_id, revision_id, work_request_id, submission_no, version_label, submitted_by,
                         comments, link, submitted_at, idempotency_key)
SELECT 1, UUID(), m.task_id, m.revision_id, v.work_request_id, m.sub_no, CONCAT('R', v.rev_no, '.S', m.sub_no),
       COALESCE(v.artist_id, v.fallback_user, m.reviewer), IF(m.sub_no = rn.max_sub AND rn.pending = 0, rn.comments, NULL),
       IF(m.sub_no = rn.max_sub AND rn.pending = 0, rn.link, NULL),
       COALESCE((SELECT MAX(e.at) FROM mig_submit_evt e WHERE e.legacy_task_id = v.legacy_task_id AND e.at <= m.at AND e.at >= v.opened_at), m.at),
       CONCAT('legacy-trh-', m.review_id)
  FROM mig_review m JOIN mig_rev v ON v.revision_id = m.revision_id LEFT JOIN mig_rev_note rn ON rn.revision_id = m.revision_id
 WHERE m.stage = 'manager'
   AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.task_id = m.task_id AND s.idempotency_key = CONCAT('legacy-trh-', m.review_id));

UPDATE mig_review m JOIN submissions s ON s.task_id = m.task_id AND s.idempotency_key = CONCAT('legacy-trh-', m.review_id)
   SET m.submission_id = s.id WHERE m.stage = 'manager';

-- manager decisions
INSERT INTO review_decisions (tenant_id, task_id, revision_id, submission_id, work_request_id, stage, decision, reason,
                              reviewer_user_id, reviewer_role_code, decided_at)
SELECT 1, m.task_id, m.revision_id, m.submission_id, v.work_request_id, 'manager', m.decision, m.comments, m.reviewer, 'LEGACY', m.at
  FROM mig_review m JOIN mig_rev v ON v.revision_id = m.revision_id
 WHERE m.stage = 'manager' AND m.submission_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM review_decisions d WHERE d.submission_id = m.submission_id AND d.stage = 'manager');

-- PMT rows -> newest manager-approved submission of the revision decided before the PMT row
DROP TEMPORARY TABLE IF EXISTS mig_pmt_pick;
CREATE TEMPORARY TABLE mig_pmt_pick (review_id INT PRIMARY KEY, submission_id BIGINT UNSIGNED NULL);
INSERT INTO mig_pmt_pick
SELECT m.review_id,
       (SELECT d.submission_id FROM review_decisions d
         WHERE d.revision_id = m.revision_id AND d.stage = 'manager' AND d.decision = 'approved' AND d.decided_at <= m.at
         ORDER BY d.decided_at DESC, d.id DESC LIMIT 1)
  FROM mig_review m WHERE m.stage = 'pmt';
UPDATE mig_review m JOIN mig_pmt_pick p ON p.review_id = m.review_id SET m.submission_id = p.submission_id;

DROP TEMPORARY TABLE IF EXISTS mig_pmt_first;
CREATE TEMPORARY TABLE mig_pmt_first (submission_id BIGINT UNSIGNED PRIMARY KEY, review_id INT NOT NULL);
INSERT INTO mig_pmt_first
SELECT x.submission_id, x.review_id FROM
  (SELECT submission_id, review_id, ROW_NUMBER() OVER (PARTITION BY submission_id ORDER BY at, review_id) rn
     FROM mig_review WHERE stage = 'pmt' AND submission_id IS NOT NULL) x WHERE x.rn = 1;

INSERT INTO review_decisions (tenant_id, task_id, revision_id, submission_id, work_request_id, stage, decision, reason,
                              reviewer_user_id, reviewer_role_code, change_request_id, decided_at)
SELECT 1, m.task_id, m.revision_id, m.submission_id, v.work_request_id, 'pmt', m.decision,
       COALESCE(m.comments, IF(m.decision = 'changes_requested', 'Changes requested (legacy)', NULL)),
       m.reviewer, 'LEGACY',
       IF(m.decision = 'changes_requested',
          (SELECT c.id FROM change_requests c JOIN task_revisions r ON r.id = c.revision_id
            WHERE c.task_id = m.task_id AND r.revision_no = v.rev_no + 1), NULL),
       m.at
  FROM mig_pmt_first f JOIN mig_review m ON m.review_id = f.review_id JOIN mig_rev v ON v.revision_id = m.revision_id
 WHERE NOT EXISTS (SELECT 1 FROM review_decisions d WHERE d.submission_id = m.submission_id AND d.stage = 'pmt');

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'task_review_history', m.review_id, IF(m.submission_id IS NULL, 'orphan', 'duplicate'), 'info', 'project_manager', m.decision,
       IF(m.submission_id IS NULL, 'PMT review without an earlier manager approval in the same revision: kept only in the history',
          'Second PMT review of the same delivery: kept only in the history'), 'skipped'
  FROM mig_review m
 WHERE m.stage = 'pmt' AND NOT EXISTS (SELECT 1 FROM mig_pmt_first f WHERE f.review_id = m.review_id)
   AND NOT EXISTS (SELECT 1 FROM migration_issues x WHERE x.legacy_table = 'task_review_history' AND x.legacy_id = m.review_id);

-- ---------------------------------------------------------------- delivered revisions without any review row
-- (finished revisions, or the current revision of a task that waits for a review now)
INSERT INTO submissions (tenant_id, public_id, task_id, revision_id, work_request_id, submission_no, version_label, submitted_by,
                         comments, link, submitted_at, idempotency_key)
SELECT 1, UUID(), v.task_id, v.revision_id, v.work_request_id, 1, CONCAT('R', v.rev_no, '.S1'),
       COALESCE(v.artist_id, v.fallback_user), COALESCE(rn.comments, 'Migrated: legacy kept no review trail for this delivery'), rn.link,
       COALESCE(r.closed_at, n.updated_at), CONCAT('legacy-rev-', v.revision_id)
  FROM mig_rev v JOIN task_revisions r ON r.id = v.revision_id JOIN tasks n ON n.id = v.task_id
  LEFT JOIN mig_rev_note rn ON rn.revision_id = v.revision_id
 WHERE (r.status = 'completed' OR (n.current_revision_id = r.id AND n.status IN ('MANAGER_REVIEW','PMT_REVIEW')))
   AND COALESCE(v.artist_id, v.fallback_user) IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.revision_id = v.revision_id);

-- waiting for MANAGER review, last delivery already decided -> the open delivery the manager reviews next
INSERT INTO submissions (tenant_id, public_id, task_id, revision_id, work_request_id, submission_no, version_label, submitted_by,
                         comments, link, submitted_at, idempotency_key)
SELECT 1, UUID(), n.id, r.id, n.work_request_id, x.n + 1, CONCAT('R', r.revision_no, '.S', x.n + 1),
       COALESCE(v.artist_id, v.fallback_user), COALESCE(rn.comments, 'Migrated: delivery waiting for the manager in legacy'), rn.link,
       GREATEST(n.updated_at, x.last_at), CONCAT('legacy-pending-', r.id)
  FROM tasks n JOIN task_revisions r ON r.id = n.current_revision_id JOIN mig_rev v ON v.revision_id = r.id
  LEFT JOIN mig_rev_note rn ON rn.revision_id = r.id
  JOIN (SELECT s.revision_id, MAX(s.submission_no) n, MAX(s.submitted_at) last_at FROM submissions s GROUP BY s.revision_id) x ON x.revision_id = r.id
 WHERE n.status = 'MANAGER_REVIEW'
   AND EXISTS (SELECT 1 FROM review_decisions d JOIN submissions s ON s.id = d.submission_id
                WHERE d.revision_id = r.id AND d.stage = 'manager' AND s.submission_no = x.n)
   AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.task_id = n.id AND s.idempotency_key = CONCAT('legacy-pending-', r.id));

-- ---------------------------------------------------------------- current submission = newest of the current revision
UPDATE tasks n
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.target_table = 'tasks' AND mt.target_id = n.id
  JOIN (SELECT s.revision_id, MAX(s.id) sid FROM submissions s
         WHERE s.submission_no = (SELECT MAX(s2.submission_no) FROM submissions s2 WHERE s2.revision_id = s.revision_id)
         GROUP BY s.revision_id) cur ON cur.revision_id = n.current_revision_id
   SET n.current_submission_id = cur.sid
 WHERE n.current_submission_id IS NULL OR n.current_submission_id <> cur.sid;

-- waiting for PMT review, but no manager approval of the current delivery in legacy: add one (marked)
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, 'tasks', mt.legacy_id, 'info', 'info', 'manager_approval', CAST(n.current_submission_id AS CHAR),
       'Task waits for the PMT but legacy has no manager approval row: a manager approval marked "migrated" was added', 'defaulted'
  FROM tasks n JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.target_table = 'tasks' AND mt.target_id = n.id
 WHERE n.status = 'PMT_REVIEW' AND n.current_submission_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM review_decisions d WHERE d.submission_id = n.current_submission_id AND d.stage = 'manager')
   AND NOT EXISTS (SELECT 1 FROM migration_issues x WHERE x.legacy_table = 'tasks' AND x.legacy_id = mt.legacy_id AND x.field_name = 'manager_approval');
INSERT INTO review_decisions (tenant_id, task_id, revision_id, submission_id, work_request_id, stage, decision, reason,
                              reviewer_user_id, reviewer_role_code, decided_at)
SELECT 1, n.id, s.revision_id, s.id, n.work_request_id, 'manager', 'approved',
       -- item 164 (user 2026-12-23): only say "shared" when the old D-Map really shared it (intimate_client <> 0 / a share date)
       IF(EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap.tasks lt WHERE lt.id = mt.legacy_id AND n.current_revision_no = 1
                     AND (COALESCE(lt.intimate_client, 0) <> 0 OR lt.shared_with_client_at IS NOT NULL))
          OR EXISTS (SELECT 1 FROM change_requests c
                       JOIN legacy_id_mappings mc ON mc.tenant_id = 1 AND mc.legacy_table = 'issue_assignments' AND mc.target_table = 'change_requests' AND mc.target_id = c.id
                       JOIN alembicdigilabs_Digi_dmap.issue_assignments li ON li.id = mc.legacy_id
                      WHERE c.revision_id = n.current_revision_id AND (COALESCE(li.intimate_client, 0) <> 0 OR li.shared_with_client_at IS NOT NULL)),
          'Migrated: legacy shared this delivery with the PMT without a review row',
          'Migrated: approved by the manager in the old D-Map (never shared with the requester)'),
       COALESCE(n.responsible_manager_id, n.created_by, s.submitted_by), 'MIGRATION', s.submitted_at
  FROM tasks n JOIN submissions s ON s.id = n.current_submission_id
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.target_table = 'tasks' AND mt.target_id = n.id
 WHERE n.status = 'PMT_REVIEW'
   AND NOT EXISTS (SELECT 1 FROM review_decisions d WHERE d.submission_id = s.id AND d.stage = 'manager');

-- the new app shows MANAGER_REWORK when the manager's last decision on the current delivery was a rejection:
-- a legacy task "waiting for the manager" whose newest delivery is already rejected stays MANAGER_REVIEW
-- through the open submission above, so nothing else to do here.

-- ---------------------------------------------------------------- delivery metrics (newest submission of each revision)
DROP TEMPORARY TABLE IF EXISTS mig_last_sub;
CREATE TEMPORARY TABLE mig_last_sub (revision_id INT UNSIGNED PRIMARY KEY, submission_id BIGINT UNSIGNED NOT NULL, legacy_task_id INT NOT NULL, rev_no SMALLINT UNSIGNED NOT NULL);
INSERT INTO mig_last_sub
SELECT v.revision_id, (SELECT s.id FROM submissions s WHERE s.revision_id = v.revision_id ORDER BY s.submission_no DESC, s.id DESC LIMIT 1), v.legacy_task_id, v.rev_no
  FROM mig_rev v WHERE EXISTS (SELECT 1 FROM submissions s WHERE s.revision_id = v.revision_id);

-- legacy metric source per revision: R1 = the task row, R(n) = the change row
DROP TEMPORARY TABLE IF EXISTS mig_metric_src;
CREATE TEMPORARY TABLE mig_metric_src (submission_id BIGINT UNSIGNED PRIMARY KEY,
  no_of_options_provided INT, no_of_words_written INT, options_submitted INT, concept_work INT, no_of_concepts INT,
  resize_work INT, no_of_resize INT, duration_minutes INT, duration_seconds INT, product_shoot INT, no_of_products_shot INT,
  shoot_setup INT, responsive_screen INT, no_of_responsive_screen INT, no_of_images_videos_audio INT, comments TEXT);
INSERT INTO mig_metric_src
SELECT ls.submission_id, t.no_of_options_provided, t.no_of_words_written, t.options_submitted, t.concept_work, t.no_of_concepts,
       t.resize_work, t.no_of_resize, t.duration_minutes, t.duration_seconds, t.product_shoot, t.no_of_products_shot,
       t.shoot_setup, t.responsive_screen, t.no_of_responsive_screen, t.no_of_images_videos_audio, t.comments
  FROM mig_last_sub ls JOIN alembicdigilabs_Digi_dmap.tasks t ON t.id = ls.legacy_task_id
 WHERE ls.rev_no = 1;
INSERT INTO mig_metric_src
SELECT ls.submission_id, i.no_of_options_provided, i.no_of_words_written, i.options_submitted, i.concept_work, i.no_of_concepts,
       i.resize_work, i.no_of_resize, i.duration_minutes, i.duration_seconds, i.product_shoot, i.no_of_products_shot,
       i.shoot_setup, i.responsive_screen, i.no_of_responsive_screen, i.no_of_images_videos_audio, i.comments
  FROM mig_last_sub ls
  JOIN change_requests c ON c.revision_id = ls.revision_id
  JOIN legacy_id_mappings mc ON mc.tenant_id = 1 AND mc.legacy_table = 'issue_assignments' AND mc.target_table = 'change_requests' AND mc.target_id = c.id
  JOIN alembicdigilabs_Digi_dmap.issue_assignments i ON i.id = mc.legacy_id
 WHERE ls.rev_no > 1;

-- (one pass over the metric list: a temporary table cannot be opened twice in one query)
INSERT INTO submission_metrics (submission_id, metric_id, value_num)
SELECT x.submission_id, x.metric_id, x.val FROM (
  SELECT ms.submission_id, md.id metric_id,
         CASE md.legacy_column
                WHEN 'no_of_options_provided' THEN ms.no_of_options_provided
                WHEN 'no_of_words_written' THEN ms.no_of_words_written
                WHEN 'options_submitted' THEN ms.options_submitted
                WHEN 'concept_work' THEN ms.concept_work
                WHEN 'no_of_concepts' THEN ms.no_of_concepts
                WHEN 'resize_work' THEN ms.resize_work
                WHEN 'no_of_resize' THEN ms.no_of_resize
                WHEN 'duration_minutes' THEN ms.duration_minutes
                WHEN 'duration_seconds' THEN ms.duration_seconds
                WHEN 'product_shoot' THEN ms.product_shoot
                WHEN 'no_of_products_shot' THEN ms.no_of_products_shot
                WHEN 'shoot_setup' THEN ms.shoot_setup
                WHEN 'responsive_screen' THEN ms.responsive_screen
                WHEN 'no_of_responsive_screen' THEN ms.no_of_responsive_screen
                WHEN 'no_of_images_videos_audio' THEN ms.no_of_images_videos_audio
         END val
    FROM mig_metric_src ms JOIN metric_definitions md ON md.tenant_id = 1 AND md.legacy_column IS NOT NULL) x
 WHERE x.val IS NOT NULL AND x.val <> 0
   AND NOT EXISTS (SELECT 1 FROM submission_metrics y WHERE y.submission_id = x.submission_id AND y.metric_id = x.metric_id);

-- ---------------------------------------------------------------- finish
DROP TEMPORARY TABLE IF EXISTS mig_rev;
DROP TEMPORARY TABLE IF EXISTS mig_submit_evt;
DROP TEMPORARY TABLE IF EXISTS mig_review;
DROP TEMPORARY TABLE IF EXISTS mig_review_no;
DROP TEMPORARY TABLE IF EXISTS mig_rev_note;
DROP TEMPORARY TABLE IF EXISTS mig_pmt_pick;
DROP TEMPORARY TABLE IF EXISTS mig_pmt_first;
DROP TEMPORARY TABLE IF EXISTS mig_last_sub;
DROP TEMPORARY TABLE IF EXISTS mig_metric_src;
UPDATE migration_runs
   SET status = 'SUCCEEDED', finished_at = UTC_TIMESTAMP(3),
       summary = JSON_OBJECT(
         'submissions',        (SELECT COUNT(*) FROM submissions WHERE idempotency_key LIKE 'legacy-%'),
         'review_decisions',   (SELECT COUNT(*) FROM review_decisions WHERE reviewer_role_code IN ('LEGACY','MIGRATION')),
         'submission_metrics', (SELECT COUNT(*) FROM submission_metrics),
         'issues_this_run',    (SELECT COUNT(*) FROM migration_issues WHERE run_id = @run))
 WHERE id = @run;

SELECT 'part 05 done' AS info, summary FROM migration_runs WHERE id = @run;
