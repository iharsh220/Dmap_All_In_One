// Live updates (D-035): every 30 s (and when the tab comes back) ask /me/updates.
// New in-app notifications slide in at the side for a few seconds (hover = stay,
// click = open), the menu badges / bell count / tab title update by themselves.
// The first call only remembers the newest id, so old notifications never pop up.
import { h, icon } from '../assets/js/core/dom.js';
import { get, post, token } from '../assets/js/core/api.js';
import { go, appPath } from '../assets/js/core/router.js';
import { session } from '../assets/js/core/session.js';
import { ago, setTitleCount, refreshPage } from '../assets/js/core/ui.js';

// B-26: an open project / task / change page tells which project it shows and the last step it knows
let seen = null;
export function watchPage(id, step) { seen = { id: Number(id), step: Number(step) || 0, path: appPath() }; const b = document.querySelector('.live-changed'); if (b) b.remove(); }
function pageChanged(w) {
  if (!seen || !w || seen.path !== appPath() || Number(w.id) !== seen.id || Number(w.step) === seen.step) return;
  const el = document.activeElement;
  const draft = [...document.querySelectorAll('main textarea, main input:not([type=checkbox]):not([type=radio]):not([type=search]):not([type=file])')].some((x) => x.value && x.value !== x.defaultValue);
  if (!draft && !document.querySelector('.modal-backdrop') && !(el && /INPUT|TEXTAREA|SELECT/.test(el.tagName))) { seen = null; refreshPage(); return; }
  if (document.querySelector('.live-changed')) return; // somebody is writing: never take it away, only say it
  const bar = h('div.live-changed', { role: 'status' }, icon('info'), h('div.grow', 'Something changed on this project.'),
    h('button.btn.btn-sm.btn-primary', { type: 'button', onclick: () => { bar.remove(); seen = null; refreshPage(); } }, 'Show the latest'));
  const main = document.querySelector('main'); if (main) main.prepend(bar);
}

const EVERY = 30000;
const SHOW_MS = 7000;
let lastId = null; let timer = null; let running = false; let busy = false; let gen = 0; let hooked = false;

// what kind of news is it (icon, tone, short label)
export function kindOf(code = '') {
  if (/^WORK_REQUEST\.(CREATED|SUBMITTED|RESUBMITTED)/.test(code)) return { ic: 'inbox', tone: 'turn', label: 'New request' };
  if (/^WORK_REQUEST\.(DEFERRED)/.test(code)) return { ic: 'undo', tone: 'turn', label: 'Sent back to you' };
  if (/^TASK\.(ASSIGNED|REASSIGNED)/.test(code)) return { ic: 'tasks', tone: 'turn', label: 'New task for you' };
  if (/^TASK\.SUBMITTED/.test(code)) return { ic: 'upload', tone: 'turn', label: 'Work to review' };
  if (/^REVIEW\.MANAGER_APPROVED/.test(code)) return { ic: 'thumbUp', tone: 'turn', label: 'Ready for your review' };
  if (/^REVIEW\.(MANAGER_REJECTED|PMT_CHANGES_REQUESTED)|^CHANGE_REQUEST\.CREATED/.test(code)) return { ic: 'edit', tone: 'turn', label: 'Changes asked' };
  if (/^REVIEW\.PMT_APPROVED|COMPLETED$/.test(code)) return { ic: 'checkCircle', tone: 'ok', label: 'Approved' };
  if (/^COMMENT\./.test(code)) return { ic: 'message', tone: 'info', label: 'New comment' };
  if (/^ATTACHMENT\./.test(code)) return { ic: 'paperclip', tone: 'info', label: 'New file' };
  if (/CANCELLED|REJECTED/.test(code)) return { ic: 'x', tone: 'bad', label: 'Update' };
  return { ic: 'bell', tone: 'info', label: 'Update' };
}

function stack() {
  let s = document.getElementById('live-stack');
  if (!s) { s = h('div#live-stack.live-stack', { 'aria-live': 'polite', 'aria-label': 'New notifications' }); document.body.append(s); }
  return s;
}

function popup(n) {
  const k = kindOf(n.event_code);
  const close = () => { card.classList.add('out'); setTimeout(() => card.remove(), 250); };
  const open = async () => {
    close();
    if (n.summary) { document.dispatchEvent(new CustomEvent('dmap:open-bell')); return; }
    try { await post(`/notifications/${n.id}/read`); } catch (_) { /* ignore */ }
    poll();
    if (n.link_path) go(n.link_path.split('#')[0]);
  };
  const bar = h('div.live-bar');
  bar.style.animationDuration = `${SHOW_MS}ms`;
  bar.addEventListener('animationend', close);
  const card = h('div.live-card', { class: `tone-${k.tone}`, role: 'status' },
    h('div.live-ico', icon(k.ic)),
    h('div.live-body', h('div.live-k', k.label, h('span', ` · ${ago(n.created_at)}`)), h('div.live-t', k.label !== 'Update' ? String(n.title).replace(/^[^:]{3,60}:\s+/, '') : n.title),
      n.link_path || n.summary ? h('button.btn.btn-sm.btn-primary.live-open', { type: 'button', onclick: open }, n.summary ? 'Show all' : 'Open', icon('chevronRight')) : null),
    h('button.icon-btn.live-x', { type: 'button', 'aria-label': 'Dismiss', onclick: (e) => { e.stopPropagation(); close(); } }, icon('x')),
    bar);
  card.addEventListener('click', (e) => { if (!e.target.closest('button')) open(); });
  const s = stack();
  s.prepend(card);
  while (s.children.length > 3) s.lastChild.remove();
}

export async function poll() {
  if (busy || !token.get() || !session.me) return;
  busy = true;
  const my = gen;
  try {
    const q = lastId === null ? {} : { afterId: lastId };
    if (seen && seen.path === appPath()) q.watch = seen.id;
    const res = await get('/me/updates', q);
    if (my !== gen) return; // signed out while we were asking
    session.summary = res.summary;
    document.dispatchEvent(new CustomEvent('dmap:summary', { detail: res.summary }));
    const fresh = (res.items || []).filter((n) => !n.read_at);
    if (lastId !== null && fresh.length) {
      // oldest first so the newest ends on top; more than 3 at once -> one summary card
      if (fresh.length > 3) popup({ summary: true, event_code: '', title: `${fresh.length} new updates. Click to see them all.`, created_at: fresh[0].created_at });
      else [...fresh].reverse().forEach(popup);
      document.dispatchEvent(new CustomEvent('dmap:news', { detail: fresh }));
      // lists and My work show the new item at once; forms and detail pages are left alone (no lost typing)
      const onList = ['/', '/tasks', '/work-requests'].includes(appPath());
      const typing = document.querySelector('.modal-backdrop') || (document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName));
      if (onList && !typing) refreshPage();
    }
    lastId = Math.max(lastId || 0, res.latestId || 0);
    pageChanged(res.watch);
  } catch (_) { /* offline or signed out: the next tick tries again */ } finally { busy = false; }
}

function tick() {
  clearTimeout(timer);
  if (!running) return;
  timer = setTimeout(async () => { if (document.visibilityState === 'visible') await poll(); tick(); }, EVERY);
}

export function startLive() {
  if (running) return;
  running = true;
  poll(); tick();
  if (!hooked) { hooked = true; document.addEventListener('visibilitychange', () => { if (running && document.visibilityState === 'visible') poll(); }); }
}

export function stopLive() {
  running = false; lastId = null; seen = null; gen += 1; clearTimeout(timer);
  const s = document.getElementById('live-stack'); if (s) s.remove();
  setTitleCount(0);
}
