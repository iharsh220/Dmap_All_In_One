// Item 105 (T1): "Who is this project for?" on the new project form of a manager.
// Search a project requester, or add a person who is not in D-Map yet (name, email, division).
// requesterPick({ divisions, start, onChange }) -> { el, problem(), value(), name() }
import { h, icon } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { debounce, field } from '../assets/js/core/ui.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function requesterPick({ divisions = [], start = null, onChange = () => {} }) {
  let person = start; let adding = false; let asked = 0; let shown = []; let at = -1;
  const box = h('div.req-pick');

  // ---- search ----
  const input = h('input.input', { id: 'req-search', type: 'text', autocomplete: 'off', placeholder: 'Type a name or email', role: 'combobox', 'aria-expanded': 'false', 'aria-controls': 'req-list', 'aria-autocomplete': 'list' });
  const list = h('ul.ss-list.hidden', { id: 'req-list', role: 'listbox', 'aria-label': 'People found' });
  const shut = () => { list.classList.add('hidden'); input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); at = -1; };
  const choose = (p) => { person = { ...p, divisionId: p.divisions[0] && p.divisions[0].id }; shut(); paint(); onChange(); };
  const startAdding = () => { adding = true; shut(); const t = input.value.trim(); if (t.includes('@')) email.value = t; else if (t) name.value = t; paint(); onChange(); (t.includes('@') || !t ? name : email).focus(); };
  const look = debounce(async () => {
    const q = input.value.trim(); const n = (asked += 1);
    if (q.length < 2) { shut(); return; }
    let items = []; let bad = null;
    try { items = (await get('/me/requesters', { q })).items; } catch (e) { bad = e.message; }
    if (n !== asked || person || adding) return; // an older answer, or the person is chosen already
    shown = [...items, null]; at = -1; // the last row = add a new person
    list.replaceChildren(...(items.length ? items.map((p, i) => h('li', { id: `req-${i}`, role: 'option', 'aria-selected': 'false', onmousedown: (e) => { e.preventDefault(); choose(p); } },
      h('b', p.name), h('div.small.muted', `${p.email} · ${p.divisions.map((d) => d.name).join(', ')}`)))
      : [h('li.none', { role: 'presentation' }, bad || 'Nobody found with this name or email.')]),
    h('li.req-new', { id: `req-${items.length}`, role: 'option', 'aria-selected': 'false', onmousedown: (e) => { e.preventDefault(); startAdding(); } }, icon('plus'), ' Add a new person'));
    list.classList.remove('hidden'); input.setAttribute('aria-expanded', 'true');
  }, 250);
  input.addEventListener('input', look);
  input.addEventListener('blur', shut);
  input.addEventListener('keydown', (e) => {
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && shown.length) {
      e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
      [...list.querySelectorAll('[role=option]')].forEach((li, i) => li.classList.toggle('on', i === at)); input.setAttribute('aria-activedescendant', `req-${at}`);
    } else if (e.key === 'Enter') { e.preventDefault(); if (shown.length && !list.classList.contains('hidden')) { const p = shown[Math.max(at, 0)]; if (p) choose(p); else startAdding(); } } else if (e.key === 'Escape') shut();
  });

  // ---- add ----
  const name = h('input.input', { id: 'req-name', maxlength: '150', autocomplete: 'off', placeholder: 'First and last name' });
  const email = h('input.input', { id: 'req-email', type: 'email', maxlength: '190', autocomplete: 'off', placeholder: 'Work email' });
  const div = h('select.select', { id: 'req-div' }, h('option', { value: '' }, 'Choose the division'),
    divisions.filter((d) => d.division_kind !== 'creative').map((d) => h('option', { value: String(d.id) }, d.name)));
  [name, email].forEach((x) => x.addEventListener('input', onChange)); div.addEventListener('change', onChange);

  function paint() {
    if (person) {
      const many = (person.divisions || []).length > 1;
      const sel = many ? h('select.select', { 'aria-label': 'Division', onchange: (e) => { person.divisionId = Number(e.target.value); onChange(); } },
        person.divisions.map((d) => h('option', { value: String(d.id), selected: Number(d.id) === Number(person.divisionId) }, d.name))) : null;
      box.replaceChildren(h('div.req-chosen', h('span.req-ico', icon('user')), h('div.grow', h('b', person.name), h('div.small.muted', [person.email, !many && person.divisions && person.divisions[0] ? person.divisions[0].name : null].filter(Boolean).join(' · '))),
        h('button.btn.btn-sm.btn-secondary', { type: 'button', onclick: () => { person = null; paint(); onChange(); input.value = ''; input.focus(); } }, 'Change')),
      ...(sel ? [field('Their division', sel)] : []));
    } else if (adding) {
      box.replaceChildren(h('div.form-grid', field('Full name', name, { required: true }), field('Work email', email, { required: true }), field('Their division', div, { required: true })),
        h('p.small.muted', 'We make an account for this person and send them an email to set a password. They can then follow this project.'),
        h('button.btn.btn-sm.btn-secondary', { type: 'button', onclick: () => { adding = false; paint(); onChange(); input.focus(); } }, 'Back to search'));
    } else {
      box.replaceChildren(h('div.ss', input, list),
        h('button.btn.btn-sm.btn-secondary.req-add', { type: 'button', onclick: startAdding },
          icon('plus'), 'Not in the list? Add this person'));
    }
  }
  paint();

  return {
    el: box,
    name: () => (person ? person.name : name.value.trim()),
    problem: () => {
      if (person) return null;
      if (!adding) return 'who the project is for';
      if (!name.value.trim()) return 'name of the person';
      if (!EMAIL_RE.test(email.value.trim())) return 'email of the person';
      return div.value ? null : 'division of the person';
    },
    value: () => (person ? { userId: person.id, divisionId: person.divisionId || undefined } : { name: name.value.trim(), email: email.value.trim(), divisionId: Number(div.value) }),
  };
}
