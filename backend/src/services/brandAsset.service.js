'use strict';
/*
 * Item 87 (user 2026-12-15): brand asset library: logos, fonts, guidelines per brand in one place.
 *  - brand = the same free text as projects.brand, matched without case / outer spaces;
 *  - see + download: everyone who may see files (attachment.view / attachment.download);
 *  - add: the PMT side and the managers / leads (work_request.create or task.create) with attachment.upload;
 *  - change details / remove: the person who added it, a manager / lead (task.create) or an admin;
 *  - same upload checks as project files (size, allowed types, real content, no programs);
 *  - stored under UPLOAD_DIR/t{tenant}/brands/{yyyy}/{mm}/{uuid}.{ext}; not a project file, so the
 *    file expiry job (item 60) never deletes it. Remove = soft delete (bytes stay).
 * Events: BRAND_ASSET.UPLOADED / UPDATED / REMOVED; downloads in data_access_logs (resource brand_asset).
 */
const crypto = require('crypto');
const path = require('path');
const fsp = require('fs/promises');
const env = require('../config/env');
const { one, select, exec, insert, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const { checker } = require('../utils/validate');
const rbac = require('./rbac.service');
const audit = require('./audit.service');
const files = require('./attachment.service');

const CATEGORIES = ['logo', 'font', 'guideline', 'template', 'image', 'other'];
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

async function rights(user) {
  const [view, upload, pmt, mgr] = await Promise.all([rbac.allows(user, 'attachment.view', null), rbac.allows(user, 'attachment.upload', null),
    rbac.allows(user, 'work_request.create', null), rbac.allows(user, 'task.create', null)]);
  return { view, upload: upload && (pmt || mgr), manage: mgr };
}
async function mustView(user) {
  const r = await rights(user);
  if (!r.view) throw E.forbidden('You do not have permission: attachment.view', { code: 'SECURITY.PERMISSION_DENIED', permissionCode: 'attachment.view' });
  return r;
}
// checked BEFORE the upload bytes are received (route middleware) and again in the save
async function assertCanUpload(user) {
  const r = await rights(user);
  if (!r.upload) {
    throw E.forbidden('Only the PMT and the managers can add files to the brand library', { code: 'SECURITY.PERMISSION_DENIED',
      permissionCode: 'attachment.upload', resourceType: 'brand_asset' });
  }
  return r;
}

// GET /brands?q= : every brand of the projects the user can see + every brand that has files
async function brands(user, q = {}) {
  const r = await mustView(user);
  const f = await rbac.scopeFilter(user, 'work_request.view', 'wr', { wrDelegated: 'wr' });
  const like = clean(q.q) ? `%${clean(q.q).replace(/[%_\\]/g, (c) => `\\${c}`)}%` : null;
  const rows = await select(`
    SELECT MIN(b.name) AS brand, SUM(b.assets) AS assets, SUM(b.projects) AS projects, MAX(b.last_at) AS last_at FROM (
      SELECT TRIM(wr.brand) AS name, 0 AS assets, COUNT(*) AS projects, MAX(wr.created_at) AS last_at FROM work_requests wr
       WHERE wr.tenant_id = ? AND wr.deleted_at IS NULL AND wr.brand IS NOT NULL AND TRIM(wr.brand) <> '' AND ${f.sql}
         ${like ? 'AND wr.brand LIKE ?' : ''}
       GROUP BY TRIM(wr.brand)
      UNION ALL
      SELECT TRIM(ba.brand), COUNT(*), 0, MAX(ba.uploaded_at) FROM brand_assets ba
       WHERE ba.tenant_id = ? AND ba.deleted_at IS NULL ${like ? 'AND ba.brand LIKE ?' : ''}
       GROUP BY TRIM(ba.brand)
    ) b GROUP BY LOWER(b.name) ORDER BY SUM(b.assets) > 0 DESC, LOWER(MIN(b.name)) LIMIT 500`,
  [user.tenantId, ...f.params, ...(like ? [like] : []), user.tenantId, ...(like ? [like] : [])]);
  return { items: rows.map((x) => ({ brand: x.brand, assets: Number(x.assets), projects: Number(x.projects), lastAt: x.last_at })), canUpload: r.upload };
}

const COLS = `ba.public_id, ba.brand, ba.category, ba.title, ba.description, ba.original_name, ba.mime_type, ba.size_bytes, ba.uploaded_at,
              ba.uploaded_by, u.name AS uploaded_by_name`;
const shape = (x, me, r) => ({ ...x, size_bytes: Number(x.size_bytes), downloadPath: `/brand-assets/${x.public_id}/download`,
  canEdit: r.manage || Number(x.uploaded_by) === Number(me) });

// GET /brands/assets?brand= : the files of one brand
async function assets(user, q = {}) {
  const r = await mustView(user);
  const brand = clean(q.brand);
  checker('brand').str(brand, 'brand', { required: true, max: 100 }).done();
  const rows = await select(`SELECT ${COLS} FROM brand_assets ba JOIN users u ON u.id = ba.uploaded_by
                              WHERE ba.tenant_id = ? AND ba.deleted_at IS NULL AND TRIM(ba.brand) = ?
                              ORDER BY FIELD(ba.category, ${CATEGORIES.map(() => '?').join(',')}), ba.title`, [user.tenantId, brand, ...CATEGORIES]);
  return { brand: rows[0] ? rows[0].brand : brand, items: rows.map((x) => shape(x, user.id, r)), canUpload: r.upload, categories: CATEGORIES };
}

function validate(b, { create }) {
  const v = checker('brand file');
  if (create) v.str(b.brand, 'brand', { required: true, max: 100 });
  v.str(b.title, 'title', { required: create, max: 150 }).str(b.description, 'description', { max: 500 })
    .oneOf(b.category, 'category', CATEGORIES, { required: create });
  v.done();
}

// POST /brands/assets (multipart: file + brand, category, title, description)
async function upload(user, file, b = {}) {
  let finalPath = null;
  try {
    await assertCanUpload(user);
    if (!b.title && file) b.title = path.parse(files.safeName(file.originalname)).name.slice(0, 150);
    validate(b, { create: true });
    const { ext, checksum } = await files.checkFile(user, file, {});
    return await tx(async (t) => {
      const publicId = crypto.randomUUID();
      const now = new Date();
      const key = path.posix.join(`t${user.tenantId}`, 'brands', String(now.getUTCFullYear()), String(now.getUTCMonth() + 1).padStart(2, '0'), `${publicId}.${ext}`);
      finalPath = path.join(env.uploadDir, key);
      await fsp.mkdir(path.dirname(finalPath), { recursive: true });
      await fsp.rename(file.path, finalPath).catch(async () => { await fsp.copyFile(file.path, finalPath); await files.unlinkQuiet(file.path); });
      // the same spelling as an existing brand (so "ABC" and "abc " stay one brand)
      const same = await one('SELECT brand FROM brand_assets WHERE tenant_id = ? AND TRIM(brand) = ? AND deleted_at IS NULL LIMIT 1', [user.tenantId, clean(b.brand)], t)
        || await one("SELECT TRIM(brand) AS brand FROM work_requests WHERE tenant_id = ? AND TRIM(brand) = ? AND deleted_at IS NULL LIMIT 1", [user.tenantId, clean(b.brand)], t);
      const row = {
        tenant_id: user.tenantId, public_id: publicId, brand: same ? same.brand : clean(b.brand), category: b.category, title: clean(b.title),
        description: clean(b.description) || null, original_name: files.safeName(file.originalname), storage_driver: 'local', storage_key: key,
        mime_type: files.MIME[ext] || 'application/octet-stream', size_bytes: file.size, checksum_sha256: checksum, uploaded_by: user.id,
      };
      const id = await insert('brand_assets', row, t);
      await audit.logEvent('BRAND_ASSET.UPLOADED', { entityType: 'brand_asset', entityId: id, entityPublicId: publicId, entityLabel: `${row.brand}: ${row.title}`.slice(0, 255),
        after: { brand: row.brand, category: row.category, title: row.title, name: row.original_name, size: row.size_bytes, mime: row.mime_type, sha256: checksum, ...(file.uploadSessionId ? { in_parts: true, upload_session_id: file.uploadSessionId } : {}) } }, t);
      return { publicId, brand: row.brand, category: row.category, title: row.title, name: row.original_name, downloadPath: `/brand-assets/${publicId}/download` };
    });
  } catch (e) {
    await files.unlinkQuiet(finalPath);
    await files.unlinkQuiet(file && file.path);
    throw e;
  }
}

async function load(user, publicId, t) {
  if (!/^[0-9a-f-]{36}$/i.test(String(publicId))) throw E.notFound('Brand file');
  const x = await one(`SELECT * FROM brand_assets WHERE public_id = ? AND tenant_id = ? AND deleted_at IS NULL${t ? ' FOR UPDATE' : ''}`, [publicId, user.tenantId], t);
  if (!x) throw E.notFound('Brand file');
  return x;
}
async function mustEdit(user, x) {
  const r = await mustView(user);
  if (!(r.manage || Number(x.uploaded_by) === Number(user.id))) {
    throw E.forbidden('Only the person who added this file, a manager or an admin can change it', { code: 'SECURITY.PERMISSION_DENIED',
      permissionCode: 'task.create', resourceType: 'brand_asset', resourceId: x.id });
  }
}

// PATCH /brand-assets/:publicId { title?, category?, description? }
async function update(user, publicId, b = {}) {
  validate(b, { create: false });
  return tx(async (t) => {
    const x = await load(user, publicId, t);
    await mustEdit(user, x);
    const next = {};
    if (b.title !== undefined && clean(b.title)) next.title = clean(b.title);
    if (b.category !== undefined) next.category = b.category;
    if (b.description !== undefined) next.description = clean(b.description) || null;
    const changed = Object.keys(next).filter((k) => String(next[k] ?? '') !== String(x[k] ?? ''));
    if (!changed.length) throw E.conflict('Nothing changed', 'NO_CHANGE');
    await exec(`UPDATE brand_assets SET ${changed.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...changed.map((k) => next[k]), x.id], t);
    await audit.logEvent('BRAND_ASSET.UPDATED', { entityType: 'brand_asset', entityId: x.id, entityPublicId: x.public_id, entityLabel: `${x.brand}: ${next.title || x.title}`.slice(0, 255),
      changedFields: changed, before: Object.fromEntries(changed.map((k) => [k, x[k]])), after: Object.fromEntries(changed.map((k) => [k, next[k]])) }, t);
    return { publicId: x.public_id, changed };
  });
}

// DELETE /brand-assets/:publicId { reason? }
async function remove(user, publicId, b = {}) {
  checker('request').str(b.reason, 'reason', { max: 255 }).done();
  return tx(async (t) => {
    const x = await load(user, publicId, t);
    await mustEdit(user, x);
    await exec('UPDATE brand_assets SET deleted_at = UTC_TIMESTAMP(3), deleted_by = ? WHERE id = ?', [user.id, x.id], t);
    await audit.logEvent('BRAND_ASSET.REMOVED', { entityType: 'brand_asset', entityId: x.id, entityPublicId: x.public_id, entityLabel: `${x.brand}: ${x.title}`.slice(0, 255),
      reason: clean(b.reason) || null, before: { brand: x.brand, category: x.category, title: x.title, name: x.original_name, sha256: x.checksum_sha256 } }, t);
    return { publicId: x.public_id, deleted: true };
  });
}

// GET /brand-assets/:publicId/download (?inline=1 = preview)
async function download(user, publicId, res, { inline = false } = {}) {
  const r = await rights(user);
  if (!r.view || !(await rbac.allows(user, 'attachment.download', null))) {
    throw E.forbidden('You do not have permission: attachment.download', { code: 'SECURITY.PERMISSION_DENIED', permissionCode: 'attachment.download' });
  }
  const x = await load(user, publicId);
  const file = files.storedPath(x.storage_key, 'brand_asset', x.id);
  await files.sendFile(res, { file, row: x, inline, resourceType: 'brand_asset', log: {} });
}

module.exports = { CATEGORIES, brands, assets, upload, update, remove, download, assertCanUpload };
