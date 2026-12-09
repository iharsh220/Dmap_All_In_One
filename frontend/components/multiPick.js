// Item 52: a dropdown multi-select with search (long lists like divisions do not need scrolling the page).
//   const mp = multiPick({ id, placeholder, empty });  mp.el -> put in the form
//   mp.setOptions([{ id, name }], placeholder?); mp.values() -> [ids]; mp.clear()
import { h, icon } from '../assets/js/core/dom.js';

export function multiPick({ id, placeholder: ph = 'Choose', empty = 'Nothing to choose.', searchAt = 7 } = {}) {
  let options = []; let placeholder = ph;
  const picked = new Set();
  const label = h('span.mp-label', placeholder);
  const btn = h('button.mp-btn', { type: 'button', id, 'aria-haspopup': 'listbox', 'aria-expanded': 'false' }, label, icon('chevronDown'));
  const search = h('input.mp-search', { type: 'search', placeholder: 'Search…', 'aria-label': 'Search' });
  const list = h('div.mp-list', { role: 'listbox', 'aria-multiselectable': 'true' });
  const panel = h('div.mp-panel.hidden', search, list);
  const chips = h('div.mp-chips');
  const el = h('div.mp', btn, panel, chips);

  const open = (yes) => {
    panel.classList.toggle('hidden', !yes); btn.setAttribute('aria-expanded', String(yes));
    // phones: no auto focus (the keyboard would cover the list)
    if (yes && !search.classList.contains('hidden') && !matchMedia('(pointer: coarse)').matches) search.focus();
  };
  const refresh = () => {
    const names = options.filter((o) => picked.has(o.id)).map((o) => o.name);
    label.textContent = names.length ? (names.length <= 2 ? names.join(', ') : `${names.length} selected`) : placeholder;
    btn.classList.toggle('mp-has', names.length > 0);
    chips.replaceChildren(...options.filter((o) => picked.has(o.id)).map((o) => h('span.mp-chip', o.name,
      h('button', { type: 'button', 'aria-label': `Remove ${o.name}`, onclick: () => { picked.delete(o.id); draw(); refresh(); } }, '×'))));
  };
  const draw = () => {
    const f = search.value.trim().toLowerCase();
    const rows = options.filter((o) => !f || o.name.toLowerCase().includes(f));
    list.replaceChildren(...(rows.length ? rows.map((o) => h('label.mp-row', { role: 'option', 'aria-selected': String(picked.has(o.id)) },
      h('input', { type: 'checkbox', value: String(o.id), checked: picked.has(o.id),
        onchange: (e) => { if (e.target.checked) picked.add(o.id); else picked.delete(o.id); refresh(); } }), h('span', o.name)))
      : [h('p.small.muted.mp-none', options.length ? 'No match.' : empty)]));
  };

  btn.addEventListener('click', () => open(panel.classList.contains('hidden')));
  search.addEventListener('input', draw);
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { open(false); btn.focus(); } });
  document.addEventListener('click', (e) => { if (!el.contains(e.target)) open(false); });

  return {
    el,
    setOptions(list2, newPlaceholder) {
      if (newPlaceholder) placeholder = newPlaceholder;
      options = (list2 || []).map((o) => ({ id: Number(o.id), name: String(o.name) }));
      picked.clear(); search.value = '';
      search.classList.toggle('hidden', options.length < searchAt);
      btn.disabled = !options.length; draw(); refresh();
    },
    values: () => options.filter((o) => picked.has(o.id)).map((o) => o.id),
    clear() { picked.clear(); draw(); refresh(); },
  };
}
