'use strict';
/*
 * Item 213 (user 2026-12-29): "Report an issue" under Help required.
 *   "logo ko issue face ho raha kidhr ho raha vo details hame bhej sakte hai ... screenshot leke ... send kare to usko response
 *    jayega ke support team will help you out".
 * Decisions (user 2026-12-29): the mail goes to the people picked in Help required ("vo 3 log help karenge"); screenshots by
 * paste / upload / "Take screenshot"; ticket + support page + My issues; everyone signed in can report.
 *
 *  - Report (anyone signed in): what goes wrong (required), urgency, up to 3 screenshots (png / jpg / webp, 10 MB each,
 *    same content checks as every upload), the page. D-Map adds the app version, browser, screen, role and the last error id.
 *    At most 5 reports an hour per person. Ticket number SUP-2026-000001.
 *  - The person gets "Our support team will help you out" (screen + bell + email). The support team (Help required people;
 *    nobody picked yet -> the admins) gets bell + email with the screenshots attached.
 *  - Support team = the Help required people + the admins (settings.manage at tenant level). They see every issue, reply,
 *    and set In progress / Resolved. The person sees only their own issues, replies to add details, and may reopen a
 *    resolved issue within 7 days.
 *  - Every step is logged (SUPPORT.*); replies and status steps are append-only rows; screenshot views are in data_access_logs.
 */
const crypto = require('crypto');
const path = require('path');
const fsp = require('fs/promises');
const env = require('../config/env');
const { one, select, exec, insert, tx } = require('../utils/db');
const { E, AppError } = require('../utils/errors');
const { checker, paging } = require('../utils/validate');
const audit = require('./audit.service');
const rbac = require('./rbac.service');
const settings = require('./settings.service');
const files = require('./attachment.service');
const notify = require('./notify.service');
const sequence = require('./sequence.service');

const STATUSES = ['OPEN', 'IN_PROGRESS', 'RESOLVED'];
const URGENCY = ['blocked', 'normal'];
const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp'];
const MAX_FILES = 3;
const MAX_FILE_MB = 10;
const PER_HOUR = 5;
const REOPEN_DAYS = 7;
const MAIL_ATTACH_MAX = 15 * 1024 * 1024; // bigger screenshots stay as a link in the mail
const STATUS_LABEL = { OPEN: 'Open', IN_PROGRESS: 'In progress', RESOLVED: 'Resolved' };

const clean = (v, max) => String(v == null ? '' : v).replace(/\r\n?/g, '\n').trim().slice(0, max);
const oneLine = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const short = (s) => { const x = oneLine(s, 200); return x.length > 80 ? `${x.slice(0, 77)}...` : x; };

// --------------------------------------------------------------- who
async function contactIds(tenantId, t) {
  const v = await settings.get(tenantId, 'help.contacts', null);
  const ids = v && Array.isArray(v.userIds) ? v.userIds.map(Number).filter((n) => n > 0) : [];
  if (!ids.length) return [];
  const rows = await select(`SELECT id FROM users WHERE tenant_id = ? AND status = 'active' AND deleted_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`, [tenantId, ...ids], t);
  const active = new Set(rows.map((r) => Number(r.id)));
  return ids.filter((id) => active.has(id)); // the admin's order in Help required
}
async function adminIds(tenantId, t) {
  const rows = await select(`SELECT DISTINCT g.user_id FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code = 'TENANT_ADMIN'
                               JOIN users u ON u.id = g.user_id AND u.status = 'active' AND u.deleted_at IS NULL
                              WHERE g.tenant_id = ? AND g.revoked_at IS NULL AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))`, [tenantId], t);
  return rows.map((r) => Number(r.user_id));
}
// who is told about a new issue / a reply of the person: the Help required people; nobody picked -> the admins
async function supportTeam(tenantId, t) {
  const c = await contactIds(tenantId, t);
  return c.length ? c : adminIds(tenantId, t);
}
// user 2026-12-29: ONE email to the support team, not one each: To = the person with the Manager role (several: the first in the
// Help required order; none: the first in the list), CC = the others. Everybody still gets the bell. Used with notify oneMail.
async function mailOrder(ids, t) {
  if (ids.length < 2) return ids;
  const rows = await select(`SELECT DISTINCT g.user_id FROM user_role_scopes g JOIN roles r ON r.id = g.role_id AND r.code = 'MANAGER'
      WHERE g.user_id IN (${ids.map(() => '?').join(',')}) AND g.revoked_at IS NULL AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))`, ids, t);
  const mgr = new Set(rows.map((r) => Number(r.user_id)));
  return [...ids.filter((id) => mgr.has(id)), ...ids.filter((id) => !mgr.has(id))];
}
async function isSupport(user) {
  if ((await contactIds(user.tenantId)).includes(Number(user.id))) return true;
  return (await rbac.grants(user, 'settings.manage')).some((g) => ['tenant', 'platform'].includes(g.scope_type)); // no log for a plain check
}
const denied = (what, id) => E.forbidden('Only the support team (Help required people and admins) can do this', {
  code: 'SECURITY.PERMISSION_DENIED', permissionCode: 'support.manage', resourceType: 'support_ticket', resourceId: id || null, details: { what } });

// --------------------------------------------------------------- read
async function load(user, publicId, t) {
  if (!/^[0-9a-f-]{36}$/i.test(String(publicId))) throw E.notFound('Issue');
  const x = await one(`SELECT * FROM support_tickets WHERE public_id = ? AND tenant_id = ?${t ? ' FOR UPDATE' : ''}`, [publicId, user.tenantId], t);
  if (!x) throw E.notFound('Issue');
  const support = await isSupport(user);
  const mine = Number(x.user_id) === Number(user.id);
  if (!support && !mine) {
    // someone else's issue: not found for them, and logged as a refused access
    await audit.logSafe('SECURITY.SCOPE_VIOLATION', { resourceType: 'support_ticket', resourceId: String(x.id), permissionCode: 'support.view',
      details: { reason: 'not_own_issue', ticket_no: x.ticket_no } });
    throw E.notFound('Issue');
  }
  return { x, support, mine };
}

const json = (v) => { if (!v) return null; if (typeof v === 'object') return v; try { return JSON.parse(v); } catch (_) { return null; } };
const LIST_COLS = `s.public_id, s.ticket_no, s.description, s.urgency, s.status, s.page_path, s.page_title, s.reopen_count, s.created_at,
  s.updated_at, s.last_reply_at, s.resolved_at, u.name AS reporter_name, u.email AS reporter_email,
  (SELECT COUNT(*) FROM support_ticket_files f WHERE f.ticket_id = s.id) AS files,
  (SELECT COUNT(*) FROM support_replies r WHERE r.ticket_id = s.id AND r.body IS NOT NULL) AS replies`;
const row = (r) => ({ publicId: r.public_id, ticketNo: r.ticket_no, title: short(r.description), description: r.description, urgency: r.urgency,
  status: r.status, statusLabel: STATUS_LABEL[r.status], pagePath: r.page_path, pageTitle: r.page_title, reopenCount: Number(r.reopen_count),
  createdAt: r.created_at, updatedAt: r.updated_at, lastReplyAt: r.last_reply_at, resolvedAt: r.resolved_at,
  reporter: { name: r.reporter_name, email: r.reporter_email }, files: Number(r.files), replies: Number(r.replies) });

// GET /support/tickets?scope=mine|all&status=&urgency=&q=&limit=&offset=
async function list(user, q = {}) {
  const support = await isSupport(user);
  const scope = q.scope === 'all' ? 'all' : 'mine';
  if (scope === 'all' && !support) throw denied('list_all');
  const where = ['s.tenant_id = ?']; const params = [user.tenantId];
  if (scope === 'mine') { where.push('s.user_id = ?'); params.push(user.id); }
  if (STATUSES.includes(q.status)) { where.push('s.status = ?'); params.push(q.status); }
  else if (q.status === 'not_resolved') where.push("s.status <> 'RESOLVED'");
  if (URGENCY.includes(q.urgency)) { where.push('s.urgency = ?'); params.push(q.urgency); }
  const text = oneLine(q.q, 100);
  if (text) {
    const like = `%${text.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    where.push('(s.ticket_no LIKE ? OR s.description LIKE ? OR u.name LIKE ? OR u.email LIKE ? OR s.page_path LIKE ?)');
    params.push(like, like, like, like, like);
  }
  const { limit, offset } = paging(q);
  const base = `FROM support_tickets s JOIN users u ON u.id = s.user_id WHERE ${where.join(' AND ')}`;
  const [rows, [cnt], counts] = await Promise.all([
    select(`SELECT ${LIST_COLS} ${base} ORDER BY s.status = 'RESOLVED', s.urgency = 'normal', COALESCE(s.last_reply_at, s.created_at) DESC, s.id DESC LIMIT ${limit} OFFSET ${offset}`, params),
    select(`SELECT COUNT(*) AS n ${base}`, params),
    select(`SELECT status, COUNT(*) AS n FROM support_tickets WHERE tenant_id = ?${scope === 'mine' ? ' AND user_id = ?' : ''} GROUP BY status`,
      scope === 'mine' ? [user.tenantId, user.id] : [user.tenantId]),
  ]);
  if (scope === 'all') {
    await audit.logSafe('DATA.REPORT_VIEWED', { resourceType: 'support_tickets', accessType: 'view', recordCount: rows.length,
      filters: { scope, status: q.status || null, urgency: q.urgency || null, searched: Boolean(text) } });
  }
  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  counts.forEach((c) => { byStatus[c.status] = Number(c.n); });
  return { items: rows.map(row), total: Number(cnt.n), limit, offset, scope, isSupport: support, counts: byStatus };
}

// GET /support/tickets/:publicId
async function get(user, publicId) {
  const { x, support, mine } = await load(user, publicId);
  const [r] = await select(`SELECT ${LIST_COLS} FROM support_tickets s JOIN users u ON u.id = s.user_id WHERE s.id = ?`, [x.id]);
  const [replies, shots] = await Promise.all([
    select(`SELECT r.id, r.body, r.status_from, r.status_to, r.from_support, r.created_at, u.name FROM support_replies r JOIN users u ON u.id = r.user_id
             WHERE r.ticket_id = ? ORDER BY r.id`, [x.id]),
    select('SELECT public_id, original_name, mime_type, size_bytes, uploaded_at FROM support_ticket_files WHERE ticket_id = ? ORDER BY id', [x.id]),
  ]);
  if (!mine) {
    await audit.logSafe('DATA.REPORT_VIEWED', { resourceType: 'support_ticket', resourceId: String(x.id), accessType: 'view', filters: { ticket_no: x.ticket_no } });
  }
  const resolvedAgo = x.resolved_at ? (Date.now() - new Date(x.resolved_at).getTime()) / 86400000 : null;
  return {
    ...row(r),
    context: support ? json(x.context) : null, // the technical details are for the support team
    replies: replies.map((p) => ({ id: Number(p.id), body: p.body, statusFrom: p.status_from, statusTo: p.status_to,
      statusLabel: p.status_to ? STATUS_LABEL[p.status_to] : null, fromSupport: Boolean(p.from_support), by: p.name, at: p.created_at })),
    screenshots: shots.map((f) => ({ publicId: f.public_id, name: f.original_name, mime: f.mime_type, size: Number(f.size_bytes), at: f.uploaded_at,
      downloadPath: `/support/files/${f.public_id}/download` })),
    isSupport: support, mine,
    can: {
      reply: support || mine,
      setStatus: support,
      reopen: mine && x.status === 'RESOLVED' && resolvedAgo !== null && resolvedAgo <= REOPEN_DAYS,
    },
  };
}

// GET /support/me: is this person in the support team (menus)
async function me(user) {
  return { isSupport: await isSupport(user), maxFiles: MAX_FILES, maxFileMb: MAX_FILE_MB, types: IMAGE_EXT };
}

// --------------------------------------------------------------- create
// context from the browser: only these keys, short text values (no password / token can come through a fixed list)
const CTX_KEYS = ['browser', 'platform', 'language', 'screen', 'viewport', 'pixelRatio', 'online', 'standalone', 'theme', 'timeZone',
  'lastErrorId', 'lastErrorCorrelationId', 'lastErrorCode', 'lastErrorStatus', 'lastErrorPath', 'lastErrorAt', 'lastErrorMessage', 'pageLoadedAt', 'url'];
function context(raw, roles) {
  let c = raw;
  if (typeof c === 'string') { try { c = JSON.parse(c); } catch (_) { c = {}; } }
  if (!c || typeof c !== 'object' || Array.isArray(c)) c = {};
  const out = {};
  for (const k of CTX_KEYS) {
    if (c[k] === undefined || c[k] === null || c[k] === '') continue;
    out[k] = typeof c[k] === 'boolean' ? c[k] : oneLine(c[k], 300);
  }
  if (out.url) out.url = out.url.replace(/([?&](token|access_token|code|password)=)[^&#]*/gi, '$1***'); // never keep a secret from a link
  out.appVersion = require('../../../package.json').version;
  out.userAgent = oneLine(c.userAgent, 400) || undefined;
  out.roles = roles;
  return out;
}

function validate(b) {
  checker('issue')
    .str(b.description, 'What goes wrong', { required: true, max: 3000 })
    .need(!b.description || oneLine(b.description, 3000).length >= 10, 'What goes wrong: please write at least 10 characters')
    .oneOf(b.urgency || 'normal', 'urgency', URGENCY)
    .str(b.pagePath, 'pagePath', { max: 500 })
    .str(b.pageTitle, 'pageTitle', { max: 200 })
    .done();
}

async function checkShot(user, file) {
  const ext = path.extname(file.originalname || '').slice(1).toLowerCase();
  if (!IMAGE_EXT.includes(ext)) throw await files.blocked(422, `Only pictures (${IMAGE_EXT.join(', ')}) can be added to an issue`, 'extension', file, {});
  if (file.size > MAX_FILE_MB * 1024 * 1024) throw await files.blocked(413, `A screenshot can be at most ${MAX_FILE_MB} MB`, 'size', file, { limitMb: MAX_FILE_MB });
  return files.checkFile(user, file, {}); // empty, program, real content (same checks as every upload)
}

// POST /support/tickets (multipart: description, urgency, pagePath, pageTitle, context (JSON text), files[] up to 3)
async function create(user, b = {}, shots = []) {
  const moved = [];
  try {
    validate(b);
    if (shots.length > MAX_FILES) throw E.badRequest('Invalid issue', [`At most ${MAX_FILES} screenshots`]);
    const [{ n }] = await select('SELECT COUNT(*) AS n FROM support_tickets WHERE user_id = ? AND created_at > UTC_TIMESTAMP(3) - INTERVAL 1 HOUR', [user.id]);
    if (Number(n) >= PER_HOUR) {
      await audit.logSafe('SECURITY.RATE_LIMITED', { resourceType: 'support_ticket', details: { what: 'report_issue', per_hour: PER_HOUR } });
      throw new AppError(429, 'TOO_MANY_ISSUES', `You reported ${PER_HOUR} issues in the last hour. Please wait a little, or add details to an open issue.`);
    }
    const checked = [];
    for (const f of shots) checked.push({ f, ...(await checkShot(user, f)) });
    const roles = (await select(`SELECT DISTINCT r.code FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
                                  WHERE g.user_id = ? AND g.revoked_at IS NULL AND (g.valid_to IS NULL OR g.valid_to > UTC_TIMESTAMP(3))`, [user.id])).map((r) => r.code);
    const ctx = context(b.context, roles);
    const out = await tx(async (t) => {
      const publicId = crypto.randomUUID();
      const ticketNo = await sequence.next(t, user.tenantId, 'support_ticket', 'SUP');
      const description = clean(b.description, 3000);
      const id = await insert('support_tickets', { tenant_id: user.tenantId, public_id: publicId, ticket_no: ticketNo, user_id: user.id,
        description, urgency: b.urgency || 'normal', status: 'OPEN', page_path: oneLine(b.pagePath, 500) || null,
        page_title: oneLine(b.pageTitle, 200) || null, context: JSON.stringify(ctx) }, t);
      const saved = [];
      for (const c of checked) {
        const fid = crypto.randomUUID();
        const now = new Date();
        const key = path.posix.join(`t${user.tenantId}`, 'support', String(now.getUTCFullYear()), String(now.getUTCMonth() + 1).padStart(2, '0'), `${fid}.${c.ext}`);
        const finalPath = path.join(env.uploadDir, key);
        await fsp.mkdir(path.dirname(finalPath), { recursive: true });
        await fsp.rename(c.f.path, finalPath).catch(async () => { await fsp.copyFile(c.f.path, finalPath); await files.unlinkQuiet(c.f.path); });
        moved.push(finalPath);
        const name = files.safeName(c.f.originalname);
        await insert('support_ticket_files', { tenant_id: user.tenantId, ticket_id: id, public_id: fid, original_name: name, storage_key: key,
          mime_type: files.MIME[c.ext] || (c.ext === 'webp' ? 'image/webp' : 'application/octet-stream'), size_bytes: c.f.size, checksum_sha256: c.checksum, uploaded_by: user.id }, t);
        saved.push({ key, name, size: c.f.size, mime: files.MIME[c.ext] || 'image/webp', sha256: c.checksum });
      }
      const label = `${ticketNo} ${short(description)}`.slice(0, 255);
      await audit.logEvent('SUPPORT.TICKET_CREATED', { entityType: 'support_ticket', entityId: id, entityPublicId: publicId, entityLabel: label,
        after: { ticket_no: ticketNo, urgency: b.urgency || 'normal', page: oneLine(b.pagePath, 500) || null, description: short(description),
          screenshots: saved.map((s) => ({ name: s.name, size: s.size, sha256: s.sha256 })), context: ctx } }, t);
      // the support team: bell + email with the screenshots (small enough) attached
      const team = await mailOrder((await supportTeam(user.tenantId, t)).filter((u) => u !== Number(user.id)), t);
      const total = saved.reduce((a, s) => a + s.size, 0);
      const urgent = (b.urgency || 'normal') === 'blocked';
      const body = [`${urgent ? 'URGENT: work has stopped. ' : ''}Reported by ${user.name || user.email}.`,
        `Page: ${oneLine(b.pageTitle, 200) || '-'} (${oneLine(b.pagePath, 500) || '-'})`, `What goes wrong: ${oneLine(description, 1500)}`,
        saved.length ? `${saved.length} screenshot(s)${total <= MAIL_ATTACH_MAX ? ' attached' : ' in D-Map (too big to attach)'}.` : 'No screenshot.',
        `App version ${ctx.appVersion}${ctx.lastErrorId ? `, last error id ${ctx.lastErrorId}` : ''}.`].join('\n');
      await notify.toUsers(t, { tenantId: user.tenantId, actorId: user.id, userIds: team, eventCode: 'SUPPORT.TICKET_CREATED', entityType: 'support_ticket',
        entityId: id, version: 'new', title: `${urgent ? 'Urgent issue' : 'New issue'} ${ticketNo}: ${short(description)}`, body,
        linkPath: `/support/${publicId}`, oneMail: true, payload: saved.length && total <= MAIL_ATTACH_MAX ? { attach: saved.map((s) => ({ key: s.key, name: s.name, mime: s.mime })) } : null });
      // the person: "our support team will help you out"
      await notify.toUsers(t, { tenantId: user.tenantId, actorId: user.id, userIds: [user.id], includeActor: true, eventCode: 'SUPPORT.TICKET_RECEIVED',
        entityType: 'support_ticket', entityId: id, version: 'received', title: `We got your issue ${ticketNo}. Our support team will help you out.`,
        body: `Thank you for telling us.\nYour issue: ${oneLine(description, 600)}\nYou will get a message here and by email when the support team replies. You can add details or see the status in D-Map under Support > My issues.`,
        linkPath: `/support/${publicId}` });
      return { publicId, ticketNo, id };
    });
    return { publicId: out.publicId, ticketNo: out.ticketNo, status: 'OPEN',
      message: `Thank you. Your issue ${out.ticketNo} has reached the support team. Our support team will help you out.` };
  } catch (e) {
    for (const p of moved) await files.unlinkQuiet(p);
    for (const f of shots) await files.unlinkQuiet(f && f.path);
    throw e;
  }
}

// --------------------------------------------------------------- reply / status
// POST /support/tickets/:publicId/replies { body }
async function reply(user, publicId, b = {}) {
  checker('reply').str(b.body, 'Reply', { required: true, max: 3000 }).done();
  return tx(async (t) => {
    const { x, support, mine } = await load(user, publicId, t);
    const body = clean(b.body, 3000);
    // a support person who reported the issue themself writes as the reporter
    const id = await insert('support_replies', { tenant_id: user.tenantId, ticket_id: x.id, user_id: user.id, body, from_support: support && !mine ? 1 : 0 }, t);
    // the support team picks it up: an open issue becomes "In progress" with their first reply
    let status = x.status;
    if (support && !mine && x.status === 'OPEN') {
      status = 'IN_PROGRESS';
      await exec("UPDATE support_tickets SET status = 'IN_PROGRESS' WHERE id = ?", [x.id], t);
      await insert('support_replies', { tenant_id: user.tenantId, ticket_id: x.id, user_id: user.id, status_from: 'OPEN', status_to: 'IN_PROGRESS', from_support: 1 }, t);
    }
    await exec('UPDATE support_tickets SET last_reply_at = UTC_TIMESTAMP(3) WHERE id = ?', [x.id], t);
    await audit.logEvent('SUPPORT.REPLIED', { entityType: 'support_ticket', entityId: x.id, entityPublicId: x.public_id, entityLabel: x.ticket_no,
      after: { reply_id: id, by: support && !mine ? 'support' : 'reporter', text: short(body), status }, before: { status: x.status } }, t);
    const toTeam = !(support && !mine);
    const to = toTeam ? await mailOrder((await supportTeam(user.tenantId, t)).filter((u) => u !== Number(user.id)), t) : [Number(x.user_id)];
    await notify.toUsers(t, { tenantId: user.tenantId, actorId: user.id, userIds: to, eventCode: 'SUPPORT.REPLIED', entityType: 'support_ticket',
      entityId: x.id, version: `r${id}`, title: support && !mine ? `Support replied on your issue ${x.ticket_no}` : `${user.name || 'The person'} added details to issue ${x.ticket_no}`,
      body: oneLine(body, 1500), linkPath: `/support/${x.public_id}`, oneMail: toTeam });
    return { replyId: id, status };
  });
}

// POST /support/tickets/:publicId/status { status, note? }
//   support team: OPEN / IN_PROGRESS / RESOLVED; the person: RESOLVED -> OPEN (reopen) within 7 days, note required
async function setStatus(user, publicId, b = {}) {
  checker('status').oneOf(b.status, 'status', STATUSES, { required: true }).str(b.note, 'note', { max: 1000 }).done();
  return tx(async (t) => {
    const { x, support, mine } = await load(user, publicId, t);
    const to = b.status;
    if (to === x.status) throw E.conflict(`The issue is already ${STATUS_LABEL[to]}`, 'NO_CHANGE');
    const reopen = x.status === 'RESOLVED' && to === 'OPEN';
    if (!support) {
      if (!(mine && reopen)) throw denied('set_status', x.id);
      const days = x.resolved_at ? (Date.now() - new Date(x.resolved_at).getTime()) / 86400000 : 99;
      if (days > REOPEN_DAYS) throw E.unprocessable(`A resolved issue can be opened again within ${REOPEN_DAYS} days. Please report a new issue.`, 'REOPEN_TOO_LATE');
      if (!oneLine(b.note, 1000)) throw E.badRequest('Invalid status', ['Please say what is still wrong']);
    }
    if (to === 'RESOLVED' && !oneLine(b.note, 1000)) throw E.badRequest('Invalid status', ['Please write how it was solved (the person reads it)']);
    const note = clean(b.note, 1000) || null;
    await exec(`UPDATE support_tickets SET status = ?, resolved_at = ${to === 'RESOLVED' ? 'UTC_TIMESTAMP(3)' : 'NULL'}, resolved_by = ?,
                reopen_count = reopen_count + ?, last_reply_at = UTC_TIMESTAMP(3) WHERE id = ?`,
    [to, to === 'RESOLVED' ? user.id : null, reopen ? 1 : 0, x.id], t);
    const rid = await insert('support_replies', { tenant_id: user.tenantId, ticket_id: x.id, user_id: user.id, body: note, status_from: x.status, status_to: to,
      from_support: support && !mine ? 1 : 0 }, t);
    await audit.logEvent('SUPPORT.STATUS_CHANGED', { entityType: 'support_ticket', entityId: x.id, entityPublicId: x.public_id, entityLabel: x.ticket_no,
      before: { status: x.status }, after: { status: to, note: note ? short(note) : null, reopened: reopen, by: support && !mine ? 'support' : 'reporter' } }, t);
    const toReporter = !mine;
    const who = toReporter ? [Number(x.user_id)] : await mailOrder((await supportTeam(user.tenantId, t)).filter((u) => u !== Number(user.id)), t);
    const title = reopen && mine ? `Issue ${x.ticket_no} opened again by ${user.name || 'the person'}`
      : to === 'RESOLVED' ? `Your issue ${x.ticket_no} is resolved` : `Your issue ${x.ticket_no} is ${STATUS_LABEL[to].toLowerCase()}`;
    await notify.toUsers(t, { tenantId: user.tenantId, actorId: user.id, userIds: who, eventCode: 'SUPPORT.STATUS_CHANGED', entityType: 'support_ticket',
      entityId: x.id, version: `s${rid}`, title, body: note ? oneLine(note, 1000) : `Status: ${STATUS_LABEL[to]}`, linkPath: `/support/${x.public_id}`, oneMail: !toReporter });
    return { status: to, statusLabel: STATUS_LABEL[to] };
  });
}

// GET /support/files/:publicId/download (?inline=1 = preview): the person who reported it + the support team
async function download(user, publicId, res, { inline = false } = {}) {
  if (!/^[0-9a-f-]{36}$/i.test(String(publicId))) throw E.notFound('Screenshot');
  const f = await one(`SELECT f.*, s.public_id AS ticket_public_id FROM support_ticket_files f JOIN support_tickets s ON s.id = f.ticket_id
                        WHERE f.public_id = ? AND f.tenant_id = ?`, [publicId, user.tenantId]);
  if (!f) throw E.notFound('Screenshot');
  await load(user, f.ticket_public_id); // own issue or support team (else 404 + logged)
  const file = files.storedPath(f.storage_key, 'support_file', f.id);
  await files.sendFile(res, { file, row: f, inline, resourceType: 'support_file', log: {} });
}

module.exports = { list, get, me, create, reply, setStatus, download, isSupport, supportTeam, MAX_FILES, MAX_FILE_MB, IMAGE_EXT, STATUSES };
