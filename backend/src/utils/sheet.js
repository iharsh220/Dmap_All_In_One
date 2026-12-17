'use strict';
// Read an uploaded .csv / .xlsx (multer memory file) into rows keyed by the lower-case header.
// Used by the rate card import (item 36) and the field-force imports (item 54).
const ExcelJS = require('exceljs');
const { E } = require('./errors');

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

async function readRows(file, { maxRows = 50000, underscore = false, dates = false } = {}) {
  const ext = String(file.originalname || '').toLowerCase().split('.').pop();
  let grid;
  if (ext === 'csv') grid = parseCsv(file.buffer.toString('utf8').replace(/^﻿/, ''));
  else if (ext === 'xlsx') {
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(file.buffer);
    const ws = wb.worksheets[0]; grid = [];
    if (ws) ws.eachRow({ includeEmpty: false }, (r) => { grid.push(r.values.slice(1).map((v) => (dates && v instanceof Date && !Number.isNaN(v.getTime()) ? v.toISOString().slice(0, 10) : v && typeof v === 'object' ? (v.result ?? v.text ?? '') : v))); });
  } else throw E.badRequest('Only .xlsx and .csv files are allowed');
  if (grid.length < 2) return [];
  if (grid.length - 1 > maxRows) throw E.badRequest(`The file has more than ${maxRows} rows`);
  const head = grid[0].map((h) => { const k = String(h || '').trim().toLowerCase(); return underscore ? k.replace(/\s+/g, '_') : k; });
  return grid.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] === undefined || r[i] === null ? '' : r[i]])));
}

module.exports = { parseCsv, readRows };
