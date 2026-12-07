'use strict';
/*
 * Minimal 5-field cron ("m h dom mon dow") for scheduled_jobs.
 * Supports *, numbers, lists (1,3), ranges (1-6), steps (*\/15, 0-30/5).
 * dom + dow both restricted => either may match (standard cron rule).
 * Time zones: fixed offset taken from Intl for the zone (Asia/Kolkata and
 * UTC have no daylight saving, which is all DMap uses).
 */
const RANGES = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];

function field(expr, [lo, hi]) {
  const set = new Set();
  for (const part of String(expr).split(',')) {
    const [rng, stepS] = part.split('/');
    const step = stepS ? Number(stepS) : 1;
    let a; let b;
    if (rng === '*') { a = lo; b = hi; } else if (rng.includes('-')) { [a, b] = rng.split('-').map(Number); } else { a = Number(rng); b = stepS ? hi : a; }
    if (![a, b, step].every(Number.isInteger) || a < lo || b > hi || a > b || step < 1) throw new Error(`bad cron field "${expr}"`);
    for (let v = a; v <= b; v += step) set.add(v === 7 && hi === 6 ? 0 : v);
  }
  return set;
}

function parse(expr) {
  const parts = String(expr).trim().split(/\s+/);
  if (parts.length !== 5) throw new Error(`cron needs 5 fields: "${expr}"`);
  const f = parts.map((p, i) => field(p, i === 4 ? [0, 7] : RANGES[i]));
  if (f[4].has(7)) { f[4].delete(7); f[4].add(0); }
  return { min: f[0], hour: f[1], dom: f[2], mon: f[3], dow: f[4], domAny: parts[2] === '*', dowAny: parts[4] === '*' };
}

// minutes east of UTC for a zone at a given instant
function offsetMinutes(timeZone, at = new Date()) {
  if (!timeZone || timeZone === 'UTC') return 0;
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(at).map((x) => [x.type, x.value]));
  const local = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  return Math.round((local - Math.floor(at.getTime() / 60000) * 60000) / 60000);
}

function matches(c, d) { // d = Date whose UTC fields hold the LOCAL wall time
  if (!c.min.has(d.getUTCMinutes()) || !c.hour.has(d.getUTCHours()) || !c.mon.has(d.getUTCMonth() + 1)) return false;
  const dom = c.dom.has(d.getUTCDate()); const dow = c.dow.has(d.getUTCDay());
  if (c.domAny && c.dowAny) return true;
  if (c.domAny) return dow;
  if (c.dowAny) return dom;
  return dom || dow;
}

// first slot strictly after `after` (Date, UTC) -> Date (UTC)
function next(expr, after = new Date(), timeZone = 'UTC') {
  const c = parse(expr);
  const off = offsetMinutes(timeZone, after);
  let t = Math.floor(after.getTime() / 60000) * 60000 + 60000 + off * 60000; // local wall clock as UTC fields
  for (let i = 0; i < 60 * 24 * 366; i++, t += 60000) {
    const d = new Date(t);
    if (!c.hour.has(d.getUTCHours())) { t += (59 - d.getUTCMinutes()) * 60000; continue; } // skip the rest of the hour
    if (matches(c, d)) return new Date(t - off * 60000);
  }
  throw new Error(`cron "${expr}" has no slot within a year`);
}

module.exports = { parse, next, offsetMinutes };
