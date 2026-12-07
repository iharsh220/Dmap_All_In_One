'use strict';
// Shared by the DB and API tests: DELIMITER-aware SQL splitter + file runner.
const fs = require('fs');

// split SQL honouring DELIMITER, quotes and comments
function split(sql) {
  const out = []; let delim = ';'; let buf = ''; let i = 0;
  const lines = sql.split('\n');
  for (const line of lines) {
    const m = line.match(/^\s*DELIMITER\s+(\S+)\s*$/i);
    if (m) { delim = m[1]; continue; }
    buf += line + '\n';
    // scan buffer for delimiter outside quotes/comments
    let inS = false, inD = false, inB = false, k = 0, last = 0;
    const b = buf;
    let stmts = [];
    while (k < b.length) {
      const c = b[k];
      if (!inS && !inD && !inB && c === '-' && b[k + 1] === '-' ) { const e = b.indexOf('\n', k); k = e === -1 ? b.length : e; continue; }
      if (!inS && !inD && !inB && c === '/' && b[k + 1] === '*') { const e = b.indexOf('*/', k + 2); k = e === -1 ? b.length : e + 2; continue; }
      if (c === '\\' && (inS || inD)) { k += 2; continue; }
      if (c === "'" && !inD && !inB) inS = !inS;
      else if (c === '"' && !inS && !inB) inD = !inD;
      else if (c === '`' && !inS && !inD) inB = !inB;
      else if (!inS && !inD && !inB && b.startsWith(delim, k)) {
        stmts.push(b.slice(last, k)); k += delim.length; last = k; continue;
      }
      k++;
    }
    for (const s of stmts) if (s.replace(/--[^\n]*\n?/g, '').trim()) out.push(s.trim());
    buf = b.slice(last);
  }
  if (buf.replace(/--[^\n]*\n?/g, '').trim()) out.push(buf.trim());
  return out;
}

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
