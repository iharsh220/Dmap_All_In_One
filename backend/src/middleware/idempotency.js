'use strict';
/*
 * Optional "Idempotency-Key" header on POST actions (double click / retry safe).
 * Same key + same body  -> the first response is replayed (SECURITY.IDEMPOTENT_REPLAY)
 * Same key + other body -> 422
 * Still running         -> 409
 */
const crypto = require('crypto');
const { one, exec, insert } = require('../utils/db');
const { AppError } = require('../utils/errors');
const audit = require('../services/audit.service');

module.exports = async function idempotency(req, res, next) {
  const key = req.get('Idempotency-Key');
  if (!key || req.method !== 'POST' || !req.user) return next();
  try {
    if (!/^[A-Za-z0-9_.:-]{8,100}$/.test(key)) throw new AppError(400, 'VALIDATION_FAILED', 'Bad Idempotency-Key');
    const path = req.originalUrl.split('?')[0].slice(0, 255);
    const hash = crypto.createHash('sha256').update(`${req.method} ${path} ${JSON.stringify(req.body || {})}`).digest('hex');
    const u = req.user;
    let rowId;
    try {
      rowId = await insert('idempotency_keys', { tenant_id: u.tenantId, user_id: u.id, idem_key: key, request_method: req.method,
        request_path: path, request_hash: hash, status: 'in_progress', expires_at: new Date(Date.now() + 86400000) });
    } catch (e) {
      const o = e.original || e.parent || {};
      if (o.code !== 'ER_DUP_ENTRY' && e.name !== 'SequelizeUniqueConstraintError') throw e;
      const row = await one('SELECT * FROM idempotency_keys WHERE tenant_id = ? AND user_id = ? AND idem_key = ?', [u.tenantId, u.id, key]);
      if (row.request_hash !== hash) throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was used for a different request');
      if (row.status === 'completed') {
        await audit.logSafe('SECURITY.IDEMPOTENT_REPLAY', { resourceType: 'idempotency_key', resourceId: row.id, details: { path } });
        const body = typeof row.response_body === 'string' ? JSON.parse(row.response_body) : row.response_body;
        res.set('Idempotent-Replay', 'true');
        return res.status(row.response_status).json(body);
      }
      if (row.status === 'in_progress') throw new AppError(409, 'IN_PROGRESS', 'The same request is still running');
      await exec("UPDATE idempotency_keys SET status = 'in_progress' WHERE id = ?", [row.id]); // failed before -> retry
      rowId = row.id;
    }
    const json = res.json.bind(res);
    res.json = (body) => {
      const ok = res.statusCode < 500;
      exec(`UPDATE idempotency_keys SET status = ?, response_status = ?, response_body = ?, completed_at = UTC_TIMESTAMP(3) WHERE id = ?`,
        [ok ? 'completed' : 'failed', res.statusCode, ok ? JSON.stringify(body) : null, rowId])
        .catch((e) => console.error('[idempotency] save failed:', e.message));
      return json(body);
    };
    next();
  } catch (e) { next(e); }
};
