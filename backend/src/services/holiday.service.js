'use strict';
/*
 * Item 88: the company holiday calendar (table holidays, migration 020).
 * Item 168 (user 2026-12-24): the list is per calendar year (Jan - Dec) and has two kinds (holidays.kind, migration 038):
 *   regional  company holiday: not a working day. Lead times (utils/leadTime) skip it, a task start date cannot be on it,
 *             the daily reminder / alert / digest jobs skip the day, and a leave does not count it.
 *   optional  optional holiday: a working day, but a person may take it off as "Optional Leave" - at most
 *             OPTIONAL_PER_YEAR of them in a calendar year (checked in leave.service).
 * Super Admin manages the list (Dashboard > Setup > Holidays): one by one, or every year from an Excel file with a sheet
 * "Regional" and a sheet "Optional" (columns Date + Holiday). The upload replaces the list of the year(s) in the file;
 * it is shown first (preview) and saved only on confirm.
 * Logged: HOLIDAY.ADDED / HOLIDAY.REMOVED / HOLIDAY.IMPORTED. Cached 60 s per tenant.
 */
const ExcelJS = require('exceljs');
const { select, insert, exec, one, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const audit = require('./audit.service');

const KINDS = ['regional', 'optional'];
const OPTIONAL_PER_YEAR = 3;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const WD = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const validDay = (d) => DATE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
const dayName = (d) => WD[new Date(`${d}T00:00:00Z`).getUTCDay()];

const cache = new Map(); // tenantId -> { at, set }
// regional holidays only: the days nobody works
async function set(tenantId) {
  const hit = cache.get(tenantId);
  if (hit && Date.now() - hit.at < 60000) return hit.set;
  const rows = await select("SELECT DATE_FORMAT(holiday_date, '%Y-%m-%d') AS d FROM holidays WHERE tenant_id = ? AND kind = 'regional'", [tenantId]).catch(() => []);
  const s = new Set(rows.map((r) => r.d));
  cache.set(tenantId, { at: Date.now(), set: s });
  return s;
}
const isHoliday = async (tenantId, ymd) => (await set(tenantId)).has(ymd);
const clear = () => cache.clear();

// one kind of one year (or a date range) as [{ date, name }]
async function days(tenantId, kind, from, to) {
  return select(`SELECT DATE_FORMAT(holiday_date, '%Y-%m-%d') AS date, name FROM holidays
                  WHERE tenant_id = ? AND kind = ? AND holiday_date BETWEEN ? AND ? ORDER BY holiday_date`, [tenantId, kind, from, to]);
}
const regionalIn = (tenantId, from, to) => days(tenantId, 'regional', from, to);
const optionalOf = (tenantId, year) => days(tenantId, 'optional', `${year}-01-01`, `${year}-12-31`);

async function adminOnly(user) {
  if ((await require('./legacyAdmin/common.service').jobRoleId(user)) !== 1) throw E.forbidden('Only the Super Admin manages holidays', { code: 'SECURITY.PERMISSION_DENIED' });
}

async function list(user, q = {}) {
  const year = /^\d{4}$/.test(String(q.year || '')) ? Number(q.year) : null;
  const kind = KINDS.includes(String(q.kind || '')) ? String(q.kind) : null;
  const w = ['h.tenant_id = ?']; const p = [user.tenantId];
  if (year) { w.push('h.holiday_date BETWEEN ? AND ?'); p.push(`${year}-01-01`, `${year}-12-31`); }
  if (kind) { w.push('h.kind = ?'); p.push(kind); }
  const items = await select(`SELECT h.id, DATE_FORMAT(h.holiday_date, '%Y-%m-%d') AS date, h.name, h.kind, u.name AS added_by, h.created_at
                                FROM holidays h LEFT JOIN users u ON u.id = h.created_by
                               WHERE ${w.join(' AND ')} ORDER BY h.holiday_date`, p);
  return { items: items.map((x) => ({ ...x, day: dayName(x.date) })), optionalPerYear: OPTIONAL_PER_YEAR };
}

async function add(user, b = {}) {
  await adminOnly(user);
  const date = String(b.date || '').trim(); const name = String(b.name || '').trim().slice(0, 120);
  const kind = b.kind === undefined || b.kind === null || b.kind === '' ? 'regional' : String(b.kind);
  const errors = [];
  if (!validDay(date)) errors.push('date must be YYYY-MM-DD');
  if (!name) errors.push('name is required');
  if (!KINDS.includes(kind)) errors.push('kind must be regional or optional');
  if (errors.length) throw E.badRequest('Invalid holiday', errors);
  if (await one('SELECT id FROM holidays WHERE tenant_id = ? AND holiday_date = ?', [user.tenantId, date])) throw E.conflict('That date is already a holiday', 'HOLIDAY_EXISTS');
  const id = await insert('holidays', { tenant_id: user.tenantId, holiday_date: date, name, kind, created_by: user.id });
  clear();
  await audit.logEvent('HOLIDAY.ADDED', { entityType: 'holiday', entityId: id, entityLabel: `${date} ${name} (${kind})`, after: { date, name, kind } });
  return { id, date, name, kind };
}

async function remove(user, id) {
  await adminOnly(user);
  const h = await one("SELECT id, DATE_FORMAT(holiday_date, '%Y-%m-%d') AS date, name, kind FROM holidays WHERE id = ? AND tenant_id = ?", [Number(id), user.tenantId]);
  if (!h) throw E.notFound('Holiday');
  await exec('DELETE FROM holidays WHERE id = ?', [h.id]);
  clear();
  await audit.logEvent('HOLIDAY.REMOVED', { entityType: 'holiday', entityId: h.id, entityLabel: `${h.date} ${h.name} (${h.kind})`, before: { date: h.date, name: h.name, kind: h.kind } });
  return { removed: true };
}

// ---------------------------------------------------------------- yearly Excel (sheets "Regional" + "Optional")
// a cell -> YYYY-MM-DD: an Excel date, an Excel day number, 01-01-2027 / 01/01/2027 / 01.01.2027 (day first, as in India) or 2027-01-01
function toDay(v) {
  if (v && typeof v === 'object' && !(v instanceof Date)) v = v.result ?? v.text ?? '';
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 864e5)).toISOString().slice(0, 10);
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : s;
}
const text = (v) => String(v && typeof v === 'object' && !(v instanceof Date) ? (v.result ?? v.text ?? (v.richText ? v.richText.map((x) => x.text).join('') : '')) : v ?? '').trim();

// rows of one sheet: the header row is the first row with a "Date" cell; the name is the "Holiday" (or "Name") column
function readSheet(ws, kind, errors) {
  const out = [];
  if (!ws) { errors.push(`The sheet "${kind === 'regional' ? 'Regional' : 'Optional'}" is missing`); return out; }
  let head = null; let dateCol = 0; let nameCol = 0;
  ws.eachRow({ includeEmpty: false }, (row, rn) => {
    const cells = row.values.slice(1);
    if (!head) {
      const low = cells.map((c) => text(c).toLowerCase());
      const d = low.findIndex((c) => c === 'date');
      const n = low.findIndex((c) => c === 'holiday' || c === 'name' || c === 'holiday name');
      if (d >= 0 && n >= 0) { head = rn; dateCol = d; nameCol = n; }
      return;
    }
    const rawDate = cells[dateCol]; const name = text(cells[nameCol]).slice(0, 120);
    if (text(rawDate) === '' && !(rawDate instanceof Date) && !name) return; // empty row
    const date = toDay(rawDate);
    const where = `${ws.name} row ${rn}`;
    if (!validDay(date)) { errors.push(`${where}: "${text(rawDate).slice(0, 30) || '(empty)'}" is not a date (use 01-01-2027)`); return; }
    if (!name) { errors.push(`${where}: the holiday name is empty`); return; }
    out.push({ date, name, kind, day: dayName(date), row: rn, sheet: ws.name });
  });
  if (!head) errors.push(`The sheet "${ws.name}" has no header row with the columns Date and Holiday`);
  return out;
}

async function parse(file) {
  if (!file) throw E.badRequest('Choose the holiday Excel file', ['file is required']);
  if (String(file.originalname || '').toLowerCase().split('.').pop() !== 'xlsx') throw E.badRequest('Only an Excel .xlsx file is allowed (sheets Regional and Optional)');
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(file.buffer); } catch (e) { throw E.badRequest('The file cannot be read. Save it again as .xlsx.'); }
  const find = (word) => wb.worksheets.find((w) => w.name.trim().toLowerCase().startsWith(word));
  const errors = [];
  const rows = [...readSheet(find('regional'), 'regional', errors), ...readSheet(find('optional'), 'optional', errors)];
  const seen = new Map();
  for (const r of rows) {
    const o = seen.get(r.date);
    if (o) errors.push(`${r.sheet} row ${r.row}: ${r.date} is already in ${o.sheet} row ${o.row} (a day can be in the list only once)`);
    else seen.set(r.date, r);
  }
  if (!rows.length && !errors.length) errors.push('The file has no holidays');
  const years = [...new Set(rows.map((r) => Number(r.date.slice(0, 4))))].sort();
  if (years.length > 2) errors.push(`The file has dates of ${years.length} years (${years.join(', ')}): upload one year at a time`);
  return { rows: [...seen.values()].sort((a, b) => a.date.localeCompare(b.date)), years, errors };
}

// preview (apply = false) or save (apply = true): the list of every year in the file becomes the file's list
async function importFile(user, file, { apply = false } = {}) {
  await adminOnly(user);
  const { rows, years, errors } = await parse(file);
  const cur = years.length ? await select(`SELECT id, DATE_FORMAT(holiday_date, '%Y-%m-%d') AS date, name, kind FROM holidays
                                             WHERE tenant_id = ? AND YEAR(holiday_date) IN (${years.map(() => '?').join(',')}) ORDER BY holiday_date`, [user.tenantId, ...years]) : [];
  const byDate = new Map(cur.map((h) => [h.date, h]));
  const inFile = new Set(rows.map((r) => r.date));
  const added = rows.filter((r) => !byDate.has(r.date));
  const changed = rows.filter((r) => byDate.has(r.date) && (byDate.get(r.date).name !== r.name || byDate.get(r.date).kind !== r.kind))
    .map((r) => ({ ...r, before: { name: byDate.get(r.date).name, kind: byDate.get(r.date).kind } }));
  const removed = cur.filter((h) => !inFile.has(h.date)).map((h) => ({ ...h, day: dayName(h.date) }));
  // optional leaves already taken on a day that stops being optional: they stay as they are, the admin is told
  const warnings = [];
  const gone = [...removed.filter((h) => h.kind === 'optional'), ...changed.filter((c) => c.before.kind === 'optional').map((c) => ({ date: c.date, name: c.before.name }))];
  for (const h of gone) {
    const [{ n }] = await select("SELECT COUNT(*) AS n FROM leaves WHERE tenant_id = ? AND deleted_at IS NULL AND day_type = 'Optional Leave' AND from_date = ?", [user.tenantId, h.date]);
    if (Number(n)) warnings.push(`${h.date} ${h.name}: ${n} optional leave(s) already taken on this day stay as they are`);
  }
  const out = {
    years, regional: rows.filter((r) => r.kind === 'regional').map(({ date, name, day }) => ({ date, name, day })),
    optional: rows.filter((r) => r.kind === 'optional').map(({ date, name, day }) => ({ date, name, day })),
    changes: { added: added.map(({ date, name, kind, day }) => ({ date, name, kind, day })), changed: changed.map(({ date, name, kind, day, before }) => ({ date, name, kind, day, before })),
      removed: removed.map(({ date, name, kind, day }) => ({ date, name, kind, day })) },
    errors, warnings, applied: false,
  };
  if (!apply) return out;
  if (errors.length) throw E.badRequest('The holiday file has mistakes: nothing was saved', errors.slice(0, 50));
  if (!added.length && !changed.length && !removed.length) return { ...out, applied: true, nothing: true };
  await tx(async (t) => {
    for (const h of removed) await exec('DELETE FROM holidays WHERE id = ?', [h.id], t);
    for (const c of changed) await exec('UPDATE holidays SET name = ?, kind = ? WHERE id = ?', [c.name, c.kind, byDate.get(c.date).id], t);
    for (const a of added) await insert('holidays', { tenant_id: user.tenantId, holiday_date: a.date, name: a.name, kind: a.kind, created_by: user.id }, t);
    await audit.logEvent('HOLIDAY.IMPORTED', { entityType: 'holiday', entityLabel: `Holiday list ${years.join(', ')} (${String(file.originalname || 'file').slice(0, 120)})`,
      before: { holidays: cur.map(({ date, name, kind }) => ({ date, name, kind })) },
      after: { holidays: rows.map(({ date, name, kind }) => ({ date, name, kind })) },
      metadata: { years, file: String(file.originalname || '').slice(0, 200), regional: out.regional.length, optional: out.optional.length,
        added: added.length, changed: changed.length, removed: removed.length } }, t);
  });
  clear();
  return { ...out, applied: true };
}

// the upload format: the list of a year as it is now (empty sheets with the headers when there is none)
async function workbook(tenantId, year) {
  const rows = await select(`SELECT DATE_FORMAT(holiday_date, '%Y-%m-%d') AS date, name, kind FROM holidays
                              WHERE tenant_id = ? AND holiday_date BETWEEN ? AND ? ORDER BY holiday_date`, [tenantId, `${year}-01-01`, `${year}-12-31`]);
  return build(year, rows);
}
function build(year, rows) {
  const wb = new ExcelJS.Workbook();
  const head = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } };
  for (const [kind, title] of [['regional', 'Regional'], ['optional', 'Optional']]) {
    const ws = wb.addWorksheet(title);
    ws.columns = [{ header: 'Sr. No.', key: 'sr', width: 8 }, { header: 'Date', key: 'date', width: 14 }, { header: 'Day', key: 'day', width: 13 }, { header: 'Holiday', key: 'name', width: 42 }];
    ws.getRow(1).eachCell((c) => { c.fill = head; c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; });
    rows.filter((r) => r.kind === kind).forEach((r, i) => {
      const row = ws.addRow({ sr: i + 1, date: new Date(`${r.date}T00:00:00Z`), day: dayName(r.date), name: r.name });
      row.getCell('date').numFmt = 'dd-mm-yyyy';
    });
    ws.getColumn('date').numFmt = 'dd-mm-yyyy';
    ws.views = [{ state: 'frozen', ySplit: 1 }];
  }
  const help = wb.addWorksheet('How to fill');
  help.getColumn(1).width = 110;
  [`Holiday list for ${year} (January to December). Upload it in Dashboard > Setup > Holidays > Upload Excel.`, '',
    'Sheet "Regional": company holidays. Nobody works on these days; leaves and lead times do not count them.',
    `Sheet "Optional": optional holidays. Each person may take any ${OPTIONAL_PER_YEAR} of them in the year (leave day type "Optional Leave").`, '',
    'Columns: Date (01-01-2027) and Holiday (the name). Sr. No. and Day are only for reading; they are not needed.',
    'A day can be in only one of the two sheets. Keep the sheet names Regional and Optional.',
    'The upload replaces the whole list of that year: a day missing from the file is removed. You see the changes before they are saved.']
    .forEach((t, i) => { help.getCell(i + 1, 1).value = t; if (i === 0) help.getCell(1, 1).font = { bold: true }; });
  return wb;
}

async function template(user, q, res) {
  await adminOnly(user);
  const year = /^\d{4}$/.test(String(q.year || '')) ? Number(q.year) : new Date().getUTCFullYear() + 1;
  const wb = await workbook(user.tenantId, year);
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.set('Content-Disposition', `attachment; filename="holiday-list-${year}.xlsx"`);
  res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  return undefined;
}

module.exports = { set, isHoliday, list, add, remove, clear, importFile, template, build, regionalIn, optionalOf, OPTIONAL_PER_YEAR, KINDS, dayName };
