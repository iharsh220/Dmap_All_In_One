'use strict';
// Comments + attachments (docs/COLLABORATION.md).
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const router = express.Router();
const multer = require('multer');
const h = require('../utils/handler');
const { E } = require('../utils/errors');
const comments = require('../services/comment.service');
const files = require('../services/attachment.service');
const accessOf = require('../services/collabAccess.service');
const chunks = require('../services/chunkUpload.service');

const body = (req) => req.body || {};
const created = (fn) => h(async (req, res) => { res.status(201); return fn(req); });
const wrT = (req) => ({ workRequestId: req.params.id, taskId: undefined });
const taskT = (req) => ({ taskId: req.params.id });

for (const name of ['id']) router.param(name, (req, res, next, v) => (/^\d{1,10}$/.test(v) ? next() : next(E.notFound('Record'))));

/*
 * Multipart upload: check the permission BEFORE receiving any bytes, then
 * stream to UPLOAD_DIR/.tmp with a random name and the tenant's size limit.
 * One file per request, field "file"; other fields: purpose, taskId,
 * submissionId, changeRequestId, commentId.
 */
const receive = (targetOf) => receiveIf((req) => accessOf.resolve(req.user, 'attachment.upload', targetOf(req), { resourceType: 'attachment' }));
// check = the permission check that must pass before any byte is received
const receiveIf = (check) => async (req, res, next) => {
  try {
    await check(req);
    // item 191: a big file came in parts (/uploads): the joined file is used here exactly like a multipart file
    const uploadId = req.get('X-Upload-Id');
    if (uploadId) { req.file = await chunks.take(req.user, uploadId); return next(); }
    const { maxBytes, mb } = await files.uploadLimits(req.user.tenantId);
    fs.mkdirSync(files.tmpDir(), { recursive: true });
    const storage = multer.diskStorage({ destination: files.tmpDir(), filename: (r, f, cb) => cb(null, `${crypto.randomUUID()}.part`) });
    multer({ storage, limits: { fileSize: maxBytes, files: 1, fields: 10, fieldSize: 2000 } }).single('file')(req, res, async (err) => {
      if (!err) return next();
      if (req.file) fs.unlink(req.file.path, () => {});
      if (err.code === 'LIMIT_FILE_SIZE') return next(await files.blocked(413, `File is larger than ${mb} MB`, 'size', { originalname: '', size: null }, { limitMb: mb }));
      if (err instanceof multer.MulterError) return next(E.badRequest('Invalid upload', [`${err.message}${err.field ? ` (${err.field})` : ''}`]));
      return next(err);
    });
  } catch (e) { next(e); }
};

// --- comments -----------------------------------------------------------
router.get('/work-requests/:id/comments', h((req) => comments.list(req.user, wrT(req), req.query)));
router.post('/work-requests/:id/comments', created((req) => comments.create(req.user, { workRequestId: req.params.id, taskId: body(req).taskId }, body(req))));
router.get('/tasks/:id/comments', h((req) => comments.list(req.user, taskT(req), req.query)));
router.post('/tasks/:id/comments', created((req) => comments.create(req.user, taskT(req), body(req))));
// item 96: every change has its own thread (user 2026-12-14 "comment me har ek ka individual rahega")
const changeT = (req) => ({ changeRequestId: req.params.changeId });
router.get('/changes/:changeId/comments', h((req) => comments.list(req.user, changeT(req), req.query)));
router.post('/changes/:changeId/comments', created((req) => comments.create(req.user, changeT(req), body(req))));
router.patch('/comments/:publicId', h((req) => comments.edit(req.user, req.params.publicId, body(req))));
router.post('/comments/:publicId/hide', h((req) => comments.hide(req.user, req.params.publicId, body(req))));
router.get('/comments/:publicId/history', h((req) => comments.history(req.user, req.params.publicId)));

// --- attachments ----------------------------------------------------------
router.get('/work-requests/:id/attachments', h((req) => files.list(req.user, wrT(req), req.query)));
router.post('/work-requests/:id/attachments', receive(wrT),
  created((req) => files.upload(req.user, { workRequestId: req.params.id, taskId: body(req).taskId || undefined }, req.file, body(req))));
router.get('/tasks/:id/attachments', h((req) => files.list(req.user, taskT(req), req.query)));
router.post('/tasks/:id/attachments', receive(taskT), created((req) => files.upload(req.user, taskT(req), req.file, body(req))));
router.get('/attachments/:publicId/download', h((req, res) => files.download(req.user, req.params.publicId, res, { inline: req.query.inline === '1' })));
router.post('/attachments/:publicId/view', h((req) => require('../services/fileView.service').issue(req.user, req.params.publicId))); // item 105 (U6)
router.post('/attachments/:publicId/request-file', h((req) => require('../services/fileExpiry.service').requestFile(req.user, req.params.publicId, body(req)))); // item 60
// old file not brought over from the legacy app: upload it again into the same record (user 2026-12-15)
router.post('/attachments/:publicId/reupload', receiveIf((req) => files.load(req.user, req.params.publicId, 'attachment.upload')), h((req) => files.reupload(req.user, req.params.publicId, req.file)));
router.post('/attachments/:publicId/share', h((req) => files.share(req.user, req.params.publicId, true)));
router.post('/attachments/:publicId/unshare', h((req) => files.share(req.user, req.params.publicId, false)));
router.delete('/attachments/:publicId', h((req) => files.remove(req.user, req.params.publicId, body(req))));
// item 226: "Change file" = the right file in place of a wrong one (multipart "file" + "reason"); the right is checked before any byte
router.post('/attachments/:publicId/replace', receiveIf((req) => files.editable(req.user, req.params.publicId)), h((req) => files.replace(req.user, req.params.publicId, req.file, body(req))));

// --- item 191: big files in parts (the last step is the normal upload route with header X-Upload-Id) ----
const rawPart = express.raw({ type: 'application/octet-stream', limit: chunks.CHUNK_BYTES + 1024 });
router.post('/uploads', created((req) => chunks.start(req.user, body(req))));
router.get('/uploads/:uploadId', h((req) => chunks.status(req.user, req.params.uploadId)));
router.put('/uploads/:uploadId/chunk', rawPart, h((req) => chunks.chunk(req.user, req.params.uploadId, req.query.offset, req.body)));
router.delete('/uploads/:uploadId', h((req) => chunks.cancel(req.user, req.params.uploadId)));

// --- item 84: comments pinned on an image -----------------------------------
const pins = require('../services/annotation.service');
router.get('/attachments/:publicId/annotations', h((req) => pins.list(req.user, req.params.publicId)));
router.post('/attachments/:publicId/annotations', created((req) => pins.create(req.user, req.params.publicId, body(req))));
router.post('/annotations/:pinId/resolve', h((req) => pins.setResolved(req.user, req.params.pinId, true)));
router.post('/annotations/:pinId/reopen', h((req) => pins.setResolved(req.user, req.params.pinId, false)));
router.delete('/annotations/:pinId', h((req) => pins.remove(req.user, req.params.pinId)));

// --- item 87: brand asset library ------------------------------------------
const brandFiles = require('../services/brandAsset.service');
router.get('/brands', h((req) => brandFiles.brands(req.user, req.query)));
router.get('/brands/assets', h((req) => brandFiles.assets(req.user, req.query)));
router.post('/brands/assets', receiveIf((req) => brandFiles.assertCanUpload(req.user)), created((req) => brandFiles.upload(req.user, req.file, body(req))));
router.patch('/brand-assets/:publicId', h((req) => brandFiles.update(req.user, req.params.publicId, body(req))));
router.delete('/brand-assets/:publicId', h((req) => brandFiles.remove(req.user, req.params.publicId, body(req))));
router.get('/brand-assets/:publicId/download', h((req, res) => brandFiles.download(req.user, req.params.publicId, res, { inline: req.query.inline === '1' })));

module.exports = router;
