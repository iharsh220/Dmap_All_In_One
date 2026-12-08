// Action bar for a work request / task: the buttons come from the workflow catalogue
// (GET /workflow) filtered by my permissions; the server still checks scope.
// Each action that needs more input (reason, artist, files…) opens a small dialog.
import { h, icon } from '../assets/js/core/dom.js';
import { post, get, idemKey } from '../assets/js/core/api.js';
import { transitionsFrom, refreshSummary, session } from '../assets/js/core/session.js';
import { modal, toast, field } from '../assets/js/core/ui.js';
import { fileDrop, uploadFiles } from './files.js';

// label, style, main = "this is real work for me" (hold / cancel / reassign are side actions)
const META = {
  work_request: {
    submit_draft: ['Send request', 'primary', 1], accept: ['Accept request', 'success', 1], resubmit: ['Send again', 'primary', 1],
    defer: ['Send back for details', 'warn', 1], reject: ['Reject', 'danger', 1], cancel: ['Cancel request', 'danger', 0],
  },
  task: {
    assign: ['Assign artist', 'primary', 1], assign_change: ['Assign change', 'primary', 1], accept_change: ['Accept change', 'success', 1],
    artist_accept: ['Accept task', 'success', 1], artist_decline: ['Decline', 'danger', 1], start: ['Start work', 'primary', 1],
    submit: ['Submit work', 'primary', 1], manager_approve: ['Approve', 'success', 1], manager_reject: ['Send back for rework', 'warn', 1],
    pmt_approve: ['Approve (final)', 'success', 1], pmt_request_changes: ['Ask for changes', 'warn', 1],
    post_completion_change: ['Ask for changes (reopen)', 'warn', 1], reassign: ['Change artist', 'secondary', 0],
    hold: ['Put on hold', 'secondary', 0], resume: ['Resume', 'primary', 1], cancel: ['Cancel task', 'danger', 0],
    withdraw_change: ['Take back this change', 'secondary', 0],
  },
};
const ARTIST_ONLY = ['artist_accept', 'artist_decline', 'start', 'submit'];
const WAITING = { pmt: 'the requester (PMT)', manager: 'the manager', artist: 'the artist', none: '' };

/*
 * actionBar({ entity, row, isAssignee, workRequestId, onDone })
 * row = the record (id, status, row_version); for tasks pass isAssignee (current artist = me)
 */
export function actionBar({ entity, row, isAssignee = false, workRequestId, onDone }) {
  let list = transitionsFrom(entity, row.status);
  // dedupe codes (resume has one row per target state)
  list = list.filter((t, i) => list.findIndex((x) => x.transition_code === t.transition_code) === i);
  if (entity === 'task') list = list.filter((t) => (ARTIST_ONLY.includes(t.transition_code) ? isAssignee : true));
  const meta = META[entity];
  list = list.filter((t) => meta[t.transition_code]);
  const main = list.filter((t) => meta[t.transition_code][2]);
  const side = list.filter((t) => !meta[t.transition_code][2]);
  const st = (session.workflow.states || []).find((s) => s.entity_type === entity && s.code === row.status) || {};

  if (!list.length) {
    const who = WAITING[st.waiting_on] || '';
    if (st.is_terminal) return h('div.action-bar.calm', h('div.msg', icon('checkCircle'), `This ${entity === 'task' ? 'task' : 'request'} is ${String(st.label || row.status).toLowerCase()}.`));
    return h('div.action-bar.calm', h('div.msg', icon('clock'), who ? `Waiting for ${who}. Nothing to do for you now.` : 'Nothing to do for you now.'));
  }
  const btn = (t) => {
    const [label, kind] = meta[t.transition_code];
    const b = h('button.btn', { type: 'button', class: `btn-${kind}` }, label);
    b.addEventListener('click', () => run(entity, row, t, { workRequestId, onDone }));
    return b;
  };
  return h('div.action-bar', { class: main.length ? '' : 'calm' },
    h('div.msg', main.length ? [icon('flag'), 'Your turn'] : [icon('info'), 'Options']),
    main.map(btn), side.map(btn));
}

async function run(entity, row, t, { workRequestId, onDone }) {
  const code = t.transition_code;
  const base = entity === 'task' ? `/tasks/${row.id}` : `/work-requests/${row.id}`;
  const send = async (extra = {}) => {
    const res = await post(`${base}/transitions/${code}`, { rowVersion: row.row_version, ...extra },
      code === 'submit' ? { headers: { 'Idempotency-Key': idemKey() } } : undefined);
    toast(`${META[entity][code][0]}: done`);
    refreshSummary();
    if (onDone) await onDone(res);
    return res;
  };
  const [label, kind] = META[entity][code];
  const dlg = (body, collect, okLabel = label) => modal({ title: label, body,
    actions: [{ label: 'Cancel' }, { label: okLabel, kind: kind === 'secondary' ? 'primary' : kind, onClick: async () => { const x = await collect(); if (x === false) return false; await send(x); return true; } }] });
  const reasonBox = (ph, required = Boolean(t.requires_reason)) => {
    const ta = h('textarea.textarea', { rows: '3', placeholder: ph });
    return { el: field(required ? 'Reason' : 'Note (optional)', ta, { required }), get: () => ta.value.trim(), ta, required };
  };
  const needReason = (r) => { if (r.required && !r.get()) { r.ta.setAttribute('aria-invalid', 'true'); r.ta.focus(); return false; } return true; };

  // ---- dialogs per action
  if (['assign', 'reassign', 'assign_change'].includes(code)) {
    const picker = await peoplePicker(workRequestId);
    const r = code === 'reassign' ? reasonBox('Why change the artist?') : null;
    return dlg(h('div.stack', picker.el, r ? r.el : null), () => {
      if (!picker.value()) { toast('Choose an artist', 'err'); return false; }
      if (r && !needReason(r)) return false;
      return { assigneeUserId: picker.value(), reason: r ? r.get() : undefined };
    });
  }
  if (code === 'submit') {
    const note = h('textarea.textarea', { rows: '3', placeholder: 'What did you deliver? Anything the reviewer should know?' });
    const link = h('input.input', { type: 'url', placeholder: 'https://… (optional: Drive / Figma / video link)' });
    const files = []; const fl = h('div.files');
    const paint = () => fl.replaceChildren(...files.map((f, i) => h('div.file', h('div.ico', icon('file')), h('div.nm', f.name),
      h('button.icon-btn', { type: 'button', 'aria-label': 'Remove', onclick: () => { files.splice(i, 1); paint(); } }, icon('x')))));
    return modal({ title: 'Submit work', wide: true,
      body: h('div.stack', field('Note for the reviewer', note), field('Link', link), h('div.field', h('span.label', 'Files'), fileDrop((f) => { files.push(...f); paint(); }), fl)),
      actions: [{ label: 'Cancel' }, { label: 'Submit for review', kind: 'primary', onClick: async () => {
        if (!note.value.trim() && !link.value.trim() && !files.length) { toast('Add a note, a link or a file', 'err'); return false; }
        const res = await post(`${base}/transitions/submit`, { rowVersion: row.row_version, comment: note.value.trim() || undefined, link: link.value.trim() || undefined },
          { headers: { 'Idempotency-Key': idemKey() } });
        if (files.length) await uploadFiles(`${base}/attachments`, files, { purpose: 'submission', submissionId: res.submissionId });
        toast(`Submitted ${res.versionLabel || ''} for review`);
        refreshSummary();
        if (onDone) await onDone(res);
        return true;
      } }] });
  }
  if (code === 'defer') {
    const why = h('select.select', h('option', { value: 'insufficient_details' }, 'Details are missing'),
      h('option', { value: 'incorrect_request_type' }, 'Wrong kind of work selected'), h('option', { value: 'other' }, 'Other'));
    const r = reasonBox('What should the requester add or fix?');
    return dlg(h('div.stack', field('Why', why), r.el), () => (needReason(r) ? { deferReason: why.value, reason: r.get() } : false), 'Send back');
  }
  if (code === 'pmt_request_changes' || code === 'post_completion_change') {
    const r = reasonBox('What should change? Be specific: text, colours, sizes…', true);
    const dl = h('input.input', { type: 'date', min: new Date().toISOString().slice(0, 10) });
    let types = [];
    try { types = (await get('/reference/change-types')).items; } catch (_) { /* optional */ }
    const chips = h('div.segmented', { style: { display: 'flex' } }, types.map((c) => h('label', h('input', { type: 'checkbox', value: String(c.id) }), h('span', c.name))));
    return dlg(h('div.stack', r.el, types.length ? h('div.field', h('span.label', 'Kind of change'), chips) : null, field('New deadline (optional)', dl)), () => {
      if (!needReason(r)) return false;
      const ids = [...chips.querySelectorAll('input:checked')].map((i) => Number(i.value));
      return { reason: r.get(), deadline: dl.value || undefined, changeTypeIds: ids.length ? ids : undefined };
    }, 'Send changes');
  }
  if (t.requires_reason) {
    const r = reasonBox('Write the reason…');
    return dlg(r.el, () => (needReason(r) ? { reason: r.get() } : false));
  }
  // simple confirm for the rest (accept, start, approve…): one tap
  if (['accept', 'artist_accept', 'start', 'manager_approve', 'accept_change', 'resume', 'submit_draft', 'resubmit'].includes(code)) {
    try { await send(); } catch (e) { toast(e.message, 'err'); }
    return undefined;
  }
  return dlg(h('p.muted', 'Are you sure?'), () => ({}));
}

// artists who may take the task, least busy first
async function peoplePicker(workRequestId) {
  const box = h('div.people', { role: 'radiogroup', 'aria-label': 'Artist' }, h('div.center', h('div.spinner')));
  let chosen = null;
  const el = h('div.field', h('span.label', 'Choose the artist'), box);
  try {
    const { items } = await get(`/work-requests/${workRequestId}/assignees`);
    box.replaceChildren(...(items.length ? items.map((p) => {
      const r = h('input', { type: 'radio', name: 'artist', value: String(p.id) });
      r.addEventListener('change', () => { chosen = p.id; });
      const lv = p.open_tasks >= 6 ? 'high' : p.open_tasks >= 3 ? 'mid' : '';
      return h('label.person', r, h('span.nm', p.name), h('span.load', { class: lv }, `${p.open_tasks} open`));
    }) : [h('p.muted', 'No artist has access to this team. Ask your admin.')]));
  } catch (e) { box.replaceChildren(h('p.muted', e.message)); }
  return { el, value: () => chosen };
}
