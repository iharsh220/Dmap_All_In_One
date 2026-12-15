'use strict';
/*
 * Item 84 (user 2026-12-15): comments pinned on an image ("make the logo bigger").
 *  - only image files (png, jpg, jpeg, gif, webp); x / y are % of the image, so a pin stays in place at any size;
 *  - who sees the pins: whoever may see the file; internal pins (creative side only) never reach the PMT side;
 *  - who adds: whoever may comment on the task / project (comment.create);
 *  - done / open again: anyone who may add pins; remove: the author, or a comment moderator;
 *  - a new pin rings the bell of the other people (no email: ANNOTATION.CREATED is bell only).
 * Events: ANNOTATION.CREATED / RESOLVED / REOPENED / DELETED.
 */
const crypto = require('crypto');
const path = require('path');
const { one, select, exec, insert, tx } = require('../utils/db');
const { E } = require('../utils/errors');
const { checker } = require('../utils/validate');
const rbac = require('./rbac.service');
const wrs = require('./workRequest.service');
const audit = require('./audit.service');
const notify = require('./notify.service');
const accessOf = require('./collabAccess.service');
const files = require('./attachment.service');

const IMAGES = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);
const MAX_BODY = 1000;
const isImage = (name) => IMAGES.has(path.extname(String(name || '')).slice(1).toLowerCase());
const SIDE = { pmt: 'pmt', manager: 'manager', artist: 'artist', admin: 'admin' };

async function canComment(user, att, t) {
  try { await accessOf.resolve(user, 'comment.create', { workRequestId: att.work_request_id, taskId: att.task_id }, { t }); return true; } catch (_) { return false; }
}
const canModerate = (user, wr, t) => rbac.allows(user, 'comment.moderate', wrs.scopeOf(wr), t);

function shape(r, { me, hide, mod }) {
  const anon = hide && r.author_side === 'artist';
  return {
    publicId: r.public_id, pinNo: Number(r.pin_no), x: Number(r.x_pct), y: Number(r.y_pct), body: r.body, visibility: r.visibility,
    author: { id: anon ? null : r.created_by, name: anon ? rbac.CREATIVE_TEAM : r.author_name, side: r.author_side },
    createdAt: r.created_at, resolved: Boolean(r.resolved_at), resolvedAt: r.resolved_at,
    resolvedBy: r.resolved_at ? (hide && r.resolver_side === 'artist' ? rbac.CREATIVE_TEAM : r.resolver_name) : null,
    canDelete: Number(r.created_by) === Number(me) || mod,
  };
}

// GET /attachments/:publicId/annotations
async function list(user, publicId) {
  const { att, a } = await files.load(user, publicId, 'attachment.view');
  if (!isImage(att.original_name)) return { image: false, items: [], canAdd: false, canInternal: false };
  const rows = await select(`SELECT n.*, u.name AS author_name, ru.name AS resolver_name,
                                    CASE WHEN EXISTS (SELECT 1 FROM user_role_scopes g JOIN roles r ON r.id = g.role_id
                                                       WHERE g.user_id = n.resolved_by AND r.code = 'ARTIST' AND g.revoked_at IS NULL)
                                         THEN 'artist' ELSE NULL END AS resolver_side
                               FROM file_annotations n JOIN users u ON u.id = n.created_by LEFT JOIN users ru ON ru.id = n.resolved_by
                              WHERE n.attachment_id = ? AND n.deleted_at IS NULL${a.creative ? '' : " AND n.visibility = 'all_parties'"}
                              ORDER BY n.pin_no`, [att.id]);
  const hide = !a.creative && (await rbac.hidesArtists(user));
  const mod = await canModerate(user, a.wr);
  const canAdd = !att.expired_at && (await canComment(user, att));
  return { image: true, items: rows.map((r) => shape(r, { me: user.id, hide, mod })), canAdd, canInternal: Boolean(a.creative && canAdd) };
}

// POST /attachments/:publicId/annotations { x, y, body, visibility? }
async function create(user, publicId, b = {}) {
  const v = checker('pin');
  v.str(b.body, 'body', { required: true, max: MAX_BODY }).oneOf(b.visibility, 'visibility', ['all_parties', 'internal']);
  for (const k of ['x', 'y']) {
    const n = Number(b[k]);
    v.need(b[k] !== undefined && b[k] !== null && b[k] !== '' && Number.isFinite(n) && n >= 0 && n <= 100, `${k} must be a number from 0 to 100 (% of the image)`);
  }
  v.done();
  return tx(async (t) => {
    const { att, a: seen } = await files.load(user, publicId, 'attachment.view', t); // FOR UPDATE: pin numbers stay in order
    if (!isImage(att.original_name)) throw E.badRequest('Invalid pin', ['Pins can only be put on an image (PNG, JPG, GIF, WEBP)']);
    if (att.expired_at) throw E.conflict('This file has expired', 'FILE_EXPIRED');
    const a = await accessOf.resolve(user, 'comment.create', { workRequestId: att.work_request_id, taskId: att.task_id }, { t, resourceType: 'attachment' });
    const visibility = b.visibility || 'all_parties';
    if (visibility === 'internal' && !seen.creative) throw E.forbidden('Only the creative team can add internal pins', { code: 'SECURITY.PERMISSION_DENIED', permissionCode: 'comment.view_internal' });
    const last = await one('SELECT COALESCE(MAX(pin_no), 0) AS n FROM file_annotations WHERE attachment_id = ?', [att.id], t);
    const row = {
      tenant_id: user.tenantId, public_id: crypto.randomUUID(), attachment_id: att.id, work_request_id: att.work_request_id, task_id: att.task_id,
      pin_no: Number(last.n) + 1, x_pct: Math.round(Number(b.x) * 1000) / 1000, y_pct: Math.round(Number(b.y) * 1000) / 1000,
      body: String(b.body).trim(), visibility, author_side: SIDE[a.side] || (a.creative ? 'manager' : 'pmt'), created_by: user.id,
    };
    const id = await insert('file_annotations', row, t);
    await audit.logEvent('ANNOTATION.CREATED', { roleCode: a.grant.role_code, scopeType: a.grant.scope_type, scopeId: a.grant.scope_id,
      entityType: 'file_annotation', entityId: id, entityPublicId: row.public_id, entityLabel: `${att.original_name} #${row.pin_no}`.slice(0, 255),
      workRequestId: att.work_request_id, taskId: att.task_id, divisionId: a.wr.handling_division_id,
      after: { attachment_id: att.id, pin_no: row.pin_no, x: row.x_pct, y: row.y_pct, visibility, length: row.body.length } }, t);

    // the bell of: the file's uploader, earlier pin authors on this file, and the other parties of the task / project
    const ids = new Set(await notify.recipients('all_parties', { workRequest: a.wr, task: a.task }, t));
    if (att.uploaded_by) ids.add(Number(att.uploaded_by));
    (await select('SELECT DISTINCT created_by FROM file_annotations WHERE attachment_id = ? AND deleted_at IS NULL', [att.id], t)).forEach((r) => ids.add(Number(r.created_by)));
    let to = [...ids].filter((u) => u !== Number(user.id));
    if (visibility === 'internal' || !(att.shared_with_pmt || att.uploader_side === 'pmt')) { // the PMT side cannot see it: not told
      const pmtSide = new Set(await notify.recipients('pmt', { workRequest: a.wr, task: a.task }, t));
      to = to.filter((u) => !pmtSide.has(u));
    }
    await notify.toUsers(t, { tenantId: user.tenantId, actorId: user.id, userIds: to, eventCode: 'ANNOTATION.CREATED', entityType: 'file_annotation',
      entityId: id, version: 1, workRequest: a.wr, task: a.task,
      // the PMT never sees artist names (user 2026-12-08): an artist's pin is from "The creative team"
      title: `${row.author_side === 'artist' && to.length ? 'The creative team' : (user.name || 'Someone')} pinned a comment on ${att.original_name}`.slice(0, 255),
      body: row.body.slice(0, 500),
      linkPath: a.task ? `/tasks/${a.task.id}#files` : `/work-requests/${a.wr.id}#files` });
    return { publicId: row.public_id, pinNo: row.pin_no, visibility };
  });
}

async function loadPin(user, pinId, t) {
  if (!/^[0-9a-f-]{36}$/i.test(String(pinId))) throw E.notFound('Pin');
  const n = await one(`SELECT n.*, a.public_id AS file_public_id FROM file_annotations n JOIN attachments a ON a.id = n.attachment_id
                        WHERE n.public_id = ? AND n.tenant_id = ? AND n.deleted_at IS NULL FOR UPDATE`, [pinId, user.tenantId], t);
  if (!n) throw E.notFound('Pin');
  const { att, a } = await files.load(user, n.file_public_id, 'attachment.view', t);
  if (n.visibility === 'internal' && !a.creative) throw E.notFound('Pin');
  return { n, att, a };
}

// POST /annotations/:pinId/resolve | /reopen
async function setResolved(user, pinId, on) {
  return tx(async (t) => {
    const { n, att } = await loadPin(user, pinId, t);
    const a = await accessOf.resolve(user, 'comment.create', { workRequestId: att.work_request_id, taskId: att.task_id }, { t, resourceType: 'attachment' });
    if (Boolean(n.resolved_at) === on) throw E.conflict(on ? 'Already marked done' : 'This pin is open', 'NO_CHANGE');
    await exec('UPDATE file_annotations SET resolved_at = ?, resolved_by = ? WHERE id = ?', [on ? new Date() : null, on ? user.id : null, n.id], t);
    await audit.logEvent(on ? 'ANNOTATION.RESOLVED' : 'ANNOTATION.REOPENED', { roleCode: a.grant.role_code, entityType: 'file_annotation', entityId: n.id,
      entityPublicId: n.public_id, entityLabel: `${att.original_name} #${n.pin_no}`.slice(0, 255), workRequestId: att.work_request_id, taskId: att.task_id,
      divisionId: a.wr.handling_division_id, changedFields: ['resolved'], before: { resolved: !on }, after: { resolved: on } }, t);
    return { publicId: n.public_id, resolved: on };
  });
}

// DELETE /annotations/:pinId : the author, or a comment moderator
async function remove(user, pinId) {
  return tx(async (t) => {
    const { n, att, a } = await loadPin(user, pinId, t);
    const own = Number(n.created_by) === Number(user.id);
    if (!own && !(await canModerate(user, a.wr, t))) {
      throw E.forbidden('Only the person who added this pin can remove it', { code: 'SECURITY.PERMISSION_DENIED', permissionCode: 'comment.moderate',
        resourceType: 'file_annotation', resourceId: n.id });
    }
    await exec('UPDATE file_annotations SET deleted_at = UTC_TIMESTAMP(3), deleted_by = ? WHERE id = ?', [user.id, n.id], t);
    await audit.logEvent('ANNOTATION.DELETED', { roleCode: a.grant.role_code, entityType: 'file_annotation', entityId: n.id, entityPublicId: n.public_id,
      entityLabel: `${att.original_name} #${n.pin_no}`.slice(0, 255), workRequestId: att.work_request_id, taskId: att.task_id,
      divisionId: a.wr.handling_division_id, before: { pin_no: n.pin_no, body: n.body, by_author: own } }, t);
    return { publicId: n.public_id, deleted: true };
  });
}

// pin counts per file, for the file lists (open pins the user can see)
async function countsFor(attachmentIds, creative) {
  if (!attachmentIds.length) return {};
  const rows = await select(`SELECT attachment_id, COUNT(*) AS n, SUM(resolved_at IS NULL) AS open FROM file_annotations
                              WHERE attachment_id IN (${attachmentIds.map(() => '?').join(',')}) AND deleted_at IS NULL
                                ${creative ? '' : "AND visibility = 'all_parties'"} GROUP BY attachment_id`, attachmentIds);
  return Object.fromEntries(rows.map((r) => [Number(r.attachment_id), { pins: Number(r.n), openPins: Number(r.open) }]));
}

module.exports = { list, create, setResolved, remove, countsFor, isImage };
