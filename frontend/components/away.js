// Item 146 (user 2026-12-21): the manager's "Away" button.
// The manager chooses the Creative Lead(s) of their vertical and an end (a few hours, today, or a date up to 7 days).
// Until then the lead accepts requests, makes and assigns tasks, sends work to another vertical, reviews work and
// accepts changes for them. Delete, cancel and reject stay with the manager. Leave in D-Map switches it on by itself.
// Banner on every page: the manager sees "You are away until …", the lead "You act for …".
import { h, icon, clear } from '../assets/js/core/dom.js';
import { get, post } from '../assets/js/core/api.js';
import { modal, toast, fmtDateTime, field, confirmBox, toastError } from '../assets/js/core/ui.js';
import { refreshSummary } from '../assets/js/core/session.js';
import { href } from '../assets/js/core/router.js';

const WHY = { away: 'away', leave: 'on leave' };
const until = (v) => (v ? ` until ${fmtDateTime(v)}` : ' today');

// banner under the top bar; paint(summary) is called on every summary refresh
export function awayBar() {
  const el = h('div.away-bar.hidden', { role: 'status' });
  const paint = (s) => {
    clear(el);
    if (!s) { el.classList.add('hidden'); return; }
    const parts = [];
    if (s.away) {
      parts.push(h('div.away-line.is-me', icon('clock'), h('span.grow', h('b', `You are away${until(s.away.until)}.`), ` ${s.away.leads.join(', ')} act${s.away.leads.length === 1 ? 's' : ''} for you.`),
        h('button.btn.btn-sm.btn-secondary', { type: 'button', onclick: () => back() }, 'I am back')));
    }
    for (const c of s.covering || []) {
      const who = c.absent.map((a) => `${a.name} (${WHY[a.why] || 'away'}${a.why === 'away' && a.until ? ` until ${fmtDateTime(a.until)}` : ''})`).join(', ');
      parts.push(h('div.away-line.is-lead', icon('users'), h('span.grow', h('b', `You act for ${who}`), c.division ? ` in ${c.division}.` : '.',
        ' You can accept requests, make and assign tasks, send work to another vertical, review work and accept changes. Delete, cancel and reject stay with the manager.')));
    }
    el.replaceChildren(...parts);
    el.classList.toggle('hidden', !parts.length);
  };
  return { el, paint };
}

async function back() {
  if (!(await confirmBox('Are you back?', 'The Creative Lead stops acting for you now.', { okLabel: 'I am back' }))) return;
  try { await post('/me/away/end', {}); toast('Welcome back'); await refreshSummary(); } catch (e) { toastError(e); }
}

// the window where the manager sets "Away"
export async function awayDialog(onDone) {
  const info = await get('/me/away');
  if (!info.canSet) { toast('Only a manager of a vertical can set Away', 'err'); return; }
  const picks = info.leads.map((l) => {
    const cb = h('input', { type: 'checkbox', value: String(l.id), checked: info.leads.length === 1 });
    return { l, cb, el: h('label.fa-row', cb, h('span.grow', h('b', l.name), h('span.small.muted', `${l.divisions}${l.on_leave ? ' · on leave today' : ''}`))) };
  });
  const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const last = new Date(Date.now() + 330 * 60000 + 7 * 864e5).toISOString().slice(0, 10);
  const how = h('select.select', { 'aria-label': 'Away until' },
    h('option', { value: 'h2' }, 'For 2 hours'), h('option', { value: 'h4' }, 'For 4 hours'),
    h('option', { value: 'today', selected: true }, 'Rest of today'), h('option', { value: 'date' }, 'Until a date (up to 7 days)'));
  const date = h('input.input.hidden', { type: 'date', min: today, max: last, value: today, 'aria-label': 'Last day away' });
  how.addEventListener('change', () => date.classList.toggle('hidden', how.value !== 'date'));
  const note = h('input.input', { maxlength: '255', placeholder: 'Optional, e.g. In a client meeting, call if urgent' });
  const body = h('div.stack.fa-form',
    h('p.small.muted', 'While you are away, the Creative Lead(s) you choose can accept requests, make and assign tasks, send work to another vertical, review work and accept changes for you. Delete, cancel and reject stay with you. Every step shows "for you" in the timeline. It ends by itself, or tap "I am back".'),
    info.leads.length ? h('div', h('div.label', 'Who acts for you'), h('div.fa-list', picks.map((p) => p.el)))
      : h('div.warn-box', icon('alert'), h('div', 'Your vertical has no Creative Lead. Please ask the admin.')),
    field('Away until', h('div.row.away-when', how, date), { required: true }),
    field('Note (optional)', note));
  modal({ title: info.current.length ? 'Change Away' : 'I am away', body,
    actions: [{ label: 'Cancel' }, info.leads.length ? { label: 'Set Away', kind: 'primary', onClick: async () => {
      const ids = picks.filter((p) => p.cb.checked).map((p) => Number(p.l.id));
      if (!ids.length) { toast('Choose a Creative Lead', 'err'); return false; }
      const when = how.value === 'h2' ? { hours: 2 } : how.value === 'h4' ? { hours: 4 } : { untilDate: how.value === 'date' ? date.value : today };
      const r = await post('/me/away', { leadUserIds: ids, ...when, note: note.value.trim() || undefined });
      toast(r.uncovered && r.uncovered.length ? `Away set. Nobody covers ${r.uncovered.join(', ')}.` : 'Away set. They are told.');
      await refreshSummary();
      if (onDone) await onDone();
      return true;
    } } : null].filter(Boolean) });
}

// Home of a manager: the Away button, and what was done for me in the last 7 days
export async function awayCard() {
  const s = await get('/me/away').catch(() => null);
  if (!s || !s.canSet) return null;
  const away = s.current.length;
  const done = s.done || [];
  const link = (x) => (x.task_public_id ? `/tasks/${x.task_public_id}` : x.wr_public_id ? `/work-requests/${x.wr_public_id}` : null);
  const what = (x) => String(x.transition_code || '').replace(/_/g, ' ');
  const list = done.length ? h('details.away-done', h('summary', `Done for you in the last 7 days (${done.length})`),
    h('div.dc-list', done.slice(0, 30).map((x) => h('div.dc-row', h('div.grow',
      link(x) ? h('a', { href: href(link(x)) }, h('b', x.task_no || x.request_no || ''), ` ${x.task_title || x.wr_title || ''}`) : h('b', '—'),
      h('div.small.muted', `${what(x)} by ${x.actor_name} · ${fmtDateTime(x.occurred_at)}`)))))) : null;
  const card = h('section.away-card', h('div.row', icon(away ? 'clock' : 'users'),
    h('div.grow', h('b', away ? `You are away until ${fmtDateTime(s.current[0].ends_at)}` : 'Going out?'),
      h('div.small.muted', away ? `${s.current.map((c) => c.cover_name).join(', ')} act${s.current.length === 1 ? 's' : ''} for you.` : 'Tap Away and choose the Creative Lead who acts for you.')),
    h('button.btn.btn-sm', { type: 'button', class: away ? 'btn-secondary' : 'btn-primary', onclick: () => awayDialog(() => import('../assets/js/core/ui.js').then((u) => u.refreshPage())) }, away ? 'Change' : 'Away'),
    away ? h('button.btn.btn-sm.btn-ghost', { type: 'button', onclick: async () => { await back(); (await import('../assets/js/core/ui.js')).refreshPage(); } }, 'I am back') : null), list);
  return card;
}
