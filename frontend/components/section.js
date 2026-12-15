// Item 100 (user 2026-12-14): every info card of the project / task / change pages opens and closes with an arrow,
// so the work (tasks, changes, output, updates + the action buttons) is right at the top and nobody scrolls much.
// A closed card is one thin line: title, a short hint ("Files · 4", "Comments · 2 new") and the arrow.
// Each person's choice is kept per card in this browser (localStorage; works without it too).
import { h, icon } from '../assets/js/core/dom.js';

const KEY = (k) => `dmap.sec.${k}`;
const read = (k) => { try { return localStorage.getItem(KEY(k)); } catch (_) { return null; } };
const write = (k, v) => { try { localStorage.setItem(KEY(k), v ? '1' : '0'); } catch (_) { /* private mode */ } };

/*
 * section(card, { key, open, hint, onOpen })
 *   card   = a div.card with a .card-head (h2 inside)
 *   key    = name kept in the browser, e.g. 'project.files'
 *   open   = default when the person never chose (false = closed)
 *   onOpen = called the first time the card is opened (e.g. comments: mark as read)
 * returns { el, setHint(text, { dot }), open(), close(), isOpen() }
 */
export function section(card, { key, open = false, hint = '', onOpen } = {}) {
  const head = card.querySelector('.card-head');
  const title = head && head.querySelector('h2, h3');
  if (!head || !title) return { el: card, setHint() {}, open() {}, close() {}, isOpen: () => true };
  const hintEl = h('span.sec-hint');
  const dot = h('span.sec-dot.hidden', { 'aria-hidden': 'true' });
  title.append(dot, hintEl);
  const btn = h('button.sec-toggle', { type: 'button', 'aria-label': `Open or close ${title.textContent.trim()}` }, icon('chevronDown'));
  head.append(btn);
  card.classList.add('sec');
  head.classList.add('sec-head');
  let opened = false;
  const stored = read(key);
  let isOpen = stored === null ? open : stored === '1';
  const paint = () => {
    card.classList.toggle('is-closed', !isOpen);
    btn.setAttribute('aria-expanded', String(isOpen));
    if (isOpen && !opened) { opened = true; if (onOpen) onOpen(); }
  };
  const set = (v, keep = true) => { isOpen = v; if (keep) write(key, v); paint(); };
  btn.addEventListener('click', (e) => { e.stopPropagation(); set(!isOpen); });
  // a tap anywhere on the head toggles too, except on its own buttons / links / fields
  head.addEventListener('click', (e) => { if (!e.target.closest('button, a, input, select, label, textarea')) set(!isOpen); });
  const setHint = (text, o = {}) => { hintEl.textContent = text ? ` · ${text}` : ''; dot.classList.toggle('hidden', !o.dot); };
  setHint(hint);
  paint();
  card._sec = { set };
  return { el: card, setHint, open: () => set(true, false), close: () => set(false, false), isOpen: () => isOpen };
}

// "Open all / Close all" for the cards inside root
export function openCloseAll(root) {
  const b = h('button.btn.btn-ghost.btn-sm.sec-all', { type: 'button' }, icon('chevronDown'), h('span', 'Open all'));
  const sync = () => {
    const all = [...root.querySelectorAll('.card.sec')];
    const anyClosed = all.some((c) => c.classList.contains('is-closed'));
    b.lastChild.textContent = anyClosed ? 'Open all' : 'Close all';
    b.classList.toggle('up', !anyClosed);
  };
  b.addEventListener('click', () => {
    const all = [...root.querySelectorAll('.card.sec')];
    const openThem = all.some((c) => c.classList.contains('is-closed'));
    all.forEach((c) => c._sec && c._sec.set(openThem));
    sync();
  });
  root.addEventListener('click', () => setTimeout(sync, 0));
  setTimeout(sync, 0);
  return b;
}
