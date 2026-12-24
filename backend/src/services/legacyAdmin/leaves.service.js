'use strict';
/*
 * Item 36 phase D: the legacy Leaves page (frontend/admin/leaves.html) on the new leave register.
 * Every write goes through services/leave.service.js (same rules, LEAVE.* events, "Leave applied" email).
 * Who sees what (legacy rule, kept):
 *   Super Admin       every leave (no tabs)
 *   manager / lead    "My leaves" (own) and "Team leaves" (?view=team: own + team, from leave.view)
 *   everyone else     own leaves
 * Field names: legacy leave_day_type / status -> new day_type / inform_status.
 */
const { select } = require('../../utils/db');
const { E } = require('../../utils/errors');
const audit = require('../audit.service');
const leaves = require('../leave.service');
const G = require('./grid');
const { readRows } = require('../../utils/sheet');
const { jobRoleId } = require('./common.service');

const WD = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function legacyRow(r) {
  const d = new Date(`${r.from_date}T00:00:00Z`);
  return {
    id: r.id, user_id: r.user_id, name: r.user_name, user: { id: r.user_id, name: r.user_name, email: r.user_email },
    backup_user_id: r.backup_user_id || null, backup_name: r.backup_name || null, // item 168
    from_date: r.from_date, to_date: r.to_date, day: WD[d.getUTCDay()], leave_day_type: r.day_type, leave_type: r.leave_type,
    status: r.inform_status, leave_reason: r.leave_reason, vertical: r.vertical, days_count: Number(r.days_count),
    remark: r.remark, checker_remark: r.checker_remark, month: MONTHS[d.getUTCMonth()], year: String(d.getUTCFullYear()),
    created_at: r.created_at, updated_at: r.updated_at,
  };
}

// user ids the page may show: null = everyone in the tenant
async function visibleIds(user, q) {
  const admin = (await jobRoleId(user)) === 1;
  if (!admin && q.view !== 'team') return [Number(user.id)];
  const s = await leaves.scope(user, 'read').catch(() => ({ ids: [Number(user.id)] }));
  return s.ids;
}

async function data(user, q) {
  const ids = await visibleIds(user, q);
  const w = ['l.tenant_id = ?', 'l.deleted_at IS NULL']; const p = [user.tenantId];
  if (ids !== null) { w.push(`l.user_id IN (${ids.map(() => '?').join(',') || 'NULL'})`); p.push(...ids); }
  const rows = (await select(`${leaves.SELECT} WHERE ${w.join(' AND ')} ORDER BY l.from_date DESC, l.id DESC`, p)).map(leaves.shape).map(legacyRow);
  const keys = ['id', 'user_id', 'name', 'backup_name', 'from_date', 'to_date', 'day', 'leave_day_type', 'leave_type', 'status', 'leave_reason', 'vertical',
    'days_count', 'remark', 'checker_remark', 'month', 'year'];
  const out = G.run(rows, q, {
    keys, defaultSort: ['from_date', 'DESC'],
    searchKeys: ['name', 'backup_name', 'leave_reason', 'vertical', 'remark', 'checker_remark', 'leave_day_type'],
    summary: (r) => {
      const n = (f) => r.filter(f).length;
      return {
        total: r.length, days: Math.round(G.sum(r, (x) => x.days_count) * 10) / 10,
        full_day: n((x) => x.leave_day_type === 'Full day'), half_day: n((x) => x.leave_day_type === 'Half day'),
        short_hours: n((x) => x.leave_day_type === 'Short Hours'), wfh: n((x) => x.leave_day_type === 'WFH'),
        optional: n((x) => x.leave_day_type === 'Optional Leave'), planned: n((x) => x.leave_type === 'Planned'),
        unplanned: n((x) => x.leave_type === 'Unplanned'), informed: n((x) => x.status === 'Inform'), not_informed: n((x) => x.status === 'Not Inform'),
        policy: n((x) => x.leave_type === 'Policy'), same_day: n((x) => x.status === 'Same-day Info'), // old D-Map values
      };
    },
  });
  out.total = out.recordsFiltered;
  await audit.logSafe('DATA.REPORT_VIEWED', { entityType: 'report', entityLabel: 'Admin leaves',
    details: { page: 'leaves', view: q.view === 'team' ? 'team' : 'own', all: ids === null, rows: out.recordsFiltered, export: Number(q.limit) === -1 } });
  return out;
}

async function users(user) {
  const r = await leaves.users(user, {});
  return { success: true, data: r.items.map((u) => ({ id: u.id, name: u.name, email: u.email, division_name: u.division })) };
}

async function division(user, id) {
  const r = await leaves.users(user, {});
  const u = r.items.find((x) => Number(x.id) === Number(id));
  if (!u) throw E.notFound('Employee');
  return { success: true, data: { user_id: u.id, division_name: u.division || null } };
}

async function get(user, id) {
  const r = await leaves.get(user, Number(id));
  return { success: true, data: legacyRow(r) };
}

// legacy body -> new body (leave_type / status / days_count are worked out by the server)
function body(b, isEdit) {
  const out = {
    fromDate: b.from_date, toDate: b.to_date, dayType: b.leave_day_type, leaveType: b.leave_type, informStatus: b.status,
    leaveReason: b.leave_reason, vertical: b.vertical, remark: b.remark,
  };
  if (!isEdit) out.userId = b.user_id;
  if (b.backup_user_id !== undefined) out.backupUserId = b.backup_user_id === '' ? null : b.backup_user_id; // item 168
  if (b.checker_remark !== undefined && b.checker_remark !== null) out.checkerRemark = b.checker_remark;
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}

async function create(user, b) {
  const r = await leaves.create(user, body(b || {}, false));
  // the email goes through the outbox (sent by the worker): show "queued" like legacy
  const to = await select('SELECT email FROM users WHERE id = ?', [r.user_id]);
  return { success: true, data: { id: r.id }, email: { status: 'queued', to: to[0] ? to[0].email : '', cc: [], cc_count: r.email ? r.email.cc : 0 } };
}

async function update(user, id, b) {
  const cur = await leaves.get(user, Number(id));
  const nb = body(b || {}, true);
  // checker remark: only send it when it changed (only the leave admin may set it)
  if ((nb.checkerRemark || null) === (cur.checker_remark || null)) delete nb.checkerRemark;
  if (b && (b.checker_remark === null || b.checker_remark === '') && cur.checker_remark) nb.checkerRemark = null;
  const r = await leaves.update(user, Number(id), nb);
  return { success: true, data: { id: r.id, changed: r.changed } };
}

async function remove(user, id) {
  await leaves.remove(user, Number(id), {});
  return { success: true, message: 'Leave deleted' };
}

// Super Admin: add / edit / delete and the email steps of one leave
async function logs(user, id) {
  if ((await jobRoleId(user)) !== 1) throw E.forbidden('Only the Super Admin can see the leave history', { code: 'SECURITY.PERMISSION_DENIED' });
  const r = await leaves.get(user, Number(id));
  const ACT = { 'LEAVE.CREATED': 'created', 'LEAVE.UPDATED': 'updated', 'LEAVE.DELETED': 'deleted' };
  const out = r.history.map((h) => ({
    action: ACT[h.event_code] || String(h.event_code || '').toLowerCase(), created_at: h.occurred_at, actor_name: h.actor_name,
    on_behalf: h.actor_user_id && Number(h.actor_user_id) !== Number(r.user_id) ? 1 : 0,
    changes: h.event_code === 'LEAVE.UPDATED' ? Object.fromEntries((h.changed_fields || []).map((k) => [k, { from: (h.before || {})[k], to: (h.after || {})[k] }])) : undefined,
  }));
  const mails = r.emails.length ? await select(`SELECT id, email FROM users WHERE id IN (${r.emails.map(() => '?').join(',')})`, r.emails.map((m) => m.recipient_user_id)) : [];
  const mailOf = new Map(mails.map((u) => [Number(u.id), u.email]));
  for (const m of r.emails) {
    const ok = ['SENT', 'DELIVERED'].includes(String(m.status).toUpperCase());
    const bad = ['FAILED', 'SKIPPED', 'DEAD'].includes(String(m.status).toUpperCase());
    out.push({ action: ok ? 'email_sent' : bad ? 'email_failed' : 'email_queued', created_at: m.sent_at || m.created_at,
      email_to: mailOf.get(Number(m.recipient_user_id)) || null, error: bad ? (m.skip_reason || m.status) : null });
  }
  out.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  return { success: true, data: out };
}

// B-36 (user 2026-12-17): leaves from a .xlsx / .csv file. Every row goes through leave.service.create (same rules and log) but sends
// no message; a row that is already there or not right is left out and listed with its row number.
const MAX_ROWS = 2000;
function toDay(v) {
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/); // day first, as used in India
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : s;
}
async function upload(user, file) {
  await leaves.scope(user, 'write'); // 403 for someone who may not add leaves for others
  if (!file) throw E.badRequest('Choose a .xlsx or .csv file', ['file is required']);
  let rows;
  try { rows = await readRows(file, { maxRows: MAX_ROWS, underscore: true, dates: true }); } catch (e) { if (e.status) throw e; throw E.badRequest('The file cannot be read. Save it again as .xlsx or .csv.'); }
  const emails = new Map((await select("SELECT id, LOWER(email) AS email FROM users WHERE tenant_id = ? AND deleted_at IS NULL", [user.tenantId])).map((u) => [u.email, u.id]));
  const pick = (r, ...ks) => { for (const k of ks) if (r[k] !== undefined && String(r[k]).trim() !== '') return String(r[k]).trim(); return undefined; };
  const same = (v, list) => (v === undefined ? undefined : list.find((x) => x.toLowerCase() === v.toLowerCase()) || v);
  let added = 0; const skipped = [];
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i]; const skip = (reason) => skipped.push({ row: i + 2, reason });
    const email = pick(r, 'email', 'employee_email'); const from = toDay(pick(r, 'from_date', 'from')); const to = toDay(pick(r, 'to_date', 'to')) || from;
    if (!email) { skip('no email'); continue; }
    const uid = emails.get(email.toLowerCase());
    if (!uid) { skip(`no user with the email "${email.slice(0, 80)}"`); continue; }
    const bEmail = pick(r, 'backup_email', 'backup'); const bid = bEmail ? emails.get(bEmail.toLowerCase()) : undefined; // item 168
    if (bEmail && !bid) { skip(`no user with the backup email "${bEmail.slice(0, 80)}"`); continue; }
    const dayType = same(pick(r, 'day_type', 'leave_day_type'), leaves.DAY_TYPES) || 'Full day';
    const [dup] = await select(`SELECT id FROM leaves WHERE tenant_id = ? AND user_id = ? AND deleted_at IS NULL AND day_type = ? AND DATE_FORMAT(from_date, '%Y-%m-%d') = ? LIMIT 1`, [user.tenantId, uid, dayType, from]);
    if (dup) { skip('this leave is already there'); continue; }
    try {
      await leaves.create(user, { userId: uid, ...(bid ? { backupUserId: bid } : {}), fromDate: from, toDate: to, dayType, leaveType: same(pick(r, 'leave_type'), leaves.LEAVE_TYPES),
        informStatus: same(pick(r, 'status', 'inform_status'), leaves.INFORM), leaveReason: same(pick(r, 'reason', 'leave_reason'), leaves.REASONS), remark: pick(r, 'remark') }, { quiet: true });
      added += 1;
    } catch (e) { if (!e.status || e.status >= 500) throw e; skip([].concat(e.details || e.message).join('; ').slice(0, 200)); }
  }
  await audit.logEvent('LEAVE.IMPORTED', { entityType: 'leave', entityLabel: String(file.originalname || 'leaves').slice(0, 255),
    metadata: { rows: rows.length, added, skipped: skipped.length, skipped_rows: skipped.slice(0, 50) } });
  return { success: true, message: `${added} leave${added === 1 ? '' : 's'} added${skipped.length ? `, ${skipped.length} row${skipped.length === 1 ? '' : 's'} left out` : ''}`, rows: rows.length, added, skipped };
}

// item 168: backup list + optional holidays of the year for the leave form (same rules as the app API)
const backups = async (user, q) => ({ success: true, data: (await leaves.backups(user, q)).items });
const optionalDays = async (user, q) => ({ success: true, data: await leaves.optionalDays(user, q) });

module.exports = { data, users, division, get, create, update, remove, logs, upload, backups, optionalDays };
