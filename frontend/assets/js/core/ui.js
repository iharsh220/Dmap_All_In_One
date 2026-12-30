// Shared UI pieces: toast, modal, formatting, loading / empty / error states.
import { h, icon, clear } from './dom.js';

// ---------------------------------------------------------------- toast
export function toast(message, kind = 'ok') {
  const box = document.getElementById('toasts');
  const el = h('div.toast', { class: kind, role: kind === 'err' ? 'alert' : 'status' },
    icon(kind === 'err' ? 'alert' : kind === 'info' ? 'info' : 'checkCircle'), h('div', message));
  box.append(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 220); }, kind === 'err' ? 6000 : 3200);
}
export const toastError = (e) => toast(e && e.message ? e.message : 'Something went wrong', 'err');

// ---------------------------------------------------------------- modal
// modal({ title, body: Node, actions: [{ label, kind, onClick(close) -> may return false to stay open }], wide })
// locked: a form that must be filled (item 63): no close button, Escape and the backdrop do nothing
export function modal({ title, body, actions = [], wide = false, onClose, locked = false }) {
  const prev = document.activeElement;
  const back = h('div.modal-backdrop');
  const box = h('div.modal', { role: 'dialog', 'aria-modal': 'true', 'aria-label': title, class: wide ? 'wide' : '' });
  const close = () => {
    back.remove(); document.removeEventListener('keydown', onKey);
    if (prev && prev.focus) prev.focus();
    if (onClose) onClose();
  };
  const onKey = (e) => {
    if ([...document.querySelectorAll('.modal-backdrop')].pop() !== back) return; // only the window on top listens
    if (e.key === 'Escape' && !locked) close();
    if (e.key === 'Tab') { // keep focus inside
      const f = [...box.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((x) => !x.disabled);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
  };
  const foot = actions.length ? h('div.modal-foot', actions.map((a) => {
    const b = h('button.btn', { type: 'button', class: `btn-${a.kind || 'secondary'}` }, a.label);
    b.addEventListener('click', async () => {
      if (!a.onClick) return close();
      const stop = busy(b);
      try { const r = await a.onClick(close); if (r !== false) close(); } catch (e) { toastError(e); } finally { stop(); }
    });
    return b;
  })) : null;
  box.append(h('div.modal-head', h('h2', title), locked ? null : h('button.icon-btn', { type: 'button', 'aria-label': 'Close', onclick: close }, icon('x'))),
    h('div.modal-body', body), ...(foot ? [foot] : [])); // no "null" text when a window has no buttons
  back.append(box);
  back.addEventListener('mousedown', (e) => { if (e.target === back && !locked) close(); });
  document.addEventListener('keydown', onKey);
  document.body.append(back);
  const first = box.querySelector('.modal-body input, .modal-body textarea, .modal-body select') || box.querySelector('.modal-foot .btn:last-child');
  if (first) setTimeout(() => first.focus(), 30);
  return { close, el: box };
}

export function confirmBox(title, text, { okLabel = 'Yes', cancelLabel = 'Cancel', kind = 'primary' } = {}) {
  return new Promise((resolve) => {
    let done = false;
    modal({ title, body: h('p.muted', text), onClose: () => { if (!done) resolve(false); },
      actions: [{ label: cancelLabel }, { label: okLabel, kind, onClick: () => { done = true; resolve(true); } }] });
  });
}

// ---------------------------------------------------------------- busy button
export function busy(btn) {
  if (!btn) return () => {};
  const old = [...btn.childNodes];
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  clear(btn).append(h('span.spinner'), h('span', old.map((n) => n.textContent).join('').trim() || '…'));
  return () => { btn.disabled = false; btn.removeAttribute('aria-busy'); clear(btn).append(...old); };
}

// ---------------------------------------------------------------- states
// the one loader of the app (user 2026-12-08: "jab tak data nahi aata, best wala animated loader")
export function pageLoader(text = 'Loading…') {
  return h('div.page-loader', { role: 'status', 'aria-live': 'polite' },
    h('div.pl-mark', h('span.pl-ring'), h('span.pl-d', 'D')),
    h('div.pl-dots', h('i'), h('i'), h('i')), h('div.pl-text', text));
}

export function skeletonRows(n = 6) {
  return h('div.sk-rows', Array.from({ length: n }, () => h('div.sk-row',
    h('div.skeleton', { style: { width: '22px', height: '22px', borderRadius: '6px' } }),
    h('div', { style: { flex: '1' } }, h('div.skeleton', { style: { width: `${40 + Math.random() * 40}%`, marginBottom: '8px' } }),
      h('div.skeleton', { style: { width: '30%', height: '10px' } })),
    h('div.skeleton', { style: { width: '90px', height: '22px', borderRadius: '11px' } }))));
}
export function empty({ icon: ic = 'inbox', title, text, action }) {
  return h('div.empty', h('div.ico', icon(ic)), h('h3', title), text ? h('p', text) : null, action || null);
}
export function errorBox(e, retry) {
  return h('div.error-box', { role: 'alert' }, icon('alert'),
    h('div', { style: { flex: '1' } }, h('b', 'Could not load. '), e && e.message ? e.message : '', e && e.requestId ? h('div.small', `Ref: ${e.requestId}`) : null),
    retry ? h('button.btn.btn-sm.btn-secondary', { type: 'button', onclick: retry }, icon('refresh'), 'Retry') : null);
}

// ---------------------------------------------------------------- format
const dFmt = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
const dtFmt = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
// API times are UTC ("2026-12-07 10:00:00.000" or ISO); dates "YYYY-MM-DD" are calendar days
export function toDate(v) {
  if (!v) return null;
  if (v instanceof Date) return v;
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
  const d = new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : `${s.replace(' ', 'T')}Z`);
  return isNaN(d) ? null : d;
}
export const fmtDate = (v) => { const d = toDate(v); return d ? dFmt.format(d) : '—'; };
export const fmtDateTime = (v) => { const d = toDate(v); return d ? dtFmt.format(d) : '—'; };
export function ago(v) {
  const d = toDate(v); if (!d) return '—';
  const s = (Date.now() - d.getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return fmtDate(d);
}
export function dueInfo(v, closed) {
  const d = toDate(v); if (!d) return null;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const days = Math.round((d - today) / 864e5);
  // item 215 (user 2026-12-30): artists could not see the deadline when it said only "Due tomorrow".
  // date = the deadline itself, note = the short reminder under it (late / today / tomorrow)
  const date = fmtDate(d);
  if (closed) return { text: date, cls: '', date };
  if (days < 0) return { text: `${date} · ${-days}d late`, cls: 'overdue', date, note: `${-days}d late` };
  if (days === 0) return { text: `${date} · Due today`, cls: 'overdue', date, note: 'Due today' };
  if (days === 1) return { text: `${date} · Due tomorrow`, cls: 'due-soon', date, note: 'Due tomorrow' }; // amber: red stays for late
  return { text: date, cls: '', date };
}
// item 215: the deadline on top, the reminder under it (lists and cards)
export const dueView = (d, ico = null) => (d.note
  ? h('span.due-2', { class: d.cls }, h('span.due-date', ico, ico ? ' ' : null, d.date), h('span.due-note', d.note))
  : h('span', { class: d.cls }, ico, ico ? ' ' : null, d.text));
export const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map((p) => p[0]).join('').toUpperCase();
// legacy names: low = Visionary, medium = Well-timed, high = Rushed, critical = Delayed
export const PRIO_LABEL = { low: 'Visionary', medium: 'Well-timed', high: 'Rushed', critical: 'Delayed' };
export const prio = (p) => (p ? h('span.prio', { class: `prio-${String(p).toLowerCase()}`, title: `${PRIO_LABEL[String(p).toLowerCase()] || p} request` },
  PRIO_LABEL[String(p).toLowerCase()] || String(p)) : null);
export const field = (label, control, { hint, required, id } = {}) => {
  const fid = id || control.id || `f${Math.random().toString(36).slice(2, 8)}`;
  control.id = fid;
  return h('div.field', h('label', { for: fid, class: required ? 'req' : '' }, label), control, hint ? h('div.hint', hint) : null);
};
export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
// re-render the current page (after an action changed the record).
// Item 148: the page stays where it was scrolled (a pin or a feedback lower down does not jump to the top).
export const refreshPage = async () => {
  const y = window.scrollY;
  const r = await import('./router.js');
  await r.dispatch();
  if (y > 0 && !location.hash) window.scrollTo(0, Math.min(y, document.documentElement.scrollHeight - window.innerHeight));
};
// unread count in the browser tab: "(3) Tasks · D-Map" (kept when the page changes)
let titleBase = 'D-Map'; let titleCount = 0;
const paintTitle = () => { document.title = titleCount ? `(${titleCount > 99 ? '99+' : titleCount}) ${titleBase}` : titleBase; };
export function setTitle(t) { titleBase = t ? `${t} · D-Map` : 'D-Map'; paintTitle(); }
export function setTitleCount(n) { titleCount = Number(n) || 0; paintTitle(); }
