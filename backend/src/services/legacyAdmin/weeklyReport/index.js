'use strict';
/*
 * Item 36 phase G: the legacy Weekly report page (frontend/admin/reports.html), ported from
 * legacy Dmap_Backend/controller/weeklyReportController.js. Same rules:
 *   Super Admin     any creative (Digilabs) division
 *   manager / lead  only their own creative divisions
 *   others          403
 * State per division in weekly_reports (week_start NULL); files (highlight images, generated .pptx) under
 * <storage>/weekly-reports/<tenant>/<division>/ (never public). Every save / upload / generate / download is logged.
 */
const fs = require('fs');
const path = require('path');
const { imageSize } = require('image-size');
const { select } = require('../../../utils/db');
const { E } = require('../../../utils/errors');
const env = require('../../../config/env');
const audit = require('../../audit.service');
const { jobRoleId } = require('../common.service');
const engine = require('./engine');
const report = require('./report');
const pptgen = require('./pptgen');

const STORAGE = path.join(path.dirname(env.uploadDir), 'weekly-reports');
const STATUSES = ['Completed', 'Ongoing', 'Upcoming', 'Cancelled'];
const PROJECT_FIELDS = ['name', 'division', 'type', 'start', 'end', 'status', 'count', 'remark', 'include'];
const INIT_FIELDS = ['id', 'name', 'lead', 'contributors', 'vertical', 'count', 'start', 'end', 'status', 'remark', 'project_ids', 'include'];
const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'gif'];
const MAX_IMAGES = 6;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const bad = (message, status = 400) => (status === 404 ? E.notFound('Report action') : E.badRequest(message));
const divisionDir = (division, sub) => path.join(STORAGE, String(division.tenant_id), String(division.id), sub);
const dateOnly = (v) => (DATE.test(String(v || '')) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) ? String(v) : null);

// divisions the user may report on
async function reportDivisions(user) {
  const r = await jobRoleId(user);
  if (r === 0) return [];
  const base = `SELECT d.id, d.name AS title, d.tenant_id FROM divisions d WHERE d.tenant_id = ? AND d.status = 'active' AND d.division_kind = 'creative'`;
  if (r === 1) return select(`${base} ORDER BY d.name`, [user.tenantId]);
  return select(`${base} AND d.id IN (SELECT dm.division_id FROM division_members dm WHERE dm.user_id = ? AND dm.valid_to IS NULL) ORDER BY d.name`, [user.tenantId, user.id]);
}

async function access(user, q, b) {
  const divisions = await reportDivisions(user);
  if (!divisions.length) throw E.forbidden('Weekly reports are only for Digilabs managers', { code: 'SECURITY.PERMISSION_DENIED' });
  const raw = q.division_id !== undefined ? q.division_id : (b || {}).division_id;
  const wanted = raw !== undefined && raw !== '' && raw !== null ? Number(raw) : divisions[0].id;
  const division = divisions.find((d) => d.id === wanted);
  if (!division) throw E.forbidden('You cannot view this division', { code: 'SECURITY.SCOPE_VIOLATION' });
  return { divisions: divisions.map((d) => ({ id: d.id, title: d.title })), division };
}

// one writer per division at a time
const locks = new Map();
const withLock = (key, fn) => {
  const prev = locks.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  // the stored tail must never reject on its own (an unhandled rejection would stop the server); callers get run's error
  const tail = run.catch(() => {}).then(() => { if (locks.get(key) === tail) locks.delete(key); });
  locks.set(key, tail);
  return run;
};

function weekFrom(q, b) {
  const src = { ...(b || {}), ...q };
  const we = src.week_end ? dateOnly(src.week_end) : null;
  const ws = src.week_start ? dateOnly(src.week_start) : null;
  if ((src.week_end && !we) || (src.week_start && !ws) || (ws && !we)) throw E.badRequest('Invalid report period');
  if (!we) return engine.reportWeek();
  const start = ws || engine.addDays(we, -6);
  if (start > we || start < engine.addDays(we, -366)) throw E.badRequest('Invalid report period');
  return [start, we];
}
const reportNoFor = (st, ws, we) => { const h = st.history.find((x) => x.week_start === ws && x.week_end === we); return h ? h.report_no : st.settings.next_report_no; };
const requestTypeNames = async (user) => (await select('SELECT name FROM request_types WHERE tenant_id = ? ORDER BY name', [user.tenantId])).map((r) => r.name);

async function payload(user, acc, st, ws, we) {
  const { division, divisions } = acc;
  const model = await engine.buildModel(division.id, st.settings, ws, we, user);
  return {
    division: { id: division.id, title: division.title }, divisions,
    week: { start: ws, end: we, label: `${engine.fmtDate(ws)} to ${engine.fmtDate(we)}` },
    refreshed_at: new Date().toISOString(), settings: st.settings, request_types: await requestTypeNames(user),
    client_rows: report.clientView(model, st, ws), initiatives: report.initiativeView(model, st), unlinked: report.unlinkedInitiativeProjects(model, st),
    all_projects: Object.values(model).map((p) => ({ id: p.id, name: p.name, client: p.client, project: p.project }))
      .sort((a, b) => (parseInt(String(b.id).replace(/\D/g, ''), 10) || 0) - (parseInt(String(a.id).replace(/\D/g, ''), 10) || 0)),
    highlight: st.highlight, notes: st.notes, history: st.history.slice(-8), default_week: engine.reportWeek(),
    file_name: report.fileName(reportNoFor(st, ws, we), ws, we, st.settings.report_label),
  };
}

const str = (v, max = 5000) => (v === null || v === undefined ? '' : String(v).slice(0, max));
const strMap = (obj) => { const out = {}; if (obj && typeof obj === 'object' && !Array.isArray(obj)) Object.entries(obj).forEach(([k, v]) => { if (str(k).trim() && str(v).trim()) out[str(k, 200).trim()] = str(v, 200).trim(); }); return out; };
const strList = (v) => (Array.isArray(v) ? v : []).map((x) => str(x, 200).trim()).filter(Boolean);

async function applyAction(user, action, body, st, division) {
  if (action === 'project') {
    const id = str(body.id, 40);
    if (!id || !PROJECT_FIELDS.includes(body.field)) throw bad('Unknown project field');
    const e = st.projects[id] || {};
    let v = body.value;
    if (body.field === 'include') v = v === null || v === undefined || v === '' ? null : !!v;
    else v = v === null || v === undefined ? '' : str(v);
    if (body.field === 'status' && v && !STATUSES.includes(v)) throw bad('Unknown status');
    if (v === null || v === '') delete e[body.field]; else e[body.field] = v;
    if (Object.keys(e).length) st.projects[id] = e; else delete st.projects[id];
  } else if (action === 'initiatives') {
    if (!Array.isArray(body.initiatives)) throw bad('initiatives must be a list');
    st.initiatives = body.initiatives.slice(0, 200).map((i) => {
      const out = {};
      INIT_FIELDS.forEach((k) => { out[k] = (i || {})[k]; });
      ['id', 'name', 'lead', 'contributors', 'vertical', 'count', 'start', 'end', 'remark'].forEach((k) => { out[k] = str(out[k]); });
      out.status = STATUSES.includes(out.status) ? out.status : 'Ongoing';
      out.project_ids = strList(out.project_ids);
      out.include = out.include !== false;
      return out;
    });
  } else if (action === 'notes') {
    st.notes = { notable: str(body.notable, 20000), challenges: str(body.challenges, 20000) };
  } else if (action === 'highlight') {
    st.highlight.title = str(body.title, 300);
    st.highlight.enabled = !!body.enabled;
  } else if (action === 'highlight-remove') {
    st.highlight.images = st.highlight.images.filter((x) => x !== body.name);
    fs.promises.unlink(path.join(divisionDir(division, 'highlights'), path.basename(str(body.name, 200)))).catch(() => {});
  } else if (action === 'highlight-order') {
    const wanted = strList(body.images);
    if (wanted.length !== st.highlight.images.length || wanted.some((x) => !st.highlight.images.includes(x))) throw bad('Unknown images');
    st.highlight.images = wanted;
  } else if (action === 'settings') {
    const s = st.settings;
    if (body.team_name !== undefined) s.team_name = str(body.team_name, 200).trim() || s.team_name;
    if (body.report_label !== undefined) s.report_label = str(body.report_label, 60).replace(/[\\/:*?"<>|]/g, '').trim() || s.report_label;
    if (body.unit !== undefined) { if (!['project', 'task'].includes(body.unit)) throw bad('Report unit must be project or task'); s.unit = body.unit; }
    if (body.requested_verticals !== undefined) {
      const known = new Set(await requestTypeNames(user));
      const list = strList(body.requested_verticals);
      if (list.some((x) => !known.has(x))) throw bad('Unknown requested vertical');
      s.requested_verticals = list; delete s.requested_vertical;
    }
    if (body.initiative_clients !== undefined) s.initiative_clients = strList(body.initiative_clients);
    if (body.initiative_lead !== undefined) s.initiative_lead = str(body.initiative_lead, 20).trim();
    if (body.active_days !== undefined) { const n = parseInt(body.active_days, 10); if (!(n >= 1 && n <= 365)) throw bad('Active days must be 1 to 365'); s.active_days = n; }
    if (body.next_report_no !== undefined) { const n = parseInt(body.next_report_no, 10); if (!(n >= 1 && n <= 100000)) throw bad('Report number must be a positive number'); s.next_report_no = n; }
    ['division_alias', 'type_alias', 'initials_overrides'].forEach((k) => { if (body[k] !== undefined) s[k] = strMap(body[k]); });
  } else if (action === 'new-week') {
    st.notes = { notable: '', challenges: '' };
    st.highlight = { enabled: false, title: '', images: [] };
  } else if (action !== 'refresh') {
    throw bad('Unknown action', 404);
  }
}

const log = (code, division, details) => audit.logSafe(code, { entityType: 'report', entityLabel: `Weekly report: ${division.title}`, details: { page: 'reports', division_id: division.id, ...details } });

async function data(user, q) {
  const acc = await access(user, q);
  const [ws, we] = weekFrom(q);
  const st = await report.loadState(acc.division);
  const out = await payload(user, acc, st, ws, we);
  await log('DATA.REPORT_VIEWED', acc.division, { week_start: ws, week_end: we, rows: out.client_rows.length });
  return { success: true, data: out };
}

async function action(user, name, q, b) {
  const acc = await access(user, q, b);
  const [ws, we] = weekFrom(q, b);
  const out = await withLock(`${acc.division.tenant_id}:${acc.division.id}`, async () => {
    const st = await report.loadState(acc.division);
    await applyAction(user, name, b || {}, st, acc.division);
    if (name !== 'refresh') {
      await report.saveState(acc.division, st, user.id);
      await audit.logSafe('DATA.REPORT_VIEWED', { entityType: 'report', entityLabel: `Weekly report: ${acc.division.title}`, details: { page: 'reports', action: name, division_id: acc.division.id, saved: true } });
    }
    return payload(user, acc, st, ws, we);
  });
  return { success: true, data: out };
}

// multer memory files: { originalname, mimetype, size, buffer }
async function upload(user, q, b, files) {
  const acc = await access(user, q, b);
  const [ws, we] = weekFrom(q, b);
  if (!files || !files.length) throw bad('No image uploaded');
  const out = await withLock(`${acc.division.tenant_id}:${acc.division.id}`, async () => {
    const st = await report.loadState(acc.division);
    const dir = divisionDir(acc.division, 'highlights');
    await fs.promises.mkdir(dir, { recursive: true });
    files.forEach((f) => {
      const ext = path.extname(f.originalname).slice(1).toLowerCase();
      if (!IMAGE_EXT.includes(ext) || !/^image\//.test(f.mimetype || '')) throw bad(`${f.originalname} is not a PNG, JPG or GIF image`);
      if (f.size > 10 * 1024 * 1024) throw bad(`${f.originalname} is larger than 10 MB`);
      let ok = false; try { ok = !!imageSize(f.buffer).width; } catch (_) { ok = false; }
      if (!ok) throw bad(`${f.originalname} is not a readable image`);
    });
    const saved = [];
    for (const f of files) {
      if (st.highlight.images.length >= MAX_IMAGES) break;
      const ext = path.extname(f.originalname).slice(1).toLowerCase();
      const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 17);
      const name = `${stamp}_${path.basename(f.originalname, path.extname(f.originalname)).replace(/[^\w.-]/g, '_').slice(0, 80)}.${ext}`;
      await fs.promises.writeFile(path.join(dir, name), f.buffer);
      st.highlight.images.push(name); st.highlight.enabled = true; saved.push(name);
    }
    await report.saveState(acc.division, st, user.id);
    await log('WEEKLY_REPORT.SAVED', acc.division, { action: 'highlight-upload', files: saved.length, names: saved }); // B-33: a change, so the activity log
    return payload(user, acc, st, ws, we);
  });
  return { success: true, data: out };
}

async function generate(user, q, b) {
  const acc = await access(user, q, b);
  const [ws, we] = weekFrom(q, b);
  const { division } = acc;
  const result = await withLock(`${division.tenant_id}:${division.id}`, async () => {
    const st = await report.loadState(division);
    const model = await engine.buildModel(division.id, st.settings, ws, we, user);
    const rep = report.assemble(model, st, ws, we);
    const no = reportNoFor(st, ws, we);
    const name = report.fileName(no, ws, we, st.settings.report_label);
    const buffer = await pptgen.generate(rep, { imageDir: divisionDir(division, 'highlights') });
    const dir = divisionDir(division, 'reports');
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(path.join(dir, name), buffer);
    const now = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString();
    st.history = st.history.filter((h) => !(h.week_start === ws && h.week_end === we));
    st.history.push({ week_start: ws, week_end: we, report_no: no, file: name, generated_at: `${engine.fmtDate(now.slice(0, 10))} ${now.slice(11, 16)}`,
      generated_by: user.name || null, project_ids: rep.client_rows.map((r) => r.id),
      counts: Object.fromEntries(STATUSES.map((k) => [k, rep.client_rows.filter((r) => r.status === k).length])) });
    st.history.sort((a, c) => a.week_start.localeCompare(c.week_start) || a.week_end.localeCompare(c.week_end));
    if (no >= st.settings.next_report_no) st.settings.next_report_no = no + 1;
    await report.saveState(division, st, user.id);
    await audit.logSafe('DATA.REPORT_EXPORTED', { entityType: 'report', entityLabel: `Weekly report: ${division.title}`,
      details: { page: 'reports', division_id: division.id, week_start: ws, week_end: we, file: name, rows: rep.client_rows.length, format: 'pptx' } });
    return { file: name, data: await payload(user, acc, st, ws, we) };
  });
  return { success: true, file: result.file, data: result.data };
}

// stored files are only served when the division's state still lists them
async function sendStored(user, q, sub, res) {
  const acc = await access(user, q);
  const name = path.basename(String(q.f || ''));
  const st = await report.loadState(acc.division);
  const known = sub === 'reports' ? st.history.some((h) => h.file === name) : st.highlight.images.includes(name);
  const file = path.join(divisionDir(acc.division, sub), name);
  if (!name || !known || !fs.existsSync(file)) throw E.notFound('File');
  res.setHeader('Cache-Control', 'private, no-store');
  if (sub === 'reports') {
    await audit.logSafe('DATA.REPORT_EXPORTED', { entityType: 'report', entityLabel: `Weekly report: ${acc.division.title}`, details: { page: 'reports', download: name } });
    res.download(file, name);
  } else res.sendFile(file);
  return undefined;
}

module.exports = { data, action, upload, generate, download: (u, q, res) => sendStored(u, q, 'reports', res), image: (u, q, res) => sendStored(u, q, 'highlights', res), reportDivisions };
