'use strict';
// Thin helpers over Sequelize raw queries. Always parameterised (?).
// We use explicit SQL for workflow writes because row locks (FOR UPDATE),
// optimistic locking and DB triggers must be visible and exact.
const { QueryTypes } = require('sequelize');
const sequelize = require('../config/database');

// JS Date -> 'YYYY-MM-DD HH:MM:SS.mmm' in UTC. Sequelize would format Dates in the
// machine's local zone (IST), but every DATETIME column holds UTC (D-009).
const utc = (d) => d.toISOString().replace('T', ' ').replace('Z', '');
const bind = (params = []) => params.map((v) => (v instanceof Date ? utc(v) : v));

async function select(sql, params = [], t) {
  return sequelize.query(sql, { replacements: bind(params), transaction: t, type: QueryTypes.SELECT });
}
async function one(sql, params = [], t) {
  const rows = await select(sql, params, t);
  return rows[0] || null;
}
// returns mysql2 ResultSetHeader: { insertId, affectedRows }
// (Sequelize answers "INSERT INTO ..." with [insertId, affectedRows] and other
// writes with [header, header]; normalise both to one shape.)
async function exec(sql, params = [], t) {
  const [a, b] = await sequelize.query(sql, { replacements: bind(params), transaction: t, type: QueryTypes.RAW });
  if (a && typeof a === 'object' && 'affectedRows' in a) return a;
  if (b && typeof b === 'object' && 'affectedRows' in b) return b;
  return { insertId: a, affectedRows: b };
}
// INSERT INTO table (cols) VALUES (?) from a plain object; undefined skipped, objects -> JSON
async function insert(table, row, t) {
  const cols = Object.keys(row).filter((k) => row[k] !== undefined);
  const vals = cols.map((k) => toDb(row[k]));
  const res = await exec(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, vals, t);
  return res.insertId;
}
function toDb(v) {
  if (v === null) return null;
  if (v instanceof Date) return utc(v);
  if (typeof v === 'object') return JSON.stringify(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}
const tx = (fn) => sequelize.transaction(fn);

module.exports = { sequelize, select, one, exec, insert, toDb, tx, utc };
