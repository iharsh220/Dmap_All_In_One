'use strict';
/*
 * Item 36 phase H: the legacy "Manage" pages, Super Admin only (legacy adminOnly):
 *   Feedback  (frontend/admin/feedback.html)     client ratings of delivered tasks (task_feedback)
 *   Rate card (frontend/admin/master-card.html)  rates per division + task type + financial year (rate_cards)
 * Rate card: edit / delete / import write RATE_CARD.UPDATED / DELETED / IMPORTED (before / after).
 * Import (.xlsx / .csv, legacy column names) upserts on (financial year, division, task type); unlike legacy it
 * never creates divisions or task types: rows with an unknown name are skipped and listed in the answer.
 */
const ExcelJS = require('exceljs');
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
async function feedback(user, q) {
  await adminOnly(user);
  const rows = await select(`SELECT f.*, t.title AS task_name, tt.name AS task_type, u.name AS user_name,
      (SELECT GROUP_CONCAT(d.name ORDER BY d.name SEPARATOR ', ') FROM division_members dm JOIN divisions d ON d.id = dm.division_id
        WHERE dm.user_id = f.user_id AND dm.valid_to IS NULL) AS user_division
    FROM task_feedback f JOIN tasks t ON t.id = f.task_id LEFT JOIN task_types tt ON tt.id = t.task_type_id JOIN users u ON u.id = f.user_id
    WHERE f.tenant_id = ? AND f.deleted_at IS NULL`, [user.tenantId]);
  const data = rows.map((f) => ({
    id: f.id, question: f.question, task_id: f.task_id, work_request_id: f.work_request_id, user_id: f.user_id,
    task: { id: f.task_id, task_name: f.task_name, TaskType: { task_type: f.task_type } },
    user: { id: f.user_id, name: f.user_name, Divisions: (f.user_division ? f.user_division.split(', ') : []).map((title) => ({ title })) },
    task_name: f.task_name, task_type: f.task_type, user_name: f.user_name, user_division: f.user_division,
    rating_functionality: f.rating_functionality, rating_functionality_comment: f.rating_functionality_comment, functionality_comment: f.rating_functionality_comment,
    rating_timeliness: f.rating_timeliness, rating_timeliness_comment: f.rating_timeliness_comment, timeliness_comment: f.rating_timeliness_comment,
    rating_communication: f.rating_communication, rating_communication_comment: f.rating_communication_comment, communication_comment: f.rating_communication_comment,
    recommendation_score: f.recommendation_score, comments: f.comments, created_at: Mdl.ist(Mdl.ms(f.created_at)),
  }));
  const avg = (r, k) => (r.length ? Math.round((G.sum(r, (x) => x[k]) / r.length) * 10) / 10 : null);
  const out = G.run(data, q, {
    keys: ['id', 'question', 'task_id', 'task_name', 'task_type', 'user_name', 'user_division', 'rating_functionality', 'functionality_comment',
      'rating_timeliness', 'timeliness_comment', 'rating_communication', 'communication_comment', 'recommendation_score', 'comments', 'created_at'],
    defaultSort: ['created_at', 'DESC'], searchKeys: ['question', 'task_name', 'user_name', 'user_division', 'comments', 'functionality_comment', 'timeliness_comment', 'communication_comment'],
    summary: (r) => {
      const promoters = r.filter((x) => x.recommendation_score >= 9).length; const detractors = r.filter((x) => x.recommendation_score <= 6).length;
      return { total: r.length, promoters, detractors, passives: r.length - promoters - detractors, nps: r.length ? Math.round(((promoters - detractors) / r.length) * 100) : 0,
        avg_functionality: avg(r, 'rating_functionality'), avg_timeliness: avg(r, 'rating_timeliness'), avg_communication: avg(r, 'rating_communication') };
    },
  });
  await audit.logSafe('DATA.REPORT_VIEWED', { entityType: 'report', entityLabel: 'Admin feedback', details: { page: 'feedback', rows: out.recordsFiltered } });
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

function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i += 1; } else q = false; } else cell += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i += 1; row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => String(x).trim()));
}
async function readRows(file) {
  const ext = String(file.originalname || '').toLowerCase().split('.').pop();
  let grid;
  if (ext === 'csv') grid = parseCsv(file.buffer.toString('utf8').replace(/^﻿/, ''));
  else if (ext === 'xlsx') {
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(file.buffer);
    const ws = wb.worksheets[0]; grid = [];
    if (ws) ws.eachRow({ includeEmpty: false }, (r) => { grid.push(r.values.slice(1).map((v) => (v && typeof v === 'object' ? (v.result ?? v.text ?? '') : v))); });
  } else throw E.badRequest('Only .xlsx and .csv files are allowed');
  if (grid.length < 2) return [];
  const head = grid[0].map((h) => String(h || '').trim().toLowerCase());
  return grid.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] === undefined || r[i] === null ? '' : r[i]])));
}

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

module.exports = { feedback, rates, financialYears, updateRate, deleteRate, importRates, progressOf: (id) => progress.get(String(id)) || null };
