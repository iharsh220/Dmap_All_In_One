'use strict';
/*
 * Item 36: new workflow states -> the legacy codes the admin panel shows and filters by (SQL CASE pieces).
 * Legacy model: a task is "completed" once submitted, review progress is separate (review_stage);
 * a change (issue_assignments) is each later revision (task_revisions.revision_no > 1) of the task.
 */

// work request (alias wr)
const wrStatus = (a = 'wr') => `(CASE ${a}.status
  WHEN 'DRAFT' THEN 'draft' WHEN 'REQUESTED' THEN 'pending' WHEN 'DEFERRED' THEN 'deferred'
  WHEN 'MANAGER_ACCEPTED' THEN IF(EXISTS (SELECT 1 FROM tasks x WHERE x.work_request_id = ${a}.id AND x.deleted_at IS NULL), 'assigned', 'accepted')
  WHEN 'IN_PROGRESS' THEN 'in_progress' WHEN 'ON_HOLD' THEN 'in_progress'
  WHEN 'COMPLETED' THEN 'completed' WHEN 'REJECTED' THEN 'rejected' WHEN 'CANCELLED' THEN 'cancelled' ELSE LOWER(${a}.status) END)`;

// task = its first version (alias t): after a change was raised the first version is done
const taskStatus = (a = 't') => `(CASE
  WHEN ${a}.status = 'CANCELLED' THEN 'cancelled'
  WHEN ${a}.current_revision_no > 1 OR ${a}.status IN ('MANAGER_REVIEW','PMT_REVIEW','COMPLETED','CHANGES_REQUESTED','CHANGE_ACCEPTED') THEN 'completed'
  WHEN ${a}.status IN ('UNASSIGNED','ASSIGNED') THEN 'pending'
  WHEN ${a}.status = 'ARTIST_ACCEPTED' THEN 'accepted'
  ELSE 'in_progress' END)`;

const taskReviewStage = (a = 't') => `(CASE
  WHEN ${a}.current_revision_no > 1 OR ${a}.status = 'COMPLETED' THEN 'final_approved'
  WHEN ${a}.status = 'MANAGER_REVIEW' THEN 'manager_review'
  WHEN ${a}.status = 'PMT_REVIEW' THEN 'pm_review'
  WHEN ${a}.status IN ('CHANGES_REQUESTED','CHANGE_ACCEPTED','MANAGER_REWORK') THEN 'change_requested'
  ELSE 'not_started' END)`;

// change = revision r (revision_no > 1) of task t
const changeStatus = (r = 'r', t = 't') => `(CASE
  WHEN ${r}.status = 'cancelled' THEN 'cancelled'
  WHEN ${r}.status = 'completed' OR ${r}.revision_no < ${t}.current_revision_no THEN 'completed'
  WHEN ${t}.status = 'CHANGES_REQUESTED' THEN 'm_pending'
  WHEN ${t}.status = 'CHANGE_ACCEPTED' THEN 'm_accepted'
  WHEN ${t}.status IN ('UNASSIGNED','ASSIGNED') THEN 'u_pending'
  WHEN ${t}.status = 'ARTIST_ACCEPTED' THEN 'u_accepted'
  WHEN ${t}.status = 'ON_HOLD' THEN 'on_hold'
  WHEN ${t}.status IN ('MANAGER_REVIEW','PMT_REVIEW','COMPLETED') THEN 'completed'
  WHEN ${t}.status = 'CANCELLED' THEN 'cancelled'
  ELSE 'in_progress' END)`;

// people who did the work on a task (artist rows that were not declined / released)
const ASSIGNED = "ta.assignment_role = 'artist' AND ta.status IN ('PENDING','ACCEPTED','COMPLETED')";

module.exports = { wrStatus, taskStatus, taskReviewStage, changeStatus, ASSIGNED };
