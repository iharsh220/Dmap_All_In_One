'use strict';
/*
 * Item 79 (idea list 2026-12-11, built 2026-12-14): cost per project from the rate card (legacy master_card).
 * The task costs come from the Dashboard Tasks grid (work.service tasks: new work pages x new work rate, changes x
 * changes rate, concept / AI / resize charges, by the task's division, task type and financial year), so both pages
 * always show the same money. Here they are added up per project: one row per project + totals per division,
 * brand and month in the summary. Super Admin only (like the cost columns of the Tasks grid).
 */
const { select } = require('../../utils/db');
const audit = require('../audit.service');
const { E } = require('../../utils/errors');
const G = require('./grid');
const { jobRoleId } = require('./common.service');

const n2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

async function data(user, q) {
  if ((await jobRoleId(user)) !== 1) throw E.forbidden('This page is for the Super Admin', { code: 'SECURITY.PERMISSION_DENIED' });
  const tasks = (await require('./work.service').tasks(user, { limit: -1, page: 1 })).data || [];
  const wrs = await select(`SELECT w.id, w.request_no, w.title, w.brand, w.status, d.name AS division, u.name AS requester
                              FROM work_requests w LEFT JOIN divisions d ON d.id = w.handling_division_id LEFT JOIN users u ON u.id = w.requester_user_id
                             WHERE w.tenant_id = ? AND w.deleted_at IS NULL`, [user.tenantId]);
  const W = new Map(wrs.map((w) => [w.id, w]));
  const by = new Map();
  for (const t of tasks) {
    const w = W.get(t.work_request_id); if (!w) continue;
    if (!by.has(w.id)) {
      by.set(w.id, { work_request_id: w.id, project_no: w.request_no, project_name: w.title, brand: w.brand || null, division: w.division || null,
        client: w.requester || null, project_status: w.status, tasks: 0, work_pages: 0, task_cost: 0, change_cost: 0, extras_cost: 0, total_cost: 0,
        rated_tasks: 0, end_date: null });
    }
    const r = by.get(w.id);
    r.tasks += 1; r.work_pages += Number(t.task_no_of_work_pages) || 0;
    r.task_cost += Number(t.task_cost) || 0; r.change_cost += Number(t.change_cost) || 0;
    r.extras_cost += (Number(t.concept_work_cost) || 0) + (Number(t.ai_charges_cost) || 0) + (Number(t.resize_work_cost) || 0);
    r.total_cost += Number(t.total_cost) || 0;
    if (Number(t.total_cost) > 0) r.rated_tasks += 1;
    if (t.task_end_date && (!r.end_date || t.task_end_date > r.end_date)) r.end_date = t.task_end_date;
  }
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const rows = [...by.values()].map((r) => ({ ...r, task_cost: n2(r.task_cost), change_cost: n2(r.change_cost), extras_cost: n2(r.extras_cost), total_cost: n2(r.total_cost),
    // a project where no task found a rate (no rate card row for its type / division / year) shows "no rate"
    rate_found: r.rated_tasks > 0 ? 'Yes' : 'No rate',
    month: r.end_date ? `${MONTHS[Number(r.end_date.slice(5, 7)) - 1]} ${r.end_date.slice(0, 4)}` : null }));
  const out = G.run(rows, q, {
    keys: Object.keys(rows[0] || { work_request_id: 1 }), defaultSort: ['end_date', 'DESC'],
    searchKeys: ['project_no', 'project_name', 'brand', 'division', 'client'],
    summary: (r) => {
      const sumBy = (k) => { const m = new Map(); for (const x of r) { const key = x[k] || '—'; m.set(key, n2((m.get(key) || 0) + x.total_cost)); }
        return [...m.entries()].map(([name, total]) => ({ name, total })).sort((a, b) => b.total - a.total); };
      return { projects: r.length, total_cost: n2(G.sum(r, (x) => x.total_cost)), task_cost: n2(G.sum(r, (x) => x.task_cost)),
        change_cost: n2(G.sum(r, (x) => x.change_cost)), extras_cost: n2(G.sum(r, (x) => x.extras_cost)), no_rate: r.filter((x) => x.rate_found !== 'Yes').length,
        by_division: sumBy('division'), by_brand: sumBy('brand').slice(0, 20), by_month: sumBy('month') };
    },
  });
  await audit.logSafe('DATA.REPORT_VIEWED', { entityType: 'report', entityLabel: 'Admin cost-report', details: { page: 'cost-report', rows: out.recordsFiltered, export: Number(q.limit) === -1 } });
  return out;
}

module.exports = { data };
