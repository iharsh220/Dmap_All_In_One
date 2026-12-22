'use strict';
/*
 * Item 36: the legacy admin grid protocol (legacy services/adminGridService.js), in memory.
 * Rows are built once per request from the new DB, then:
 *   search        text in any of the page's search keys
 *   col_searches  {"key": "text"}                 contains (case-insensitive)
 *   col_exact     {"key": ["a","b"]}               equals any (case-insensitive; list cells "A, B" match a part)
 *   col_ranges    {"key": {from, to, unit}}        dates (YYYY-MM-DD, inclusive by day), numbers, unit tat_hours
 *   order_column / order_dir, page / limit (-1 = all)
 * Answer: { success, data, recordsTotal, recordsFiltered, summary }.
 */
const KEY = /^[a-z][a-z0-9_]*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const NUM = /^-?\d+(\.\d+)?$/;

const json = (v) => { if (!v) return {}; try { const o = typeof v === 'string' ? JSON.parse(v) : v; return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch (_) { return {}; } };
const empty = (v) => v === null || v === undefined || v === '' || v === 'N/A' || v === 'Not found' || v === 'Not needed'; // item 146: "Not found" = no time; item 151: "Not needed" = internal work
const text = (v) => (v === null || v === undefined ? '' : String(v)).toLowerCase();

// "42h 54m" -> 42.9 hours; null when not a TAT text
function tatHours(v) {
  const m = String(v || '').match(/^\s*(-?\d+(?:\.\d+)?)\s*h\s*(\d+(?:\.\d+)?)?\s*m?/i);
  return m ? Number(m[1]) + Number(m[2] || 0) / 60 : null;
}
// hours -> legacy "Xh Ym" text ('N/A' when unknown)
function tat(hours) {
  if (hours === null || hours === undefined || !Number.isFinite(hours) || hours < 0) return 'N/A';
  const min = Math.round(hours * 60);
  return `${Math.floor(min / 60)}h ${min % 60}m`;
}
function bound(v) {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).trim();
  if (DATE.test(s)) return { kind: 'date', value: s };
  if (NUM.test(s)) return { kind: 'number', value: Number(s) };
  return null;
}

function filters(q) {
  const out = [];
  for (const [k, v] of Object.entries(json(q.col_searches))) {
    if (KEY.test(k) && !empty(v) && typeof v !== 'object') out.push({ key: k, type: 'contains', value: text(v) });
  }
  for (const [k, v] of Object.entries(json(q.col_exact))) {
    if (!KEY.test(k)) continue;
    const values = (Array.isArray(v) ? v : [v]).filter((x) => x !== null && x !== undefined && x !== '' && typeof x !== 'object').map(text).slice(0, 200);
    if (values.length) out.push({ key: k, type: 'exact', values });
  }
  for (const [k, v] of Object.entries(json(q.col_ranges))) {
    if (!KEY.test(k) || !v || typeof v !== 'object') continue;
    const from = bound(v.from); const to = bound(v.to);
    if (from || to) out.push({ key: k, type: 'range', from, to, unit: v.unit === 'tat_hours' || /_tat(_|$)/.test(k) ? 'tat_hours' : null });
  }
  return out;
}

function match(row, f, exactMap) {
  const v = exactMap && exactMap[f.key] ? exactMap[f.key](row) : row[f.key];
  if (f.type === 'contains') return text(v).includes(f.value);
  if (f.type === 'exact') {
    const t = text(v);
    return f.values.some((x) => x === t || (t.includes(',') && t.split(',').map((p) => p.trim()).includes(x)));
  }
  // range
  const check = (b, op) => {
    if (!b) return true;
    let x;
    if (b.kind === 'date') { x = empty(v) ? null : String(v).slice(0, 10); if (!x || !DATE.test(x)) return false; return op === '>=' ? x >= b.value : x <= b.value; }
    x = f.unit === 'tat_hours' ? tatHours(v) : (empty(v) ? null : Number(v));
    if (x === null || !Number.isFinite(x)) return false;
    return op === '>=' ? x >= b.value : x <= b.value;
  };
  return check(f.from, '>=') && check(f.to, '<=');
}

function sorter(key, dir) {
  const sgn = dir === 'DESC' ? -1 : 1;
  const tatKey = /_tat(_|$)/.test(key);
  const val = (r) => { const v = r[key]; if (empty(v)) return null; if (tatKey) return tatHours(v); return typeof v === 'number' ? v : NUM.test(String(v)) ? Number(v) : String(v).toLowerCase(); };
  return (a, b) => {
    const x = val(a); const y = val(b);
    if (x === null && y === null) return 0;
    if (x === null) return 1; // empty last
    if (y === null) return -1;
    return (x < y ? -1 : x > y ? 1 : 0) * sgn;
  };
}

/**
 * run(rows, q, { searchKeys, keys, defaultSort: [key, 'ASC'|'DESC'], summary(rows) => object, exactMap, hide })
 * `keys` = every key the page may filter / sort on (others are ignored like legacy).
 * `hide` = keys removed from the answer (e.g. cost columns for non-admins); they can't be filtered either.
 */
function run(rows, q, opt) {
  const allowed = new Set(opt.keys.filter((k) => !(opt.hide || []).includes(k)));
  let out = rows;
  const search = text(q.search).trim();
  if (search) out = out.filter((r) => opt.searchKeys.some((k) => text(r[k]).includes(search)));
  for (const f of filters(q)) if (allowed.has(f.key)) out = out.filter((r) => match(r, f, opt.exactMap));
  const key = q.order_column; const dir = String(q.order_dir || '').toUpperCase();
  const sorted = [...out];
  if (key && KEY.test(key) && allowed.has(key) && ['ASC', 'DESC'].includes(dir)) sorted.sort((a, b) => sorter(key, dir)(a, b) || sorter(opt.defaultSort[0], opt.defaultSort[1])(a, b));
  else sorted.sort(sorter(opt.defaultSort[0], opt.defaultSort[1]));
  const limit = Number(q.limit) === -1 ? -1 : Math.min(Math.max(parseInt(q.limit, 10) || 25, 1), 1000);
  const page = Math.max(parseInt(q.page, 10) || 1, 1);
  const pageRows = limit === -1 ? sorted : sorted.slice((page - 1) * limit, page * limit);
  const hide = opt.hide || [];
  const strip = (r) => { const o = {}; for (const [k, v] of Object.entries(r)) if (!k.startsWith('_') && !hide.includes(k)) o[k] = v; return o; };
  return {
    success: true,
    data: pageRows.map(strip),
    recordsTotal: rows.length,
    recordsFiltered: sorted.length,
    pagination: { page, limit, total: sorted.length, total_pages: limit === -1 ? 1 : Math.ceil(sorted.length / limit) },
    summary: opt.summary ? opt.summary(sorted) : undefined,
  };
}

// helpers for the page builders
const statusCounts = (rows, key, list) => Object.fromEntries(list.map((s) => [s, rows.filter((r) => r[key] === s).length]));
const sum = (rows, f) => rows.reduce((s, r) => s + (Number(f(r)) || 0), 0);

module.exports = { run, tat, tatHours, statusCounts, sum };
