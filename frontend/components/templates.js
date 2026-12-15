// Item 98 (user 2026-12-14): task templates made easy. One template card (page + "From a template" picker),
// the editor (new / edit, without a project) and the searchable card picker.
import { h, icon } from '../assets/js/core/dom.js';
import { get, post, put, del } from '../assets/js/core/api.js';
import { modal, field, toast, toastError, confirmBox, fmtDate } from '../assets/js/core/ui.js';

export const CX_OPTS = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['ultra', 'Ultra']];
const CX_LABEL = Object.fromEntries(CX_OPTS);
const plural = (n, w) => `${n} ${w}${Number(n) === 1 ? '' : 's'}`;

// a short line per task: "Visual Aid · Medium · qty 2 · 3 days"
const taskLine = (x) => [x.task_type, x.complexity ? CX_LABEL[x.complexity] : null, Number(x.quantity) > 1 ? `qty ${x.quantity}` : null,
  x.deadline_days != null && x.deadline_days !== '' ? `${plural(x.deadline_days, 'working day')}` : null].filter(Boolean).join(' · ');

/*
 * One template as a card. opts: { onUse, onEdit, onDelete, team: true (show the team name), compact }
 * The whole card is clickable when onUse is given (the picker).
 */
export function templateCard(tpl, { onUse, onEdit, onDelete, team = false } = {}) {
  const shown = tpl.tasks.slice(0, 6);
  const more = tpl.tasks.length - shown.length;
  const acts = [
    onEdit ? h('button.btn.btn-ghost.btn-sm', { type: 'button', title: 'Edit', onclick: (e) => { e.stopPropagation(); onEdit(tpl); } }, icon('edit'), h('span', 'Edit')) : null,
    onDelete ? h('button.btn.btn-ghost.btn-sm.tpl-c-del', { type: 'button', title: 'Delete', onclick: (e) => { e.stopPropagation(); onDelete(tpl); } }, icon('trash'), h('span', 'Delete')) : null,
    onUse ? h('button.btn.btn-primary.btn-sm', { type: 'button', onclick: (e) => { e.stopPropagation(); onUse(tpl); } }, 'Use', icon('chevronRight')) : null,
  ].filter(Boolean);
  const card = h('div.tpl-card', { class: onUse ? 'pickable' : '', tabindex: onUse ? '0' : null, role: onUse ? 'button' : null, 'aria-label': onUse ? `Use template ${tpl.name}` : null },
    h('div.tpl-c-head',
      h('div.tpl-c-ico', icon('copy')),
      h('div.tpl-c-title', h('b', tpl.name), h('div.small.muted', [team && tpl.division_name ? tpl.division_name : null, plural(tpl.tasks.length, 'task')].filter(Boolean).join(' · '))),
      h('span.badge.plain.tpl-c-used', { title: 'Times used on projects' }, `Used ${tpl.used_count || 0}×`)),
    tpl.description ? h('p.tpl-c-desc', tpl.description) : null,
    h('ol.tpl-c-tasks', shown.map((x) => h('li', h('span.tpl-c-t', x.title), h('span.small.muted', taskLine(x)))),
      more > 0 ? h('li.small.muted.tpl-c-more', `+ ${plural(more, 'more task')}`) : null),
    h('div.tpl-c-foot',
      h('span.small.muted', `By ${tpl.created_by_name || '—'}${tpl.updated_at ? ` · updated ${fmtDate(tpl.updated_at)}` : ''}`),
      acts.length ? h('div.tpl-c-acts', acts) : null));
  if (onUse) {
    card.addEventListener('click', () => onUse(tpl));
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onUse(tpl); } });
  }
  return card;
}

// filter by name (and task titles): every word must match
export function matches(tpl, q) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = `${tpl.name} ${tpl.description || ''} ${tpl.tasks.map((x) => x.title).join(' ')}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

export async function deleteTemplate(tpl) {
  if (!(await confirmBox('Delete this template?', `“${tpl.name}” will not be offered any more. Tasks already made from it stay as they are.`, { okLabel: 'Delete', kind: 'danger' }))) return false;
  try { await del(`/task-templates/${tpl.public_id}`); toast('Template deleted'); return true; } catch (e) { toastError(e); return false; }
}

/*
 * New / edit a template without a project. teams: [{id, name}] the user may keep templates for.
 * tpl: the template to edit (its team stays). done(saved) after a save.
 */
export async function templateEditor({ tpl = null, teams = [], done }) {
  const teamSel = h('select.select', { 'aria-label': 'Team' }, teams.length > 1 ? h('option', { value: '' }, 'Choose the team…') : null,
    teams.map((t) => h('option', { value: String(t.id), selected: tpl ? Number(tpl.division_id) === Number(t.id) : teams.length === 1 }, t.name)));
  if (tpl) teamSel.disabled = true;
  const name = h('input.input', { maxlength: '120', placeholder: 'e.g. Product launch kit', value: tpl ? tpl.name : '' });
  const desc = h('input.input', { maxlength: '500', placeholder: 'When to use it (optional)', value: tpl && tpl.description ? tpl.description : '' });
  const rowsEl = h('div.tpl-ed-rows');
  const count = h('span.small.muted');
  let types = [];
  let rows = [];

  const typeOpts = (sel) => [h('option', { value: '' }, types.length ? 'Choose…' : 'Choose the team first'),
    ...types.map((t) => h('option', { value: String(t.id), selected: Number(sel) === Number(t.id) }, t.name))];
  async function loadTypes() {
    const div = Number(teamSel.value);
    types = div ? (await get('/task-templates/task-types', { divisionId: div }).catch((e) => { toastError(e); return { items: [] }; })).items : [];
    for (const r of rows) { const v = r.type.value || r.typeId; r.type.replaceChildren(...typeOpts(v)); }
  }
  function paint() {
    rowsEl.replaceChildren(...rows.map((r, i) => {
      r.no.textContent = String(i + 1);
      r.up.disabled = i === 0; r.down.disabled = i === rows.length - 1;
      return r.el;
    }));
    count.textContent = plural(rows.length, 'task');
  }
  function addRow(x = {}) {
    const r = { typeId: x.task_type_id };
    r.no = h('span.tpl-ed-no');
    r.title = h('input.input', { maxlength: '255', placeholder: 'Task title', value: x.title || '', 'aria-label': 'Title' });
    r.type = h('select.select', { 'aria-label': 'Task type' }, typeOpts(x.task_type_id));
    r.cx = h('select.select', { 'aria-label': 'Complexity' }, h('option', { value: '' }, 'Complexity…'), CX_OPTS.map(([v, l]) => h('option', { value: v, selected: v === x.complexity }, l)));
    r.qty = h('input.input', { type: 'number', min: '1', max: '9999', value: String(x.quantity || 1), 'aria-label': 'Quantity' });
    r.days = h('input.input', { type: 'number', min: '0', max: '365', placeholder: 'e.g. 3', value: x.deadline_days != null ? String(x.deadline_days) : '', 'aria-label': 'Deadline in working days' });
    r.desc = h('textarea.textarea', { rows: '2', maxlength: '5000', placeholder: 'Instructions for the artist (optional)', 'aria-label': 'Instructions' }, x.description || '');
    const move = (d) => { const i = rows.indexOf(r); const j = i + d; if (j < 0 || j >= rows.length) return; [rows[i], rows[j]] = [rows[j], rows[i]]; paint(); };
    r.up = h('button.icon-btn', { type: 'button', title: 'Move up', 'aria-label': 'Move up', onclick: () => move(-1) }, h('span.tpl-rot', icon('chevronDown')));
    r.down = h('button.icon-btn', { type: 'button', title: 'Move down', 'aria-label': 'Move down', onclick: () => move(1) }, icon('chevronDown'));
    const rm = h('button.icon-btn.tpl-ed-rm', { type: 'button', title: 'Remove task', 'aria-label': 'Remove task', onclick: () => { rows = rows.filter((y) => y !== r); paint(); } }, icon('trash'));
    r.el = h('div.tpl-ed-row',
      h('div.tpl-ed-side', r.no, r.up, r.down, rm),
      h('div.tpl-fields',
        h('div.tpl-wide', field('Title', r.title, { required: true })), field('Task type', r.type, { required: true }), field('Complexity', r.cx),
        field('Quantity', r.qty), field('Deadline (days)', r.days), h('div.tpl-wide', field('Instructions', r.desc))));
    rows.push(r);
    return r;
  }
  (tpl && tpl.tasks.length ? tpl.tasks : [{}]).forEach((x) => addRow(x));
  const addBtn = h('button.btn.btn-secondary.btn-sm', { type: 'button', onclick: () => {
    if (rows.length >= 30) { toast('At most 30 tasks in a template', 'err'); return; }
    const r = addRow(); paint(); r.title.focus();
  } }, icon('plus'), 'Add a task');
  teamSel.addEventListener('change', loadTypes);

  modal({ title: tpl ? `Edit template · ${tpl.name}` : 'New task template', wide: true,
    body: h('div.stack',
      h('div.form-grid', h('div', field('Template name', name, { required: true })),
        h('div', field('Team', teamSel, { required: true, hint: tpl ? 'A template stays with its team.' : 'Its task types are this team\'s types.' })),
        h('div.span-2', field('Description', desc))),
      h('div.tpl-ed-head', h('b', 'Tasks'), count, h('span.grow'), addBtn),
      h('p.small.muted', { style: { margin: 0 } }, 'The deadline is counted in working days from the day the template is used (holidays skipped). Artists are picked when it is used.'),
      rowsEl),
    actions: [{ label: 'Cancel' }, { label: tpl ? 'Save changes' : 'Create template', kind: 'primary', onClick: async () => {
      if (!name.value.trim()) { toast('Give the template a name', 'err'); return false; }
      if (!tpl && !teamSel.value) { toast('Choose the team', 'err'); return false; }
      if (!rows.length) { toast('Add at least one task', 'err'); return false; }
      const bad = rows.findIndex((r) => !r.title.value.trim() || !r.type.value);
      if (bad >= 0) { toast(`Task ${bad + 1}: write a title and choose the task type`, 'err'); rows[bad].title.focus(); return false; }
      const items = rows.map((r) => ({ title: r.title.value.trim(), taskTypeId: Number(r.type.value), complexity: r.cx.value || undefined,
        quantity: Number(r.qty.value) || 1, deadlineDays: r.days.value === '' ? undefined : Number(r.days.value), description: r.desc.value.trim() || undefined }));
      const body = { name: name.value.trim(), description: desc.value.trim() || undefined, items };
      try {
        const res = tpl ? await put(`/task-templates/${tpl.public_id}`, body) : await post('/task-templates', { ...body, divisionId: Number(teamSel.value) });
        toast(`Template “${res.name}” ${tpl ? 'saved' : 'created'} · ${plural(res.tasks, 'task')}`);
        if (done) await done(res);
      } catch (e) { toastError(e); return false; }
      return true;
    } }] });
  paint();
  await loadTypes();
}

/*
 * Step 1 of "Add task > From a template": a searchable card list. onPick(tpl). manage: link to the templates page.
 * Returns the element; refresh(items) repaints after a delete.
 */
export function templatePicker(items, { onPick, onDelete, manageHref }) {
  const q = h('input.input', { type: 'search', placeholder: 'Search templates by name or task…', 'aria-label': 'Search templates' });
  const list = h('div.tpl-grid.tpl-grid-pick');
  const paint = () => {
    const shown = items.filter((t) => matches(t, q.value));
    list.replaceChildren(...(shown.length ? shown.map((t) => templateCard(t, { onUse: onPick, onDelete: onDelete ? async (x) => {
      if (await onDelete(x)) { items = items.filter((y) => y !== x); paint(); }
    } : null })) : [h('div.empty-mini', icon('search'), h('span', `No template matches “${q.value.trim()}”.`))]));
  };
  q.addEventListener('input', paint);
  paint();
  return h('div.stack',
    h('div.tpl-pick-bar', h('div.input-icon.search', icon('search'), q),
      manageHref ? h('a.btn.btn-ghost.btn-sm', { href: manageHref, title: 'Make, edit or delete templates' }, icon('sliders'), 'Manage templates') : null),
    list);
}
