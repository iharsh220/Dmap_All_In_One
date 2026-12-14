-- =====================================================================
-- 020_holidays.sql
-- Item 88 (idea list 2026-12-11, built 2026-12-14): the company holiday calendar.
-- A holiday is not a working day: "How planned" lead times skip it, an artist cannot pick it as a start date,
-- and the daily reminders / alerts / digest do not run on it. Kept per tenant, one row per date.
-- =====================================================================

CREATE TABLE IF NOT EXISTS holidays (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id    INT UNSIGNED NOT NULL,
  holiday_date DATE         NOT NULL,
  name         VARCHAR(120) NOT NULL,
  created_by   INT UNSIGNED NULL,
  created_at   DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_holidays_day (tenant_id, holiday_date),
  CONSTRAINT fk_hol_tenant     FOREIGN KEY (tenant_id)  REFERENCES tenants (id),
  CONSTRAINT fk_hol_created_by FOREIGN KEY (created_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Company holidays (item 88): not working days';
