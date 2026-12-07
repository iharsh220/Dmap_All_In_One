'use strict';
// Human numbers (WR-2026-000001, TK-..., CR-...) from id_sequences, row-locked
// inside the caller's transaction so two requests never get the same number.
const { one, exec } = require('../utils/db');

async function next(t, tenantId, name, prefix) {
  const row = await one(
    "SELECT next_value FROM id_sequences WHERE tenant_id = ? AND sequence_name = ? AND period_key = 'ALL' FOR UPDATE",
    [tenantId, name], t);
  let n;
  if (!row) {
    n = 1;
    await exec("INSERT INTO id_sequences (tenant_id, sequence_name, period_key, next_value) VALUES (?, ?, 'ALL', 2)", [tenantId, name], t);
  } else {
    n = Number(row.next_value);
    await exec("UPDATE id_sequences SET next_value = next_value + 1 WHERE tenant_id = ? AND sequence_name = ? AND period_key = 'ALL'", [tenantId, name], t);
  }
  return `${prefix}-${new Date().getUTCFullYear()}-${String(n).padStart(6, '0')}`;
}
module.exports = { next };
