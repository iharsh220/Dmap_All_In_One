'use strict';
/*
 * Item 105 (U6): fast previews. The browser shows a picture / PDF / video straight from an address, so it starts at once
 * (a video or a long PDF is read in parts, not downloaded first) and a file opened again comes from the browser's own memory.
 *   POST /attachments/:publicId/view   checks the access exactly like a download, logs the view -> { path }
 *   GET  /file-view?t=<ticket>         the bytes. The ticket is for ONE file and ONE session and ends after 10 minutes;
 *                                      the session, the user and the file are checked again on every read.
 * The sign-in token is never in an address. The request is logged like every other API call.
 */
const crypto = require('crypto');
const path = require('path');
const fsp = require('fs/promises');
const env = require('../config/env');
const { one } = require('../utils/db');
const { E, AppError } = require('../utils/errors');
const audit = require('./audit.service');
const files = require('./attachment.service');

const TTL_S = 600;
let key = null; // the same on every server process, never stored or sent
const secret = () => { key = key || crypto.scryptSync(`${env.db.name}:${env.db.password || ''}`, 'dmap-file-view', 32); return key; };
const sign = (p) => crypto.createHmac('sha256', secret()).update(p).digest('base64url');

async function issue(user, publicId) {
  const { att, a } = await files.load(user, publicId, 'attachment.download');
  if (att.expired_at) throw new AppError(410, 'FILE_EXPIRED', 'This file has expired (it was deleted some time after the project ended). Use "Request file" to ask the manager for it.');
  if (!(await files.onDisk(att.storage_key))) throw new AppError(410, 'FILE_MISSING', 'This file is not available. Please ask for it again.');
  const ext = path.extname(att.original_name).slice(1).toLowerCase();
  if (!files.PREVIEW[ext]) throw new AppError(415, 'NO_PREVIEW', 'This type of file cannot be previewed. Download it instead.');
  await audit.logSafe('DATA.ATTACHMENT_DOWNLOADED', { resourceType: 'attachment', resourceId: String(att.id), accessType: 'view',
    roleCode: a.grant.role_code, divisionId: a.wr.handling_division_id, workRequestId: att.work_request_id, taskId: att.task_id });
  const p = Buffer.from(JSON.stringify({ f: Number(att.id), u: Number(user.id), s: Number(user.sessionId), e: Math.floor(Date.now() / 1000) + TTL_S })).toString('base64url');
  return { path: `/file-view?t=${p}.${sign(p)}`, type: files.PREVIEW[ext], expiresIn: TTL_S };
}

async function open(req, res, next) {
  try {
    const [p, mac] = String(req.query.t || '').split('.');
    const good = p && mac ? sign(p) : '';
    if (!good || mac.length !== good.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(good))) throw E.notFound('File');
    const d = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
    if (d.e < Date.now() / 1000) throw new AppError(410, 'VIEW_ENDED', 'This preview has ended. Please open the file again.');
    const row = await one(`SELECT a.* FROM attachments a JOIN users u ON u.id = ? AND u.status = 'active' AND u.deleted_at IS NULL AND u.tenant_id = a.tenant_id
        JOIN user_sessions s ON s.id = ? AND s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > ?
       WHERE a.id = ? AND a.deleted_at IS NULL AND a.expired_at IS NULL`, [d.u, d.s, new Date(), d.f]);
    if (!row) throw E.notFound('File');
    Object.assign(req.ctx || {}, { userId: d.u, tenantId: row.tenant_id, sessionId: d.s, route: `${env.apiBasePath}/file-view` });
    const file = files.storedPath(row.storage_key, 'attachment', row.id);
    await fsp.stat(file).catch(() => { throw E.notFound('File'); });
    const ext = path.extname(row.original_name).slice(1).toLowerCase();
    res.set({ 'Content-Type': files.PREVIEW[ext], 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(row.original_name)}`,
      'Cache-Control': `private, max-age=${TTL_S}`, 'X-Content-Type-Options': 'nosniff' });
    res.sendFile(file, { cacheControl: false, dotfiles: 'allow', acceptRanges: true }, (err) => { if (err && !res.headersSent) next(err.status === 416 ? new AppError(416, 'BAD_RANGE', 'Wrong part of the file') : err); });
  } catch (e) { next(e); }
}

module.exports = { issue, open };
