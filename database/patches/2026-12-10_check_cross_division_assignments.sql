-- READ-ONLY CHECK (item 57). Changes nothing; run in phpMyAdmin to see the cause.
-- Artists assigned to a task of a division where they hold NO active ARTIST grant.
-- Before the item 57 fix these tasks showed in "My work" but opened with
-- "You do not have permission: task.view". After the fix they open (code change only, no data change).

SET NAMES utf8mb4;

-- 1) every such assignment (open tasks first)
SELECT u.id AS user_id, u.name AS artist, t.id AS task_id, t.task_no, t.status AS task_status, ta.status AS assignment_status,
       td.name AS task_division,
       (SELECT GROUP_CONCAT(DISTINCT d.name ORDER BY d.name SEPARATOR ', ')
          FROM alembicdigilabs_Digi_dmap_revamp.user_role_scopes g
          JOIN alembicdigilabs_Digi_dmap_revamp.roles r ON r.id = g.role_id AND r.code = 'ARTIST'
          JOIN alembicdigilabs_Digi_dmap_revamp.divisions d ON d.id = g.scope_id
         WHERE g.user_id = u.id AND g.scope_type = 'division' AND g.revoked_at IS NULL
           AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))) AS artist_divisions
  FROM alembicdigilabs_Digi_dmap_revamp.task_assignments ta
  JOIN alembicdigilabs_Digi_dmap_revamp.tasks t ON t.id = ta.task_id AND t.deleted_at IS NULL
  JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id
  JOIN alembicdigilabs_Digi_dmap_revamp.users u ON u.id = ta.assignee_user_id
  LEFT JOIN alembicdigilabs_Digi_dmap_revamp.divisions td ON td.id = t.handling_division_id
 WHERE NOT EXISTS (SELECT 1 FROM alembicdigilabs_Digi_dmap_revamp.user_role_scopes g
                     JOIN alembicdigilabs_Digi_dmap_revamp.roles r ON r.id = g.role_id
                    WHERE g.user_id = u.id AND g.revoked_at IS NULL AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))
                      AND (g.scope_type IN ('tenant','platform')
                           OR (g.scope_type = 'division' AND g.scope_id IN (t.handling_division_id, wr.handling_division_id))))
 ORDER BY t.status IN ('COMPLETED','CANCELLED'), u.name, t.id
 LIMIT 500;

-- 2) only task 2835 (the reported one)
SELECT t.id, t.task_no, td.name AS task_division, pd.name AS project_division, u.name AS artist, ta.status AS assignment_status
  FROM alembicdigilabs_Digi_dmap_revamp.tasks t
  JOIN alembicdigilabs_Digi_dmap_revamp.work_requests wr ON wr.id = t.work_request_id
  LEFT JOIN alembicdigilabs_Digi_dmap_revamp.divisions td ON td.id = t.handling_division_id
  LEFT JOIN alembicdigilabs_Digi_dmap_revamp.divisions pd ON pd.id = wr.handling_division_id
  LEFT JOIN alembicdigilabs_Digi_dmap_revamp.task_assignments ta ON ta.task_id = t.id
  LEFT JOIN alembicdigilabs_Digi_dmap_revamp.users u ON u.id = ta.assignee_user_id
 WHERE t.id = 2835;
