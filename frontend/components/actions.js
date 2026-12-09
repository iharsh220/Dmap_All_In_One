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
    hold: ['Put project on hold', 'secondary', 0], resume: ['Resume project', 'primary', 1], keep_hold: ['Keep on hold', 'secondary', 0], // item 45
  },
  task: {
    assign: ['Assign artist', 'primary', 1], assign_change: ['Assign change', 'primary', 1], accept_change: ['Accept change', 'success', 1],
    artist_accept: ['Accept task', 'success', 1], artist_decline: ['Decline', 'danger', 1], start: ['Start work', 'primary', 1],
    submit: ['Submit work', 'primary', 1], manager_approve: ['Approve', 'success', 1], manager_reject: ['Send back for rework', 'warn', 1],
    pmt_approve: ['Approve (final)', 'success', 1], pmt_request_changes: ['Ask for changes', 'warn', 1],
    post_completion_change: ['Ask for changes (reopen)', 'warn', 1], reassign: ['Change artist', 'secondary', 0],
    hold: ['Put on hold', 'secondary', 0], resume: ['Resume', 'primary', 1], keep_hold: ['Keep on hold', 'secondary', 0], cancel: ['Cancel task', 'danger', 0],
    withdraw_change: ['Take back this change', 'secondary', 0],
    delegate: ['Give to another team', 'secondary', 0], give_back: ['Give back to project team', 'secondary', 0],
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
  if (entity === 'task' && row.can_delegate !== undefined) { // item 26: project side vs the task's own side
    const TASK_SIDE = ['assign', 'reassign', 'assign_change', 'accept_change', 'hold', 'resume', 'keep_hold'];
    list = list.filter((t) => (t.transition_code === 'delegate' ? row.can_delegate
      : t.transition_code === 'give_back' ? row.delegated
        : TASK_SIDE.includes(t.transition_code) ? row.can_assign : true));
  }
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
    const picker = await peoplePicker(workRequestId, { taskId: entity === 'task' ? row.id : null, code });
    const r = code === 'reassign' ? reasonBox('Why change the artist?') : null;
    return dlg(h('div.stack', picker.el, r ? r.el : null), () => {
      if (!picker.value()) { toast('Choose an artist', 'err'); return false; }
      if (r && !needReason(r)) return false;
      return { assigneeUserId: picker.value(), reason: r ? r.get() : undefined };
    });
  }
  if (code === 'submit') {
    // item 29: the team's numbers (legacy submit form per division)
    let form = null;
    try { form = await get(`/tasks/${row.id}/submit-form`); } catch (_) { /* the rest still works */ }
    const num = (ph) => h('input.input', { type: 'number', min: '0', step: '1', inputmode: 'numeric', placeholder: ph || '0' });
    const qty = form ? num() : null;
    const fieldInputs = form ? form.fields.map((f) => ({ f, el: num() })) : [];
    const checkInputs = form ? form.checks.map((c) => {
      const cb = h('input', { type: 'checkbox' }); const cnt = c.count ? num() : null;
      const wrap = h('div.sf-count.hidden', cnt ? field(c.count.label, cnt) : null);
      cb.addEventListener('change', () => wrap.classList.toggle('hidden', !cb.checked || !cnt));
      return { c, cb, cnt, el: h('div.sf-check', h('label.sf-tick', cb, h('span', c.label)), wrap) };
    }) : [];
    const groups = [...new Set(fieldInputs.filter((x) => x.f.group).map((x) => x.f.group))];
    const teamBox = form ? h('div.sf-team',
      h('div.label', `Numbers for ${form.division || 'this team'}`),
      h('div.sf-grid', field(form.quantity.label, qty, { required: true }),
        ...fieldInputs.filter((x) => !x.f.group).map((x) => field(x.f.label, x.el)),
        ...groups.map((g) => h('div.field', h('span.label', g), h('div.sf-dur', ...fieldInputs.filter((x) => x.f.group === g).map((x) => h('label.sf-unit', x.el, h('span', x.f.label))))))),
      checkInputs.length ? h('div.sf-checks', checkInputs.map((x) => x.el)) : null) : null;
    const collectTeam = () => {
      if (!form) return {};
      if (qty.value === '' || Number(qty.value) < 0) { qty.setAttribute('aria-invalid', 'true'); qty.focus(); toast(`Enter ${form.quantity.label}`, 'err'); return false; }
      const metrics = {};
      for (const x of fieldInputs) if (x.el.value !== '') metrics[x.f.code] = Number(x.el.value);
      for (const x of checkInputs) {
        if (!x.cb.checked) continue;
        if (x.c.code) metrics[x.c.code] = true;
        if (x.cnt && x.cnt.value !== '') metrics[x.c.count.code] = Number(x.cnt.value);
      }
      return { quantity: Number(qty.value), metrics };
    };
    const note = h('textarea.textarea', { rows: '3', placeholder: 'What did you deliver? Anything the reviewer should know?' });
    const link = h('input.input', { type: 'url', placeholder: 'https://… (optional: Drive / Figma / video link)' });
    const files = []; const fl = h('div.files');
    const paint = () => fl.replaceChildren(...files.map((f, i) => h('div.file', h('div.ico', icon('file')), h('div.nm', f.name),
      h('button.icon-btn', { type: 'button', 'aria-label': 'Remove', onclick: () => { files.splice(i, 1); paint(); } }, icon('x')))));
    return modal({ title: 'Submit work', wide: true,
      body: h('div.stack', teamBox, field('Note for the reviewer', note), field('Link', link), h('div.field', h('span.label', 'Files'), fileDrop((f) => { files.push(...f); paint(); }), fl)),
      actions: [{ label: 'Cancel' }, { label: 'Submit for review', kind: 'primary', onClick: async () => {
        if (!note.value.trim() && !link.value.trim() && !files.length) { toast('Add a note, a link or a file', 'err'); return false; }
        const team = collectTeam(); if (team === false) return false;
        const res = await post(`${base}/transitions/submit`, { rowVersion: row.row_version, comment: note.value.trim() || undefined, link: link.value.trim() || undefined, ...team },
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
  if (code === 'manager_approve') return forwardDialog(row, label, send);
  if (code === 'delegate') { // item 26: pick a manager of another division (task manager)
    const pk = await managerPicker(workRequestId);
    const r = reasonBox('Anything the other team should know? (optional)', false);
    return dlg(h('div.stack', pk.el, r.el), () => {
      if (!pk.value()) { toast('Choose a manager', 'err'); return false; }
      return { managerUserId: pk.value().id, divisionId: pk.value().division_id, reason: r.get() || undefined };
    }, 'Give the task');
  }
  if (code === 'give_back') {
    const r = reasonBox('Why give it back? (optional)', false);
    return dlg(h('div.stack', h('p.muted', 'The task goes back to the project team. Its current artist (if any) is taken off; the project manager assigns it again.'), r.el),
      () => ({ reason: r.get() || undefined }), 'Give back');
  }
  if (code === 'artist_accept' && row.deadline) { // item 29 (legacy): the artist says when they start
    const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    const dl = String(row.deadline).slice(0, 10);
    const sd = h('input.input', { type: 'date', min: today, max: dl, value: row.start_date && String(row.start_date).slice(0, 10) >= today ? String(row.start_date).slice(0, 10) : today });
    const hint = h('div.small.muted', `A working day (Monday to Friday) between today and the deadline (${dl}).`);
    return dlg(h('div.stack', field('When will you start?', sd, { required: true }), hint), () => {
      const v = sd.value; const wd = v ? new Date(`${v}T00:00:00Z`).getUTCDay() : -1;
      if (!v || v < today || v > dl) { toast(`Pick a date from today to ${dl}`, 'err'); return false; }
      if (wd === 0 || wd === 6) { toast('Pick a working day (Monday to Friday)', 'err'); return false; }
      return { startDate: v };
    }, 'Accept task');
  }
  if (['accept', 'artist_accept', 'start', 'accept_change', 'resume', 'submit_draft', 'resubmit'].includes(code)) {
    try { await send(); } catch (e) { toast(e.message, 'err'); }
    return undefined;
  }
  return dlg(h('p.muted', 'Are you sure?'), () => ({}));
}

// item 25 (user 2026-12-08): the outputs of a task's latest submission as tick boxes (files, link, note),
// all ticked to start with. Used by the single Approve window and by "Approve & send" for many tasks.
export async function outputPicker(taskId, { onChange } = {}) {
  const [task, att] = await Promise.all([get(`/tasks/${taskId}`), get(`/tasks/${taskId}/attachments`)]);
  const sub = (task.submissions || []).find((x) => Number(x.id) === Number(task.current_submission_id)) || (task.submissions || []).slice(-1)[0] || {};
  const mine = (att.items || []).filter((f) => sub.id && Number(f.submission_id) === Number(sub.id));
  const box = (txt, sub2, extra = {}) => {
    const c = h('input', { type: 'checkbox', checked: true, ...extra });
    return { c, el: h('label.out-pick', c, h('span.op-txt', h('span.op-nm', txt), sub2 ? h('span.op-sub', sub2) : null)) };
  };
  const fileBoxes = mine.map((f) => ({ f, ...box(f.original_name, `${Math.max(1, Math.round((f.size_bytes || 0) / 1024))} KB`, { value: String(f.id) }) }));
  const linkBox = sub.link ? box('Link', sub.link) : null;
  const noteBox = sub.comments ? box('Artist\'s note', String(sub.comments).slice(0, 140)) : null;
  const all = fileBoxes.length + (linkBox ? 1 : 0) + (noteBox ? 1 : 0);
  const count = h('div.small.muted.op-count');
  const picked = () => fileBoxes.filter((b) => b.c.checked).length + (linkBox && linkBox.c.checked ? 1 : 0) + (noteBox && noteBox.c.checked ? 1 : 0);
  const recount = () => {
    const n = picked();
    count.textContent = n === all ? 'The requester gets everything.' : n ? `The requester gets ${n} of ${all}. The rest stays with the creative team.` : 'Choose at least one.';
    if (onChange) onChange();
  };
  [...fileBoxes, linkBox, noteBox].filter(Boolean).forEach((b) => b.c.addEventListener('change', recount));
  recount();
  // item 49: the team can give the raw (source) file; the requester is asked if they want it
  const rawBox = h('input', { type: 'checkbox' });
  const rawEl = h('label.out-pick.raw-pick', rawBox, h('span.op-txt', h('span.op-nm', 'Raw file available'),
    h('span.op-sub', 'The requester is asked if they want the source file (PSD, AI, open files…). The task stays approved.')));
  const el = h('div.stack.op-wrap',
    fileBoxes.length ? h('div.field', h('span.label', `Files (${fileBoxes.length})`), h('div.out-picks', fileBoxes.map((b) => b.el))) : null,
    linkBox || noteBox ? h('div.field', h('span.label', 'Other'), h('div.out-picks', [linkBox, noteBox].filter(Boolean).map((b) => b.el))) : null,
    all ? count : h('p.small.muted', 'Nothing attached to this version.'),
    h('div.field', h('span.label', 'Raw file'), h('div.out-picks', rawEl)));
  return {
    el, task, empty: all === 0, picked, raw: () => rawBox.checked,
    share: () => ({ fileIds: fileBoxes.filter((b) => b.c.checked).map((b) => b.f.id), link: Boolean(linkBox && linkBox.c.checked), note: Boolean(noteBox && noteBox.c.checked) }),
  };
}

async function forwardDialog(row, label, send) {
  let pk;
  try { pk = await outputPicker(row.id); } catch (e) { toast(e.message, 'err'); return undefined; }
  const body = h('div.stack', h('p.muted', pk.empty ? 'Nothing is attached to this version. Approve and send it to the requester.'
    : 'Choose what the requester (PMT) gets. Anything not ticked stays inside the creative team.'), pk.el);
  return modal({ title: `${label} and send to requester`, body, wide: true,
    actions: [{ label: 'Cancel' }, { label: 'Approve & send', kind: 'success', onClick: async () => {
      if (!pk.empty && !pk.picked()) { toast('Choose at least one output for the requester', 'err'); return false; }
      await send({ ...(pk.empty ? {} : { share: pk.share() }), ...(pk.raw() ? { rawAvailable: true } : {}) });
      return true;
    } }] });
}

// item 26: managers of the other divisions (grouped by division), least busy first, leave marked
async function managerPicker(workRequestId) {
  const box = h('div.people', { role: 'radiogroup', 'aria-label': 'Manager' }, h('div.center', h('div.spinner')));
  let chosen = null;
  const el = h('div.field', h('span.label', 'Give the task to'),
    h('div.small.muted', 'A manager of another team. They become the task manager and give it to one of their artists. You can still see it and approve it.'), box);
  try {
    const { items } = await get(`/work-requests/${workRequestId}/task-managers`);
    const groups = [...new Set(items.map((m) => m.division))];
    box.replaceChildren(...(items.length ? groups.flatMap((g) => [h('div.label.mp-div', g), ...items.filter((m) => m.division === g).map((m) => {
      const r = h('input', { type: 'radio', name: 'mgr', value: `${m.id}:${m.division_id}` });
      r.addEventListener('change', () => { chosen = m; });
      return h('label.person', { class: m.on_leave ? 'on-leave' : '' }, r,
        h('span.nm', m.name, m.on_leave ? h('span.ptag.t-leave', 'On leave today') : null),
        h('span.load', `${m.open_tasks} open`));
    })]) : [h('p.muted', 'No manager of another team found. Ask your admin.')]));
  } catch (e) { box.replaceChildren(h('p.muted', e.message)); }
  return { el, value: () => chosen };
}

// artists who may take the task, least busy first
// artist picker (user 2026-12-08): who did this task before comes first ("Worked on this task"), who has it now and
// who is on leave today are marked, each person shows their open work so the manager picks someone free
async function peoplePicker(workRequestId, { taskId = null, code = 'assign' } = {}) {
  const box = h('div.people', { role: 'radiogroup', 'aria-label': 'Artist' }, h('div.center', h('div.spinner')));
  let chosen = null;
  const title = code === 'assign_change' ? 'Give the changes to' : code === 'reassign' ? 'Move the task to' : 'Choose the artist';
  const hint = h('div.small.muted');
  const el = h('div.field', h('span.label', title), hint, box);
  try {
    const { items } = await get(`/work-requests/${workRequestId}/assignees${taskId ? `?taskId=${encodeURIComponent(taskId)}` : ''}`);
    const before = items.filter((p) => p.worked_on).map((p) => p.name);
    if (code === 'assign_change' && before.length) {
      hint.textContent = `First done by ${before.join(', ')}. If they are not free, give it to someone else: both will see the full task.`;
    }
    box.replaceChildren(...(items.length ? items.map((p) => {
      const r = h('input', { type: 'radio', name: 'artist', value: String(p.id), disabled: p.has_it_now && code === 'reassign' });
      r.addEventListener('change', () => { chosen = p.id; });
      const lv = p.open_tasks >= 6 ? 'high' : p.open_tasks >= 3 ? 'mid' : '';
      return h('label.person', { class: `${p.on_leave ? 'on-leave' : ''}${p.has_it_now ? ' has-it' : ''}` }, r,
        h('span.nm', p.name,
          p.has_it_now ? h('span.ptag.t-now', 'Has it now') : p.worked_on ? h('span.ptag.t-before', 'Worked on this task') : null,
          p.on_leave ? h('span.ptag.t-leave', 'On leave today') : null),
        h('span.load', { class: lv }, `${p.open_tasks} open`));
    }) : [h('p.muted', 'No artist has access to this team. Ask your admin.')]));
  } catch (e) { box.replaceChildren(h('p.muted', e.message)); }
  return { el, value: () => chosen };
}
