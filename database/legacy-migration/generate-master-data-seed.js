#!/usr/bin/env node
/*
 * generate-master-data-seed.js
 *
 * Reads a phpMyAdmin dump of the LEGACY database (read-only, nothing is
 * written to it) and produces database/seeders/005_master_data_alembic.sql
 * for the new schema. Legacy ids are kept for lookup tables so that later
 * imports of transactional data can reference them directly.
 *
 * Usage:
 *   node database/legacy-migration/generate-master-data-seed.js <legacy_dump.sql> [out.sql]
 *
 * Only lookup / catalog tables are converted here. Users, requests, tasks,
 * history etc. are imported by the batch migration tool (later phase).
 */
'use strict';

const fs = require('fs');
const path = require('path');

const TENANT_ID = 1;

const dumpPath = process.argv[2];
if (!dumpPath) {
  console.error('usage: node generate-master-data-seed.js <legacy_dump.sql> [out.sql]');
  process.exit(1);
}
const outPath = process.argv[3]
  || path.join(__dirname, '..', 'seeders', '005_master_data_alembic.sql');

const dump = fs.readFileSync(dumpPath, 'utf8');

/* ---------- tiny parser for `INSERT INTO `t` (cols) VALUES (...),(...);` ---------- */
function readInsertRows(table) {
  const rows = [];
  const marker = 'INSERT INTO `' + table + '` (';
  let pos = 0;
  for (;;) {
    const start = dump.indexOf(marker, pos);
    if (start === -1) break;
    const colsEnd = dump.indexOf(') VALUES', start);
    const cols = dump.slice(start + marker.length, colsEnd).split(',').map(c => c.trim().replace(/`/g, ''));
    let i = colsEnd + ') VALUES'.length;
    // parse tuples until ';'
    for (;;) {
      while (/\s|,/.test(dump[i])) i++;
      if (dump[i] === ';') { i++; break; }
      if (dump[i] !== '(') throw new Error(`parse error in ${table} at ${i}`);
      i++;
      const values = [];
      for (;;) {
        while (dump[i] === ' ') i++;
        if (dump[i] === "'") {
          i++;
          let s = '';
          for (;;) {
            const ch = dump[i];
            if (ch === '\\') {
              const nx = dump[i + 1];
              s += ({ n: '\n', r: '\r', t: '\t', '0': '\0', Z: '\x1a' })[nx] ?? nx;
              i += 2;
            } else if (ch === "'" && dump[i + 1] === "'") { s += "'"; i += 2; }
            else if (ch === "'") { i++; break; }
            else { s += ch; i++; }
          }
          values.push(s);
        } else {
          let j = i;
          while (dump[j] !== ',' && dump[j] !== ')') j++;
          const raw = dump.slice(i, j).trim();
          values.push(raw === 'NULL' ? null : Number(raw));
          i = j;
        }
        while (dump[i] === ' ') i++;
        if (dump[i] === ',') { i++; continue; }
        if (dump[i] === ')') { i++; break; }
        throw new Error(`parse error in ${table} tuple at ${i}`);
      }
      const row = {};
      cols.forEach((c, k) => { row[c] = values[k]; });
      rows.push(row);
    }
    pos = i;
  }
  return rows;
}

/* ---------- SQL helpers ---------- */
function q(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  return "'" + String(v)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "''")
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\0/g, '\\0') + "'";
}
function insert(table, cols, rows, mode = 'IGNORE') {
  if (!rows.length) return `-- ${table}: no rows in source\n`;
  const lines = rows.map(r => '(' + r.map(q).join(', ') + ')');
  return `INSERT ${mode} INTO ${table} (${cols.join(', ')}) VALUES\n` + lines.join(',\n') + ';\n';
}

/* ---------- conversion ---------- */
const report = [];
function load(t) { const r = readInsertRows(t); report.push(`${t}: ${r.length} rows`); return r; }

const departments = load('department');
const divisions = load('division');
const locations = load('location');
const designations = load('designation');
const jobRoles = load('job_role');
const desDeps = load('designation_departments');
const desJrs = load('designation_jobroles');
const requestTypes = load('request_type');
const projectTypes = load('project_type');
const taskTypes = load('task_type');
const changeTypes = load('issue_register');
const rtDiv = load('request_division_reference');
const rtPt = load('project_request_reference');
const ptTt = load('task_project_reference');
const ttCt = load('change_issue_tasktype');
const briefs = load('about_project');
const workMediums = load('work_medium');

const DIGILABS_DEPT = departments.find(d => /digilabs/i.test(d.department_name));
const ROLE_BY_JOB_ROLE = { 1: 'TENANT_ADMIN', 2: 'MANAGER', 3: 'CREATIVE_LEAD', 4: 'ARTIST' };

let sql = '';
sql += `-- =====================================================================
-- 005_master_data_alembic.sql  (GENERATED - do not edit by hand)
-- Source : ${path.basename(dumpPath)} (legacy alembicdigilabs_Digi_dmap, read-only)
-- Tool   : database/legacy-migration/generate-master-data-seed.js
-- Legacy ids are preserved for lookup tables. Idempotent (INSERT IGNORE).
-- ${report.join('\n-- ')}
-- =====================================================================
SET NAMES utf8mb4;
SET time_zone = '+00:00';

`;

sql += insert('departments', ['id', 'tenant_id', 'name', 'description', 'status', 'created_at', 'updated_at'],
  departments.map(d => [d.id, TENANT_ID, d.department_name, d.description, d.state || 'active', d.created_at, d.updated_at])) + '\n';

sql += insert('divisions', ['id', 'tenant_id', 'department_id', 'name', 'description', 'division_kind', 'status', 'created_at', 'updated_at'],
  divisions.map(d => [d.id, TENANT_ID, d.department_id, d.title, d.description,
    DIGILABS_DEPT && d.department_id === DIGILABS_DEPT.id ? 'creative' : 'business',
    d.state || 'active', d.created_at, d.updated_at])) + '\n';

sql += insert('locations', ['id', 'tenant_id', 'name', 'location_type', 'description', 'status', 'created_at', 'updated_at'],
  locations.map(l => [l.id, TENANT_ID, l.location_name, l.type, l.description, l.state || 'active', l.created_at, l.updated_at])) + '\n';

sql += insert('designations', ['id', 'tenant_id', 'name', 'category', 'status', 'created_at', 'updated_at'],
  designations.map(d => [d.id, TENANT_ID, d.designation_name, d.designation_category, d.state || 'active', d.created_at, d.updated_at])) + '\n';

sql += insert('job_roles', ['id', 'tenant_id', 'department_id', 'title', 'level', 'description', 'default_role_code', 'status', 'created_at', 'updated_at'],
  jobRoles.map(j => [j.id, TENANT_ID, j.department_id, j.role_title, j.level, j.description,
    ROLE_BY_JOB_ROLE[j.id] || 'PMT', j.state || 'active', j.created_at, j.updated_at])) + '\n';

sql += insert('designation_departments', ['tenant_id', 'designation_id', 'department_id', 'created_at'],
  desDeps.map(r => [TENANT_ID, r.designation_id, r.department_id, r.created_at])) + '\n';

sql += insert('designation_job_roles', ['tenant_id', 'designation_id', 'job_role_id', 'department_id', 'created_at'],
  desJrs.map(r => [TENANT_ID, r.designation_id, r.jobrole_id, r.department_id, r.created_at])) + '\n';

// item 173 (user 2026-12-24): order of "What type of work do you need?" = Design, Video, Web, Shoot, Content, Consulting
// ("Photo, Video & Audio Shoot" is matched as Shoot first). Unknown names go last (99). Admin can change it in Master data.
const RT_ORDER = [[/shoot/i, 4], [/^\s*design/i, 1], [/^\s*video/i, 2], [/^\s*web/i, 3], [/^\s*content/i, 5], [/^\s*consult/i, 6]];
const rtOrder = (name) => { const hit = RT_ORDER.find(([re]) => re.test(String(name || ''))); return hit ? hit[1] : 99; };
sql += insert('request_types', ['id', 'tenant_id', 'name', 'description', 'sort_order', 'created_at', 'updated_at'],
  requestTypes.map(r => [r.id, TENANT_ID, r.request_type, r.description, rtOrder(r.request_type), r.created_at, r.updated_at])) + '\n';

sql += insert('project_types', ['id', 'tenant_id', 'name', 'description', 'quantification', 'created_at', 'updated_at'],
  projectTypes.map(r => [r.id, TENANT_ID, r.project_type, r.description, r.quantification, r.created_at, r.updated_at])) + '\n';

sql += insert('task_types', ['id', 'tenant_id', 'name', 'description', 'quantification', 'created_at', 'updated_at'],
  taskTypes.map(r => [r.id, TENANT_ID, r.task_type, r.description, r.quantification, r.created_at, r.updated_at])) + '\n';

sql += insert('change_types', ['id', 'tenant_id', 'name', 'description', 'quantification', 'created_at', 'updated_at'],
  changeTypes.map(r => [r.id, TENANT_ID, r.change_issue_type, r.description, r.quantification, r.created_at, r.updated_at])) + '\n';

sql += insert('request_type_divisions', ['tenant_id', 'request_type_id', 'division_id', 'created_at'],
  rtDiv.map(r => [TENANT_ID, r.request_id, r.division_id, r.created_at])) + '\n';

sql += insert('request_type_project_types', ['tenant_id', 'request_type_id', 'project_type_id', 'created_at'],
  rtPt.map(r => [TENANT_ID, r.request_id, r.project_id, r.created_at])) + '\n';

sql += insert('project_type_task_types', ['tenant_id', 'project_type_id', 'task_type_id', 'created_at'],
  ptTt.map(r => [TENANT_ID, r.project_id, r.task_id, r.created_at])) + '\n';

sql += insert('task_type_change_types', ['tenant_id', 'task_type_id', 'change_type_id', 'created_at'],
  ttCt.map(r => [TENANT_ID, r.task_id, r.change_issue_id, r.created_at])) + '\n';

sql += insert('brief_options', ['id', 'tenant_id', 'option_group', 'label', 'sort_order', 'created_at', 'updated_at'],
  briefs.map((b, k) => [b.id, TENANT_ID, b.type, b.category, k + 1, b.created_at, b.updated_at])) + '\n';

sql += insert('work_mediums', ['id', 'tenant_id', 'division_id', 'medium_type', 'category', 'description', 'created_at', 'updated_at'],
  workMediums.map(w => [w.id, TENANT_ID, w.division_id, w.type, w.category, w.description, w.created_at, w.updated_at])) + '\n';

fs.writeFileSync(outPath, sql);
console.log('wrote', outPath);
console.log(report.join('\n'));
