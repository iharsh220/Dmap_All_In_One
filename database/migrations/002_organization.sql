-- =====================================================================
-- 002_organization.sql
-- Organization master data: departments, divisions, locations,
-- designations, job roles (HR titles; NOT permissions - see 004 RBAC).
-- Legacy sources: department, division, location, designation, job_role,
-- designation_departments, designation_jobroles.
-- =====================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS departments (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id   INT UNSIGNED NOT NULL,
  name        VARCHAR(100) NOT NULL,
  description TEXT         NULL,
  status      ENUM('active','inactive') NOT NULL DEFAULT 'active',
  sort_order  SMALLINT     NOT NULL DEFAULT 0,
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_departments_name (tenant_id, name),
  CONSTRAINT fk_departments_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: department';

-- division_kind separates creative service teams (Graphic, Video ...) that
-- execute work from business divisions (brands such as Alcare) that request it.
CREATE TABLE IF NOT EXISTS divisions (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id     INT UNSIGNED NOT NULL,
  department_id INT UNSIGNED NOT NULL,
  code          VARCHAR(40)  NULL COMMENT 'Optional short code for reports',
  name          VARCHAR(100) NOT NULL,
  description   TEXT         NULL,
  division_kind ENUM('creative','business','support') NOT NULL DEFAULT 'business',
  status        ENUM('active','inactive') NOT NULL DEFAULT 'active',
  sort_order    SMALLINT     NOT NULL DEFAULT 0,
  created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_divisions_name (tenant_id, name),
  UNIQUE KEY uq_divisions_code (tenant_id, code),
  KEY ix_divisions_department (department_id),
  KEY ix_divisions_kind (tenant_id, division_kind, status),
  CONSTRAINT fk_divisions_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_divisions_department FOREIGN KEY (department_id) REFERENCES departments (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: division';

CREATE TABLE IF NOT EXISTS locations (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id     INT UNSIGNED NOT NULL,
  name          VARCHAR(100) NOT NULL,
  location_type ENUM('HO','HQ','Field','Other') NOT NULL DEFAULT 'Other',
  description   TEXT         NULL,
  status        ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_locations_name (tenant_id, name),
  CONSTRAINT fk_locations_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: location';

CREATE TABLE IF NOT EXISTS designations (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id   INT UNSIGNED NOT NULL,
  name        VARCHAR(100) NOT NULL,
  category    VARCHAR(50)  NOT NULL,
  status      ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_designations_name (tenant_id, name),
  CONSTRAINT fk_designations_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: designation';

-- job_roles are HR job titles. Access control is NOT derived from them
-- (legacy did checkRole([job_role ids]); the revamp uses roles + scopes).
CREATE TABLE IF NOT EXISTS job_roles (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id     INT UNSIGNED NOT NULL,
  department_id INT UNSIGNED NULL,
  title         VARCHAR(100) NOT NULL,
  level         VARCHAR(50)  NULL,
  description   TEXT         NULL,
  default_role_code VARCHAR(50) NULL COMMENT 'Suggested RBAC role when admin creates a user with this title',
  status        ENUM('active','inactive') NOT NULL DEFAULT 'active',
  created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_job_roles_title (tenant_id, title),
  KEY ix_job_roles_department (department_id),
  CONSTRAINT fk_job_roles_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_job_roles_department FOREIGN KEY (department_id) REFERENCES departments (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: job_role (HR title only)';

CREATE TABLE IF NOT EXISTS designation_departments (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id      INT UNSIGNED NOT NULL,
  designation_id INT UNSIGNED NOT NULL,
  department_id  INT UNSIGNED NOT NULL,
  created_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_designation_departments (designation_id, department_id),
  KEY ix_designation_departments_dept (department_id),
  CONSTRAINT fk_desdep_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_desdep_designation FOREIGN KEY (designation_id) REFERENCES designations (id),
  CONSTRAINT fk_desdep_department FOREIGN KEY (department_id) REFERENCES departments (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: designation_departments';

CREATE TABLE IF NOT EXISTS designation_job_roles (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT,
  tenant_id      INT UNSIGNED NOT NULL,
  designation_id INT UNSIGNED NOT NULL,
  job_role_id    INT UNSIGNED NOT NULL,
  department_id  INT UNSIGNED NOT NULL,
  created_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_designation_job_roles (designation_id, job_role_id, department_id),
  KEY ix_desjr_job_role (job_role_id),
  KEY ix_desjr_department (department_id),
  CONSTRAINT fk_desjr_tenant FOREIGN KEY (tenant_id) REFERENCES tenants (id),
  CONSTRAINT fk_desjr_designation FOREIGN KEY (designation_id) REFERENCES designations (id),
  CONSTRAINT fk_desjr_job_role FOREIGN KEY (job_role_id) REFERENCES job_roles (id),
  CONSTRAINT fk_desjr_department FOREIGN KEY (department_id) REFERENCES departments (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Legacy: designation_jobroles';
