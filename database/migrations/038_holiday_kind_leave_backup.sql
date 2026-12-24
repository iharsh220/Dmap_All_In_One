-- =====================================================================
-- 038_holiday_kind_leave_backup.sql
-- Item 168 (user 2026-12-24): yearly holiday list (Jan - Dec) of two kinds, and a backup person on leaves.
--   holidays.kind     regional = company holiday (not a working day, as before);
--                     optional = an optional holiday: a person may take at most 3 of them in a calendar year
--                     (day type "Optional Leave"); it stays a working day for everyone else.
--   leaves.backup_user_id  the team member (same division) who covers the work while the person is away.
--                     Needed for every day type except Short Hours and WFH. Shown in the leave mail to the managers;
--                     the backup is told by bell + email.
-- Every row that exists today stays the same (old holidays = regional, old leaves = no backup).
-- =====================================================================

SET NAMES utf8mb4;

ALTER TABLE holidays
  ADD COLUMN kind ENUM('regional','optional') NOT NULL DEFAULT 'regional' COMMENT 'Item 168: regional = company holiday (no work); optional = any 3 per person per year' AFTER name,
  ADD KEY ix_holidays_kind (tenant_id, kind, holiday_date);

ALTER TABLE leaves
  ADD COLUMN backup_user_id INT UNSIGNED NULL COMMENT 'Item 168: who covers the work while the person is away (same division)' AFTER user_id,
  ADD KEY ix_leaves_backup (backup_user_id),
  ADD CONSTRAINT fk_leaves_backup FOREIGN KEY (backup_user_id) REFERENCES users (id);
