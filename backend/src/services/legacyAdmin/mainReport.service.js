'use strict';
/*
 * Item 89 (user 2026-12-14): the main data report. One row per round of work:
 *   - "New task"  = round 1 of a task (new work)
 *   - "Change"    = every later round (modification asked by the PMT or the manager)
 * Work pages = how much work the artist did in that round (the count typed on submit: 3 HTML files = 3, 5 changes = 5).
 *   Source: the submit step (status_history metadata.quantity); older / migrated rows: tasks.quantity (new task)
 *   or change_requests.quantity (change), both = legacy task_count.
 * Start date = the day Start was pressed in that round, end date = the day it was submitted (items 68 + 69).
 * Who sees what: Super Admin everything; a manager the projects that came to them and the tasks of their team
 * (the same scope as every Dashboard grid, model.js). Excel layout: later (user 2026-12-14), the grid export works.
 */
const { select } = require('../../utils/db');
const audit = require('../audit.service');
const G = require('./grid');
const Mdl = require('./model');
const { jobRoleId } = require('./common.service');
const { E } = require('../../utils/errors');

const { day, monthOf, fyOf } = Mdl;
const KIND = { task: 'New task', change: 'Change' };

async function data(user, q) {
  const jr = await jobRoleId(user);
  const isAdmin = jr === 1;
  // Super Admin, Creative Manager, Creative Lead (same rule as the Dashboard "editors" pages)
  if (![1, 2, 3].includes(jr)) throw E.forbidden('Only managers and the admin can open this report', { code: 'SECURITY.SCOPE_VIOLATION', area: 'legacy_admin.main_report' });
  const m = await Mdl.load(user, q, isAdmin);
  const crs = await select(`SELECT revision_id, change_no, quantity FROM change_requests WHERE tenant_id = ? AND deleted_at IS NULL`, [user.tenantId]);
  const crBy = new Map(crs.map((c) => [c.revision_id, c]));
  const changeIds = new Set(m.changes.map((r) => r.id));
  const rows = [];
  for (const t of m.tasks) {
    const w = m.W.get(t.work_request_id) || {};
    const requester = m.U.get(w.requester_user_id);
    const revs = m.revByTask.get(t.id) || [];
    revs.forEach((r, i) => {
      const first = r.revision_no === 1;
      if (!first && !changeIds.has(r.id)) return; // a change outside this user's scope
      if (r.status === 'cancelled' && !first) return;
      const st = m.steps(t, r, revs[i + 1]);
      const cr = crBy.get(r.id);
      const pages = st.pages != null ? st.pages : Number(first ? t.quantity : cr && cr.quantity) || 0;
      const start = day(r.start_date) || (first ? day(t.start_date) : null);
      const end = day(r.end_date) || (first ? day(t.end_date) : null);
      const art = m.assignees(r.id);
      rows.push({
        row_id: `${t.id}-${r.revision_no}`,
        kind: first ? KIND.task : KIND.change,
        version: `V${r.revision_no}`,
        project_no: w.request_no || null, project_name: w.title || null, brand: w.brand || null,
        client: requester ? requester.name : null, client_division: (m.D.get(w.requester_division_id) || {}).name || m.divNames(requester) || null,
        task_id: t.id, task_no: t.task_no || null, task_name: t.title, change_no: cr ? cr.change_no : null,
        task_type: (m.TT.get(t.task_type_id) || {}).name || null,
        division: (m.D.get(t.handling_division_id) || {}).name || null,
        artist: m.join(art.map((u) => u.name)) || null,
        work_pages: pages,
        start_date: start, end_date: end,
        deadline: day(first ? t.deadline : r.deadline || t.deadline),
        status: first ? t.lstatus : (r.lstatus || r.status),
        month: end ? `${monthOf(end)} ${end.slice(0, 4)}` : null, fy: end ? fyOf(end) : null,
      });
    });
  }
  const out = G.run(rows, q, {
    keys: Object.keys(rows[0] || { row_id: 1 }), defaultSort: ['end_date', 'DESC'],
    searchKeys: ['project_no', 'project_name', 'brand', 'client', 'task_no', 'task_name', 'change_no', 'task_type', 'division', 'artist'],
    summary: (r) => {
      const tasks = r.filter((x) => x.kind === KIND.task); const changes = r.filter((x) => x.kind === KIND.change);
      const pages = (xs) => G.sum(xs, (x) => x.work_pages);
      return {
        total: r.length, new_tasks: tasks.length, new_task_pages: pages(tasks), changes: changes.length, change_pages: pages(changes),
        work_pages: pages(r), artists: new Set(r.flatMap((x) => (x.artist ? x.artist.split(', ') : []))).size,
        projects: new Set(r.map((x) => x.project_no)).size,
      };
    },
  });
  await audit.logSafe('DATA.REPORT_VIEWED', { entityType: 'report', entityLabel: 'Admin main-report',
    details: { page: 'main-report', rows: out.recordsFiltered, export: Number(q.limit) === -1, search: q.search || undefined } });
  return out;
}

module.exports = { data, KIND };
