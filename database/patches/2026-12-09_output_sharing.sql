-- =====================================================================
-- Patch for an ALREADY IMPORTED database (new imports get it from the build file).
-- Item 25 (user 2026-12-08): the manager chooses which outputs the PMT gets when forwarding
-- an artist's work. Files already have attachments.shared_with_pmt; this adds the same choice
-- for the link and the artist's note, kept on the manager's approval row in review_decisions
-- (who and when are already there). Old rows keep today's behaviour: NULL = shared with the PMT.
-- Adds columns only; changes no user, no project and no task.
-- Safe to run more than once. Run in phpMyAdmin (SQL tab or Import).
-- =====================================================================
SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

SET @has_col = (SELECT COUNT(*) FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'review_decisions'
                   AND COLUMN_NAME = 'share_link');
SET @sql = IF(@has_col = 0,
  'ALTER TABLE alembicdigilabs_Digi_dmap_revamp.review_decisions
     ADD COLUMN share_link TINYINT(1) NULL COMMENT ''Manager approval: link sent to the PMT (item 25); NULL = old row, shared'' AFTER idempotency_key,
     ADD COLUMN share_note TINYINT(1) NULL COMMENT ''Manager approval: artist note sent to the PMT (item 25); NULL = old row, shared'' AFTER share_link',
  'SELECT ''review_decisions already patched, ALTER skipped'' AS info');
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- check: 2 rows expected (share_link, share_note)
SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = 'alembicdigilabs_Digi_dmap_revamp' AND TABLE_NAME = 'review_decisions'
   AND COLUMN_NAME IN ('share_link', 'share_note')
 ORDER BY ORDINAL_POSITION;
