// Action bar for a work request / task: the buttons come from the workflow catalogue
// (GET /workflow) filtered by my permissions; the server still checks scope.
// Each action that needs more input (reason, artist, files…) opens a small dialog.
import { h, icon } from '../assets/js/core/dom.js';
import { post, get, put, del, idemKey } from '../assets/js/core/api.js';
import { transitionsFrom, refreshSummary, session, kind as sideOf } from '../assets/js/core/session.js';
import { modal, toast, field, fmtDate } from '../assets/js/core/ui.js';
import { go } from '../assets/js/core/router.js';
import { fileDrop, uploadFiles } from './files.js';
import { canPreview, openPreview } from './preview.js';
import { briefQuestion } from './brief.js'; // item 144
import { personDeadline, searchSelect, todayIndia } from './workForm.js';
import { complexityPicker } from './complexity.js'; // item 159
import { leaveTag } from './onLeave.js'; // item 169

// label, style, main = "this is real work for me" (hold / cancel / reassign are side actions)
const META = {
  work_request: {
    submit_draft: ['Send request', 'primary', 1], accept: ['Accept request', 'success', 1], resubmit: ['Send again', 'primary', 1],
    defer: ['Send back for details', 'warn', 1], cancel: ['Cancel request', 'danger', 0], // item 109 (user 2026-12-17): no "Do not accept"; the manager uses Cancel request
    hold: ['Put project on hold', 'secondary', 0], resume: ['Start project again', 'primary', 1], keep_hold: ['Keep on hold', 'secondary', 0], // item 45
    manager_reopen: ['Open project again', 'secondary', 0], // item 97: manager / lead of the project's team
  },
  task: {
    assign: ['Choose person and deadline', 'primary', 1], assign_change: ['Choose person and deadline', 'primary', 1], accept_change: ['Accept change', 'success', 1],
    artist_accept: ['Accept', 'success', 1], start: ['Start work', 'primary', 1], // item 113 (user 2026-12-17): no "Say no"; the manager reassigns or cancels
    submit: ['Send work to the manager', 'primary', 1], manager_approve: ['Approve & send to requester', 'success', 1], manager_reject: ['Send back to fix', 'warn', 1],
    manager_complete: ['Approve as internal', 'secondary', 1], send_to_requester: ['Send to requester (approved internally by mistake?)', 'secondary', 0], // item 151 / 154
    pmt_approve: ['Approve', 'success', 1], pmt_request_changes: ['Ask for changes', 'warn', 1],
    post_completion_change: ['Ask for changes', 'warn', 1], reassign: ['Give to someone else', 'secondary', 0],
    hold: ['Put on hold', 'secondary', 0], resume: ['Start again', 'primary', 1], keep_hold: ['Keep on hold', 'secondary', 0], cancel: ['Cancel task', 'danger', 0],
    withdraw_change: ['Cancel this change', 'secondary', 0], pmt_hold: ['Put on hold', 'secondary', 0], pmt_resume: ['Start again', 'primary', 1], // item 105
    delegate: ['Send to sister vertical', 'secondary', 0], give_back: ['Give back to project team', 'secondary', 0],
    manager_raise_change: ['Raise a change', 'warn', 0], // item 160: the requester confirms it
  },
};
const ARTIST_ONLY = ['artist_accept', 'artist_decline', 'start', 'submit'];
const WAITING = { pmt: 'the requester', manager: 'the manager', artist: 'the artist', none: '' };

/*
 * actionBar({ entity, row, isAssignee, workRequestId, onDone })
 * row = the record (id, status, row_version); for tasks pass isAssignee (current artist = me)
 */
// items 66 + 71 (user 2026-12-10): ask changes on one or more tasks.
// - a task waiting for the PMT -> pmt_request_changes; a completed task -> post_completion_change (reopens the project)
// - item 105 (U13): the PMT gives no deadline; the window says that the delivery date will move
// - reference files go with the change (purpose change_reference, linked to the change request)
// - several tasks (project page): the PMT ticks which ones need changes
// item 160: byManager = the manager raises the change (same form); the requester is asked to confirm it
export async function askChanges({ tasks, dueDate, onDone, byManager = false }) {
  const due = dueDate ? String(dueDate).slice(0, 10) : '';
  const r = h('textarea.textarea', { rows: '3', placeholder: 'What should change? Please say it clearly: text, colours, sizes…' });
  let types = [];
  try { types = (await get('/reference/change-types')).items; } catch (_) { /* optional */ }
  const chips = h('div.segmented', { style: { display: 'flex' } }, types.map((c) => h('label', h('input', { type: 'checkbox', value: String(c.id) }), h('span', c.name))));
  const picks = tasks.length > 1 ? tasks.map((t) => ({ t, cb: h('input', { type: 'checkbox', value: String(t.id) }) })) : [];
  const pickBox = picks.length ? h('div.field', h('span.label.req', 'Which work needs changes?'),
    h('div.ask-picks', picks.map((p) => h('label.ask-pick', p.cb, h('span', h('b', p.t.title), h('span.small.light', ` ${p.t.task_no || ''}`)))))) : null;
  const files = []; const fl = h('div.files');
  const paint = () => fl.replaceChildren(...files.map((f, i) => h('div.file', h('div.ico', icon('file')), h('div.nm', f.name),
    h('button.icon-btn', { type: 'button', 'aria-label': 'Remove', onclick: () => { files.splice(i, 1); paint(); } }, icon('x')))));
  return modal({ title: byManager ? 'Raise a change' : 'Ask for changes', wide: true,
    body: h('div.stack', pickBox, field(byManager ? 'What should change and why? (the requester reads this)' : 'What should change?', r, { required: true }),
      types.length ? h('div.field', h('span.label', 'Kind of change'), chips) : null,
      byManager ? h('div.info-box', { role: 'note' }, icon('info'), h('div', h('b', 'The requester has to confirm this change'), h('div.small', 'A new version opens and your team can start now. The requester is asked on every page whether the change is really needed. If they say No and nobody started it yet, the change is cancelled; otherwise you decide.')))
        : h('div.warn-box', { role: 'note' }, icon('alert'), h('div', h('b', 'Your delivery date will move'), h('div.small', `This work takes more time, so you will get the project later than expected${due ? ` (your planned date was ${fmtDate(due)})` : ''}. The creative manager sets the new date and D-Map tells you.`))),
      h('div.field', h('span.label', 'Assets (optional)'), fileDrop((f) => { files.push(...f); paint(); }), fl)),
    actions: [{ label: 'Cancel' }, { label: byManager ? 'Raise change' : 'Send changes', kind: 'warn', onClick: async () => {
      const chosen = picks.length ? picks.filter((p) => p.cb.checked).map((p) => p.t) : tasks;
      if (!chosen.length) { toast('Tick the work that needs changes', 'err'); return false; }
      if (!r.value.trim()) { r.setAttribute('aria-invalid', 'true'); r.focus(); return false; }
      const ids = [...chips.querySelectorAll('input:checked')].map((i) => Number(i.value));
      let ok = 0;
      for (const t of chosen) {
        const code = byManager ? 'manager_raise_change' : t.status === 'COMPLETED' ? 'post_completion_change' : 'pmt_request_changes';
        try {
          const res = await post(`/tasks/${t.id}/transitions/${code}`, { rowVersion: t.row_version, reason: r.value.trim(),
            changeTypeIds: ids.length ? ids : undefined });
          if (files.length && res.changeRequestId) {
            await uploadFiles(`/tasks/${t.id}/attachments`, files, { purpose: 'change_reference', changeRequestId: res.changeRequestId });
          }
          ok++;
        } catch (e) { toast(`${t.title}: ${e.message}`, 'err'); }
      }
      if (!ok) return false;
      toast(byManager ? 'Change raised. The requester is asked to confirm it.' : ok > 1 ? `Changes sent for ${ok} tasks` : 'Changes sent');
      refreshSummary();
      if (onDone) await onDone();
      return true;
    } }] });
}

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
  const pmt = sideOf() === 'pmt';
  if (entity === 'task') { // item 105: what the server says is possible now
    list = list.filter((t) => ({ withdraw_change: () => row.can_cancel_change !== false, pmt_hold: () => pmt, pmt_resume: () => pmt && row.held_by_requester !== false,
      resume: () => !pmt, manager_complete: () => false /* item 155: a tick in the approve panel, not a button */, send_to_requester: () => row.is_internal === true && !pmt,
      manager_raise_change: () => !pmt && row.can_edit === true /* item 160 */ }[t.transition_code] || (() => true))());
  }
  const meta = META[entity];
  list = list.filter((t) => meta[t.transition_code]);
  if (entity === 'work_request') list = list.filter((t) => t.transition_code !== 'manager_reopen' || row.can_add_task !== false); // item 97: own team only
  // item 218: a finished project open again only for the requester's change: they cancel the change, not the project
  if (entity === 'work_request' && row.change_only_reopen) list = list.filter((t) => t.transition_code !== 'cancel');
  // B-22: hold / resume of a project only for its own managers (a sister vertical's manager only sees it)
  if (entity === 'work_request' && row.can_manage && !row.can_manage.hold) list = list.filter((t) => !['hold', 'resume', 'keep_hold'].includes(t.transition_code));
  const main = list.filter((t) => meta[t.transition_code][2]);
  const side = list.filter((t) => !meta[t.transition_code][2]);
  const st = (session.workflow.states || []).find((s) => s.entity_type === entity && s.code === row.status) || {};

  // item 105: buttons that are not a step of the workflow
  const extra = [];
  const add = (label, fn) => extra.push(h('button.btn.btn-secondary', { type: 'button', onclick: fn }, label));
  if (entity === 'work_request' && list.some((t) => t.transition_code === 'defer')) add('Send to sister vertical', () => sendRequest(row)); // U7
  if (entity === 'task' && !pmt && !['COMPLETED', 'CANCELLED'].includes(row.status) && row.can_delegate !== undefined) { // U2, U11
    if (row.can_assign && (row.deadline || (row.dates && row.dates.planned.tat_days))) add('Change deadline', () => changeDeadline(row, 'actual', onDone));
    if (row.delegated && row.can_delegate) add('Change expected deadline', () => changeDeadline(row, 'expected', onDone));
  }
  if (!list.length && !extra.length) {
    const who = WAITING[st.waiting_on] || '';
    if (st.is_terminal) return h('div.action-bar.calm', h('div.msg', icon('checkCircle'), `This ${entity === 'task' ? 'task' : 'request'} is ${String(st.label || row.status).toLowerCase()}.`));
    return h('div.action-bar.calm', h('div.msg', icon('clock'), who ? `Waiting for ${who}. You have nothing to do now.` : 'You have nothing to do now.'));
  }
  const btn = (t) => {
    const [label, kind] = t.transition_code === 'submit_draft' && row.send_on ? ['Send now', 'primary'] : meta[t.transition_code];
    const b = h('button.btn', { type: 'button', class: `btn-${kind}` }, label);
    b.addEventListener('click', () => run(entity, row, t, { workRequestId, onDone }));
    return b;
  };
  return h('div.action-bar', { class: main.length ? '' : 'calm' },
    h('div.msg', main.length ? [icon('flag'), 'Your turn'] : [icon('info'), 'You can also']),
    main.map(btn), extra, side.map(btn));
}

const DONE = { accept: 'Request accepted', assign: 'Task given', reassign: 'Task given to someone else', assign_change: 'Change given', accept_change: 'Change accepted and given', artist_accept: 'Accepted',
  artist_decline: 'The manager is told', start: 'Work started', manager_approve: 'Approved and sent to the requester', manager_complete: 'Approved. The internal task is done.', send_to_requester: 'Sent to the requester', manager_reject: 'Sent back', pmt_approve: 'Approved', hold: 'Now on hold', pmt_hold: 'Now on hold', resume: 'Started again', pmt_resume: 'Started again',
  cancel: 'Cancelled', delegate: 'Sent to the sister vertical', give_back: 'Given back to the project team' };

async function run(entity, row, t, { workRequestId, onDone }) {
  const code = t.transition_code;
  const base = entity === 'task' ? `/tasks/${row.id}` : `/work-requests/${row.id}`;
  const send = async (extra = {}) => {
    const res = await post(`${base}/transitions/${code}`, { rowVersion: row.row_version, ...extra },
      code === 'submit' ? { headers: { 'Idempotency-Key': idemKey() } } : undefined);
    toast(DONE[code] || `${META[entity][code][0]}: done`);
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

  // item 144: "Did you receive the brief?" goes with the acceptance of the project (manager / lead) and of the task (creative user)
  const brief = (code === 'accept' && entity === 'work_request') || code === 'artist_accept' ? briefQuestion(row) : null;
  const withBrief = (x) => (brief && brief.value() !== undefined ? { ...x, briefReceived: brief.value() } : x);

  // ---- dialogs per action
  if (['assign', 'reassign', 'assign_change', 'accept_change'].includes(code)) {
    const p = (row.dates && row.dates.planned) || {};
    const pd = personDeadline({ workRequestId, taskId: row.id, code, deadline: row.deadline, expected: row.delegated ? p.expected_deadline : null, tatDays: row.waiting ? p.tat_days : null, canWait: () => Boolean(row.waiting) });
    const r = code === 'reassign' ? reasonBox('Why do you give it to someone else?') : null;
    // item 61: a task of another team without a type: the manager picks it here
    let typeSel = null;
    if (!row.task_type_id) {
      let types = [];
      try { types = (await get(`/work-requests/${workRequestId}/task-types`, { taskId: row.id })).items; } catch (_) { /* shown empty */ }
      typeSel = searchSelect(types.map((x) => ({ value: x.id, label: x.name })), { placeholder: 'Search a task type…', label: 'Task type' });
    }
    // item 159 (user 2026-12-23): the difficulty is always chosen by the manager: the task's when it has none yet;
    // a change: its own (the last one, else the task's, comes pre-filled)
    const curChange = (row.changes || []).find((c) => c.current) || null;
    const isChange = ['assign_change', 'accept_change'].includes(code) || (code === 'reassign' && Number(row.current_revision_no) > 1);
    const needCx = isChange ? (code !== 'reassign' || !(curChange && curChange.complexity)) : !row.complexity;
    const cxSel = needCx ? complexityPicker({ value: (isChange && curChange && curChange.complexity) || row.complexity || '' }) : null;
    return modal({ title: { assign: 'Who does this task, and by when?', reassign: 'Give this task to someone else', assign_change: 'Who does this change, and by when?', accept_change: 'Accept this change' }[code], wide: true,
      body: h('div.stack', code === 'accept_change' ? h('p.muted', 'Choose who does the change and the deadline. The requester then sees the new delivery date.') : null,
        typeSel ? h('div.field', h('span.label.req', 'Task type'), typeSel.el, h('div.hint', 'This task came from a sister vertical. Please choose its type.')) : null,
        cxSel ? field(isChange ? 'How difficult is this change?' : 'How difficult is it?', cxSel.el, { required: true }) : null, pd.el, r ? r.el : null),
      actions: [{ label: 'Close' }, { label: { assign: 'Give this task', reassign: 'Give this task', assign_change: 'Give this change', accept_change: 'Accept and give' }[code], kind: 'primary', onClick: async () => {
        if (typeSel && !typeSel.value()) { toast('Choose the task type', 'err'); typeSel.input.focus(); return false; }
        if (cxSel && !cxSel.value()) { toast('Choose how difficult it is: Low, Medium, High or Ultra', 'err'); return false; }
        const who = pd.read(); if (who === false) return false;
        if (r && !needReason(r)) return false;
        await send({ ...who, reason: r ? r.get() : undefined, taskTypeId: typeSel ? Number(typeSel.value()) : undefined, complexity: cxSel ? cxSel.value() : undefined });
        return true;
      } }] });
  }
  // user 2026-12-23: the change window and the task window point to each other (wrong button pressed)
  const taskCancel = () => transitionsFrom('task', row.status).find((x) => x.transition_code === 'cancel');
  if (code === 'withdraw_change') {
    const tc = taskCancel();
    return cancelChange(row, onDone, { onWholeTask: tc ? () => run(entity, row, tc, { workRequestId, onDone }) : null });
  }
  if (code === 'submit') {
    // item 29: the team's numbers (legacy submit form per division)
    let form = null;
    try { form = await get(`/tasks/${row.id}/submit-form`); } catch (_) { /* the rest still works */ }
    const num = (ph) => h('input.input', { type: 'number', min: '0', step: '1', inputmode: 'numeric', placeholder: ph || '0' });
    const qty = form ? num() : null; if (qty) { qty.min = '1'; qty.max = '99999'; }
    const fieldInputs = form ? form.fields.map((f) => ({ f, el: num() })) : [];
    const checkInputs = form ? form.checks.map((c) => {
      const cb = h('input', { type: 'checkbox' }); const cnt = c.count ? num('More than 0') : null;
      if (cnt) { cnt.min = '1'; cnt.addEventListener('input', () => cnt.removeAttribute('aria-invalid')); }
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
      if (!Number.isInteger(Number(qty.value)) || Number(qty.value) < 1 || Number(qty.value) > 99999) { qty.setAttribute('aria-invalid', 'true'); qty.focus(); toast(`Enter ${form.quantity.label}: a whole number, 1 or more`, 'err'); return false; }
      const metrics = {};
      for (const x of fieldInputs) if (x.el.value !== '') metrics[x.f.code] = Number(x.el.value);
      for (const x of checkInputs) {
        if (!x.cb.checked) continue;
        // item 76: a ticked box needs its number, more than 0
        if (x.cnt && !(Number(x.cnt.value) > 0)) { x.cnt.setAttribute('aria-invalid', 'true'); x.cnt.focus(); toast(`${x.c.label} is ticked: enter ${x.c.count.label} (more than 0)`, 'err'); return false; }
        if (x.c.code) metrics[x.c.code] = true;
        if (x.cnt && x.cnt.value !== '') metrics[x.c.count.code] = Number(x.cnt.value);
      }
      return { quantity: Number(qty.value), metrics };
    };
    const note = h('textarea.textarea', { rows: '3', placeholder: 'Anything the manager should know? (optional)' });
    const link = h('input.input', { type: 'url', placeholder: 'https://… (Drive, Figma, video…)' });
    const files = []; const fl = h('div.files'); const sent = new Map(); // file -> the uploaded row (a second try does not upload it again)
    const drop = async (f) => { const up = sent.get(f); sent.delete(f); if (up) await del(`/attachments/${up.publicId}`, { body: { reason: 'Removed before sending' } }).catch(() => {}); };
    const paint = () => fl.replaceChildren(...files.map((f, i) => h('div.file', h('div.ico', icon('file')), h('div.nm', f.name),
      h('button.icon-btn', { type: 'button', 'aria-label': `Remove ${f.name}`, onclick: () => { files.splice(i, 1); drop(f); paint(); } }, icon('x')))));
    let finished = false;
    return modal({ title: 'Submit work', wide: true, onClose: () => { if (!finished) [...sent.keys()].forEach(drop); },
      body: h('div.stack', h('p.muted', 'Add your files or a link. One of them is needed.'), teamBox,
        h('div.field', h('span.label', 'Output files'), fileDrop((f) => { files.push(...f); paint(); }), fl), field('Link', link), field('Note', note)),
      actions: [{ label: 'Close' }, { label: 'Send to the manager', kind: 'primary', onClick: async () => {
        const url = link.value.trim();
        if (!url && !files.length) { toast('Add a file or a link. A note alone is not enough.', 'err'); return false; }
        if (url && !/^https?:\/\/[^\s/]+\.\S+$/i.test(url)) { link.setAttribute('aria-invalid', 'true'); link.focus(); toast('The link must start with https://', 'err'); return false; }
        const team = collectTeam(); if (team === false) return false;
        const todo = files.filter((f) => !sent.has(f)); // item 105 (U12): files first, then the submit
        if (todo.length) await uploadFiles(`${base}/attachments`, todo, { purpose: 'submission' }, { quiet: true, each: (f, up) => sent.set(f, up) });
        if (files.some((f) => !sent.has(f))) { toast('Some files did not upload, so nothing was sent. Please try again or remove them.', 'err'); return false; }
        const res = await post(`${base}/transitions/submit`, { rowVersion: row.row_version, comment: note.value.trim() || undefined, link: url || undefined, fileIds: files.map((f) => sent.get(f).publicId), ...team },
          { headers: { 'Idempotency-Key': idemKey() } });
        finished = true;
        toast('Sent. The manager will check it.');
        refreshSummary();
        if (onDone) await onDone(res);
        return true;
      } }] });
  }
  if (code === 'defer') {
    const why = h('select.select', h('option', { value: 'insufficient_details' }, 'Details are missing'), h('option', { value: 'other' }, 'Other'));
    const r = reasonBox('What should the requester add or correct?');
    return modal({ title: 'Send back for details', body: h('div.stack', h('p.muted', 'The requester gets the request back and can send it again.'), field('Why?', why), r.el),
      actions: [{ label: 'Close' }, { label: 'Send back', kind: 'warn', onClick: async () => { if (!needReason(r)) return false; await send({ deferReason: why.value, reason: r.get() }); return true; } }] });
  }
  if (code === 'manager_raise_change') return askChanges({ tasks: [row], byManager: true, onDone }); // item 160
  if (code === 'pmt_request_changes' || code === 'post_completion_change') {
    // items 66 + 71: one dialog for "ask changes" (files + deadline filled with the project's deadline)
    return askChanges({ tasks: [row], dueDate: row.request_execution_date || row.request_due_date, onDone });
  }
  // user 2026-12-23: cancelling a task stops the task AND every open change of it: say so clearly before the click
  if (entity === 'task' && code === 'cancel') {
    const r = reasonBox('For example: the requester no longer needs this work');
    const open = (row.changes || []).find((c) => c.current && ['OPEN', 'ACCEPTED', 'IN_PROGRESS'].includes(c.status));
    const what = open ? `the task and its open Change ${Number(open.revision_no) - 1} (V${open.revision_no})` : 'the task, including any change that is open on it';
    return modal({ title: 'Cancel this task?', body: h('div.stack',
      h('div.danger-box', { role: 'alert' }, icon('alert'), h('div',
        h('b', 'This cancels the whole task, not only one version'),
        h('ul.small', h('li', `It stops ${what}.`), h('li', 'The person working on it is told to stop, and the requester is informed.'),
          h('li', 'Work already delivered stays visible, but nothing more can be done on this task. This cannot be undone.')),
        open && row.can_cancel_change === false ? h('div.small', h('b', 'Only want to drop the change?'), ' The artist already started it, so only the creative manager can stop it from the change page.') : null)),
      r.el),
    actions: [{ label: 'Keep task' },
      open && row.can_cancel_change !== false && transitionsFrom('task', row.status).some((x) => x.transition_code === 'withdraw_change')
        ? { label: `Cancel only Change ${Number(open.revision_no) - 1}`, kind: 'warn', onClick: async () => { setTimeout(() => cancelChange(row, onDone, { onWholeTask: () => run(entity, row, t, { workRequestId, onDone }) }), 0); return true; } } : null,
      { label: 'Cancel whole task', kind: 'danger', onClick: async () => { if (!needReason(r)) return false; await send({ reason: r.get() }); return true; } }].filter(Boolean) });
  }
  if (t.requires_reason) {
    const r = reasonBox('Write the reason…');
    return dlg(r.el, () => (needReason(r) ? { reason: r.get() } : false));
  }
  // simple confirm for the rest (accept, start, approve…): one tap
  if (code === 'manager_approve') { // item 155: "Internal work" is a tick inside this panel (sends manager_complete)
    const internal = row.can_complete_internal === true ? async () => {
      const res = await post(`${base}/transitions/manager_complete`, { rowVersion: row.row_version });
      toast(DONE.manager_complete); refreshSummary(); if (onDone) await onDone(res); return res;
    } : null;
    return forwardDialog(row, label, send, internal);
  }
  if (code === 'manager_complete') { // item 151
    return dlg(h('div.stack', h('p', 'The task is approved and done inside the team. The requester sees it as "Done internally": no files, no review, no feedback.'),
      h('p.small.muted', 'Use this for work the requester does not need to check, for example the backend or the database of a website. To let the requester check it, use "Approve & send to requester".')), () => ({}), 'Approve as internal');
  }
  if (code === 'send_to_requester') { // item 151
    return dlg(h('div.stack', h('p', 'The requester gets this task to check, with every file and the link of the last version. They can approve it or ask for changes.'),
      h('p.small.muted', 'Pressed "Approve as internal" by mistake? This puts it right: the task goes to the requester as a normal approval.')), () => ({}), 'Send to requester');
  }
  if (code === 'delegate') { // item 26: pick a manager of another division (task manager)
    const pk = await managerPicker(workRequestId);
    const r = reasonBox('Anything the sister vertical should know? (optional)', false);
    const old = row.dates && row.dates.planned; const from = (old && old.expected_deadline) || row.deadline;
    const dl = h('input.input', { type: 'date', 'data-work': true, min: todayIndia(), value: from && String(from).slice(0, 10) >= todayIndia() ? String(from).slice(0, 10) : '' });
    return dlg(h('div.stack', pk.el, field('When do you want it?', dl, { required: true, hint: 'This is your expected deadline. Their manager sets the real one and you are told if it is later.' }), r.el), () => {
      if (!pk.value()) { toast('Choose a manager', 'err'); return false; }
      if (!dl.value) { dl.setAttribute('aria-invalid', 'true'); dl.focus(); toast('Choose when you want it', 'err'); return false; }
      return { expectedDeadline: dl.value, managerUserId: pk.value().id, divisionId: pk.value().division_id, reason: r.get() || undefined };
    }, 'Send to sister vertical');
  }
  if (code === 'give_back') {
    const r = reasonBox('Why give it back? (optional)', false);
    return dlg(h('div.stack', h('p.muted', 'The task goes back to the project team. Their manager then chooses who does it.'), r.el),
      () => ({ reason: r.get() || undefined }), 'Give back');
  }
  if (code === 'artist_accept' && row.deadline) { // item 29: the artist says when they start
    const today = todayIndia();
    const dl = String(row.deadline).slice(0, 10);
    const off = (v) => [0, 6].includes(new Date(`${v}T00:00:00Z`).getUTCDay());
    let soon = today; while (off(soon)) soon = new Date(Date.parse(`${soon}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);
    const last = dl > soon ? dl : soon; // a deadline that is over does not block the work (item 105)
    const sd = h('input.input', { type: 'date', 'data-work': true, min: today, max: last, value: soon });
    return dlg(h('div.stack', dl < today ? h('div.warn-box', icon('alert'), h('div', `The deadline was ${fmtDate(dl)}. Please start as soon as you can.`)) : h('p.muted', h('span', 'Deadline: ', h('b', fmtDate(dl)))),
      field('When will you start?', sd, { required: true, hint: 'Monday to Friday, not later than the deadline.' }), brief ? brief.el : null), () => {
      const v = sd.value;
      if (!v || v < today || v > last) { toast(`Choose a date from today to ${fmtDate(last)}`, 'err'); return false; }
      if (off(v)) { toast('This is a weekend. Choose Monday to Friday.', 'err'); return false; }
      return withBrief({ startDate: v });
    }, 'Accept');
  }
  // item 114: a project moved from another vertical: the new manager sets the type of work + project type of their team
  if (code === 'accept' && entity === 'work_request' && row.needs_types) {
    let rts; let pts;
    try { [rts, pts] = await Promise.all([get('/reference/request-types'), get('/reference/project-types')]); } catch (e) { toast(e.message, 'err'); return undefined; }
    const ptName = Object.fromEntries((pts.items || []).map((p) => [Number(p.id), p.name]));
    const mine = (rts.items || []).filter((x) => (x.divisionIds || []).map(Number).includes(Number(row.handling_division_id)));
    // item 119 (D2): the type of work comes from my vertical: only one -> filled and locked; more -> the first is chosen (can change).
    // The project type is always chosen by hand (no old value carried over).
    const work = h('select.select', mine.length > 1 ? null : h('option', { value: '' }, 'Choose the type of work'), mine.map((x, i) => h('option', { value: String(x.id), selected: i === 0 }, x.name)));
    work.disabled = mine.length === 1;
    const proj = h('select.select');
    const fill = () => {
      const x = mine.find((y) => String(y.id) === work.value); const ids = x ? x.projectTypeIds || [] : [];
      proj.replaceChildren(h('option', { value: '' }, !x ? 'Choose the type of work first' : ids.length ? 'Choose the project type' : 'Not needed for this work'),
        ...ids.map((id) => h('option', { value: String(id) }, ptName[Number(id)] || `#${id}`)));
      proj.disabled = !ids.length;
    };
    work.addEventListener('change', fill); fill();
    return dlg(h('div.stack',
      h('p.muted', `This project came from another vertical. It still says "${row.request_type || 'the old type of work'}${row.project_type ? ` · ${row.project_type}` : ''}". Choose what it is for your team, so the reports stay right. You become its project manager.`),
      field('Type of work', work, { required: true, hint: mine.length === 1 ? 'Your vertical has one type of work: it is filled in.' : null }), field('Project type', proj, { required: true }), brief ? brief.el : null), () => {
      if (!work.value) { work.setAttribute('aria-invalid', 'true'); work.focus(); return false; }
      if (!proj.disabled && !proj.value) { proj.setAttribute('aria-invalid', 'true'); proj.focus(); return false; }
      return withBrief({ requestTypeId: Number(work.value), projectTypeId: Number(proj.value) || null });
    }, 'Accept request');
  }
  if (brief) return dlg(h('div.stack', h('p.muted', code === 'accept' ? 'You become the project manager. The requester is told that the project is accepted.' : 'You take this task. The manager is told.'), brief.el), () => withBrief({}));
  if (code === 'submit_draft' && row.send_on) {
    return modal({ title: 'Send this request now?', body: h('p.muted', `It is scheduled for ${fmtDate(row.send_on)}. If you send it now, the creative manager gets it today and the tentative timeline starts today.`),
      actions: [{ label: 'Close' }, { label: 'Send now', kind: 'primary', onClick: async () => { await send(); return true; } }] });
  }
  if (['accept', 'artist_accept', 'start', 'resume', 'pmt_resume', 'submit_draft', 'resubmit'].includes(code)) {
    try { await send(); } catch (e) { toast(e.message, 'err'); }
    return undefined;
  }
  return dlg(h('p.muted', 'Are you sure?'), () => ({}));
}

// item 25 (user 2026-12-08): the outputs of a task's latest submission as tick boxes (files, link, note),
// all ticked to start with. Used by the single Approve window and by "Approve & send" for many tasks.
export async function outputPicker(taskId, { onChange } = {}) {
  const [task, att, form] = await Promise.all([get(`/tasks/${taskId}`), get(`/tasks/${taskId}/attachments`), get(`/tasks/${taskId}/submit-form`).catch(() => null)]);
  const sub = (task.submissions || []).find((x) => Number(x.id) === Number(task.current_submission_id)) || (task.submissions || []).slice(-1)[0] || {};
  const mine = (att.items || []).filter((f) => sub.id && Number(f.submission_id) === Number(sub.id));
  const box = (txt, sub2, extra = {}, look = null) => {
    const c = h('input', { type: 'checkbox', checked: true, ...extra });
    return { c, el: h('label.out-pick', c, h('span.op-txt', h('span.op-nm', txt), sub2 ? h('span.op-sub', sub2) : null), look) };
  };
  const fileBoxes = mine.map((f) => ({ f, ...box(f.original_name, `${Math.max(1, Math.round((f.size_bytes || 0) / 1024))} KB`, { value: String(f.id) },
    !canPreview(f.original_name) || f.expired || f.missing ? null : h('button.btn.btn-secondary.btn-sm.op-look', { type: 'button', onclick: (e) => { e.preventDefault(); openPreview(f); } }, icon('eye'), ' Look')) }));
  const linkBox = sub.link ? box('Link', sub.link, {}, /^https?:\/\//i.test(sub.link) ? h('a.btn.btn-secondary.btn-sm.op-look', { href: sub.link, target: '_blank', rel: 'noopener noreferrer', 'data-external': '' }, icon('external'), ' Open') : null) : null;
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
  // item 105 (U22): the numbers the artist typed; the approver may correct them (the artist is told)
  const nums = [];
  const addNum = (code, label, v) => nums.push({ code, label, was: v == null ? '' : String(v), el: h('input.input', { type: 'number', min: '0', step: '1', inputmode: 'numeric', value: v == null ? '' : String(v), 'aria-label': label }) });
  if (form && sub.id) {
    const val = (c) => { const m = (sub.metrics || []).find((x) => x.code === c); return m ? m.value : null; };
    addNum('quantity', form.quantity.label, sub.quantity == null ? (Number(task.quantity) || 0) : sub.quantity);
    for (const x of form.fields) if (val(x.code) !== null) addNum(x.code, x.group ? `${x.group} (${x.label})` : x.label, val(x.code));
    for (const c of form.checks) if (c.count && val(c.count.code) !== null) addNum(c.count.code, c.count.label, val(c.count.code));
  }
  const why = h('input.input', { maxlength: '500', placeholder: 'For example: 2 pages were counted twice', 'aria-label': 'Why do you correct it?' });
  const whyBox = h('div.field.hidden', h('span.label', 'Why do you correct it? (optional)'), why, h('div.hint', `${sub.submitted_by_name || 'The artist'} is told about the corrected number.`));
  const changed = () => nums.filter((x) => x.el.value !== x.was);
  const marks = nums.map((x) => { const m = h('span.small.num-was.hidden', `Was ${x.was || 'empty'}`); x.el.addEventListener('input', () => { x.el.removeAttribute('aria-invalid'); m.classList.toggle('hidden', x.el.value === x.was); whyBox.classList.toggle('hidden', !changed().length); }); return m; });
  const numBox = nums.length ? h('div.num-check', h('b', 'Please check these numbers'), h('div.small.muted', `Written by ${sub.submitted_by_name || 'the artist'}. If a number is wrong, correct it here or send the work back.`),
    h('div.num-grid', nums.map((x, i) => h('label.field', h('span.label', x.label), x.el, marks[i]))), whyBox) : null;
  const corrections = () => { // undefined = nothing changed, false = a wrong number
    const c = changed(); if (!c.length) return undefined;
    const bad = c.find((x) => !/^\d+$/.test(x.el.value));
    if (bad) { bad.el.setAttribute('aria-invalid', 'true'); bad.el.focus(); toast(`${bad.label}: write a whole number`, 'err'); return false; }
    return { corrections: Object.fromEntries(c.map((x) => [x.code, Number(x.el.value)])), correctionReason: why.value.trim() || undefined };
  };
  // item 49: the team can give the raw (source) file; the requester is asked if they want it
  const rawBox = h('input', { type: 'checkbox' });
  const rawEl = h('label.out-pick.raw-pick', rawBox, h('span.op-txt', h('span.op-nm', 'We can give the raw file'),
    h('span.op-sub', 'D-Map asks the requester if they want the source file (PSD, AI…).')));
  const el = h('div.stack.op-wrap', numBox,
    fileBoxes.length ? h('div.field', h('span.label', `Files (${fileBoxes.length})`), h('div.out-picks', fileBoxes.map((b) => b.el))) : null,
    linkBox || noteBox ? h('div.field', h('span.label', 'Other'), h('div.out-picks', [linkBox, noteBox].filter(Boolean).map((b) => b.el))) : null,
    all ? count : h('p.small.muted', 'Nothing attached to this version.'),
    h('div.field', h('span.label', 'Raw file'), h('div.out-picks', rawEl)));
  return {
    el, task, corrections, empty: all === 0, picked, raw: () => rawBox.checked,
    share: () => ({ fileIds: fileBoxes.filter((b) => b.c.checked).map((b) => b.f.id), link: Boolean(linkBox && linkBox.c.checked), note: Boolean(noteBox && noteBox.c.checked) }),
  };
}

async function forwardDialog(row, label, send, sendInternal = null) {
  let pk;
  try { pk = await outputPicker(row.id); } catch (e) { toast(e.message, 'err'); return undefined; }
  const intro = h('p.muted', pk.empty ? 'No file is attached to this version.'
    : 'Choose what the requester gets. What you do not tick stays with the creative team.');
  // item 155 (user 2026-12-22): internal work is a tick here, only for a task that never went to the requester
  const tick = sendInternal ? h('input', { type: 'checkbox', id: 'fw-internal', checked: Boolean(row.is_internal) }) : null; // item 156: marked in Edit task -> ticked
  const sendPart = h('div.stack', intro, pk.el);
  const internalNote = h('div.info-box.hidden', icon('lock'), h('div', h('b', 'Done internally'),
    h('div.small', 'The task is approved and completed inside the team. The requester sees it as "Done internally": no files, nothing to check, no feedback.')));
  let okBtn = null;
  const paint = () => {
    const on = Boolean(tick && tick.checked);
    sendPart.classList.toggle('hidden', on); internalNote.classList.toggle('hidden', !on);
    if (okBtn) okBtn.textContent = on ? 'Approve as internal' : 'Approve and send';
  };
  if (tick) tick.addEventListener('change', paint);
  setTimeout(paint, 0);
  const body = h('div.stack', tick ? h('label.check-line', { for: 'fw-internal' }, tick,
    h('span', h('b', 'Internal work'), h('span.small.muted', 'Tick if the requester does not need to check this task, for example the backend of a website.'))) : null,
  sendPart, internalNote);
  const m = modal({ title: 'Check and approve', body, wide: true,
    actions: [{ label: 'Cancel' }, { label: 'Approve and send', kind: 'success', onClick: async () => {
      if (tick && tick.checked) { await sendInternal(); return true; }
      if (!pk.empty && !pk.picked()) { toast('Choose at least one file or link for the requester', 'err'); return false; }
      const fix = pk.corrections(); if (fix === false) return false;
      await send({ ...fix, ...(pk.empty ? {} : { share: pk.share() }), ...(pk.raw() ? { rawAvailable: true } : {}) });
      return true;
    } }] });
  okBtn = m && m.el ? m.el.querySelector('.modal-foot .btn-success') : null;
  return m;
}

// item 26: managers of the other divisions (grouped by division), least busy first, leave marked
export async function managerPicker(workRequestId, { label = 'Send the task to', hint = 'Choose a manager of a sister vertical. They choose who does it. You can still see it and approve it.' } = {}) {
  const box = h('div.people', { role: 'radiogroup', 'aria-label': 'Manager' }, h('div.center', h('div.spinner')));
  let chosen = null;
  const el = h('div.field', h('span.label', label), h('div.small.muted', hint), box);
  try {
    const { items } = await get(`/work-requests/${workRequestId}/task-managers`);
    const groups = [...new Set(items.map((m) => m.division))];
    box.replaceChildren(...(items.length ? groups.flatMap((g) => [h('div.label.mp-div', g), ...items.filter((m) => m.division === g).map((m) => {
      const r = h('input', { type: 'radio', name: 'mgr', value: `${m.id}:${m.division_id}` });
      r.addEventListener('change', () => { chosen = m; });
      return h('label.person', { class: m.on_leave ? 'on-leave' : '' }, r,
        h('span.nm', m.name, m.leave_today ? leaveTag(m.id, { dayType: m.leave_today }) : null), // item 169
        h('span.load', `${m.open_tasks} open`));
    })]) : [h('p.muted', 'No manager of a sister vertical found. Please ask your admin.')]));
  } catch (e) { box.replaceChildren(h('p.muted', e.message)); }
  return { el, value: () => chosen };
}

// ---- item 105 -------------------------------------------------------------------------------------------------
const WHERE = (t) => { const c = (t.changes || []).find((x) => x.current); return c ? `/tasks/${t.public_id}/v${c.revision_no}/changes/${c.public_id}` : `/tasks/${t.public_id}`; };

// U2 + U11: move the deadline (or the expected one of a sister vertical); the reason is needed
export function changeDeadline(row, which = 'actual', onDone) {
  const p = (row.dates && row.dates.planned) || {};
  const exp = which === 'expected';
  const now = exp ? p.expected_deadline : row.deadline;
  const d = h('input.input', { type: 'date', 'data-work': true, min: todayIndia(), value: now && String(now).slice(0, 10) >= todayIndia() ? String(now).slice(0, 10) : '' });
  const r = h('textarea.textarea', { rows: '2', maxlength: '500', placeholder: 'For example: the client sends the text two days later' });
  return modal({ title: exp ? 'Change the expected deadline' : 'Change the deadline',
    body: h('div.stack', h('p.muted', now ? `Now: ${fmtDate(now)}.` : 'There is no date yet.', p.deadline_moves && !exp ? ` First deadline: ${fmtDate(p.first_deadline)}. Moved ${p.deadline_moves} time${p.deadline_moves > 1 ? 's' : ''}.` : ''),
      field('New deadline', d, { required: true }), field('Why does it change?', r, { required: true, hint: exp ? 'The manager of the sister vertical sees this.' : 'The artist and the managers see this. The requester sees only the new date.' })),
    actions: [{ label: 'Close' }, { label: 'Save new deadline', kind: 'primary', onClick: async () => {
      if (!d.value) { d.setAttribute('aria-invalid', 'true'); d.focus(); toast('Choose the new deadline', 'err'); return false; }
      if (!r.value.trim()) { r.setAttribute('aria-invalid', 'true'); r.focus(); toast('Write why it changes', 'err'); return false; }
      const res = await put(`/tasks/${row.id}/deadline`, { kind: which, deadline: d.value, reason: r.value.trim(), rowVersion: row.row_version });
      toast(`New deadline: ${fmtDate(res.deadline)}`);
      for (const w of res.warnings || []) toast(w.message, 'info');
      refreshSummary(); if (onDone) await onDone(res);
      return true;
    } }] });
}

// U7: a new request of the wrong team moves to the manager of a sister vertical
async function sendRequest(row) {
  const pk = await managerPicker(row.id, { label: 'Send the request to', hint: 'Choose a manager of the right team. The whole request moves to them. They and the requester are told.' });
  const r = h('textarea.textarea', { rows: '2', placeholder: 'Why? (optional)' });
  modal({ title: 'Send to sister vertical', body: h('div.stack', pk.el, field('Note', r)),
    actions: [{ label: 'Close' }, { label: 'Send to sister vertical', kind: 'primary', onClick: async () => {
      const m = pk.value();
      if (!m) { toast('Choose a manager', 'err'); return false; }
      await post(`/work-requests/${row.id}/transfer`, { rowVersion: row.row_version, managerUserId: m.id, divisionId: m.division_id, reason: r.value.trim() || undefined });
      toast(`Sent to ${m.name} (${m.division})`); refreshSummary(); go('/work-requests'); return true; // it is no longer with my team
    } }] });
}

// U14: cancel a change (until the artist starts), then ask the requester what to do with the work
export function cancelChange(row, onDone, { onWholeTask = null } = {}) {
  const r = h('textarea.textarea', { rows: '2', placeholder: 'For example: we keep it as it was' });
  const open = (row.changes || []).find((c) => c.current);
  const name = open ? `Change ${Number(open.revision_no) - 1} (V${open.revision_no})` : 'this change';
  let win = null;
  win = modal({ title: 'Cancel this change?', body: h('div.stack',
    // user 2026-12-23: say clearly that only the change goes, not the task; the whole task is cancelled elsewhere
    h('div.warn-box', { role: 'note' }, icon('alert'), h('div',
      h('b', `This cancels only ${name}, not the task`),
      h('div.small', 'The creative team stops working on this change and the task goes back to how it was before it. The task itself stays open.'),
      onWholeTask ? h('div.small', { style: { marginTop: '6px' } }, 'Want to cancel the whole task instead? ',
        h('button.link-btn', { type: 'button', onclick: () => { if (win) win.close(); setTimeout(onWholeTask, 0); } }, 'Go to Cancel task')) : null)),
    field('Why do you cancel it?', r, { required: true })),
  actions: [{ label: 'No, keep the change' }, { label: 'Yes, cancel the change', kind: 'danger', onClick: async () => {
      if (!r.value.trim()) { r.setAttribute('aria-invalid', 'true'); r.focus(); return false; }
      await post(`/tasks/${row.id}/transitions/withdraw_change`, { rowVersion: row.row_version, reason: r.value.trim() });
      toast('The change is cancelled'); refreshSummary();
      const t = await get(`/tasks/${row.id}`);
      go(WHERE(t), { replace: true });
      if (sideOf() === 'pmt') setTimeout(() => whatNext(t, onDone), 60);
      return true;
    } }] });
  return win;
}
function whatNext(t) {
  const done = t.status === 'COMPLETED';
  const again = () => go(WHERE(t), { replace: true });
  const step = async (code, extra = {}) => { await post(`/tasks/${t.id}/transitions/${code}`, { rowVersion: t.row_version, ...extra }); refreshSummary(); };
  let m = null;
  const card = (ic, title, text, fn) => h('button.choice-card', { type: 'button', onclick: async () => { try { if ((await fn()) !== false) m.close(); } catch (e) { toast(e.message, 'err'); } } }, h('span.ico', icon(ic)), h('b', title), h('span.small.muted', text));
  const hold = () => { m.close(); const r = h('textarea.textarea', { rows: '2', placeholder: 'For example: we wait for the budget' });
    modal({ title: 'Put this work on hold', body: h('div.stack', h('p.muted', 'You can start it again at any time.'), field('Why?', r, { required: true })), actions: [{ label: 'Close' }, { label: 'Put on hold', kind: 'primary', onClick: async () => {
      if (!r.value.trim()) { r.setAttribute('aria-invalid', 'true'); r.focus(); return false; }
      await step('pmt_hold', { reason: r.value.trim() }); toast('Now on hold'); again(); return true; } }] }); return false; };
  m = modal({ title: 'What do you want to do with this work?', body: h('div.stack', h('p.muted', h('b', t.title), done ? ' is approved, as before.' : ' waits for your answer again.'), h('div.choice-grid',
    done ? card('checkCircle', 'Keep it approved', 'Nothing more to do.', async () => { toast('It stays approved'); })
      : card('checkCircle', 'Approve the work', 'The work is final.', async () => { await step('pmt_approve'); toast('Approved'); again(); }),
    card('undo', 'Ask for other changes', 'Tell the team what should change.', () => { m.close(); askChanges({ tasks: [t], dueDate: t.request_execution_date || t.request_due_date, onDone: async () => { const x = await get(`/tasks/${t.id}`); go(WHERE(x), { replace: true }); } }); return false; }),
    card('clock', 'Put on hold', 'Stop for now and decide later.', hold))), actions: [{ label: 'Decide later' }] });
}
export const latestPath = WHERE;

// U9: from My work: give declined work to someone else (loads the task first)
export async function giveAgain(id, onDone) {
  const row = await get(`/tasks/${id}`);
  const t = { transition_code: 'assign' };
  return run('task', row, t, { workRequestId: row.request_id, onDone });
}
