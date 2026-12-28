'use strict';
/*
 * Item 191 (user 2026-12-28 "file upload and download me chunks"): a big file is sent in parts.
 *   start  POST   /uploads                   { name, size, fingerprint } -> { uploadId, chunkBytes, receivedBytes }
 *   part   PUT    /uploads/:uploadId/chunk?offset=N   raw bytes (application/octet-stream), at most chunkBytes
 *   status GET    /uploads/:uploadId          -> { receivedBytes, size, status }
 *   cancel DELETE /uploads/:uploadId
 *   finish = the NORMAL upload route (task / project files, brand library, upload again) with header
 *            X-Upload-Id instead of the multipart "file": collab.routes receiveIf() checks the permission FIRST,
 *            then take() hands the joined file over exactly like a multipart upload, so every check
 *            (size, extension, real content, sha256, scope, purpose) and every log stay the same.
 * Parts must come in order: a part at the wrong offset gets 409 CHUNK_OFFSET with the bytes the server has, so the
 * browser goes on from there (a part sent twice is fine). Only the person who started an upload can add to it or use it.
 * Picking the same file again (same name, size, last modified) within 24 hours goes on from the last part.
 * Logs: ATTACHMENT.UPLOAD_STARTED (new or picked up again), ATTACHMENT.UPLOAD_CANCELLED, refusals as
 * ATTACHMENT.UPLOAD_FAILED + SECURITY.UPLOAD_BLOCKED, every part in the API request log, the end as ATTACHMENT.UPLOADED
 * (by the upload route). Job upload_cleanup deletes parts nobody finished.
 */
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { one, select, exec, insert, tx } = require('../utils/db');
const { E, AppError } = require('../utils/errors');
const audit = require('./audit.service');
const settings = require('./settings.service');
const files = require('./attachment.service');

const CHUNK_BYTES = 5 * 1024 * 1024; // 5 MB a part
const KEEP_HOURS = 24; // an unfinished upload can be picked up again for this long
const MAX_OPEN = 20; // unfinished uploads one person may have at a time
const ID = /^[0-9a-f-]{36}$/i;

const partsFile = (publicId) => path.join(files.tmpDir(), `${publicId}.chunks`);
const view = (r) => ({ uploadId: r.public_id, name: r.file_name, size: Number(r.size_bytes), chunkBytes: Number(r.chunk_bytes),
  receivedBytes: Number(r.received_bytes), status: r.status });
async function sizeOnDisk(f) { try { return (await fsp.stat(f)).size; } catch (_) { return null; } }

// the row of this person's upload (locked inside a transaction)
async function mine(user, uploadId, t) {
  if (!ID.test(String(uploadId))) throw E.notFound('Upload');
  const r = await one(`SELECT *, expires_at <= UTC_TIMESTAMP(3) AS is_expired FROM upload_sessions WHERE public_id = ? AND tenant_id = ?${t ? ' FOR UPDATE' : ''}`, [uploadId, user.tenantId], t);
  // someone else's upload id: same answer as an unknown one, the security log says why
  if (r && Number(r.user_id) !== Number(user.id)) {
    throw new AppError(404, 'NOT_FOUND', 'Upload not found', { securityEvent: { code: 'SECURITY.SCOPE_VIOLATION', permissionCode: 'attachment.upload',
      resourceType: 'upload_session', resourceId: r.id, details: { reason: 'not_own_upload' } } });
  }
  if (!r) throw E.notFound('Upload');
  return r;
}
const expired = (r) => Number(r.is_expired) === 1; // decided by the DB clock (UTC), like every other expiry

async function start(user, b = {}) {
  const name = files.safeName(b.name);
  const size = Number(b.size);
  const fingerprint = b.fingerprint ? String(b.fingerprint).slice(0, 400) : null;
  const fake = { originalname: name, size: Number.isFinite(size) ? size : null }; // for the refusal log (no file yet)
  if (!b.name || !Number.isSafeInteger(size) || size < 1) throw E.badRequest('Invalid upload', ['name and size (bytes, at least 1) are required']);
  const { maxBytes, mb } = await files.uploadLimits(user.tenantId);
  if (size > maxBytes) throw await files.blocked(413, `File is larger than ${mb} MB`, 'size', fake, { limitMb: mb });
  // the extension is checked again (with the content) when the upload is finished; refusing here saves sending it
  const ext = path.extname(name).slice(1).toLowerCase();
  const allowed = (await settings.get(user.tenantId, 'upload.allowed_extensions', [])).map((x) => String(x).toLowerCase());
  if (!ext || !allowed.includes(ext)) throw await files.blocked(422, `File type .${ext || '?'} is not allowed`, 'extension', fake);

  // the same file picked again: go on from the part the server has
  if (fingerprint) {
    const old = await one(`SELECT * FROM upload_sessions WHERE tenant_id = ? AND user_id = ? AND fingerprint = ? AND file_name = ? AND size_bytes = ?
                            AND status = 'OPEN' AND expires_at > UTC_TIMESTAMP(3) ORDER BY id DESC LIMIT 1`, [user.tenantId, user.id, fingerprint, name, size]);
    if (old) {
      const onDisk = await sizeOnDisk(partsFile(old.public_id));
      const have = Math.min(Number(old.received_bytes), onDisk === null ? 0 : onDisk);
      if (have !== Number(old.received_bytes)) await exec('UPDATE upload_sessions SET received_bytes = ? WHERE id = ?', [have, old.id]);
      await audit.logEvent('ATTACHMENT.UPLOAD_STARTED', { entityType: 'upload_session', entityId: old.id, entityPublicId: old.public_id, entityLabel: name,
        after: { name, size, received: have, resumed: true } });
      return view({ ...old, received_bytes: have });
    }
  }
  const open = await one(`SELECT COUNT(*) n FROM upload_sessions WHERE user_id = ? AND status IN ('OPEN','COMPLETE') AND expires_at > UTC_TIMESTAMP(3)`, [user.id]);
  if (Number(open.n) >= MAX_OPEN) throw E.conflict(`You have ${MAX_OPEN} unfinished uploads. Finish or cancel one, or wait a day.`, 'TOO_MANY_UPLOADS');
  const publicId = crypto.randomUUID();
  fs.mkdirSync(files.tmpDir(), { recursive: true });
  await fsp.writeFile(partsFile(publicId), Buffer.alloc(0));
  const id = await insert('upload_sessions', { tenant_id: user.tenantId, public_id: publicId, user_id: user.id, file_name: name, size_bytes: size,
    chunk_bytes: CHUNK_BYTES, received_bytes: 0, fingerprint, status: 'OPEN', expires_at: new Date(Date.now() + KEEP_HOURS * 3600e3) });
  await audit.logEvent('ATTACHMENT.UPLOAD_STARTED', { entityType: 'upload_session', entityId: id, entityPublicId: publicId, entityLabel: name,
    after: { name, size, parts: Math.ceil(size / CHUNK_BYTES), resumed: false } });
  return { uploadId: publicId, name, size, chunkBytes: CHUNK_BYTES, receivedBytes: 0, status: 'OPEN' };
}

// one part, written right after the bytes the server already has
async function chunk(user, uploadId, offsetRaw, body) {
  const offset = Number(offsetRaw);
  if (!Number.isSafeInteger(offset) || offset < 0) throw E.badRequest('Invalid upload', ['offset must be a whole number of bytes']);
  if (!Buffer.isBuffer(body) || !body.length) throw E.badRequest('Invalid upload', ['send the part as application/octet-stream']);
  return tx(async (t) => {
    const r = await mine(user, uploadId, t);
    if (r.status !== 'OPEN' && r.status !== 'COMPLETE') throw E.conflict('This upload is closed. Choose the file again.', 'UPLOAD_CLOSED');
    if (expired(r)) throw E.conflict('This upload is too old. Choose the file again.', 'UPLOAD_CLOSED');
    const size = Number(r.size_bytes); const have = Number(r.received_bytes);
    if (body.length > Number(r.chunk_bytes)) throw E.badRequest('Invalid upload', [`a part can be at most ${r.chunk_bytes} bytes`]);
    if (offset + body.length > size) throw E.badRequest('Invalid upload', ['the part goes past the end of the file']);
    const offsetErr = (n) => new AppError(409, 'CHUNK_OFFSET', 'Send the next part from where the server is', { details: { receivedBytes: n } });
    if (offset + body.length <= have) return view(r); // sent twice (the answer was lost): nothing to do
    if (offset !== have) throw offsetErr(have);
    const file = partsFile(r.public_id);
    const onDisk = await sizeOnDisk(file);
    if (onDisk === null || onDisk < have) { // parts lost on the server: start this file again
      await exec('UPDATE upload_sessions SET received_bytes = 0 WHERE id = ?', [r.id], t);
      if (onDisk === null) await fsp.writeFile(file, Buffer.alloc(0)); else await fsp.truncate(file, 0);
      throw offsetErr(0);
    }
    if (onDisk > have) await fsp.truncate(file, have); // a part written before a failed save: drop it
    await fsp.appendFile(file, body);
    const now = have + body.length;
    await exec('UPDATE upload_sessions SET received_bytes = ?, status = ? WHERE id = ?', [now, now === size ? 'COMPLETE' : 'OPEN', r.id], t);
    return view({ ...r, received_bytes: now, status: now === size ? 'COMPLETE' : 'OPEN' });
  });
}

async function status(user, uploadId) { return view(await mine(user, uploadId)); }

async function cancel(user, uploadId) {
  return tx(async (t) => {
    const r = await mine(user, uploadId, t);
    if (r.status === 'OPEN' || r.status === 'COMPLETE') {
      await exec("UPDATE upload_sessions SET status = 'CANCELLED' WHERE id = ?", [r.id], t);
      await files.unlinkQuiet(partsFile(r.public_id));
      await audit.logEvent('ATTACHMENT.UPLOAD_CANCELLED', { entityType: 'upload_session', entityId: r.id, entityPublicId: r.public_id, entityLabel: r.file_name,
        before: { status: r.status, received: Number(r.received_bytes) }, after: { status: 'CANCELLED', size: Number(r.size_bytes) } }, t);
    }
    return { uploadId: r.public_id, status: r.status === 'OPEN' || r.status === 'COMPLETE' ? 'CANCELLED' : r.status };
  });
}

// the finished file, handed to the upload route like a multipart file (multer shape). Used once.
async function take(user, uploadId) {
  return tx(async (t) => {
    const r = await mine(user, uploadId, t);
    if (r.status === 'USED') throw E.conflict('This file was already saved', 'UPLOAD_USED');
    if (r.status !== 'COMPLETE' || Number(r.received_bytes) !== Number(r.size_bytes)) {
      throw new AppError(409, 'UPLOAD_INCOMPLETE', 'Not all parts of the file arrived yet', { details: { receivedBytes: Number(r.received_bytes), size: Number(r.size_bytes) } });
    }
    if (expired(r)) throw E.conflict('This upload is too old. Choose the file again.', 'UPLOAD_CLOSED');
    const from = partsFile(r.public_id);
    if ((await sizeOnDisk(from)) !== Number(r.size_bytes)) {
      await exec("UPDATE upload_sessions SET status = 'OPEN', received_bytes = 0 WHERE id = ?", [r.id], t);
      await fsp.writeFile(from, Buffer.alloc(0));
      throw new AppError(409, 'UPLOAD_INCOMPLETE', 'The parts on the server were incomplete. The file is sent again.', { details: { receivedBytes: 0, size: Number(r.size_bytes) } });
    }
    const to = path.join(files.tmpDir(), `${crypto.randomUUID()}.part`); // the same place + name style as a multipart upload
    await fsp.rename(from, to);
    await exec("UPDATE upload_sessions SET status = 'USED', used_at = UTC_TIMESTAMP(3) WHERE id = ?", [r.id], t);
    return { fieldname: 'file', originalname: r.file_name, encoding: '7bit', mimetype: 'application/octet-stream', destination: files.tmpDir(),
      filename: path.basename(to), path: to, size: Number(r.size_bytes), uploadSessionId: Number(r.id) };
  });
}

// job upload_cleanup: parts nobody finished are deleted after 24 hours; rows are forgotten after 30 days
async function cleanup() {
  const old = await select(`SELECT id, public_id FROM upload_sessions WHERE status IN ('OPEN','COMPLETE') AND expires_at <= UTC_TIMESTAMP(3) LIMIT 500`);
  for (const r of old) {
    await files.unlinkQuiet(partsFile(r.public_id));
    await exec("UPDATE upload_sessions SET status = 'EXPIRED' WHERE id = ? AND status IN ('OPEN','COMPLETE')", [r.id]);
  }
  const gone = await exec("DELETE FROM upload_sessions WHERE status NOT IN ('OPEN','COMPLETE') AND created_at < UTC_TIMESTAMP(3) - INTERVAL 30 DAY");
  return { processed: old.length, failed: 0, summary: { expired: old.length, forgotten: gone.affectedRows || 0 } };
}

module.exports = { CHUNK_BYTES, start, chunk, status, cancel, take, cleanup, partsFile };
