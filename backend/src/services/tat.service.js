'use strict';
/*
 * TAT report (user 2026-12-08 "sab ka time nikalna hai", agreed 2026-12-09): how long every step took,
 * from the stored step times (status_history, ms precision). Wall-clock hours; days on hold are left out
 * of the step they happened in.
 *   per task:   request -> accepted (project), assigned -> artist accepted, accepted -> first delivery,
 *               each delivery -> manager decision, each forward -> PMT decision, changes, total (created -> completed)
 *   per person: averages for each artist, manager (task manager) and PMT (requester)
 *   filters:    from / to (task created, max 366 days), divisionId, complexity
 *   export:     ?format=csv (opens in Excel), logged DATA.REPORT_EXPORTED
 * Only the creative side and admins (report.view and not PMT-only): it names artists.
 */
const { select } = require('../utils/db');
const { E } = require('../utils/errors');
const { checker } = require('../utils/validate');
const rbac = require('./rbac.service');
const audit = require('./audit.service');

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ymd = (d) => d.toISOString().slice(0, 10);
const LEVELS = ['low', 'medium', 'high', 'ultra'];
const MAX_TASKS = 5000;

function filters(q) {
  const v = checker('filter');
  if (q.from) v.need(DATE.test(q.from), 'from must be YYYY-MM-DD');
  if (q.to) v.need(DATE.test(q.to), 'to must be YYYY-MM-DD');
  if (q.divisionId) v.int(q.divisionId, 'divisionId');
  if (q.complexity) v.need(LEVELS.includes(String(q.complexity)), 'complexity: low, medium, high or ultra');
  v.done();
  const to = q.to || ymd(new Date());
  const from = q.from || ymd(new Date(Date.parse(`${to}T00:00:00Z`) - 89 * 864e5));
  const days = (Date.parse(to) - Date.parse(from)) / 864e5 + 1;
  if (days < 1) throw E.badRequest('Invalid filter', ['from must not be after to']);
  if (days > 366) throw E.badRequest('Invalid filter', ['The window can be at most 366 days']);
  return { from, to, start: `${from} 00:00:00`, end: `${ymd(new Date(Date.parse(`${to}T00:00:00Z`) + 864e5))} 00:00:00`,
    divisionId: q.divisionId ? Number(q.divisionId) : null, complexity: q.complexity || null };
}

const ms = (x) => (x ? new Date(String(x).replace(' ', 'T') + (String(x).endsWith('Z') ? '' : 'Z')).getTime() : null);
const hours = (a, b) => (a != null && b != null && b >= a ? Math.round(((b - a) / 36e5) * 10) / 10 : null);
const avg = (xs) => { const v = xs.filter((x) => x != null); return v.length ? Math.round((v.reduce((s, x) => s + x, 0) / v.length) * 10) / 10 : null; };

// one task's step times (hours) from its history (sorted)
function stepsOf(h, wrCreated, wrAccepted) {
  const first = (codes, after = 0) => { const x = h.find((r) => codes.includes(r.transition_code) && r.t >= after); return x ? x.t : null; };
  const created = first(['create_assign', 'create_unassigned']) ?? (h[0] && h[0].t);
  const assigned = first(['create_assign', 'assign', 'reassign']);
  const accepted = first(['artist_accept'], assigned || 0);
  const delivered = first(['submit'], accepted || 0);
  // hold time inside a window is left out
  const holds = []; let hs = null;
  for (const r of h) { if (r.transition_code === 'hold' && hs == null) hs = r.t; else if (hs != null && ['resume', 'cancel'].includes(r.transition_code)) { holds.push([hs, r.t]); hs = null; } }
  const net = (a, b) => { if (a == null || b == null || b < a) return null; let x = b - a; for (const [s, e] of holds) x -= Math.max(0, Math.min(b, e) - Math.max(a, s)); return Math.round((Math.max(0, x) / 36e5) * 10) / 10; };
  const pairs = (fromCodes, toCodes) => { const out = []; let open = null; for (const r of h) { if (fromCodes.includes(r.transition_code)) open = r.t; else if (open != null && toCodes.includes(r.transition_code)) { out.push(net(open, r.t)); open = null; } } return out; };
  const mgr = pairs(['submit'], ['manager_approve', 'manager_reject']);
  const pmt = pairs(['manager_approve'], ['pmt_approve', 'pmt_request_changes']);
  const completedAt = first(['pmt_approve']) && [...h].reverse().find((r) => r.transition_code === 'pmt_approve').t;
  return {
    request_to_accept_h: hours(wrCreated, wrAccepted),
    assign_to_accept_h: net(assigned, accepted),
    accept_to_first_delivery_h: net(accepted, delivered),
    manager_review_avg_h: avg(mgr), manager_reviews: mgr.length,
    pmt_review_avg_h: avg(pmt), pmt_reviews: pmt.length,
    rework_rounds: h.filter((r) => r.transition_code === 'manager_reject').length,
    changes: h.filter((r) => ['pmt_request_changes', 'post_completion_change', 'manager_raise_change'].includes(r.transition_code)).length,
    total_h: net(created, completedAt),
    held_h: Math.round((holds.reduce((s, [a, b]) => s + (b - a), 0) / 36e5) * 10) / 10,
  };
}

async function build(actor, q) {
  if (!(await rbac.grants(actor, 'report.view')).length) {
    throw E.forbidden('You do not have permission: report.view', { code: 'SECURITY.PERMISSION_DENIED', permissionCode: 'report.view' });
  }
  if (await rbac.hidesArtists(actor)) {
    throw E.forbidden('The TAT report is for the creative team and admins.', { code: 'SECURITY.PERMISSION_DENIED', permissionCode: 'report.tat' });
  }
  const f = filters(q);
  const scope = await rbac.scopeFilter(actor, 'task.view', 'twr', { artistTaskAlias: 'tk' });
  const where = [`tk.tenant_id = ? AND tk.deleted_at IS NULL AND tk.created_at >= ? AND tk.created_at < ?`,
    `EXISTS (SELECT 1 FROM work_requests twr WHERE twr.id = tk.work_request_id AND ${scope.sql})`];
  const p = [actor.tenantId, f.start, f.end, ...scope.params];
  if (f.divisionId) { where.push('tk.handling_division_id = ?'); p.push(f.divisionId); }
  if (f.complexity) { where.push('tk.complexity = ?'); p.push(f.complexity); }
  const tasks = await select(`SELECT tk.id, tk.task_no, tk.title, tk.status, tk.complexity, tk.created_at, tk.completed_at, tk.deadline,
        tk.responsible_manager_id, mu.name AS manager_name, d.name AS division, tt.name AS task_type,
        wr.id AS wr_id, wr.request_no, wr.title AS project, wr.requester_user_id, pu.name AS pmt_name, wr.created_at AS wr_created
      FROM tasks tk JOIN work_requests wr ON wr.id = tk.work_request_id
      LEFT JOIN users mu ON mu.id = tk.responsible_manager_id LEFT JOIN users pu ON pu.id = wr.requester_user_id
      LEFT JOIN divisions d ON d.id = tk.handling_division_id LEFT JOIN task_types tt ON tt.id = tk.task_type_id
     WHERE ${where.join(' AND ')} ORDER BY tk.created_at DESC LIMIT ${MAX_TASKS + 1}`, p);
  const truncated = tasks.length > MAX_TASKS; if (truncated) tasks.length = MAX_TASKS;
  if (!tasks.length) return { f, truncated, rows: [], summary: null, byArtist: [], byManager: [], byPmt: [] };
  const ids = tasks.map((t) => t.id); const wrIds = [...new Set(tasks.map((t) => t.wr_id))];
  const marks = (a) => a.map(() => '?').join(',');
  const [hist, wrAcc, artists, qc] = await Promise.all([
    select(`SELECT entity_id, transition_code, occurred_at FROM status_history WHERE entity_type = 'task' AND entity_id IN (${marks(ids)}) ORDER BY entity_id, occurred_at, id`, ids),
    select(`SELECT entity_id, MIN(occurred_at) AS at FROM status_history WHERE entity_type = 'work_request' AND transition_code = 'accept' AND entity_id IN (${marks(wrIds)}) GROUP BY entity_id`, wrIds),
    // the artist who did the work: last accepted / completed assignment
    select(`SELECT ta.task_id, ta.assignee_user_id, u.name FROM task_assignments ta JOIN users u ON u.id = ta.assignee_user_id
             WHERE ta.task_id IN (${marks(ids)}) AND ta.status IN ('ACCEPTED','COMPLETED') ORDER BY ta.task_id, ta.id`, ids),
    select(`SELECT task_id, respondent_role, answers FROM qc_feedback WHERE status = 'ANSWERED' AND task_id IN (${marks(ids)})`, ids),
  ]);
  const hBy = new Map(); for (const r of hist) { if (!hBy.has(r.entity_id)) hBy.set(r.entity_id, []); hBy.get(r.entity_id).push({ transition_code: r.transition_code, t: ms(r.occurred_at) }); }
  const accBy = new Map(wrAcc.map((r) => [Number(r.entity_id), ms(r.at)]));
  const artBy = new Map(); for (const a of artists) artBy.set(Number(a.task_id), a); // last one wins
  const qcBy = new Map(); for (const r of qc) { const a = typeof r.answers === 'string' ? JSON.parse(r.answers) : r.answers; qcBy.set(`${r.task_id}:${r.respondent_role}`, a || {}); }

  const rows = tasks.map((t) => {
    const s = stepsOf(hBy.get(Number(t.id)) || [], ms(t.wr_created), accBy.get(Number(t.wr_id)) ?? null);
    const art = artBy.get(Number(t.id));
    const cu = qcBy.get(`${t.id}:cu`); const cm = qcBy.get(`${t.id}:cm`);
    const cuAvg = cu ? avg(['brief_complete', 'inputs_on_time', 'feedback_clear', 'review_on_time'].map((k) => (cu[k] != null ? Number(cu[k]) : null))) : null;
    return { task_id: t.id, task_no: t.task_no, title: t.title, status: t.status, complexity: t.complexity, task_type: t.task_type, division: t.division,
      request_no: t.request_no, project: t.project, artist_id: art ? Number(art.assignee_user_id) : null, artist: art ? art.name : null,
      manager_id: t.responsible_manager_id ? Number(t.responsible_manager_id) : null, manager: t.manager_name,
      pmt_id: Number(t.requester_user_id), pmt: t.pmt_name, created_at: t.created_at, completed_at: t.completed_at, deadline: t.deadline, ...s,
      qc_client_stars: cuAvg, qc_ease: cm && cm.ease != null ? Number(cm.ease) : null, qc_date_genuine: cm ? cm.date_genuine : null, qc_one_decider: cm ? cm.one_decision_maker : null };
  });

  const group = (idKey, nameKey, fields) => {
    const m = new Map();
    for (const r of rows) { if (!r[idKey]) continue; if (!m.has(r[idKey])) m.set(r[idKey], { id: r[idKey], name: r[nameKey], rows: [] }); m.get(r[idKey]).rows.push(r); }
    return [...m.values()].map((g) => ({ id: g.id, name: g.name, tasks: g.rows.length, completed: g.rows.filter((r) => r.status === 'COMPLETED').length,
      changes: g.rows.reduce((s, r) => s + r.changes, 0),
      ...Object.fromEntries(fields.map((k) => [k, avg(g.rows.map((r) => r[k]))])) })).sort((a, b) => b.tasks - a.tasks);
  };
  const summary = { tasks: rows.length, completed: rows.filter((r) => r.status === 'COMPLETED').length, changes: rows.reduce((s, r) => s + r.changes, 0),
    ...Object.fromEntries(['request_to_accept_h', 'assign_to_accept_h', 'accept_to_first_delivery_h', 'manager_review_avg_h', 'pmt_review_avg_h', 'total_h', 'qc_client_stars', 'qc_ease']
      .map((k) => [k, avg(rows.map((r) => r[k]))])),
    by_complexity: LEVELS.map((c) => { const rs = rows.filter((r) => r.complexity === c); return { complexity: c, tasks: rs.length, total_h: avg(rs.map((r) => r.total_h)) }; }) };
  return { f, truncated, rows, summary,
    byArtist: group('artist_id', 'artist', ['assign_to_accept_h', 'accept_to_first_delivery_h', 'total_h', 'qc_client_stars']),
    byManager: group('manager_id', 'manager', ['manager_review_avg_h', 'total_h', 'qc_ease']),
    byPmt: group('pmt_id', 'pmt', ['request_to_accept_h', 'pmt_review_avg_h', 'total_h', 'qc_client_stars', 'qc_ease']) };
}

const cell = (v) => { if (v == null) return ''; const s = String(v instanceof Date ? v.toISOString() : v); return /[",\r\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"` : s; };

async function report(actor, q = {}, res) {
  const r = await build(actor, q);
  const filtersOut = { from: r.f.from, to: r.f.to, divisionId: r.f.divisionId, complexity: r.f.complexity };
  if (q.format === 'csv') {
    if (!(await rbac.grants(actor, 'report.export')).length) {
      throw E.forbidden('You do not have permission: report.export', { code: 'SECURITY.PERMISSION_DENIED', permissionCode: 'report.export' });
    }
    await audit.logEvent('DATA.REPORT_EXPORTED', { accessType: 'export', resourceType: 'tat_report', recordCount: r.rows.length, exportFormat: 'csv', filters: { ...filtersOut, truncated: r.truncated } });
    const cols = ['task_no', 'title', 'project', 'request_no', 'division', 'task_type', 'complexity', 'status', 'artist', 'manager', 'pmt', 'created_at', 'completed_at', 'deadline',
      'request_to_accept_h', 'assign_to_accept_h', 'accept_to_first_delivery_h', 'manager_review_avg_h', 'manager_reviews', 'pmt_review_avg_h', 'pmt_reviews',
      'rework_rounds', 'changes', 'held_h', 'total_h', 'qc_client_stars', 'qc_ease', 'qc_date_genuine', 'qc_one_decider'];
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="tat-report-${r.f.from}-to-${r.f.to}.csv"`);
    res.set('X-Export-Rows', String(r.rows.length));
    res.send(`﻿${cols.join(',')}\r\n${r.rows.map((x) => cols.map((c) => cell(x[c])).join(',')).join('\r\n')}\r\n`);
    return undefined;
  }
  await audit.logSafe('DATA.REPORT_VIEWED', { accessType: 'view', resourceType: 'tat_report', recordCount: r.rows.length, filters: filtersOut });
  return { filters: filtersOut, truncated: r.truncated, summary: r.summary, byArtist: r.byArtist, byManager: r.byManager, byPmt: r.byPmt,
    tasks: r.rows.slice(0, 500), totalTasks: r.rows.length };
}

module.exports = { report, stepsOf };
