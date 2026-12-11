-- =====================================================================
-- 018_task_type_later.sql
-- Item 61 (user 2026-12-10): "Add task" -> Self or Others. With "Others" the project manager picks only a manager
-- of another Digilabs division; THAT manager later picks the task type (and the artist). So a task may exist for a
-- short time without a task type. Assigning an artist needs it (checked in the app).
-- =====================================================================

ALTER TABLE tasks MODIFY task_type_id INT UNSIGNED NULL COMMENT 'NULL only while a task given to another team waits for its manager to pick the type (item 61)';
