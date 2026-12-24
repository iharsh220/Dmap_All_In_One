-- =====================================================================
-- 040_turnaround_times.sql
-- Item 186 (user 2026-12-24): "Digilabs Turnaround Times.xlsx" on the request form. After the requester picks
-- "What type of project do you need?", the turnaround table of the chosen type of work is shown under it
-- (computer: a table, phone: cards). One row = one line of the Excel sheet, linked to its request type:
--   Artwork -> Design & Graphics, Video -> Video & Animation, Web Application -> Web & Digital Solutions,
--   Content Writing -> Content Writing, Shoot -> Photo, Video & Audio Shoot (Consulting & Advisory: no sheet).
-- The four columns are the complexity levels Low / Medium / High / Ultra, text as in the Excel (line breaks kept).
-- Data: seeder 008 (live DB: patch 2026-12-24_turnaround_times.sql).
-- =====================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS turnaround_times (
  id              INT UNSIGNED  NOT NULL AUTO_INCREMENT,
  tenant_id       INT UNSIGNED  NOT NULL,
  request_type_id INT UNSIGNED  NOT NULL COMMENT 'Type of work this row belongs to',
  sheet_name      VARCHAR(60)   NOT NULL COMMENT 'Excel sheet it came from (Artwork, Video ...)',
  sort_order      SMALLINT      NOT NULL DEFAULT 0,
  task_label      VARCHAR(255)  NOT NULL COMMENT 'Task type column of the Excel',
  low_text        VARCHAR(255)  NOT NULL,
  medium_text     VARCHAR(255)  NOT NULL,
  high_text       VARCHAR(255)  NOT NULL,
  ultra_text      VARCHAR(255)  NOT NULL,
  status          ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at      DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at      DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_turnaround_times (tenant_id, request_type_id, sort_order),
  KEY ix_turnaround_times_rt (request_type_id),
  CONSTRAINT fk_turnaround_times_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_turnaround_times_rt FOREIGN KEY (request_type_id) REFERENCES request_types (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Item 186: turnaround times per type of work (Digilabs Turnaround Times.xlsx)';
