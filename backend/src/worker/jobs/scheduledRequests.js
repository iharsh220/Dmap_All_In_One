'use strict';
/*
 * Item 144 (user 2026-12-21): a request scheduled for a later day is a DRAFT with send_on. Every morning (08:00 India) the ones
 * whose day has come go to the creative team, exactly like "Send request": the tentative date is counted from today.
 * A missed day (the app was off) is sent at the next run. A requester who is not active any more: not sent, listed in the run.
 */
const { one, select, tx } = require('../../utils/db');
const audit = require('../../services/audit.service');
const wf = require('../../services/workflow.service');
const notify = require('../../services/notify.service');
const { tenants, localDate } = require('./common');

module.exports = async function scheduledRequests({ job, now }) {
  const wrs = require('../../services/workRequest.service');
  const today = localDate(now, job.timezone || 'Asia/Kolkata');
  let processed = 0; let failed = 0; const errors = []; const notSent = [];
  for (const tn of await tenants(job)) {
    const due = await select(`SELECT wr.id, wr.request_no, (u.status = 'active' AND u.deleted_at IS NULL) AS active FROM work_requests wr JOIN users u ON u.id = wr.requester_user_id
       WHERE wr.tenant_id = ? AND wr.status = 'DRAFT' AND wr.send_on IS NOT NULL AND wr.send_on <= ? AND wr.deleted_at IS NULL ORDER BY wr.id LIMIT 1000`, [tn.id, today]);
    for (const d of due) {
      if (!Number(d.active)) { notSent.push({ request: d.request_no, why: 'the requester is not active' }); continue; }
      try {
        const sent = await tx(async (t) => {
          const wr = await one("SELECT * FROM work_requests WHERE id = ? AND status = 'DRAFT' AND send_on IS NOT NULL AND send_on <= ? AND deleted_at IS NULL FOR UPDATE", [d.id, today], t);
          if (!wr) return false; // sent or moved by the requester meanwhile
          const label = wrs.label(wr);
          const r = await wf.apply(t, { user: null, system: true, entityType: 'work_request', row: wr, code: 'submit_draft', workRequest: wr, entityLabel: label,
            divisionId: wr.handling_division_id, handler: async () => ({ patch: await wrs.sendPatch(wr), metadata: { job: 'scheduled_requests', send_on: String(wr.send_on).slice(0, 10) } }) });
          await audit.logEvent('WORK_REQUEST.SCHEDULE_SENT', { tenantId: wr.tenant_id, actorType: 'scheduler', entityType: 'work_request', entityId: wr.id, entityPublicId: wr.public_id,
            entityLabel: label, workRequestId: wr.id, divisionId: wr.handling_division_id, metadata: { send_on: String(wr.send_on).slice(0, 10) } }, t);
          await notify.toUsers(t, { tenantId: wr.tenant_id, actorId: null, userIds: [wr.requester_user_id], eventCode: 'WORK_REQUEST.SCHEDULE_SENT', entityType: 'work_request',
            entityId: wr.id, version: r.rowVersion, workRequest: wr, title: `Your scheduled request was sent today: ${label}`, linkPath: `/work-requests/${wr.public_id}` });
          return true;
        });
        if (sent) processed++;
      } catch (e) { failed++; errors.push({ request: d.request_no, error: e.message.slice(0, 200) }); await audit.logError(e, { level: 'warn', source: 'scheduler' }); }
    }
  }
  return { processed, failed, summary: { today, not_sent: notSent.slice(0, 20), errors: errors.slice(0, 20) } };
};
