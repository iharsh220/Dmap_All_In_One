'use strict';
/*
 * Files on a work request / task (docs/COLLABORATION.md).
 * Upload checks, in order:
 *   size limit (tenant setting upload.max_file_mb, enforced while receiving),
 *   extension allow-list (upload.allowed_extensions),
 *   content check: the first bytes must match the extension (a renamed .exe
 *   is refused), executables refused whatever the name,
 *   permission + scope, purpose allowed for the uploader's side.
 * Refusals: 413 / 422 + SECURITY.UPLOAD_BLOCKED + ATTACHMENT.UPLOAD_FAILED.
 * Bytes are stored under UPLOAD_DIR/t{tenant}/wr{id}/{yyyy}/{mm}/{uuid}.{ext}
 * (never the user's file name); the DB keeps the relative key + sha256.
 * Downloads: scope + visibility checked, path must stay inside UPLOAD_DIR
 * (else SECURITY.PATH_TRAVERSAL), always sent as an attachment (never
 * rendered inline), logged as DATA.ATTACHMENT_DOWNLOADED.
 * Nothing is hard-deleted: delete = soft delete (reason); bytes stay until
 * the retention job.
 */
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const env = require('../config/env');
const { one, select, exec, insert, tx } = require('../utils/db');
const { E, AppError } = require('../utils/errors');
const { linkSql } = require('../utils/submissionLink'); // item 140
const { checker } = require('../utils/validate');
const rbac = require('./rbac.service');
const wrs = require('./workRequest.service');
const audit = require('./audit.service');
const notify = require('./notify.service');
const settings = require('./settings.service');
const accessOf = require('./collabAccess.service');

const MIME = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml',
  webp: 'image/webp', mp4: 'video/mp4', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', zip: 'application/zip',
  psd: 'image/vnd.adobe.photoshop', ai: 'application/postscript', indd: 'application/x-indesign',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xls: 'application/vnd.ms-excel', csv: 'text/csv',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', html: 'text/html', txt: 'text/plain' };
// types a browser could execute: always served as plain bytes
const NEVER_INLINE = new Set(['svg', 'html', 'htm']);
// file preview in place (user 2026-12-08): only these types may be shown inline; everything else downloads
const PREVIEW = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/mp4', m4v: 'video/mp4', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4' };
const PURPOSES = { pmt: ['pmt_upload', 'request_brief', 'change_reference', 'comment'], creative: ['other', 'submission', 'comment', 'change_reference', 'raw_file'] };

// --------------------------------------------------------------- sniffing
const starts = (b, sig, at = 0) => b.length >= at + sig.length && sig.every((x, i) => b[at + i] === x);
const ascii = (b, s, at = 0) => b.slice(at, at + s.length).toString('latin1') === s;
const isText = (b) => !b.includes(0);
const ZIP = (b) => starts(b, [0x50, 0x4b, 0x03, 0x04]) || starts(b, [0x50, 0x4b, 0x05, 0x06]);
const OLE = (b) => starts(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const SNIFF = {
  pdf: (b) => ascii(b, '%PDF'),
  ai: (b) => ascii(b, '%PDF') || ascii(b, '%!PS'),
  png: (b) => starts(b, [0x89, 0x50, 0x4e, 0x47]),
  jpg: (b) => starts(b, [0xff, 0xd8, 0xff]),
  jpeg: (b) => starts(b, [0xff, 0xd8, 0xff]),
  gif: (b) => ascii(b, 'GIF8'),
  webp: (b) => ascii(b, 'RIFF') && ascii(b, 'WEBP', 8),
  wav: (b) => ascii(b, 'RIFF') && ascii(b, 'WAVE', 8),
  mp3: (b) => ascii(b, 'ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0),
  mp4: (b) => ['ftyp', 'moov', 'mdat', 'free', 'wide', 'skip'].some((x) => ascii(b, x, 4)),
  mov: (b) => ['ftyp', 'moov', 'mdat', 'free', 'wide', 'skip', 'pnot'].some((x) => ascii(b, x, 4)),
  psd: (b) => ascii(b, '8BPS'),
  indd: (b) => starts(b, [0x06, 0x06, 0xed, 0xf5, 0xd8, 0x1d, 0x46, 0xe5]),
  zip: ZIP, docx: ZIP, xlsx: ZIP, pptx: ZIP,
  xls: (b) => OLE(b) || ZIP(b),
  svg: (b) => isText(b) && /<svg[\s>]/i.test(b.toString('utf8')),
  html: isText, htm: isText, txt: isText, csv: isText,
};
const EXECUTABLE = (b) => ascii(b, 'MZ') || starts(b, [0x7f, 0x45, 0x4c, 0x46]) || starts(b, [0xcf, 0xfa, 0xed, 0xfe])
  || starts(b, [0xca, 0xfe, 0xba, 0xbe]) || ascii(b, '#!');

async function head(file, n = 4100) {
  const fh = await fsp.open(file, 'r');
  try { const buf = Buffer.alloc(n); const { bytesRead } = await fh.read(buf, 0, n, 0); return buf.subarray(0, bytesRead); } finally { await fh.close(); }
}
function sha256(file) {
  return new Promise((res, rej) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
  });
}
const safeName = (n) => path.basename(String(n || 'file')).replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_').slice(0, 255) || 'file';
const unlinkQuiet = (f) => (f ? fsp.unlink(f).catch(() => {}) : Promise.resolve());

// refusal: logged after rollback by the error handler (securityEvent) + ATTACHMENT.UPLOAD_FAILED
async function blocked(status, msg, reason, file, extra = {}) {
  await unlinkQuiet(file && file.path);
  await audit.logSafe('ATTACHMENT.UPLOAD_FAILED', { entityType: 'attachment', outcome: 'denied', workRequestId: extra.workRequestId,
    taskId: extra.taskId, metadata: { reason, name: file ? safeName(file.originalname) : null, size: file ? file.size : null } });
  return new AppError(status, 'UPLOAD_BLOCKED', msg, { securityEvent: { code: 'SECURITY.UPLOAD_BLOCKED', resourceType: 'attachment',
    details: { reason, name: file ? safeName(file.originalname) : null, size: file ? file.size : null, ...extra } } });
}

const HARD_MAX_MB = 100;
const tmpDir = () => path.join(env.uploadDir, '.tmp');
async function uploadLimits(tenantId) {
  // item 111 (user 2026-12-17: "100 MB for everyone"): never more than 100 MB, even when the setting says more
  const mb = Math.min(Number(await settings.get(tenantId, 'upload.max_file_mb', HARD_MAX_MB)) || HARD_MAX_MB, HARD_MAX_MB);
  return { maxBytes: Math.floor(mb * 1024 * 1024), mb };
}

// ------------------------------------------------------------------ upload
// the content checks every upload goes through (also the brand library, item 87): returns { ext, checksum }
async function checkFile(user, file, ids = {}) {
  if (!file) throw E.badRequest('Invalid upload', ['file is required (multipart field "file")']);
  const ext = path.extname(file.originalname || '').slice(1).toLowerCase();
  const allowed = (await settings.get(user.tenantId, 'upload.allowed_extensions', [])).map((x) => String(x).toLowerCase());
  if (!ext || !allowed.includes(ext)) throw await blocked(422, `File type .${ext || '?'} is not allowed`, 'extension', file, ids);
  if (!file.size) throw await blocked(422, 'The file is empty', 'empty', file, ids);
  const b0 = await head(file.path);
  if (EXECUTABLE(b0)) throw await blocked(422, 'Executable files are not allowed', 'executable', file, ids);
  if (SNIFF[ext] && !SNIFF[ext](b0)) throw await blocked(422, `The file content is not a real .${ext}`, 'content_mismatch', file, ids);
  return { ext, checksum: await sha256(file.path) };
}

async function upload(user, target, file, b = {}) {
  const ids = { workRequestId: target.workRequestId ? Number(target.workRequestId) : undefined, taskId: target.taskId ? Number(target.taskId) : undefined };
  const { ext, checksum } = await checkFile(user, file, ids);

  let finalPath = null;
  try {
    return await tx(async (t) => {
      const a = await accessOf.resolve(user, 'attachment.upload', target, { t, resourceType: 'attachment' });
      const side = a.side === 'admin' ? 'admin' : a.creative ? a.side : 'pmt';
      // user 2026-12-08: on a colleague's project (not handed over) a PMT may only view and comment, not upload
      if (side === 'pmt') await require('./workflow.service').ownProjectOnly(user, false, a.grant, a.wr);
      // item 105 (T1): the manager who started this project for the requester adds its brief files; the requester sees them
      const briefForOther = side === 'manager' && b.purpose === 'request_brief' && !a.task && Number(a.wr.created_by) === Number(user.id) && Number(a.wr.requester_user_id) !== Number(user.id);
      // item 193 (user 2026-12-28): each side uploads only in its own places.
      //   requester side (PMT): the project's files (brief / files) + reference files of a change they asked + their comments
      //   creative side (artist, manager, lead): the task's files (work, raw files, deliveries) + reference files of a change
      //   the manager raised + their comments. The manager who started the project for (or as) the requester adds its brief.
      // Admin: everywhere (corrections). A refusal is logged like any refused upload (ATTACHMENT.UPLOAD_FAILED + SECURITY.UPLOAD_BLOCKED).
      // item 201 (user 2026-12-28): ASSETS = the project's files (task_id NULL) or a change's files (change_reference). The requester,
      // the creative manager and the creative team add assets any time: on the project, from a task page (assetOf = 'project'
      // keeps it a project asset) or on a change. Output (work files, deliveries, raw files) stays the creative team's, on the task.
      // A creative-side asset reaches the requester only when the manager shares it (as every team file).
      const projectAsset = Boolean(a.task) && b.assetOf === 'project';
      if (b.assetOf !== undefined && b.assetOf !== null && b.assetOf !== '' && b.assetOf !== 'project') throw E.badRequest('Invalid upload', ['assetOf must be "project"']);
      const onTask = a.task && !projectAsset; // where the file is stored
      const wanted = b.purpose || null;
      const ownsProject = [a.wr.created_by, a.wr.requester_user_id].some((x) => Number(x) === Number(user.id));
      if (side === 'pmt' && onTask && !['change_reference', 'comment'].includes(wanted)) {
        throw await blocked(403, 'Files on the task are added by the creative team. Add your assets on the project, with a change, or in a comment.', 'wrong_side_area', file, ids);
      }
      const creativeProject = ['other', 'comment', ...(side === 'manager' && ownsProject ? ['request_brief'] : [])];
      const list = side === 'admin' ? [...new Set([...PURPOSES.pmt, ...PURPOSES.creative])]
        : side === 'pmt' ? (onTask ? ['change_reference', 'comment'] : PURPOSES.pmt)
          : briefForOther ? ['request_brief'] : onTask ? PURPOSES.creative : creativeProject; // item 201: the team adds project assets as 'other'
      const purpose = b.purpose || (projectAsset ? (side === 'pmt' ? 'pmt_upload' : 'other') : list[0]);
      if (projectAsset && !['pmt_upload', 'request_brief', 'other'].includes(purpose)) throw E.badRequest('Invalid upload', ['assetOf project: purpose must be an asset']);
      const v = checker('upload');
      v.oneOf(purpose, 'purpose', list);
      for (const k of ['submissionId', 'changeRequestId', 'commentId']) v.int(b[k], k);
      v.done();
      if (purpose === 'change_reference' && !b.changeRequestId) throw E.badRequest('Invalid upload', ['purpose change_reference needs changeRequestId']); // item 193
      if (purpose === 'raw_file') { // item 49: only on a task, once the requester asked
        if (!onTask) throw E.badRequest('Invalid upload', ['purpose raw_file: upload it on the task']);
        await require('./rawFile.service').assertUploadOpen(a.task.id, t);
      }
      const link = {};
      if (b.submissionId) {
        const s = await one('SELECT id, task_id, revision_id FROM submissions WHERE id = ? AND task_id = ?', [b.submissionId, onTask ? a.task.id : 0], t);
        if (!s) throw E.badRequest('Invalid upload', ['submissionId: not a submission of this task']);
        link.submission_id = s.id; link.revision_id = s.revision_id;
      }
      if (b.changeRequestId) {
        const c = await one('SELECT id, task_id, requested_by FROM change_requests WHERE id = ? AND work_request_id = ?', [b.changeRequestId, a.wr.id], t);
        if (!c) throw E.badRequest('Invalid upload', ['changeRequestId: not a change request of this work request']);
        if (a.task && Number(c.task_id) !== Number(a.task.id)) throw E.badRequest('Invalid upload', ['changeRequestId: not a change of this task']);
        // item 201: anybody of the project adds a change's assets (was: only the person who asked it, item 193)
        if (projectAsset) throw E.badRequest('Invalid upload', ['assetOf project: a project asset has no changeRequestId']);
        link.change_request_id = c.id;
      }
      if (b.commentId) {
        const c = await one('SELECT id, visibility, author_user_id FROM comments WHERE id = ? AND work_request_id = ?', [b.commentId, a.wr.id], t);
        if (!c || (!a.creative && c.visibility === 'internal')) throw E.badRequest('Invalid upload', ['commentId: not a comment of this work request']);
        if (Number(c.author_user_id) !== Number(user.id)) throw E.badRequest('Invalid upload', ['commentId: only your own comment']);
        link.comment_public = c.visibility === 'all_parties';
        link.comment_id = c.id;
      }
      const withComment = Boolean(link.comment_public); delete link.comment_public;
      if (onTask && !link.revision_id) {
        const rev = await one('SELECT id FROM task_revisions WHERE task_id = ? AND revision_no = ?', [a.task.id, a.task.current_revision_no], t);
        link.revision_id = rev ? rev.id : null;
      }
      const publicId = crypto.randomUUID();
      const now = new Date();
      const key = path.posix.join(`t${user.tenantId}`, `wr${a.wr.id}`, String(now.getUTCFullYear()),
        String(now.getUTCMonth() + 1).padStart(2, '0'), `${publicId}.${ext}`);
      finalPath = path.join(env.uploadDir, key);
      await fsp.mkdir(path.dirname(finalPath), { recursive: true });
      await fsp.rename(file.path, finalPath).catch(async () => { await fsp.copyFile(file.path, finalPath); await unlinkQuiet(file.path); });
      const row = {
        tenant_id: user.tenantId, public_id: publicId, work_request_id: a.wr.id, task_id: onTask ? a.task.id : null, ...link,
        purpose, original_name: safeName(file.originalname), storage_driver: 'local', storage_key: key, mime_type: MIME[ext] || 'application/octet-stream',
        size_bytes: file.size, checksum_sha256: checksum, upload_status: 'UPLOADED', uploaded_by: user.id, uploader_side: side,
        shared_with_pmt: side === 'pmt' || briefForOther || withComment ? 1 : 0,
      };
      const id = await insert('attachments', row, t);
      await audit.logEvent('ATTACHMENT.UPLOADED', { roleCode: a.grant.role_code, scopeType: a.grant.scope_type, scopeId: a.grant.scope_id,
        entityType: 'attachment', entityId: id, entityPublicId: publicId, entityLabel: row.original_name, workRequestId: a.wr.id,
        taskId: row.task_id, divisionId: a.wr.handling_division_id,
        after: { purpose, name: row.original_name, size: row.size_bytes, mime: row.mime_type, sha256: checksum, submission_id: row.submission_id || null,
          ...(projectAsset ? { asset_of: 'project', from_task_id: a.task.id } : {}), ...(row.change_request_id ? { change_request_id: row.change_request_id } : {}), ...(file.uploadSessionId ? { in_parts: true, upload_session_id: file.uploadSessionId } : {}) } }, t);
      // item 105 (T4): a file added on its own rings the bell; files of a delivery, a comment, a change or a new request are told with that step.
      // Several files in 10 minutes = one notice
      if (a.wr.status !== 'DRAFT' && (purpose === 'pmt_upload' || purpose === 'other')) { // item 144: not sent yet = nobody is told
        const to = side === 'artist' ? ['manager'] : side === 'pmt' ? ['manager', 'artist'] : ['artist'];
        await require('./notify.service').tell(t, { user, workRequest: a.wr, task: onTask ? a.task : null, to: onTask ? to : to.filter((x) => x !== 'artist'), eventCode: 'ATTACHMENT.UPLOADED',
          version: `f${user.id}-${Math.floor(Date.now() / 600000)}`, title: `New ${row.task_id ? 'file' : 'asset'} from ${side === 'pmt' ? 'the requester' : user.name}: ${row.original_name.slice(0, 80)} (${onTask ? a.task.title : a.wr.title})` });
      }
      return { id, publicId, name: row.original_name, size: row.size_bytes, mimeType: row.mime_type, purpose, taskId: row.task_id, changeRequestId: row.change_request_id || null, sharedWithPmt: Boolean(row.shared_with_pmt),
        downloadPath: `/attachments/${publicId}/download` };
    });
  } catch (e) {
    await unlinkQuiet(finalPath);
    await unlinkQuiet(file.path);
    throw e;
  }
}

// ------------------------------------------------------------------- read
async function onDisk(key) {
  try { const root = path.resolve(env.uploadDir); const f = path.resolve(root, key); return f.startsWith(root + path.sep) && (await fsp.stat(f)).isFile(); } catch (_) { return false; }
}
const MISSING_MSG = 'This old file was not brought over from the old D-Map. If you have it, use "Upload again".';
const visibleSql = (creative) => (creative ? '' : " AND (a.shared_with_pmt = 1 OR a.uploader_side = 'pmt')");

// item 139 (user 2026-12-21): the links given with a delivery, shown next to the files.
// The requester side gets a link only when the manager forwarded that delivery and shared its link (NULL on old rows = shared).
async function submittedLinks(user, a, q) {
  const where = ['s.work_request_id = ?', 't.deleted_at IS NULL', `${linkSql()} IS NOT NULL`]; const p = [a.wr.id];
  const taskId = a.task ? a.task.id : q.taskId ? Number(q.taskId) : null;
  if (taskId) { where.push('s.task_id = ?'); p.push(taskId); }
  // item 221 (user 2026-12-31): every artist of the project sees the links delivered on its other tasks too (resolve() already
  // checked that the artist has a task here; a team "peek" gets no links)
  if (!a.creative) {
    where.push(`EXISTS (SELECT 1 FROM review_decisions d WHERE d.submission_id = s.id AND d.stage = 'manager' AND d.decision = 'approved'
                          AND (d.share_link IS NULL OR d.share_link <> 0))`);
  }
  const rows = await select(`SELECT s.id AS submission_id, s.task_id, s.revision_id, r.revision_no, s.submission_no, ${linkSql()} AS link, s.submitted_at,
                                    s.submitted_by, u.name AS submitted_by_name
                               FROM submissions s JOIN tasks t ON t.id = s.task_id JOIN task_revisions r ON r.id = s.revision_id
                               LEFT JOIN users u ON u.id = s.submitted_by
                              WHERE ${where.join(' AND ')} ORDER BY s.id`, p);
  if (!a.creative && rows.length && await rbac.hidesArtists(user)) { // managers stay visible, artists show as "Creative team"
    const mgrs = await rbac.managersAmong(rows.map((r) => r.submitted_by));
    for (const r of rows) { if (!mgrs.has(Number(r.submitted_by))) r.submitted_by_name = rbac.CREATIVE_TEAM; r.submitted_by = null; }
  }
  return rows;
}

async function list(user, target, q = {}) {
  const a = await accessOf.resolve(user, 'attachment.view', target);
  const where = ['a.work_request_id = ?', 'a.deleted_at IS NULL', "a.upload_status = 'UPLOADED'"]; const p = [a.wr.id];
  // item 201 + 204 (user 2026-12-29 "sare assets sare task sare changes par dikhenge"): a task / change page also lists every
  // asset of the project (?with=project_assets): the project's own + the change assets of every task, tagged on screen
  if (a.task && q.with === 'project_assets') { where.push("(a.task_id = ? OR (a.task_id IS NULL AND a.purpose IN ('pmt_upload','request_brief','other')) OR a.purpose = 'change_reference')"); p.push(a.task.id); }
  else if (a.task) { where.push('a.task_id = ?'); p.push(a.task.id); } else if (q.taskId) { where.push('a.task_id = ?'); p.push(Number(q.taskId)); }
  // item 221 (user 2026-12-31, WR-2026-000036): every artist working on the project (also from a sister vertical) sees the files of
  // ALL its tasks, with the uploader's name; their tasks still do not open (before: only the files of their own tasks).
  // resolve() only lets an artist in when they have a task here; work not yet submitted stays hidden (rule below).
  // item 105 (U12): files added in the "Submit work" window belong to nobody else until the work is submitted
  where.push("(a.purpose <> 'submission' OR a.submission_id IS NOT NULL OR a.source = 'migration' OR a.uploaded_by = ?)"); p.push(user.id);
  const rows = await select(`SELECT a.id, a.public_id, a.task_id, a.revision_id, a.submission_id, a.change_request_id, a.comment_id, a.purpose,
                                    a.original_name, a.mime_type, a.size_bytes, a.uploader_side, a.uploaded_by, u.name AS uploaded_by_name,
                                    a.shared_with_pmt, a.shared_with_pmt_at, a.uploaded_at, a.legacy_version, a.expired_at, a.source, a.storage_key,
                                    crv.revision_no AS change_revision_no, crt.title AS change_task_title, crt.task_no AS change_task_no
                               FROM attachments a LEFT JOIN users u ON u.id = a.uploaded_by
                               LEFT JOIN change_requests acr ON acr.id = a.change_request_id
                               LEFT JOIN task_revisions crv ON crv.id = acr.revision_id LEFT JOIN tasks crt ON crt.id = acr.task_id
                              WHERE ${where.join(' AND ')}${visibleSql(a.creative)} ORDER BY a.id`, p);
  const hide = !a.creative && (await require('./rbac.service').hidesArtists(user)); // PMT: artists show as "Creative team"
  const items = await require('./fileExpiry.service').decorate(a.wr, rows); // item 60: expired / expires_at
  const pins = await require('./annotation.service').countsFor(items.map((r) => Number(r.id)), a.creative); // item 84
  // old files from the legacy app whose bytes were not brought over: "File not available" + "Upload again" (user 2026-12-15)
  const missing = new Set();
  await Promise.all(items.filter((r) => r.source === 'migration' && !r.expired_at).map(async (r) => { if (!(await onDisk(r.storage_key))) missing.add(Number(r.id)); }));
  // item 188 (user 2026-12-28 "upload again feature sab ko dena hai"): the artist too, with the same upload right as a new file
  const canReupload = a.side !== 'artist' || await rbac.allows(user, 'attachment.upload', a.task ? wrs.taskScope(a.wr, a.task) : wrs.scopeOf(a.wr));
  const canShare = a.creative && await rbac.allows(user, 'attachment.share_with_pmt', a.task ? wrs.taskScope(a.wr, a.task) : wrs.scopeOf(a.wr)); // B-37
  // item 207: a team project seen from My Team: the output of the tasks shows only its name (no open / download)
  const nameOnly = (r) => Boolean(a.peek && r.task_id && r.purpose !== 'change_reference');
  // item 226: may this person delete / change the file (own file; an artist's file for the task's manager; admin)
  const rights = new Map();
  const canEdit = new Map();
  if (!a.peek) for (const r of items) canEdit.set(Number(r.id), Boolean(await editRight(user, r, a.wr, null, rights)));
  return { canReupload: canReupload && !a.peek, canShare: canShare && !a.peek, links: a.peek ? [] : await submittedLinks(user, a, q), items: items.map(({ storage_key: _k, ...r }) => ({ ...r, shared_with_pmt: Boolean(r.shared_with_pmt),
    ...(nameOnly(r) ? { name_only: true, downloadPath: null } : { downloadPath: `/attachments/${r.public_id}/download` }),
    missing: missing.has(Number(r.id)), can_edit: !nameOnly(r) && Boolean(canEdit.get(Number(r.id))),
    pins: (pins[Number(r.id)] || {}).pins || 0, openPins: (pins[Number(r.id)] || {}).openPins || 0,
    ...(hide && r.uploader_side === 'artist' ? { uploaded_by: null, uploaded_by_name: 'Creative team' } : {}) })) };
}

// item 221 (user 2026-12-31): an artist of the project may VIEW / DOWNLOAD the file of another task of it (read only: no pins,
// comments, share or upload, so never inside a write transaction). Checked on the project: the artist must have a task there
// (a team "peek" does not count); work not yet submitted is still only for its uploader. null = not allowed.
async function peerFile(user, att, permission, t) {
  if (t || !att.task_id || !['attachment.view', 'attachment.download'].includes(permission)) return null;
  if (att.purpose === 'submission' && !att.submission_id && att.source !== 'migration' && Number(att.uploaded_by) !== Number(user.id)) return null;
  let a;
  try { a = await accessOf.resolve(user, permission, { workRequestId: att.work_request_id, taskId: null }, { resourceType: 'attachment' }); } catch { return null; } // not in this project
  if (a.peek || a.grant.role_code !== 'ARTIST' || !a.creative) return null;
  return { ...a, peer: true };
}

async function load(user, publicId, permission, t) {
  if (!/^[0-9a-f-]{36}$/i.test(String(publicId))) throw E.notFound('Attachment');
  const att = await one(`SELECT * FROM attachments WHERE public_id = ? AND tenant_id = ? AND deleted_at IS NULL${t ? ' FOR UPDATE' : ''}`,
    [publicId, user.tenantId], t);
  if (!att) throw E.notFound('Attachment');
  // item 204: a change asset belongs to the whole project (shown on every task / change page): checked on the project
  const asset = att.purpose === 'change_reference' && ['attachment.view', 'attachment.download'].includes(permission);
  let a;
  try {
    a = await accessOf.resolve(user, permission, { workRequestId: att.work_request_id, taskId: asset ? null : att.task_id }, { t, resourceType: 'attachment' });
  } catch (e) {
    a = await peerFile(user, att, permission, t);
    if (!a) throw e;
  }
  if (!a.creative && !(att.shared_with_pmt || att.uploader_side === 'pmt')) { // B-32: the answer says nothing about the file, the security log does
    throw new AppError(404, 'NOT_FOUND', 'Attachment not found', { securityEvent: { code: 'SECURITY.SCOPE_VIOLATION', permissionCode: permission,
      resourceType: 'attachment', resourceId: att.id, details: { reason: 'not_shared_with_requester' } } });
  }
  return { att, a };
}

// streams the file; returns nothing (the handler must not send JSON)
async function download(user, publicId, res, { inline = false } = {}) {
  const { att, a } = await load(user, publicId, 'attachment.download');
  if (att.expired_at) { // item 60
    throw new AppError(410, 'FILE_EXPIRED', 'This file has expired (it was deleted some time after the project ended). Use "Request file" to ask the manager for it.');
  }
  const file = storedPath(att.storage_key, 'attachment', att.id);
  if (att.source === 'migration' && !(await onDisk(att.storage_key))) throw new AppError(410, 'FILE_MISSING', MISSING_MSG);
  await sendFile(res, { file, row: att, inline, resourceType: 'attachment', log: {
    roleCode: a.grant.role_code, divisionId: a.wr.handling_division_id, workRequestId: att.work_request_id, taskId: att.task_id } });
}

// item 191: "Range: bytes=a-b" (one part) -> { start, end }; null = the whole file; 'bad' = a part outside the file
function partOf(header, total) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m || (m[1] === '' && m[2] === '')) return null; // no range, or several ranges: the whole file
  let start; let end;
  if (m[1] === '') { start = Math.max(0, total - Number(m[2])); end = total - 1; } // the last N bytes
  else { start = Number(m[1]); end = m[2] === '' ? total - 1 : Math.min(Number(m[2]), total - 1); }
  if (!total || start >= total || end < start) return 'bad';
  return { start, end };
}

// streams one stored file (row: original_name, mime_type, checksum_sha256, id); also used by the brand library (item 87)
// item 191: the browser fetches big files in parts of 5 MB (Range) so a slow line shows progress and only a failed part is
// fetched again; the download is logged once (the whole file, or its first part)
async function sendFile(res, { file, row, inline, resourceType, log }) {
  let stat;
  try { stat = await fsp.stat(file); } catch (_) {
    await audit.logError(new Error(`${resourceType} ${row.id} missing on storage`), { level: 'warn', source: 'api' });
    throw E.notFound('File (missing on storage)');
  }
  const ext = path.extname(row.original_name).slice(1).toLowerCase();
  const preview = inline && Boolean(PREVIEW[ext]);
  if (inline && !preview) throw new AppError(415, 'NO_PREVIEW', 'This type of file cannot be previewed. Download it instead.');
  const part = partOf(res.req && res.req.headers.range, stat.size);
  if (part === 'bad') { res.setHeader('Content-Range', `bytes */${stat.size}`); throw new AppError(416, 'BAD_RANGE', 'Wrong part of the file'); }
  if (!part || part.start === 0) await audit.logSafe('DATA.ATTACHMENT_DOWNLOADED', { resourceType, resourceId: String(row.id), accessType: preview ? 'view' : 'download', ...log }); // preview = 'view' (no new enum value)
  res.status(part ? 206 : 200);
  res.setHeader('Accept-Ranges', 'bytes');
  if (part) res.setHeader('Content-Range', `bytes ${part.start}-${part.end}/${stat.size}`);
  res.setHeader('Content-Type', preview ? PREVIEW[ext] : NEVER_INLINE.has(ext) ? 'application/octet-stream' : (row.mime_type || 'application/octet-stream'));
  res.setHeader('Content-Length', String(part ? part.end - part.start + 1 : stat.size));
  res.setHeader('Content-Disposition', `${preview ? 'inline' : 'attachment'}; filename="${row.original_name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(row.original_name)}`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (row.checksum_sha256) res.setHeader('X-Checksum-SHA256', row.checksum_sha256);
  await new Promise((resolve, reject) => {
    const s = fs.createReadStream(file, part || undefined);
    s.on('error', reject); res.on('finish', resolve); res.on('close', resolve);
    s.pipe(res);
  });
}

// absolute path of a storage key; refuses a key that leaves UPLOAD_DIR
function storedPath(key, resourceType, id) {
  const root = path.resolve(env.uploadDir);
  const file = path.resolve(root, key);
  if (!file.startsWith(root + path.sep)) {
    throw new AppError(400, 'BAD_PATH', 'Invalid file path', {
      securityEvent: { code: 'SECURITY.PATH_TRAVERSAL', resourceType, resourceId: id, details: { storage_key: key } } });
  }
  return file;
}

// ------------------------------------------------------------------ write
// POST /attachments/:publicId/reupload (multipart "file"): an old file that was not brought over from the old D-Map
// (user 2026-12-15 "file nai mila to reupload de denge"). The PMT (files they can see), the manager / lead / admin or (item 188) the artist
// puts the file in again: the SAME file record (name, version, links) gets the new bytes. Same upload checks;
// the file type must stay the same. Only while the file is missing. Logged ATTACHMENT.UPLOADED (reupload: true).
async function reupload(user, publicId, file) {
  let finalPath = null;
  try {
    if (!/^[0-9a-f-]{36}$/i.test(String(publicId))) throw E.notFound('Attachment');
    const pre = await one('SELECT work_request_id, task_id FROM attachments WHERE public_id = ? AND tenant_id = ? AND deleted_at IS NULL', [publicId, user.tenantId]);
    if (!pre) throw E.notFound('Attachment');
    const ids = { workRequestId: Number(pre.work_request_id), taskId: pre.task_id ? Number(pre.task_id) : undefined };
    const { ext, checksum } = await checkFile(user, file, ids);
    return await tx(async (t) => {
      const { att, a } = await load(user, publicId, 'attachment.upload', t);
      // item 188: artists may upload it again too (load() above already checked attachment.upload on this project / task)
      if (a.side === 'pmt') await require('./workflow.service').ownProjectOnly(user, false, a.grant, a.wr); // same rule as a new upload
      if (att.expired_at || (await onDisk(att.storage_key))) throw E.conflict('This file is not missing', 'NOT_MISSING');
      const oldExt = path.extname(att.original_name).slice(1).toLowerCase();
      if (oldExt && oldExt !== ext) throw E.badRequest('Invalid upload', [`Upload the same kind of file (.${oldExt})`]);
      // the file goes exactly where the record says it lives (storage_key + checksum are fixed by the DB trigger
      // "uploaded file identity is immutable"); only the size / type are refreshed. The sha256 is kept in the log.
      const target = storedPath(att.storage_key, 'attachment', att.id);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      try { await fsp.copyFile(file.path, target, fs.constants.COPYFILE_EXCL); } // never overwrites a file that appeared meanwhile
      catch (e) { if (e.code === 'EEXIST') throw E.conflict('This file is not missing', 'NOT_MISSING'); throw e; }
      finalPath = target; // only now: on a later error the copy we made is removed (never someone else's file)
      await unlinkQuiet(file.path);
      await exec('UPDATE attachments SET size_bytes = ?, mime_type = ? WHERE id = ?', [file.size, MIME[ext] || att.mime_type || 'application/octet-stream', att.id], t);
      await audit.logEvent('ATTACHMENT.UPLOADED', { roleCode: a.grant.role_code, scopeType: a.grant.scope_type, scopeId: a.grant.scope_id,
        entityType: 'attachment', entityId: att.id, entityPublicId: att.public_id, entityLabel: att.original_name, workRequestId: att.work_request_id,
        taskId: att.task_id, divisionId: a.wr.handling_division_id, changedFields: ['size_bytes'],
        before: { size: att.size_bytes, missing: true },
        after: { reupload: true, name: att.original_name, uploaded_name: safeName(file.originalname), size: file.size, sha256: checksum, ...(file.uploadSessionId ? { in_parts: true, upload_session_id: file.uploadSessionId } : {}) } }, t);
      return { id: att.id, publicId: att.public_id, name: att.original_name, size: file.size, reuploaded: true };
    });
  } catch (e) {
    await unlinkQuiet(finalPath);
    await unlinkQuiet(file && file.path);
    throw e;
  }
}

async function share(user, publicId, on) {
  return tx(async (t) => {
    const { att, a } = await load(user, publicId, 'attachment.share_with_pmt', t);
    if (Boolean(att.shared_with_pmt) === on) throw E.conflict(on ? 'Already shared with PMT' : 'Not shared with PMT', 'NO_CHANGE');
    await exec('UPDATE attachments SET shared_with_pmt = ?, shared_with_pmt_at = ?, shared_by = ? WHERE id = ?',
      [on ? 1 : 0, on ? new Date() : null, on ? user.id : null, att.id], t);
    await audit.logEvent(on ? 'ATTACHMENT.SHARED_WITH_PMT' : 'ATTACHMENT.UNSHARED', { roleCode: a.grant.role_code, entityType: 'attachment',
      entityId: att.id, entityPublicId: att.public_id, entityLabel: att.original_name, workRequestId: att.work_request_id, taskId: att.task_id,
      divisionId: a.wr.handling_division_id, changedFields: ['shared_with_pmt'], before: { shared_with_pmt: Boolean(att.shared_with_pmt) },
      after: { shared_with_pmt: on } }, t);
    if (on) {
      await notify.toUsers(t, { tenantId: user.tenantId, actorId: user.id, userIds: [a.wr.requester_user_id], eventCode: 'ATTACHMENT.SHARED_WITH_PMT',
        entityType: 'attachment', entityId: att.id, version: 1, workRequest: a.wr, task: a.task,
        title: `New file shared on ${a.task ? a.task.task_no : a.wr.request_no}: ${att.original_name}`.slice(0, 255),
        linkPath: a.task ? `/tasks/${a.task.id}#files` : `/work-requests/${a.wr.id}#files` });
    }
    return { id: att.id, sharedWithPmt: on };
  });
}

/*
 * item 226 (user 2026-12-31 "galat file upload kar dete hai ... delete kar sake ya change file option ... reason dena padega"):
 * who may delete or change (replace) a file, at any step (also after approval / completion: "hamesha"):
 *   - the person who uploaded it (requester, artist, manager, lead): their own files only;
 *   - an artist's file on a task: also the manager / lead / head who manages that task;
 *   - admin (attachment.delete): any file.
 * A reason is always needed. Nothing is hard-deleted: the old row gets deleted_at + the reason and stays in the logs.
 * Returns 'own' | 'manager' | 'admin' | null.
 */
const MGR_ROLES = new Set(['MANAGER', 'CREATIVE_LEAD', 'CREATIVE_HEAD']);
async function editRight(user, att, wr, t, cache = new Map()) {
  if (att.uploaded_by && Number(att.uploaded_by) === Number(user.id)) return 'own';
  if (!cache.has('admin')) cache.set('admin', rbac.allows(user, 'attachment.delete', wrs.scopeOf(wr), t));
  if (await cache.get('admin')) return 'admin';
  if (att.uploader_side !== 'artist' || !att.task_id) return null;
  const k = `task${att.task_id}`;
  if (!cache.has(k)) {
    cache.set(k, (async () => {
      const task = await one('SELECT * FROM tasks WHERE id = ? AND deleted_at IS NULL', [att.task_id], t);
      if (!task) return false;
      try { const g = await rbac.authorize(user, 'attachment.upload', wrs.taskScope(wr, task), { t }); return MGR_ROLES.has(g.role_code); } catch { return false; }
    })());
  }
  return (await cache.get(k)) ? 'manager' : null;
}
async function editable(user, publicId, t) {
  const { att, a } = await load(user, publicId, 'attachment.view', t);
  const right = a.peek ? null : await editRight(user, att, a.wr, t);
  if (!right) {
    throw E.forbidden('Only the person who uploaded this file, the manager of the task (for a team file) or an admin can delete or change it', {
      code: 'SECURITY.PERMISSION_DENIED', permissionCode: 'attachment.delete', resourceType: 'attachment', resourceId: att.id });
  }
  return { att, a, right };
}
// the people working on it get a bell (user: "kaam karne wale log"): requester's file -> managers (+ artists of that task);
// artist's file -> managers (+ the artist when somebody else changed it); manager's file -> the task's artists; a file the
// requester sees (shared) and that the creative side changed -> the requester too
async function tellChange(t, user, a, att, right, title) {
  const task = att.task_id ? await one('SELECT * FROM tasks WHERE id = ?', [att.task_id], t) : null;
  const side = att.uploader_side;
  const to = new Set(side === 'pmt' ? ['manager', 'artist'] : side === 'artist' ? ['manager', ...(right === 'own' ? [] : ['artist'])] : ['artist', 'manager']);
  if (side !== 'pmt' && att.shared_with_pmt) to.add('pmt');
  if (a.wr.status === 'DRAFT') return; // item 144: not sent yet = nobody is told
  if (att.purpose === 'submission' && !att.submission_id) return; // still in the "Submit work" window: not delivered, nobody is told
  await notify.tell(t, { user, workRequest: a.wr, task, to: [...to], eventCode: 'ATTACHMENT.DELETED', version: `x${att.id}`, title });
}
const reasonOf = (b) => { checker('request').str(b.reason, 'reason', { required: true, max: 200 }).done(); return String(b.reason).trim(); };

async function remove(user, publicId, b = {}) {
  const reason = reasonOf(b);
  return tx(async (t) => {
    const { att, a, right } = await editable(user, publicId, t);
    // a delivery keeps at least one file or its link: the last one is changed, not deleted
    if (att.submission_id) {
      const [{ n }] = await select('SELECT COUNT(*) AS n FROM attachments WHERE submission_id = ? AND id <> ? AND deleted_at IS NULL', [att.submission_id, att.id], t);
      const s = await one(`SELECT ${linkSql()} AS link FROM submissions s JOIN tasks t ON t.id = s.task_id JOIN task_revisions r ON r.id = s.revision_id WHERE s.id = ?`, [att.submission_id], t);
      if (!Number(n) && !(s && s.link)) throw E.conflict('This is the only file of this delivery. Use "Change file" to put the right file instead.', 'LAST_FILE');
    }
    await exec('UPDATE attachments SET deleted_at = UTC_TIMESTAMP(3), deleted_by = ?, delete_reason = ? WHERE id = ?', [user.id, reason, att.id], t);
    await audit.logEvent('ATTACHMENT.DELETED', { roleCode: a.grant.role_code, entityType: 'attachment', entityId: att.id, entityPublicId: att.public_id,
      entityLabel: att.original_name, workRequestId: att.work_request_id, taskId: att.task_id, divisionId: a.wr.handling_division_id, reason,
      before: { name: att.original_name, size: att.size_bytes, sha256: att.checksum_sha256, purpose: att.purpose, submission_id: att.submission_id || null,
        uploaded_by: att.uploaded_by, uploader_side: att.uploader_side }, after: { deleted: true, as: right } }, t);
    await tellChange(t, user, a, att, right, `File removed by ${user.name}: ${att.original_name.slice(0, 80)} (reason: ${reason.slice(0, 80)})`);
    return { id: att.id, deleted: true };
  });
}

// item 226: "Change file": the right file takes the place of the wrong one (same task, delivery, change, sharing). The stored
// file of a row never changes (DB trigger), so the new file is a new row and the old row is soft-deleted with the reason.
async function replace(user, publicId, file, b = {}) {
  let finalPath = null;
  try {
    const reason = reasonOf(b);
    if (!/^[0-9a-f-]{36}$/i.test(String(publicId))) throw E.notFound('Attachment');
    const pre = await one('SELECT work_request_id, task_id FROM attachments WHERE public_id = ? AND tenant_id = ? AND deleted_at IS NULL', [publicId, user.tenantId]);
    if (!pre) throw E.notFound('Attachment');
    const { ext, checksum } = await checkFile(user, file, { workRequestId: Number(pre.work_request_id), taskId: pre.task_id ? Number(pre.task_id) : undefined });
    return await tx(async (t) => {
      const { att, a, right } = await editable(user, publicId, t);
      const side = a.side === 'admin' ? 'admin' : a.creative ? a.side : 'pmt';
      const newId = crypto.randomUUID();
      const now = new Date();
      const key = path.posix.join(`t${user.tenantId}`, `wr${a.wr.id}`, String(now.getUTCFullYear()), String(now.getUTCMonth() + 1).padStart(2, '0'), `${newId}.${ext}`);
      finalPath = path.join(env.uploadDir, key);
      await fsp.mkdir(path.dirname(finalPath), { recursive: true });
      await fsp.rename(file.path, finalPath).catch(async () => { await fsp.copyFile(file.path, finalPath); await unlinkQuiet(file.path); });
      const row = {
        tenant_id: user.tenantId, public_id: newId, work_request_id: att.work_request_id, task_id: att.task_id, revision_id: att.revision_id,
        submission_id: att.submission_id, change_request_id: att.change_request_id, comment_id: att.comment_id, purpose: att.purpose,
        original_name: safeName(file.originalname), storage_driver: 'local', storage_key: key, mime_type: MIME[ext] || 'application/octet-stream',
        size_bytes: file.size, checksum_sha256: checksum, upload_status: 'UPLOADED', uploaded_by: user.id, uploader_side: side === 'admin' ? att.uploader_side : side,
        shared_with_pmt: att.shared_with_pmt ? 1 : 0, shared_with_pmt_at: att.shared_with_pmt_at, shared_by: att.shared_by,
      };
      const id = await insert('attachments', row, t);
      await exec('UPDATE attachments SET deleted_at = UTC_TIMESTAMP(3), deleted_by = ?, delete_reason = ? WHERE id = ?', [user.id, `Changed: ${reason}`.slice(0, 255), att.id], t);
      const common = { roleCode: a.grant.role_code, workRequestId: att.work_request_id, taskId: att.task_id, divisionId: a.wr.handling_division_id, reason };
      await audit.logEvent('ATTACHMENT.DELETED', { ...common, entityType: 'attachment', entityId: att.id, entityPublicId: att.public_id, entityLabel: att.original_name,
        before: { name: att.original_name, size: att.size_bytes, sha256: att.checksum_sha256, purpose: att.purpose, submission_id: att.submission_id || null,
          uploaded_by: att.uploaded_by, uploader_side: att.uploader_side }, after: { replaced_by: newId, new_name: row.original_name, as: right } }, t);
      await audit.logEvent('ATTACHMENT.UPLOADED', { ...common, scopeType: a.grant.scope_type, scopeId: a.grant.scope_id, entityType: 'attachment', entityId: id,
        entityPublicId: newId, entityLabel: row.original_name,
        after: { purpose: row.purpose, name: row.original_name, size: row.size_bytes, mime: row.mime_type, sha256: checksum, submission_id: row.submission_id || null,
          replaces: att.public_id, replaces_name: att.original_name, as: right, ...(file.uploadSessionId ? { in_parts: true, upload_session_id: file.uploadSessionId } : {}) } }, t);
      await tellChange(t, user, a, att, right, `File changed by ${user.name}: ${att.original_name.slice(0, 60)} -> ${row.original_name.slice(0, 60)} (reason: ${reason.slice(0, 60)})`);
      return { id, publicId: newId, name: row.original_name, size: row.size_bytes, replaced: att.public_id, downloadPath: `/attachments/${newId}/download` };
    });
  } catch (e) {
    await unlinkQuiet(finalPath);
    await unlinkQuiet(file && file.path);
    throw e;
  }
}

module.exports = { PREVIEW, MIME, load, upload, reupload, onDisk, list, download, share, remove, replace, editable, uploadLimits, tmpDir, blocked, SNIFF, checkFile, sendFile, storedPath, safeName, unlinkQuiet };
