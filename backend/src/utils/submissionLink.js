'use strict';
/*
 * Item 140 (user 2026-12-21): the output link of a delivery.
 * The old D-Map kept it on the task / change, not on the delivery. Data migrated before item 139 has it only there, so the
 * newest migrated delivery of a round takes the link of its task (version 1) or change (later versions).
 * Deliveries made in the new app always use their own link: a task's link can be a reference there.
 * s = alias of submissions, t = alias of tasks, r = alias of task_revisions
 */
const linkSql = (s = 's', t = 't', r = 'r') => `COALESCE(NULLIF(${s}.link, ''), CASE
  WHEN ${s}.idempotency_key LIKE 'legacy-%' AND NOT EXISTS (SELECT 1 FROM submissions nx WHERE nx.revision_id = ${s}.revision_id
       AND nx.idempotency_key LIKE 'legacy-%' AND nx.submission_no > ${s}.submission_no)
  THEN IF(${r}.revision_no = 1, NULLIF(${t}.link, ''), (SELECT NULLIF(MAX(cl.link), '') FROM change_requests cl WHERE cl.revision_id = ${s}.revision_id))
  END)`;

module.exports = { linkSql };
