// Item 153 (user 2026-12-22): "manager ne task diya to task and changes ko editing option do".
// The creative manager corrects a task (name, task type, how many, difficulty, instructions) or a change
// (what to change, instructions) after it was given. Item 156: the "Internal work" tick is here too (before the approval a mark;
// on a task approved internally, unticking sends it to the requester). A reason is required. Each edit is in the audit log (before / after)
// and in the task's timeline; the artist and the managers get a bell. The requester never sees these edits.
// Person and deadline keep their own buttons ("Give to someone else", "Change deadline"), each with its own log.
import { h, icon } from '../assets/js/core/dom.js';
import { get, put } from '../assets/js/core/api.js';
import { modal, field, toast, toastError } from '../assets/js/core/ui.js';
import { searchSelect } from './workForm.js';
import { complexityPicker } from './complexity.js';

const reasonBox = () => h('textarea.textarea', { rows: '2', maxlength: '500', placeholder: 'For example: wrong task type, the count was 3 not 1…' });

export function editTaskButton(t, onDone) {
  if (!t || !t.can_edit) return null;
  return h('button.btn.btn-sm.btn-secondary', { type: 'button', title: 'Correct the details of this task', onclick: () => editTask(t, onDone) }, icon('edit'), 'Edit task');
}

async function editTask(t, onDone) {
  let types = [];
  try { types = (await get(`/work-requests/${t.request_id}/task-types`, { taskId: t.id })).items || []; } catch (_) { types = []; }
  if (t.task_type_id && !types.some((x) => Number(x.id) === Number(t.task_type_id))) types = [{ id: t.task_type_id, name: t.task_type || `#${t.task_type_id}` }, ...types];
  const name = h('input.input', { maxlength: '255', value: t.title || '' });
  const typeSel = searchSelect(types.map((x) => ({ value: x.id, label: x.name })), { id: 'et-type', value: t.task_type_id || '', placeholder: 'Search a task type…', label: 'Task type' });
  const qty = h('input.input', { type: 'number', min: '1', value: String(t.quantity || 1) });
  const cx = complexityPicker({ value: t.complexity });
  const desc = h('textarea.textarea', { rows: '3', placeholder: 'What should they do? (optional)' }); desc.value = t.description || '';
  const sw = t.internal_switch || 'ok';
  const internal = h('input', { type: 'checkbox', id: 'et-internal', checked: Boolean(t.is_internal), disabled: sw === 'sent' });
  const internalBox = h('label.check-line', { for: 'et-internal' }, internal,
    h('span', h('b', 'Internal work'), h('span.small.muted', sw === 'sent' ? 'Not possible now: this task already went to the requester.'
      : sw === 'send' ? 'Approved internally. Untick to send it to the requester: they get every file of the last version to check.'
        : 'The requester does not need to check it. When you approve, "Internal work" is already ticked.')));
  const reason = reasonBox();

  modal({ title: `Edit task · ${t.task_no || ''}`, wide: true,
    body: h('div.stack',
      h('div.info-box', icon('info'), h('div', 'Change what was given wrong. The artist gets a message. To change the person or the deadline, use "Give to someone else" or "Change deadline".')),
      h('div.form-grid',
        h('div.span-2', internalBox),
        h('div.span-2', field('Task name', name, { required: true })),
        h('div.field', h('label', { for: 'et-type', class: 'req' }, 'Task type'), typeSel.el), field('How many?', qty),
        h('div.span-2', field('How difficult is it?', cx.el, { required: true })),
        h('div.span-2', field('Instructions', desc)),
        h('div.span-2', field('Why do you change it?', reason, { required: true })))),
    actions: [{ label: 'Close' }, { label: 'Save changes', kind: 'primary', onClick: async () => {
      if (!name.value.trim()) { toast('Write the task name', 'err'); name.focus(); return false; }
      if (!typeSel.value()) { toast('Choose the task type', 'err'); typeSel.input.focus(); return false; }
      if (!cx.value()) { toast('Choose how difficult it is', 'err'); return false; }
      if (!reason.value.trim()) { toast('Write why you change it', 'err'); reason.focus(); return false; }
      const body = { rowVersion: t.row_version, reason: reason.value.trim() };
      if (name.value.trim() !== (t.title || '')) body.title = name.value.trim();
      if (Number(typeSel.value()) !== Number(t.task_type_id)) body.taskTypeId = Number(typeSel.value());
      if (Number(qty.value) && Number(qty.value) !== Number(t.quantity || 0)) body.quantity = Number(qty.value);
      if (cx.value() !== (t.complexity || '')) body.complexity = cx.value();
      if (desc.value.trim() !== (t.description || '').trim()) body.description = desc.value.trim();
      if (sw !== 'sent' && internal.checked !== Boolean(t.is_internal)) body.internal = internal.checked;
      if (Object.keys(body).length === 2) { toast('Nothing was changed', 'info'); return false; }
      try {
        const r = await put(`/tasks/${t.id}/details`, body);
        toast(r.sentToRequester ? 'Saved. The task went to the requester to check.' : body.internal === true ? 'Saved. Marked as internal work.' : `Saved (${(r.changed || []).length} change${(r.changed || []).length === 1 ? '' : 's'})`);
      } catch (e) { toastError(e); return false; }
      if (onDone) await onDone();
      return true;
    } }] });
}

// a change round: what has to change + instructions
export function editChangeButton(c, t, onDone) {
  if (!t || !t.can_edit || !c || ['REJECTED', 'CANCELLED'].includes(c.status)) return null;
  return h('button.btn.btn-sm.btn-secondary', { type: 'button', title: 'Correct what this change asks', onclick: () => editChange(c, onDone) }, icon('edit'), 'Edit change');
}

function editChange(c, onDone) {
  const ask = h('textarea.textarea', { rows: '3' }); ask.value = c.reason || '';
  const desc = h('textarea.textarea', { rows: '3', placeholder: 'More details (optional)' }); desc.value = c.description || '';
  const cx = complexityPicker({ value: c.complexity || '' }); // item 159: the change's own difficulty
  const reason = reasonBox();
  modal({ title: `Edit change · ${c.change_no || ''}`, wide: true,
    body: h('div.stack',
      h('div.info-box', icon('info'), h('div', 'Correct what this change asks. The artist gets a message. To change the person or the deadline, use their own buttons.')),
      field('What has to change?', ask, { required: true }), field('How difficult is this change?', cx.el), field('Instructions', desc), field('Why do you change it?', reason, { required: true })),
    actions: [{ label: 'Close' }, { label: 'Save changes', kind: 'primary', onClick: async () => {
      if (!ask.value.trim()) { toast('Write what has to change', 'err'); ask.focus(); return false; }
      if (!reason.value.trim()) { toast('Write why you change it', 'err'); reason.focus(); return false; }
      const body = { reason: reason.value.trim() };
      if (ask.value.trim() !== (c.reason || '').trim()) body.changeReason = ask.value.trim();
      if (desc.value.trim() !== (c.description || '').trim()) body.description = desc.value.trim();
      if (cx.value() && cx.value() !== (c.complexity || '')) body.complexity = cx.value();
      if (Object.keys(body).length === 1) { toast('Nothing was changed', 'info'); return false; }
      try { await put(`/changes/${c.public_id || c.id}/details`, body); toast('Change saved'); } catch (e) { toastError(e); return false; }
      if (onDone) await onDone();
      return true;
    } }] });
}
