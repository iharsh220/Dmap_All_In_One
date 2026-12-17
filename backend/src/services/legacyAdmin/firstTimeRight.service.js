'use strict';
/*
 * Item 81 (idea list 2026-12-11, built 2026-12-14): first-time-right report.
 * One row per round of work (new task = round 1, every change = a later round) that the manager approved at least once.
 *   manager_reworks = how often the manager sent it back in that round (review_decisions manager / rejected)
 *   pmt_changes     = the PMT asked for changes when reviewing it (review_decisions pmt / changes_requested)
 *   first_time_right = no manager rework and no PMT changes at review.
 *   Changes asked AFTER the PMT approved (post-completion) are new needs, not counted against the artist.
 * The artist = who submitted the last version of the round. Summary: totals + by artist + by team (division).
 * Who sees what: same as the Main report (Super Admin all; a manager / Creative Lead their team).
 */
const { select } = require('../../utils/db');
const audit = require('../audit.service');
const G = require('./grid');
const Mdl = require('./model');
const { jobRoleId } = require('./common.service');
const { E } = require('../../utils/errors');

const { day, monthOf, fyOf } = Mdl;
const RESULT = { ok: 'First time right', mgr: 'Manager rework', pmt: 'PMT changes', both: 'Manager rework + PMT changes' };
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);

async function data(user, q) {
  const jr = await jobRoleId(user);
  if (![1, 2, 3].includes(jr)) throw E.forbidden('Only managers and the admin can open this report', { code: 'SECURITY.SCOPE_VIOLATION', area: 'legacy_admin.first_time_right' });
  const m = await Mdl.load(user, q, jr === 1);
  const [dec, subs] = await Promise.all([
    select(`SELECT revision_id, SUM(stage = 'manager' AND decision = 'rejected') AS mr, SUM(stage = 'manager' AND decision = 'approved') AS ma,
                   SUM(stage = 'pmt' AND decision = 'changes_requested'
                     AND NOT EXISTS (SELECT 1 FROM change_requests cx WHERE cx.id = review_decisions.change_request_id AND cx.status = 'CANCELLED')) AS pc, SUM(stage = 'pmt' AND decision = 'approved') AS pa,
                   MIN(CASE WHEN stage = 'manager' AND decision = 'approved' THEN decided_at END) AS approved_at
              FROM review_decisions WHERE tenant_id = ? GROUP BY revision_id`, [user.tenantId]),
    select(`SELECT s.revision_id, COUNT(*) AS n, SUBSTRING_INDEX(GROUP_CONCAT(s.submitted_by ORDER BY s.id DESC), ',', 1) AS last_by
              FROM submissions s WHERE s.tenant_id = ? GROUP BY s.revision_id`, [user.tenantId]),
  ]);
  const D = new Map(dec.map((r) => [r.revision_id, r]));
  const S = new Map(subs.map((r) => [r.revision_id, r]));
  const crs = await select('SELECT revision_id, change_no FROM change_requests WHERE tenant_id = ? AND deleted_at IS NULL', [user.tenantId]);
  const crBy = new Map(crs.map((c) => [c.revision_id, c.change_no]));
  const changeIds = new Set(m.changes.map((r) => r.id));
  const rows = [];
  for (const t of m.tasks) {
    const w = m.W.get(t.work_request_id) || {};
    for (const r of m.revByTask.get(t.id) || []) {
      const first = r.revision_no === 1;
      if (!first && !changeIds.has(r.id)) continue; // a change outside this user's scope
      const d = D.get(r.id);
      if (!d || !Number(d.ma)) continue; // not delivered + approved by the manager yet
      const s = S.get(r.id) || {};
      const mr = Number(d.mr) || 0; const pc = Number(d.pc) || 0;
      const artist = m.name(Number(s.last_by)) || m.join(m.assignees(r.id).map((u) => u.name));
      const end = day(r.end_date) || (first ? day(t.end_date) : null) || day(d.approved_at);
      rows.push({
        row_id: `${t.id}-${r.revision_no}`,
        kind: first ? 'New task' : 'Change', version: `V${r.revision_no}`,
        task_no: t.task_no || null, task_name: t.title, change_no: crBy.get(r.id) || null,
        project_no: w.request_no || null, project_name: w.title || null, brand: w.brand || null,
        task_type: (m.TT.get(t.task_type_id) || {}).name || null,
        division: (m.D.get(t.handling_division_id) || {}).name || null,
        artist: artist || null,
        versions: Number(s.n) || 0, manager_reworks: mr, pmt_changes: pc,
        pmt_result: Number(d.pa) ? 'Approved' : pc ? 'Changes asked' : 'Waiting',
        first_time_right: mr === 0 && pc === 0 ? 'Yes' : 'No',
        result: mr && pc ? RESULT.both : mr ? RESULT.mgr : pc ? RESULT.pmt : RESULT.ok,
        end_date: end, month: end ? `${monthOf(end)} ${end.slice(0, 4)}` : null, fy: end ? fyOf(end) : null,
      });
    }
  }
  const out = G.run(rows, q, {
    keys: Object.keys(rows[0] || { row_id: 1 }), defaultSort: ['end_date', 'DESC'],
    searchKeys: ['project_no', 'project_name', 'brand', 'task_no', 'task_name', 'change_no', 'task_type', 'division', 'artist'],
    summary: (r) => {
      const group = (key) => {
        const g = new Map();
        for (const x of r) {
          const k = x[key] || '—';
          if (!g.has(k)) g.set(k, { name: k, rounds: 0, ftr: 0, manager_reworks: 0, pmt_changes: 0, versions: 0 });
          const a = g.get(k);
          a.rounds += 1; a.ftr += x.first_time_right === 'Yes' ? 1 : 0; a.manager_reworks += x.manager_reworks; a.pmt_changes += x.pmt_changes; a.versions += x.versions;
        }
        return [...g.values()].map((a) => ({ ...a, ftr_pct: pct(a.ftr, a.rounds), avg_versions: a.rounds ? Math.round((a.versions / a.rounds) * 10) / 10 : 0 }))
          .sort((a, b) => b.ftr_pct - a.ftr_pct || b.rounds - a.rounds);
      };
      const ftr = r.filter((x) => x.first_time_right === 'Yes').length;
      return {
        rounds: r.length, ftr, ftr_pct: pct(ftr, r.length),
        manager_reworks: G.sum(r, (x) => x.manager_reworks), pmt_changes: G.sum(r, (x) => x.pmt_changes),
        rework_rounds: r.filter((x) => x.manager_reworks > 0).length, pmt_rounds: r.filter((x) => x.pmt_changes > 0).length,
        artists: new Set(r.map((x) => x.artist).filter(Boolean)).size,
        by_artist: group('artist'), by_division: group('division'),
      };
    },
  });
  await audit.logSafe('DATA.REPORT_VIEWED', { entityType: 'report', entityLabel: 'Admin first-time-right',
    details: { page: 'first-time-right', rows: out.recordsFiltered, export: Number(q.limit) === -1, search: q.search || undefined } });
  return out;
}

module.exports = { data, RESULT };
