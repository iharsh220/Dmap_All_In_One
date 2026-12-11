'use strict';
// Shared by the DB and API tests: DELIMITER-aware SQL splitter + file runner.
const fs = require('fs');

const { split } = require('../../scripts/lib/sql'); // one copy of the splitter

async function runFile(conn, file, label) {
  const stmts = split(fs.readFileSync(file, 'utf8'));
  let n = 0;
  for (const s of stmts) {
    try { await conn.query(s); n++; }
    catch (e) {
      console.log(`FAIL in ${label}: ${e.message}\n--- statement ---\n${s.slice(0, 600)}\n`);
      throw e;
    }
  }
  console.log(`OK  ${label}: ${n} statements`);
}

module.exports = { split, runFile };
