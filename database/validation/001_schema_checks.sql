-- =====================================================================
-- 001_schema_checks.sql - run after the build file. Every query should
-- return the "expected" shown in its comment. Read-only.
-- Works from any tool and any selected database (phpMyAdmin Import or
-- SQL tab, mysql CLI): every table is written with its database name,
-- because phpMyAdmin switches the current database per query.
-- =====================================================================

USE alembicdigilabs_Digi_dmap_revamp;

-- 1. Table count (expected: 86 base tables, 6 views)
SELECT table_type, COUNT(*) AS n
  FROM information_schema.tables
 WHERE table_schema = 'alembicdigilabs_Digi_dmap_revamp'
 GROUP BY table_type;

-- 2. Triggers (expected: 40) and procedures (expected: 1 = sp_purge_logs)
SELECT COUNT(*) AS triggers FROM information_schema.triggers WHERE trigger_schema = 'alembicdigilabs_Digi_dmap_revamp';
SELECT routine_name FROM information_schema.routines WHERE routine_schema = 'alembicdigilabs_Digi_dmap_revamp';

-- 3. Every table is InnoDB utf8mb4 (expected: 0 rows)
SELECT table_name, engine, table_collation
  FROM information_schema.tables
 WHERE table_schema = 'alembicdigilabs_Digi_dmap_revamp' AND table_type = 'BASE TABLE'
   AND (engine <> 'InnoDB' OR table_collation NOT LIKE 'utf8mb4%');

-- 3b. Database default charset (expected: utf8mb4 / utf8mb4_unicode_ci)
SELECT default_character_set_name, default_collation_name
  FROM information_schema.schemata WHERE schema_name = 'alembicdigilabs_Digi_dmap_revamp';

-- 4. Seeds (expected: 1 tenant, 9 roles, 80 permissions, 307 role_permissions,
--    183 audit events, 26 states, 65 transitions, 42 divisions, 102 task types)
SELECT (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.tenants)            AS tenants,
       (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.roles)              AS roles,
       (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.permissions)        AS permissions,
       (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.role_permissions)   AS role_permissions,
       (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.audit_event_types)  AS audit_events,
       (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.workflow_states)    AS workflow_states,
       (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.workflow_transitions) AS workflow_transitions,
       (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.divisions)          AS divisions,
       (SELECT COUNT(*) FROM alembicdigilabs_Digi_dmap_revamp.task_types)         AS task_types;

-- 5. Every transition targets a known permission (expected: 0 rows)
SELECT wt.entity_type, wt.transition_code, wt.permission_code
  FROM alembicdigilabs_Digi_dmap_revamp.workflow_transitions wt
  LEFT JOIN alembicdigilabs_Digi_dmap_revamp.permissions p ON p.code = wt.permission_code
 WHERE wt.permission_code IS NOT NULL AND p.id IS NULL;

-- 6. Every transition's from_state exists (expected: 0 rows)
SELECT wt.* FROM alembicdigilabs_Digi_dmap_revamp.workflow_transitions wt
  LEFT JOIN alembicdigilabs_Digi_dmap_revamp.workflow_states ws ON ws.entity_type = wt.entity_type AND ws.code = wt.from_state
 WHERE wt.from_state IS NOT NULL AND ws.code IS NULL;

-- 7. Polymorphic scope ids point at real rows (expected: 0 rows)
SELECT urs.* FROM alembicdigilabs_Digi_dmap_revamp.user_role_scopes urs
 WHERE (urs.scope_type = 'division'   AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.divisions   d WHERE d.id = urs.scope_id))
    OR (urs.scope_type = 'department' AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.departments d WHERE d.id = urs.scope_id))
    OR (urs.scope_type = 'project'    AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.projects    p WHERE p.id = urs.scope_id));

-- 8. Every role grant uses a scope type the role allows (expected: 0 rows)
SELECT urs.id, r.code, urs.scope_type FROM alembicdigilabs_Digi_dmap_revamp.user_role_scopes urs JOIN alembicdigilabs_Digi_dmap_revamp.roles r ON r.id = urs.role_id
 WHERE FIND_IN_SET(urs.scope_type, r.allowed_scope_types) = 0;

-- 9. Tasks pointing at a revision of another task (expected: 0 rows)
SELECT t.id FROM alembicdigilabs_Digi_dmap_revamp.tasks t JOIN alembicdigilabs_Digi_dmap_revamp.task_revisions tr ON tr.id = t.current_revision_id WHERE tr.task_id <> t.id;

-- 10. Work-in-progress with no active manager = orphaned work (expected: 0 rows)
SELECT wr.id, wr.request_no, wr.status FROM alembicdigilabs_Digi_dmap_revamp.work_requests wr
 WHERE wr.status IN ('REQUESTED','MANAGER_ACCEPTED','IN_PROGRESS') AND wr.deleted_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.work_request_managers m WHERE m.work_request_id = wr.id AND m.released_at IS NULL);

-- 11. Append-only smoke test (expected: ERROR 1644 'audit_logs is append-only')
-- UPDATE alembicdigilabs_Digi_dmap_revamp.audit_logs SET outcome = 'success' WHERE id = 0;
