'use strict';
/*
 * Item 36 phase H: the legacy "Manage" pages, Super Admin only (legacy adminOnly):
 *   Feedback  (frontend/admin/feedback.html)     client ratings of delivered tasks (task_feedback)
 *   Rate card (frontend/admin/master-card.html)  rates per division + task type + financial year (rate_cards)
 * Rate card: edit / delete / import write RATE_CARD.UPDATED / DELETED / IMPORTED (before / after).
 * Import (.xlsx / .csv, legacy column names) upserts on (financial year, division, task type); unlike legacy it
 * never creates divisions or task types: rows with an unknown name are skipped and listed in the answer.
 */
const { readRows } = require('../../utils/sheet');
const { one, select, exec, tx } = require('../../utils/db');
const { E } = require('../../utils/errors');
const audit = require('../audit.service');
const G = require('./grid');
const { jobRoleId } = require('./common.service');
const Mdl = require('./model');

async function adminOnly(user) {
  if ((await jobRoleId(user)) !== 1) throw E.forbidden('This page is for the Super Admin', { code: 'SECURITY.PERMISSION_DENIED' });
}

// ---------------- Feedback ----------------
// item 142: "Digilabs vertical" of a feedback row = the Task Manager Vertical of its task, as in the Overview and the Tasks list
async function taskVerticals(user) {
  const m = await Mdl.load(user, {}, true);
  const { managerColumns } = require('./work.service');
  const all = new Map(); m.allTasksByWr.forEach((l) => l.forEach((t) => all.set(t.id, t)));
  const seen = new Map();
  return (id) => {
    if (!seen.has(id)) { const t = all.get(id); const v = t ? managerColumns(m, t, (m.revByTask.get(id) || [])[0]).task_manager_vertical : null; seen.set(id, v === 'N/A' ? null : v); }
    return seen.get(id);
  };
}

// item 90 (user 2026-12-11: "sare project ka feedback important hai"): every project's feedback in one list.
// Super Admin: all; Creative Manager / Lead: the feedback on their projects and their team's tasks (Dashboard scope).
async function feedback(user, q) {
  const jr = await jobRoleId(user);
  if (![1, 2, 3].includes(jr)) throw E.forbidden('Only managers and the admin can open the feedback list', { code: 'SECURITY.SCOPE_VIOLATION', area: 'legacy_admin.feedback' });
  let scope = '';
  if (jr !== 1) {
    const ov = require('./overview.service');
    const sc = ov.scopeSql(await ov.resolveScope(user, {}));
    if (sc) scope = ` AND ${sc.feedback}`;
  }
  const rows = await select(`SELECT f.*, t.title AS task_name, tt.name AS task_type, u.name AS user_name,
      w.request_no AS project_no, w.title AS project_name, w.brand, hd.name AS division,
      (SELECT GROUP_CONCAT(d.name ORDER BY d.name SEPARATOR ', ') FROM division_members dm JOIN divisions d ON d.id = dm.division_id
        WHERE dm.user_id = f.user_id AND dm.valid_to IS NULL) AS user_division
    FROM task_feedback f JOIN tasks t ON t.id = f.task_id LEFT JOIN task_types tt ON tt.id = t.task_type_id JOIN users u ON u.id = f.user_id
    LEFT JOIN work_requests w ON w.id = f.work_request_id LEFT JOIN divisions hd ON hd.id = w.handling_division_id
    WHERE f.tenant_id = ? AND f.deleted_at IS NULL${scope}`, [user.tenantId]);
  // item 145: the stars given on one approved task or change, in the same list
  const outputs = await select(`SELECT f.*, f.answered_at AS created_at, t.title AS task_name, tt.name AS task_type, u.name AS user_name, c.change_no,
      w.request_no AS project_no, w.title AS project_name, w.brand, hd.name AS division,
      (SELECT GROUP_CONCAT(d.name ORDER BY d.name SEPARATOR ', ') FROM division_members dm JOIN divisions d ON d.id = dm.division_id
        WHERE dm.user_id = f.user_id AND dm.valid_to IS NULL) AS user_division
    FROM feedback_asks f JOIN tasks t ON t.id = f.task_id AND t.deleted_at IS NULL LEFT JOIN task_types tt ON tt.id = t.task_type_id JOIN users u ON u.id = f.user_id
    LEFT JOIN change_requests c ON c.id = f.change_request_id
    JOIN work_requests w ON w.id = f.work_request_id AND w.deleted_at IS NULL LEFT JOIN divisions hd ON hd.id = w.handling_division_id
    WHERE f.tenant_id = ? AND f.kind = 'output' AND f.status = 'GIVEN'${scope}`, [user.tenantId]);
  const about = (f) => (f.kind === 'output' ? (f.change_no ? 'Change' : 'Task') : f.question && f.question.startsWith('project_completed') ? 'Project' : 'Old D-Map');
  const vertical = await taskVerticals(user); // item 142
  const NOT_ASKED = { rating_functionality: null, rating_functionality_comment: null, rating_timeliness: null, rating_timeliness_comment: null,
    rating_communication: null, rating_communication_comment: null };
  const data = [...rows, ...outputs.map((f) => ({ ...NOT_ASKED, ...f }))].map((f) => ({
    digilabs_vertical: vertical(f.task_id), id: f.kind === 'output' ? `O-${f.id}` : f.id, feedback_for: about(f), change_no: f.change_no || null,
    rating_output: f.kind === 'output' ? f.rating : null, question: f.kind === 'output' ? 'How happy are you with the output?' : f.question, task_id: f.task_id, work_request_id: f.work_request_id, user_id: f.user_id,
    task: { id: f.task_id, task_name: f.task_name, TaskType: { task_type: f.task_type } },
    user: { id: f.user_id, name: f.user_name, Divisions: (f.user_division ? f.user_division.split(', ') : []).map((title) => ({ title })) },
    task_name: f.task_name, task_type: f.task_type, user_name: f.user_name, user_division: f.user_division,
    rating_functionality: f.rating_functionality, rating_functionality_comment: f.rating_functionality_comment, functionality_comment: f.rating_functionality_comment,
    rating_timeliness: f.rating_timeliness, rating_timeliness_comment: f.rating_timeliness_comment, timeliness_comment: f.rating_timeliness_comment,
    rating_communication: f.rating_communication, rating_communication_comment: f.rating_communication_comment, communication_comment: f.rating_communication_comment,
    comments: f.comments, created_at: Mdl.ist(Mdl.ms(f.created_at)),
    project_no: f.project_no || null, project_name: f.project_name || null, brand: f.brand || null, division: f.division || null,
    month: (() => { const d = Mdl.ist(Mdl.ms(f.created_at)); return d ? `${Mdl.monthOf(d.slice(0, 10))} ${d.slice(0, 4)}` : null; })(),
  }));
  const avg = (all, k) => { const r = all.filter((x) => x[k] != null); return r.length ? Math.round((G.sum(r, (x) => x[k]) / r.length) * 10) / 10 : null; };
  const out = G.run(data, q, {
    keys: ['id', 'feedback_for', 'change_no', 'rating_output', 'question', 'task_id', 'task_name', 'task_type', 'user_name', 'user_division', 'rating_functionality', 'functionality_comment',
      'rating_timeliness', 'timeliness_comment', 'rating_communication', 'communication_comment', 'comments', 'created_at',
      'project_no', 'project_name', 'brand', 'division', 'month', 'digilabs_vertical'],
    defaultSort: ['created_at', 'DESC'], searchKeys: ['digilabs_vertical', 'question', 'task_name', 'user_name', 'user_division', 'comments', 'functionality_comment', 'timeliness_comment', 'communication_comment', 'project_no', 'project_name', 'brand', 'division'],
    summary: (r) => {
      // item 146 (user 2026-12-21): "NPS abhi kidhar dikhana nahi hai": the 0-10 answers stay in the database, but no score / column is sent
      return { total: r.length,
        avg_output: avg(r, 'rating_output'),
        avg_functionality: avg(r, 'rating_functionality'), avg_timeliness: avg(r, 'rating_timeliness'), avg_communication: avg(r, 'rating_communication') };
    },
  });
  await audit.logSafe('DATA.REPORT_VIEWED', { entityType: 'report', entityLabel: 'Admin feedback', details: { page: 'feedback', rows: out.recordsFiltered } });
  return out;
}

// item 142: the answers of the manager ('cm') / the creative user ('cu') about working with the client (qc_feedback, item 47).
// Super Admin: all; managers / leads: the tasks of their vertical (Dashboard scope). The old D-Map did not ask these questions.
async function teamFeedback(user, q, role) {
  const jr = await jobRoleId(user);
  if (![1, 2, 3].includes(jr)) throw E.forbidden('Only managers and the admin can open this feedback list', { code: 'SECURITY.SCOPE_VIOLATION', area: 'legacy_admin.feedback' });
  let scope = '';
  if (jr !== 1) {
    const ov = require('./overview.service');
    const sc = ov.scopeSql(await ov.resolveScope(user, {}));
    if (sc) scope = ` AND ${sc.task}`;
  }
  const rows = await select(`SELECT f.*, t.title AS task_name, tt.name AS task_type, u.name AS answered_by, w.request_no AS project_no, w.title AS project_name, w.brand,
      c.name AS client, cd.name AS client_division
    FROM qc_feedback f JOIN tasks t ON t.id = f.task_id AND t.deleted_at IS NULL LEFT JOIN task_types tt ON tt.id = t.task_type_id JOIN users u ON u.id = f.respondent_user_id
    JOIN work_requests w ON w.id = f.work_request_id AND w.deleted_at IS NULL LEFT JOIN users c ON c.id = w.requester_user_id LEFT JOIN divisions cd ON cd.id = w.requester_division_id
    WHERE f.tenant_id = ? AND f.respondent_role = ?${scope}`, [user.tenantId, role]);
  const questions = require('../qc.service').QUESTIONS[role];
  const vertical = await taskVerticals(user);
  const stars = questions.filter((x) => x.type === 'stars').map((x) => x.code);
  const data = rows.map((f) => {
    const a = (typeof f.answers === 'string' ? JSON.parse(f.answers) : f.answers) || {};
    const given = stars.map((k) => Number(a[k])).filter((n) => n > 0);
    const asked = Mdl.ist(Mdl.ms(f.asked_at)); const answered = Mdl.ist(Mdl.ms(f.answered_at));
    return {
      id: f.id, digilabs_vertical: vertical(f.task_id), project_no: f.project_no, project_name: f.project_name, brand: f.brand || null, task_id: f.task_id, task_name: f.task_name, task_type: f.task_type || null,
      answered_by: f.answered_by, client: f.client || null, client_division: f.client_division || null, answer_status: f.status === 'ANSWERED' ? 'Answered' : 'Waiting',
      ...Object.fromEntries(questions.map((x) => [x.code, x.type === 'stars' ? (a[x.code] ? Number(a[x.code]) : null) : (x.options.find((o) => o.value === a[x.code]) || {}).label || null])),
      average: given.length ? Math.round((given.reduce((s, n) => s + n, 0) / given.length) * 10) / 10 : null,
      comment: f.comment || null, asked_at: asked, answered_at: answered, month: answered ? `${Mdl.monthOf(answered.slice(0, 10))} ${answered.slice(0, 4)}` : null,
    };
  });
  const codes = questions.map((x) => x.code);
  const keys = ['id', 'digilabs_vertical', 'project_no', 'project_name', 'brand', 'task_id', 'task_name', 'task_type', 'answered_by', 'client', 'client_division', 'answer_status', ...codes, 'average', 'comment', 'asked_at', 'answered_at', 'month'];
  const avg = (r, k) => { const v = r.filter((x) => x[k] != null); return v.length ? Math.round((G.sum(v, (x) => x[k]) / v.length) * 10) / 10 : null; };
  const out = G.run(data, q, {
    keys, defaultSort: ['asked_at', 'DESC'], searchKeys: ['digilabs_vertical', 'project_no', 'project_name', 'brand', 'task_name', 'answered_by', 'client', 'client_division', 'comment'],
    summary: (r) => ({ total: r.length, answered: r.filter((x) => x.answer_status === 'Answered').length, waiting: r.filter((x) => x.answer_status === 'Waiting').length, average: avg(r, 'average'),
      ...Object.fromEntries(stars.map((k) => [`avg_${k}`, avg(r, k)])), ...(role === 'cm' ? { genuine: r.filter((x) => String(x.date_genuine || '').startsWith('Yes')).length, one_person: r.filter((x) => x.one_decision_maker === 'Yes').length } : {}) }),
  });
  await audit.logSafe('DATA.REPORT_VIEWED', { accessType: Number(q.limit) === -1 ? 'export' : 'view', resourceType: role === 'cm' ? 'feedback_manager' : 'feedback_creative', recordCount: out.recordsFiltered, filters: { search: q.search || undefined, exact: q.col_exact || undefined } });
  return out;
}

// ---------------- Rate card ----------------
const RATE_SELECT = `SELECT rc.*, d.name AS division_name, tt.name AS task_type_name FROM rate_cards rc
  JOIN divisions d ON d.id = rc.division_id JOIN task_types tt ON tt.id = rc.task_type_id`;
const legacyRate = (r) => ({
  id: r.id, division_id: r.division_id, division_name: r.division_name, task_type_id: r.task_type_id, task_type_name: r.task_type_name, unit_basis: r.unit_basis,
  new_work_rate: Number(r.new_work_rate), changes_rate: Number(r.changes_rate), concept_charge: Number(r.concept_charge), ai_charges: Number(r.ai_charges),
  no_of_resize_pages: Number(r.resize_page_rate), last_moment: Number(r.last_moment_charge), financial_year: r.financial_year,
  created_at: Mdl.ist(Mdl.ms(r.created_at)), updated_at: Mdl.ist(Mdl.ms(r.updated_at)),
});

async function rates(user, q) {
  await adminOnly(user);
  const rows = (await select(`${RATE_SELECT} WHERE rc.tenant_id = ?`, [user.tenantId])).map(legacyRate);
  const avg = (r, k) => (r.length ? Math.round((G.sum(r, (x) => x[k]) / r.length) * 100) / 100 : 0);
  const out = G.run(rows, q, {
    keys: ['id', 'division_name', 'task_type_name', 'unit_basis', 'new_work_rate', 'changes_rate', 'concept_charge', 'ai_charges', 'no_of_resize_pages', 'last_moment', 'financial_year'],
    defaultSort: ['id', 'ASC'], searchKeys: ['division_name', 'task_type_name', 'unit_basis', 'financial_year'],
    summary: (r) => ({ total: r.length, divisions: new Set(r.map((x) => x.division_id)).size, task_types: new Set(r.map((x) => x.task_type_id)).size,
      avg_new_work_rate: avg(r, 'new_work_rate'), avg_changes_rate: avg(r, 'changes_rate') }),
  });
  await audit.logSafe('DATA.REPORT_VIEWED', { entityType: 'report', entityLabel: 'Admin rate card', details: { page: 'master-card', rows: out.recordsFiltered } });
  return out;
}

async function financialYears(user) {
  await adminOnly(user);
  return { success: true, data: (await select('SELECT DISTINCT financial_year FROM rate_cards WHERE tenant_id = ? ORDER BY financial_year', [user.tenantId])).map((r) => r.financial_year) };
}

const FY = /^FY \d{2}-\d{2}$/;
const money = (v, k, errors) => { const n = Number(v); if (!Number.isFinite(n) || n < 0 || n > 1e9) errors.push(`${k} must be a number 0 or more`); return Math.round(n * 100) / 100; };
const COLS = { unit_basis: 'unit_basis', new_work_rate: 'new_work_rate', changes_rate: 'changes_rate', concept_charge: 'concept_charge', ai_charges: 'ai_charges',
  resize_page_rate: 'resize_page_rate', last_moment_charge: 'last_moment_charge', financial_year: 'financial_year' };

async function updateRate(user, id, b = {}) {
  await adminOnly(user);
  const errors = [];
  const row = {
    unit_basis: String(b.unit_basis || '').trim().slice(0, 255), new_work_rate: money(b.new_work_rate, 'new_work_rate', errors), changes_rate: money(b.changes_rate, 'changes_rate', errors),
    concept_charge: money(b.concept_charge, 'concept_charge', errors), ai_charges: money(b.ai_charges, 'ai_charges', errors),
    resize_page_rate: money(b.no_of_resize_pages || 0, 'no_of_resize_pages', errors), last_moment_charge: money(parseFloat(b.last_moment) || 0, 'last_moment', errors),
    financial_year: String(b.financial_year || '').trim(),
  };
  if (!FY.test(row.financial_year)) errors.push('financial_year must look like "FY 25-26"');
  if (errors.length) throw E.badRequest('Invalid rate', errors);
  return tx(async (t) => {
    const cur = await one(`${RATE_SELECT} WHERE rc.id = ? AND rc.tenant_id = ? FOR UPDATE`, [Number(id), user.tenantId], t);
    if (!cur) throw E.notFound('Rate');
    const changed = Object.keys(COLS).filter((k) => String(cur[k]) !== String(row[k]) && !(Number.isFinite(Number(cur[k])) && Number(cur[k]) === Number(row[k]) && k !== 'financial_year' && k !== 'unit_basis'));
    if (!changed.length) return { success: true, data: legacyRate(cur) };
    if (changed.includes('financial_year')) {
      const dup = await one('SELECT id FROM rate_cards WHERE tenant_id = ? AND financial_year = ? AND division_id = ? AND task_type_id = ? AND id <> ?', [user.tenantId, row.financial_year, cur.division_id, cur.task_type_id, cur.id], t);
      if (dup) throw E.conflict(`A rate for ${cur.division_name} / ${cur.task_type_name} in ${row.financial_year} already exists`, 'DUPLICATE');
    }
    await exec(`UPDATE rate_cards SET ${changed.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...changed.map((k) => row[k]), cur.id], t);
    await audit.logEvent('RATE_CARD.UPDATED', { entityType: 'rate_card', entityId: cur.id, entityLabel: `${cur.division_name} / ${cur.task_type_name} (${cur.financial_year})`,
      divisionId: cur.division_id, changedFields: changed, before: Object.fromEntries(changed.map((k) => [k, cur[k]])), after: Object.fromEntries(changed.map((k) => [k, row[k]])) }, t);
    return { success: true, message: 'Rate updated' };
  });
}

async function deleteRate(user, id) {
  await adminOnly(user);
  return tx(async (t) => {
    const cur = await one(`${RATE_SELECT} WHERE rc.id = ? AND rc.tenant_id = ? FOR UPDATE`, [Number(id), user.tenantId], t);
    if (!cur) throw E.notFound('Rate');
    await exec('DELETE FROM rate_cards WHERE id = ?', [cur.id], t);
    await audit.logEvent('RATE_CARD.DELETED', { entityType: 'rate_card', entityId: cur.id, entityLabel: `${cur.division_name} / ${cur.task_type_name} (${cur.financial_year})`,
      divisionId: cur.division_id, before: legacyRate(cur) }, t);
    return { success: true, message: 'Rate deleted' };
  });
}

// ---- import (progress for the page's EventSource, by job id; numbers only)
const progress = new Map();
const setProgress = (jobId, pct, message) => { if (jobId) progress.set(String(jobId), { progress: pct, message, at: Date.now() }); };
setInterval(() => { const old = Date.now() - 10 * 60000; for (const [k, v] of progress) if (v.at < old) progress.delete(k); }, 60000).unref();

async function importRates(user, file, jobId) {
  await adminOnly(user);
  if (!file) throw E.badRequest('No file uploaded');
  setProgress(jobId, 5, 'Reading the file…');
  const rows = await readRows(file);
  const pick = (r, ...ks) => { for (const k of ks) if (r[k] !== undefined && String(r[k]).trim() !== '') return String(r[k]).trim(); return ''; };
  const divs = new Map((await select('SELECT id, name FROM divisions WHERE tenant_id = ?', [user.tenantId])).map((d) => [d.name.toLowerCase(), d.id]));
  const tts = new Map((await select('SELECT id, name FROM task_types WHERE tenant_id = ? ORDER BY status = \'active\' DESC, id', [user.tenantId])).reverse().map((d) => [d.name.toLowerCase(), d.id]));
  const seen = new Map(); const skipped = [];
  rows.forEach((r, i) => {
    const div = pick(r, 'vertical', 'division_name', 'division'); const task = pick(r, 'task type', 'task_type_name', 'task_type');
    const fy = pick(r, 'financial year', 'financial_year') || 'FY 25-26';
    if (!div || !task) return;
    const divisionId = divs.get(div.toLowerCase()); const taskTypeId = tts.get(task.toLowerCase());
    if (!divisionId || !taskTypeId || !FY.test(fy)) { skipped.push({ row: i + 2, reason: !divisionId ? `unknown division "${div}"` : !taskTypeId ? `unknown task type "${task}"` : `bad financial year "${fy}"` }); return; }
    const num = (...ks) => Math.max(0, Math.round((parseFloat(pick(r, ...ks)) || 0) * 100) / 100);
    seen.set(`${fy}|${divisionId}|${taskTypeId}`, { tenant_id: user.tenantId, division_id: divisionId, task_type_id: taskTypeId, financial_year: fy,
      unit_basis: pick(r, 'unit basis', 'unit_basis').slice(0, 255), new_work_rate: num('new work rate', 'new_work_rate'), changes_rate: num('changes work rate', 'changes_rate'),
      concept_charge: num('concept charge', 'concept_charge'), ai_charges: num('ai charges', 'ai_charges'), resize_page_rate: num('no of resize pages', 'no_of_resize_pages'),
      last_moment_charge: num('last moment', 'last_moment') });
  });
  const list = [...seen.values()];
  setProgress(jobId, 20, `Importing ${list.length} rows…`);
  let added = 0; let updated = 0;
  await tx(async (t) => {
    for (let i = 0; i < list.length; i += 1) {
      const v = list[i];
      const cur = await one('SELECT id FROM rate_cards WHERE tenant_id = ? AND financial_year = ? AND division_id = ? AND task_type_id = ?', [v.tenant_id, v.financial_year, v.division_id, v.task_type_id], t);
      if (cur) {
        await exec(`UPDATE rate_cards SET unit_basis = ?, new_work_rate = ?, changes_rate = ?, concept_charge = ?, ai_charges = ?, resize_page_rate = ?, last_moment_charge = ? WHERE id = ?`,
          [v.unit_basis, v.new_work_rate, v.changes_rate, v.concept_charge, v.ai_charges, v.resize_page_rate, v.last_moment_charge, cur.id], t);
        updated += 1;
      } else {
        await exec(`INSERT INTO rate_cards (tenant_id, division_id, task_type_id, financial_year, unit_basis, new_work_rate, changes_rate, concept_charge, ai_charges, resize_page_rate, last_moment_charge)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [v.tenant_id, v.division_id, v.task_type_id, v.financial_year, v.unit_basis, v.new_work_rate, v.changes_rate,
          v.concept_charge, v.ai_charges, v.resize_page_rate, v.last_moment_charge], t);
        added += 1;
      }
      if (i % 50 === 0) setProgress(jobId, 20 + Math.round((i / Math.max(list.length, 1)) * 75), `Processed ${i + 1}/${list.length} rows`);
    }
    await audit.logEvent('RATE_CARD.IMPORTED', { entityType: 'rate_card', entityLabel: String(file.originalname || 'rate card').slice(0, 255),
      metadata: { rows: rows.length, added, updated, skipped: skipped.length, skipped_rows: skipped.slice(0, 50) } }, t);
  });
  const message = `Rate card imported: ${added} added, ${updated} updated${skipped.length ? `, ${skipped.length} skipped (${skipped.slice(0, 3).map((s) => `row ${s.row}: ${s.reason}`).join('; ')}${skipped.length > 3 ? '…' : ''})` : ''}`;
  setProgress(jobId, 100, message);
  return { success: true, message, rowsProcessed: added + updated, added, updated, skipped };
}

module.exports = { feedback, teamFeedback, rates, financialYears, updateRate, deleteRate, importRates, progressOf: (id) => progress.get(String(id)) || null };
