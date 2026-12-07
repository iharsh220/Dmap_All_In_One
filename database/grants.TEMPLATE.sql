-- =====================================================================
-- grants.TEMPLATE.sql   (run by a DBA; NOT part of the build file)
-- Least-privilege database users. Passwords are NOT stored here:
-- replace CHANGE_ME at run time and keep the real values only in .env
-- (DB_PASSWORD, DB_PURGE_PASSWORD, DB_MIGRATION_PASSWORD).
--
--   dmap_app       : the API + workers. Cannot DELETE logs or history.
--   dmap_purge     : retention job only. EXECUTE sp_purge_logs.
--   dmap_migrator  : legacy import tool (temporary, drop after cut-over).
--   dmap_readonly  : reporting / BI.
-- =====================================================================

-- sp_purge_logs is SQL SECURITY DEFINER (the default), so dmap_purge
-- only needs EXECUTE; the procedure runs with its creator's rights.

CREATE USER IF NOT EXISTS 'dmap_app'@'%'      IDENTIFIED BY 'CHANGE_ME';
CREATE USER IF NOT EXISTS 'dmap_purge'@'%'    IDENTIFIED BY 'CHANGE_ME';
CREATE USER IF NOT EXISTS 'dmap_migrator'@'%' IDENTIFIED BY 'CHANGE_ME';
CREATE USER IF NOT EXISTS 'dmap_readonly'@'%' IDENTIFIED BY 'CHANGE_ME';

-- application: read/insert/update everywhere ...
GRANT SELECT, INSERT, UPDATE ON alembicdigilabs_Digi_dmap_revamp.* TO 'dmap_app'@'%';
-- ... DELETE only on tables where hard delete is legitimate
GRANT DELETE ON alembicdigilabs_Digi_dmap_revamp.idempotency_keys         TO 'dmap_app'@'%';
GRANT DELETE ON alembicdigilabs_Digi_dmap_revamp.role_permissions         TO 'dmap_app'@'%';
GRANT DELETE ON alembicdigilabs_Digi_dmap_revamp.change_request_types     TO 'dmap_app'@'%';
GRANT DELETE ON alembicdigilabs_Digi_dmap_revamp.task_dependencies        TO 'dmap_app'@'%';
GRANT DELETE ON alembicdigilabs_Digi_dmap_revamp.notification_preferences TO 'dmap_app'@'%';
GRANT DELETE ON alembicdigilabs_Digi_dmap_revamp.request_type_divisions   TO 'dmap_app'@'%';
GRANT DELETE ON alembicdigilabs_Digi_dmap_revamp.request_type_project_types TO 'dmap_app'@'%';
GRANT DELETE ON alembicdigilabs_Digi_dmap_revamp.project_type_task_types  TO 'dmap_app'@'%';
GRANT DELETE ON alembicdigilabs_Digi_dmap_revamp.task_type_change_types   TO 'dmap_app'@'%';
GRANT DELETE ON alembicdigilabs_Digi_dmap_revamp.rate_cards               TO 'dmap_app'@'%';
GRANT DELETE ON alembicdigilabs_Digi_dmap_revamp.submission_metrics       TO 'dmap_app'@'%';
GRANT EXECUTE ON PROCEDURE alembicdigilabs_Digi_dmap_revamp.sp_purge_logs TO 'dmap_purge'@'%';
-- NOTE: dmap_app gets no EXECUTE on sp_purge_logs; the purge cron
-- connects as dmap_purge (DB_PURGE_USER).

-- purge user also needs to read the policy table
GRANT SELECT ON alembicdigilabs_Digi_dmap_revamp.log_retention_policies TO 'dmap_purge'@'%';

-- migrator: full DML on the NEW database only. It needs SELECT on the
-- legacy database and nothing else there.
GRANT SELECT, INSERT, UPDATE, DELETE ON alembicdigilabs_Digi_dmap_revamp.* TO 'dmap_migrator'@'%';
GRANT SELECT ON alembicdigilabs_Digi_dmap.* TO 'dmap_migrator'@'%';

GRANT SELECT ON alembicdigilabs_Digi_dmap_revamp.* TO 'dmap_readonly'@'%';

FLUSH PRIVILEGES;
