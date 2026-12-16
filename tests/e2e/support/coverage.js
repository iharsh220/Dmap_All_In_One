'use strict';
// Which write routes did the tests use, from the screen or directly, and was each successful write logged?
const fs = require('fs'); const path = require('path'); const { q, OUT } = require('./fx');
const ROOT = path.join(__dirname, '..', '..', '..'); const dir = path.join(ROOT, 'backend/src/routes');
const read = (f) => (fs.existsSync(path.join(OUT, f)) ? fs.readFileSync(path.join(OUT, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
(async () => {
  const routes = []; for (const f of fs.readdirSync(dir)) if (f !== 'sales.routes.js') for (const m of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/^\s*(?:router|data)\.(post|put|patch|delete)\('([^']+)'/gm)) if (!routes.some((r) => r.m === m[1].toUpperCase() && r.p === m[2])) routes.push({ m: m[1].toUpperCase(), p: m[2], f, ui: 0, api: 0, logged: 0, not: 0, re: new RegExp(`^${m[2].replace(/:[a-zA-Z]+/g, '[^/]+')}$`) });
  const all = [...read('writes.jsonl').map((w) => ({ ...w, src: 'ui' })), ...read('apiwrites.jsonl').map((w) => ({ ...w, src: 'api' }))].filter((w) => w.status < 400 && w.corr);
  const ids = [...new Set(all.map((w) => w.corr))]; const seen = new Set();
  for (let i = 0; i < ids.length; i += 500) for (const t of ['audit_logs', 'auth_events', 'data_access_logs', 'status_history']) (await q(`SELECT DISTINCT correlation_id c FROM ${t} WHERE correlation_id IN (?)`, [ids.slice(i, i + 500)])).forEach((x) => seen.add(x.c));
  for (const w of all) { const r = routes.filter((x) => x.m === w.method && x.re.test(w.path)).sort((a, b) => (a.p.match(/:/g) || []).length - (b.p.match(/:/g) || []).length)[0]; if (!r) continue; r[w.src]++; if (seen.has(w.corr)) r.logged++; else r.not++; }
  const out = { routes: routes.length, fromScreen: routes.filter((r) => r.ui).length, onlyDirect: routes.filter((r) => !r.ui && r.api).map((r) => `${r.m} ${r.p}`), never: routes.filter((r) => !r.ui && !r.api).map((r) => `${r.m} ${r.p}`), notLogged: routes.filter((r) => r.not && !r.logged).map((r) => `${r.m} ${r.p} (${r.not})`), partly: routes.filter((r) => r.not && r.logged).map((r) => `${r.m} ${r.p} (${r.not} of ${r.not + r.logged})`), writes: all.length };
  fs.writeFileSync(path.join(OUT, 'coverage.json'), JSON.stringify(out, null, 1)); console.log(JSON.stringify(out, null, 1)); process.exit();
})();
