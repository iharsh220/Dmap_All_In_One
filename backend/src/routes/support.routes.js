'use strict';
// Item 213: "Report an issue" (Support). Everyone signed in reports and sees their own issues; the support team
// (Help required people + admins) sees every issue, replies and sets the status. See services/support.service.js.
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const h = require('../utils/handler');
const { E } = require('../utils/errors');
const files = require('../services/attachment.service');
const support = require('../services/support.service');

const router = express.Router();
const created = (fn) => h(async (req, res) => { res.status(201); return fn(req); });

// up to 3 screenshots (field "files"), 10 MB each, streamed to UPLOAD_DIR/.tmp; the service checks each one and moves it
function receiveShots(req, res, next) {
  fs.mkdirSync(files.tmpDir(), { recursive: true });
  const storage = multer.diskStorage({ destination: files.tmpDir(), filename: (r, f, cb) => cb(null, `${crypto.randomUUID()}.part`) });
  multer({ storage, limits: { fileSize: support.MAX_FILE_MB * 1024 * 1024, files: support.MAX_FILES, fields: 10, fieldSize: 8000 } })
    .array('files', support.MAX_FILES)(req, res, async (err) => {
      if (!err) return next();
      for (const f of req.files || []) fs.unlink(f.path, () => {});
      if (err.code === 'LIMIT_FILE_SIZE') return next(await files.blocked(413, `A screenshot can be at most ${support.MAX_FILE_MB} MB`, 'size', null, { limitMb: support.MAX_FILE_MB }));
      if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') return next(E.badRequest('Invalid issue', [`At most ${support.MAX_FILES} screenshots`]));
      if (err instanceof multer.MulterError) return next(E.badRequest('Invalid upload', [`${err.message}${err.field ? ` (${err.field})` : ''}`]));
      return next(err);
    });
}

router.get('/support/me', h((req) => support.me(req.user)));
router.get('/support/tickets', h((req) => support.list(req.user, req.query)));
router.post('/support/tickets', receiveShots, created((req) => support.create(req.user, req.body || {}, req.files || [])));
router.get('/support/tickets/:publicId', h((req) => support.get(req.user, req.params.publicId)));
router.post('/support/tickets/:publicId/replies', created((req) => support.reply(req.user, req.params.publicId, req.body || {})));
router.post('/support/tickets/:publicId/status', h((req) => support.setStatus(req.user, req.params.publicId, req.body || {})));
router.get('/support/files/:publicId/download', h((req, res) => support.download(req.user, req.params.publicId, res, { inline: req.query.inline === '1' })));

module.exports = router;
