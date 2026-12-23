-- =====================================================================
-- Legacy -> revamp migration, part 06: file records (attachments). (docs/MIGRATION.md)
-- Needs parts 01-05 first.
--   work_request_documents -> purpose request_brief  (uploaded by the requester, PMT side)
--   task_documents         -> purpose submission     (artist, revision R1)
--   issue_documents  user  -> purpose submission     (artist, revision of the change)
--   issue_documents  pmt   -> purpose change_reference (the PMT's reference file for the change)
-- A delivery file is linked to the first submission of its revision made at / after the
-- upload, else to the newest one. intimate_client -> shared_with_pmt. source = 'migration'.
--
-- THE FILES THEMSELVES are not in the database. Legacy paths look like
--   /digilabs/dmap/api/uploads/<folder>/<...>/<file>
-- storage_key = 'legacy/' + the part after '/uploads/', so on the server the legacy
-- "uploads" folder must be copied to <new app>/storage/uploads/legacy/  (see docs/MIGRATION-RUN.md).
-- A missing file only fails that one download (404 + error log); nothing else breaks.
--
-- public_id is derived from a secret salt (the first migration run's random UUID) + the legacy
-- table and id, so a second run finds the same rows (safe to run again) and ids stay unguessable.
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;
SET time_zone = '+00:00';
USE alembicdigilabs_Digi_dmap_revamp;
SET @dmap_migration = 1;

-- an earlier run of this part that stopped half way (error / timeout) is closed as FAILED
UPDATE migration_runs SET status = 'FAILED', finished_at = UTC_TIMESTAMP(3) WHERE status = 'RUNNING' AND source_label = 'alembicdigilabs_Digi_dmap: 06 files';
INSERT INTO migration_runs (tenant_id, run_uuid, mode, source_label, tool_version, status, operator, started_at)
VALUES (1, UUID(), 'apply', 'alembicdigilabs_Digi_dmap: 06 files', 'sql-1.0', 'RUNNING', CURRENT_USER(), UTC_TIMESTAMP(3));
SET @run = LAST_INSERT_ID();
SET @salt = (SELECT run_uuid FROM migration_runs WHERE tenant_id = 1 ORDER BY id LIMIT 1);

-- ---------------------------------------------------------------- helper: one row per legacy file
DROP TEMPORARY TABLE IF EXISTS mig_doc;
CREATE TEMPORARY TABLE mig_doc (
  public_id CHAR(36) PRIMARY KEY, legacy_table VARCHAR(40) NOT NULL, legacy_id INT NOT NULL,
  work_request_id INT UNSIGNED NULL, task_id INT UNSIGNED NULL, revision_id INT UNSIGNED NULL, change_request_id INT UNSIGNED NULL,
  purpose VARCHAR(20) NOT NULL, uploader_side VARCHAR(10) NOT NULL, uploaded_by INT UNSIGNED NULL,
  original_name VARCHAR(255) NOT NULL, storage_key VARCHAR(700) NOT NULL, mime_type VARCHAR(150) NULL, size_bytes BIGINT UNSIGNED NULL,
  upload_status VARCHAR(12) NOT NULL, shared TINYINT NOT NULL, legacy_version VARCHAR(10) NULL, uploaded_at DATETIME(3) NOT NULL,
  submission_id BIGINT UNSIGNED NULL, bad_path TINYINT NOT NULL DEFAULT 0,
  UNIQUE KEY (legacy_table, legacy_id), KEY (revision_id, uploaded_at)
);

-- request brief files
INSERT INTO mig_doc (public_id, legacy_table, legacy_id, work_request_id, purpose, uploader_side, uploaded_by, original_name, storage_key,
                     mime_type, size_bytes, upload_status, shared, legacy_version, uploaded_at)
SELECT CONCAT('tmp-w-', d.id), 'work_request_documents', d.id, nw.id, 'request_brief', 'pmt', nw.requester_user_id,
       d.document_name, d.document_path, d.document_type, d.document_size, COALESCE(d.status, 'uploaded'), 1, NULL,
       COALESCE(d.uploaded_at, nw.created_at)
  FROM alembicdigilabs_Digi_dmap.work_request_documents d
  JOIN legacy_id_mappings mw ON mw.tenant_id = 1 AND mw.legacy_table = 'work_requests' AND mw.legacy_id = d.work_request_id AND mw.target_table = 'work_requests'
  JOIN work_requests nw ON nw.id = mw.target_id;

-- task delivery files (revision R1)
INSERT INTO mig_doc (public_id, legacy_table, legacy_id, work_request_id, task_id, revision_id, purpose, uploader_side, uploaded_by,
                     original_name, storage_key, mime_type, size_bytes, upload_status, shared, legacy_version, uploaded_at)
SELECT CONCAT('tmp-t-', d.id), 'task_documents', d.id, n.work_request_id, n.id, r.id, 'submission', 'artist', mu.target_id,
       d.document_name, d.document_path, d.document_type, d.document_size, COALESCE(d.status, 'uploaded'), COALESCE(d.intimate_client, 0),
       d.version, COALESCE(d.uploaded_at, n.created_at)
  FROM alembicdigilabs_Digi_dmap.task_documents d
  JOIN alembicdigilabs_Digi_dmap.task_assignments a ON a.id = d.task_assignment_id
  JOIN legacy_id_mappings mt ON mt.tenant_id = 1 AND mt.legacy_table = 'tasks' AND mt.legacy_id = a.task_id AND mt.target_table = 'tasks'
  JOIN tasks n ON n.id = mt.target_id
  JOIN task_revisions r ON r.task_id = n.id AND r.revision_no = 1
  LEFT JOIN legacy_id_mappings mu ON mu.tenant_id = 1 AND mu.legacy_table = 'users' AND mu.legacy_id = a.user_id AND mu.target_table = 'users';

-- change files (artist delivery or the PMT's reference file)
INSERT INTO mig_doc (public_id, legacy_table, legacy_id, work_request_id, task_id, revision_id, change_request_id, purpose, uploader_side, uploaded_by,
                     original_name, storage_key, mime_type, size_bytes, upload_status, shared, legacy_version, uploaded_at)
SELECT CONCAT('tmp-i-', d.id), 'issue_documents', d.id, c.work_request_id, c.task_id, c.revision_id, c.id,
       IF(d.uploaded_by = 'pmt', 'change_reference', 'submission'), IF(d.uploaded_by = 'pmt', 'pmt', 'artist'), mu.target_id,
       d.document_name, d.document_path, d.document_type, d.document_size, COALESCE(d.status, 'uploaded'),
       IF(d.uploaded_by = 'pmt', 1, COALESCE(d.intimate_client, 0)), d.version, COALESCE(d.uploaded_at, c.created_at)
  FROM alembicdigilabs_Digi_dmap.issue_documents d
  JOIN alembicdigilabs_Digi_dmap.issue_user_assignments ua ON ua.id = d.issue_user_assignment_id
  JOIN legacy_id_mappings mc ON mc.tenant_id = 1 AND mc.legacy_table = 'issue_assignments' AND mc.legacy_id = ua.issue_assignment_id AND mc.target_table = 'change_requests'
  JOIN change_requests c ON c.id = mc.target_id
  LEFT JOIN legacy_id_mappings mu ON mu.tenant_id = 1 AND mu.legacy_table = 'users' AND mu.legacy_id = ua.user_id AND mu.target_table = 'users';

-- clean values: stable secret public_id, storage key under legacy/, names, status
UPDATE mig_doc
   SET public_id = LOWER(CONCAT_WS('-', SUBSTRING(MD5(CONCAT(@salt, '|', legacy_table, '|', legacy_id)), 1, 8),
                                    SUBSTRING(MD5(CONCAT(@salt, '|', legacy_table, '|', legacy_id)), 9, 4),
                                    CONCAT('4', SUBSTRING(MD5(CONCAT(@salt, '|', legacy_table, '|', legacy_id)), 14, 3)),
                                    CONCAT('a', SUBSTRING(MD5(CONCAT(@salt, '|', legacy_table, '|', legacy_id)), 18, 3)),
                                    SUBSTRING(MD5(CONCAT(@salt, '|', legacy_table, '|', legacy_id)), 21, 12))),
       -- only a whole ".." folder is dangerous (names like "Leaflet..pptx" are fine)
       bad_path = IF(LOCATE('/uploads/', storage_key) = 0 OR CONCAT('/', storage_key, '/') LIKE '%/../%' OR storage_key LIKE '%\\\\%', 1, 0),
       storage_key = CONCAT('legacy/', IF(LOCATE('/uploads/', storage_key) > 0,
                                          SUBSTRING(storage_key, LOCATE('/uploads/', storage_key) + 9), TRIM(LEADING '/' FROM storage_key))),
       original_name = LEFT(COALESCE(NULLIF(TRIM(original_name), ''), SUBSTRING_INDEX(storage_key, '/', -1)), 255),
       mime_type = LEFT(NULLIF(TRIM(mime_type), ''), 150),
       upload_status = IF(upload_status = 'uploaded', 'UPLOADED', 'FAILED');

-- delivery files -> the submission of their revision (first one at / after the upload, else the newest)
UPDATE mig_doc d
   SET d.submission_id = COALESCE(
         (SELECT s.id FROM submissions s WHERE s.revision_id = d.revision_id AND s.submitted_at >= d.uploaded_at ORDER BY s.submitted_at, s.id LIMIT 1),
         (SELECT s.id FROM submissions s WHERE s.revision_id = d.revision_id ORDER BY s.submission_no DESC, s.id DESC LIMIT 1))
 WHERE d.purpose = 'submission';

-- ---------------------------------------------------------------- attachments
INSERT INTO attachments (tenant_id, public_id, work_request_id, task_id, revision_id, submission_id, change_request_id, comment_id, purpose,
                         original_name, storage_driver, storage_key, mime_type, size_bytes, checksum_sha256, upload_status, scan_status,
                         uploaded_by, uploader_side, shared_with_pmt, shared_with_pmt_at, shared_by, legacy_version, source, uploaded_at)
SELECT 1, d.public_id, d.work_request_id, d.task_id, d.revision_id, d.submission_id, d.change_request_id, NULL, d.purpose,
       d.original_name, 'local', d.storage_key, d.mime_type, d.size_bytes, NULL, d.upload_status, 'not_scanned',
       d.uploaded_by, d.uploader_side, d.shared, NULL, NULL, d.legacy_version, 'migration', d.uploaded_at
  FROM mig_doc d
 WHERE d.bad_path = 0
   AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.public_id = d.public_id);

INSERT IGNORE INTO legacy_id_mappings (tenant_id, legacy_table, legacy_id, target_table, target_id, run_id)
SELECT 1, d.legacy_table, d.legacy_id, 'attachments', a.id, @run
  FROM mig_doc d JOIN attachments a ON a.public_id = d.public_id;

-- ---------------------------------------------------------------- report
INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, d.legacy_table, d.legacy_id, 'invalid_value', 'warning', 'document_path', LEFT(d.storage_key, 500),
       'File path is not under /uploads/ or contains a ".." folder / "\\": record not migrated', 'skipped'
  FROM mig_doc d
 WHERE d.bad_path = 1
   AND NOT EXISTS (SELECT 1 FROM migration_issues x WHERE x.legacy_table = d.legacy_table AND x.legacy_id = d.legacy_id AND x.field_name = 'document_path');

INSERT INTO migration_issues (run_id, legacy_table, legacy_id, issue_type, severity, field_name, legacy_value, message, resolution)
SELECT @run, x.t, x.id, 'orphan', 'warning', 'parent', NULL, 'File record not migrated: its request / task / change was not migrated', 'skipped'
  FROM (SELECT 'work_request_documents' t, d.id FROM alembicdigilabs_Digi_dmap.work_request_documents d WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'work_requests' AND sk.legacy_id = d.work_request_id AND sk.target_table = 'skipped_last_fy')
        UNION ALL SELECT 'task_documents', d.id FROM alembicdigilabs_Digi_dmap.task_documents d
          LEFT JOIN alembicdigilabs_Digi_dmap.task_assignments ta ON ta.id = d.task_assignment_id WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'tasks' AND sk.legacy_id = ta.task_id AND sk.target_table = 'skipped_last_fy')
        UNION ALL SELECT 'issue_documents', d.id FROM alembicdigilabs_Digi_dmap.issue_documents d
          LEFT JOIN alembicdigilabs_Digi_dmap.issue_user_assignments u ON u.id = d.issue_user_assignment_id WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings sk WHERE sk.tenant_id = 1 AND sk.legacy_table = 'issue_assignments' AND sk.legacy_id = u.issue_assignment_id AND sk.target_table = 'skipped_last_fy')) x
 WHERE NOT EXISTS (SELECT 1 FROM legacy_id_mappings m WHERE m.tenant_id = 1 AND m.legacy_table = x.t AND m.legacy_id = x.id)
   AND NOT EXISTS (SELECT 1 FROM migration_issues i WHERE i.legacy_table = x.t AND i.legacy_id = x.id);

-- ---------------------------------------------------------------- finish
DROP TEMPORARY TABLE IF EXISTS mig_doc;
UPDATE migration_runs
   SET status = 'SUCCEEDED', finished_at = UTC_TIMESTAMP(3),
       summary = JSON_OBJECT(
         'attachments',     (SELECT COUNT(*) FROM attachments WHERE source = 'migration'),
         'request_brief',   (SELECT COUNT(*) FROM attachments WHERE source = 'migration' AND purpose = 'request_brief'),
         'submission',      (SELECT COUNT(*) FROM attachments WHERE source = 'migration' AND purpose = 'submission'),
         'change_reference',(SELECT COUNT(*) FROM attachments WHERE source = 'migration' AND purpose = 'change_reference'),
         'issues_this_run', (SELECT COUNT(*) FROM migration_issues WHERE run_id = @run))
 WHERE id = @run;

SELECT 'part 06 done' AS info, summary FROM migration_runs WHERE id = @run;
