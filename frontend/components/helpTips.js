// Item 162 (user 2026-12-23, point 4): short help tips for people new to D-Map.
// - The first time a person opens a page, its tips open by themselves (once; saved on the user, every device).
// - The "?" button in the top bar shows the tips of the page again at any time.
// - Each tip points at a part of the page (highlighted); if that part is not on the screen the tip shows in the middle.
// - Texts per role: pmt = requester, manager = Creative Manager / Lead / Head, artist = creative team, admin.
// To change a text: edit TIPS below (simple words, 1-2 sentences, no API / database words).
import { h, icon } from '../assets/js/core/dom.js';
import { get, post } from '../assets/js/core/api.js';
import { kind, session } from '../assets/js/core/session.js';
import { appPath } from '../assets/js/core/router.js';

const MGR = ['manager', 'admin'];
// one step: sel = what to highlight (first match that is visible), for = roles (empty = everyone)
const TIPS = {
  home: { title: 'Welcome to D-Map', steps: [
    { title: 'Welcome to D-Map', text: 'A quick tour of the most useful parts. It takes less than a minute. You can open it again any time with the ? button at the top.' },
    { sel: '.sidebar, .bottomnav', title: 'Main menu', text: 'Move between Home, your work, projects and more. On a phone the menu is at the bottom.' },
    { sel: '.gs-box, .gs-open', title: 'Search everything', text: 'Find any project, task, file, person or comment. Shortcut: Ctrl K (⌘K on a Mac).' },
    { sel: '[aria-label="Notifications"]', title: 'Notifications', text: 'The bell tells you when something needs you or has changed. Click a message to open the work.' },
    { sel: '.hero, .dc-box', for: ['pmt'], title: 'What needs you', text: 'Home shows the work waiting for your answer first. Please answer shared work within 7 working days, otherwise D-Map is paused for you until you answer.' },
    { sel: '.hero, .dc-box', for: ['artist'], title: 'Your day', text: 'Home shows the tasks given to you, what is due soon and what is late. Start with the top of the list.' },
    { sel: '.hero, .dc-box', for: MGR, title: 'Your team\'s day', text: 'Home shows new requests to accept, work to check and anything late in your team.' },
    { sel: '.fab, a[href$="work-requests/new"]', for: ['pmt', ...MGR], title: 'Start a new request', text: 'Use this button to ask the creative team for new work.' },
    { sel: '[aria-label="Account menu"]', title: 'Your account', text: 'Profile, leave, What\'s new, light / dark mode and sign out are here.' },
  ] },
  'my-work': { title: 'My work', steps: [
    { sel: '.page-head', title: 'My work', text: 'Everything that is yours in one list: projects, tasks and changes.' },
    { sel: '.type-chips, .toolbar', title: 'Filter the list', text: 'Use the tabs and filters to see only what you need, for example only what waits for you or what is late.' },
    { sel: '.list-wrap, .cards', title: 'Open an item', text: 'Click a row to open it. The coloured pills show its status and who it is waiting for. The pin keeps it at the top.' },
  ] },
  projects: { title: 'Projects', steps: [
    { sel: '.page-head', title: 'Projects', text: 'All projects you may see, with their tasks and changes.' },
    { sel: '.toolbar, .type-chips', title: 'Find a project', text: 'Search, filter by status or switch between All, Tasks, Changes and Pinned.' },
    { sel: '.list-wrap, .cards', title: 'Status at a glance', text: 'Each row shows the status, who has it now and the dates. Click to open.' },
  ] },
  'new-request': { title: 'New request', steps: [
    { sel: '.req-form', title: 'Tell the team what you need', text: 'Fill in what the work is, the type of work and project, the brand and when you want to go live. Fields with * are required.' },
    { sel: '.req-form textarea', title: 'Describe it clearly', text: 'A clear description saves time and changes later: what, for whom, where it will be used, sizes and text.' },
    { sel: '.req-form [type="file"], .drop', title: 'Add assets', text: 'Attach your assets: briefs, old designs or examples. The team sees them with the request.' },
    { sel: '.req-form button[type="submit"], .req-form .btn-primary', title: 'Send', text: 'The creative manager gets the request, accepts it and plans the tasks. You are told at every step.' },
  ] },
  project: { title: 'Project page', steps: [
    { sel: '.detail-head', title: 'The project', text: 'Number, name and status of the project. The status follows its tasks.' },
    { sel: '.action-bar', title: 'What you can do now', text: '"Your turn" shows the buttons for the next step. When nothing waits for you, it says who it waits for.' },
    { sel: '.trk-card', for: ['pmt'], title: 'Where it is', text: 'The tracker shows the steps of your project and where it is now.' },
    { sel: '.pmt-out, .pj-head', for: ['pmt'], title: 'Your output', text: 'Each piece of work of your project with its latest version. Approve it or ask for changes right here.' }, // item 195
    { sel: '.pj-head', for: [...MGR, 'artist'], title: 'Tasks and changes', text: 'All tasks and changes of the project. Managers add tasks, give them to people and check the work here.' },
    { sel: '.sec-bar', title: 'Details, files, comments, timeline', text: 'Below: the project details, files, comments and every step that happened, with who did it and when.' },
  ] },
  task: { title: 'Task page', steps: [
    { sel: '.detail-head', title: 'The task', text: 'Name, version (V1 = the task, V2 and up = changes), status and difficulty.' },
    { sel: '.out-box', title: 'The output', text: 'The delivered work of this version: files and link. You can open, download and compare versions.' },
    { sel: '.action-bar', for: ['artist'], title: 'Your next step', text: 'Accept the task, start it, then "Send work to the manager" with your files or link.' },
    { sel: '.action-bar', for: MGR, title: 'Your next step', text: 'Give the task to someone, check the work, approve and send it to the requester, or raise a change. Other actions (hold, cancel, sister vertical) are here too.' },
    { sel: '.action-bar', for: ['pmt'], title: 'Your answer', text: 'Approve the work or ask for changes. Please answer within 7 working days.' },
    { sel: '.sec-bar', title: 'More about the task', text: 'Instructions, files, comments and the timeline of every step.' },
  ] },
  change: { title: 'Change page', steps: [
    { sel: '.chg-chain', title: 'Versions', text: 'Task (V1) and every change (V2, V3 …). Click a version to see it. Only the latest one has buttons.' },
    { sel: '.detail-head', title: 'This change', text: 'What was asked, its status and difficulty.' },
    { sel: '.action-bar', title: 'Next step', text: 'The buttons for this change. "Cancel this change" drops only the change; the task stays.' },
  ] },
  team: { title: 'My Team', steps: [
    { sel: '.page-head', title: 'My Team', text: 'Who is in your team, how much work everyone has and who is on leave.' },
    { sel: '.data-table', title: 'Workload', text: 'Open, late and done work per person. Click a name to see their work before you give them more.' },
  ] },
};

// app path -> tips key
export function pageKey(path) {
  if (path === '/') return 'home';
  if (path === '/my-work') return 'my-work';
  if (['/projects', '/work-requests', '/tasks'].includes(path)) return 'projects';
  if (path === '/work-requests/new' || /^\/work-requests\/[^/]+\/edit$/.test(path)) return 'new-request';
  if (/^\/work-requests\/[^/]+$/.test(path)) return 'project';
  if (/^\/tasks\/[^/]+\/[^/]+\/changes\/[^/]+$/.test(path) || /^\/changes\/[^/]+$/.test(path)) return 'change';
  if (/^\/tasks\/[^/]+$/.test(path)) return 'task';
  if (path === '/team') return 'team';
  return null;
}

const stepsFor = (key) => {
  const t = TIPS[key]; if (!t) return [];
  const role = kind();
  return t.steps.filter((s) => !s.for || s.for.includes(role));
};
const visible = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
const target = (sel) => (sel ? [...document.querySelectorAll(sel)].find(visible) || null : null);

let state = null; // { seen:Set, autoShow }
let running = null;

// item 196: a copy of the seen pages in this browser too, so a failed save never shows the same tips again here
const localKey = () => `dmap.helpSeen.${(session.me && session.me.id) || 'x'}`;
const localSeen = () => { try { return JSON.parse(localStorage.getItem(localKey()) || '[]'); } catch (_) { return []; } };
function markSeen(key, how) {
  if (state) state.seen.add(key);
  try { const l = localSeen(); if (!l.includes(key)) localStorage.setItem(localKey(), JSON.stringify([...l, key].slice(-60))); } catch (_) { /* private mode */ }
  post('/me/help/seen', { page: key, how }).catch(() => {});
}

async function load() {
  if (state) return state;
  try { const r = await get('/me/help'); state = { seen: new Set(r.seen || []), autoShow: r.autoShow !== false }; } catch (_) { state = { seen: new Set(), autoShow: false }; }
  return state;
}

// after a page is shown: its tips once (not while another window is open)
export async function autoHelp(path) {
  const key = pageKey(path);
  if (!key || running) return;
  const s = await load();
  if (!s.autoShow || s.seen.has(key) || localSeen().includes(key)) return;
  for (let i = 0; i < 20 && document.querySelector('.modal-backdrop'); i += 1) await new Promise((r) => setTimeout(r, 1500));
  if (document.querySelector('.modal-backdrop') || running) return;
  await new Promise((r) => setTimeout(r, 700)); // the page settles (lists load)
  if (pageKey(appPath()) !== key || s.seen.has(key)) return; // the person moved on meanwhile
  startTips(key);
}

// the "?" button: the tips of this page (or the general tour when the page has none)
export function helpButton(getPath) {
  return h('button.icon-btn.help-btn', { type: 'button', 'aria-label': 'Help for this page', title: 'Help for this page',
    onclick: () => startTips(pageKey(getPath()) || 'home') }, h('span.help-q', '?'));
}

export function startTips(key) {
  const steps = stepsFor(key);
  if (!steps.length || running) return;
  // item 196: seen as soon as the tips open (once means once: reload / restart / leaving in the middle do not repeat them)
  if (!(state && state.seen.has(key))) markSeen(key, 'shown');
  let i = 0;
  const back = h('div.ht-back');
  const spot = h('div.ht-spot');
  const card = h('div.ht-card', { role: 'dialog', 'aria-modal': 'true', 'aria-live': 'polite' });
  document.body.append(back, spot, card);
  const finish = (how) => {
    back.remove(); spot.remove(); card.remove(); window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); document.removeEventListener('keydown', onKey, true);
    running = null;
    markSeen(key, how);
  };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); finish('skipped'); } else if (e.key === 'ArrowRight') go(1); else if (e.key === 'ArrowLeft') go(-1); };
  function place() {
    const st = steps[i]; const el = target(st.sel);
    card.classList.remove('ht-center');
    if (!el) { spot.style.display = 'none'; back.classList.add('ht-dim'); card.classList.add('ht-center'); card.style.top = ''; card.style.left = ''; return; }
    back.classList.remove('ht-dim');
    const r = el.getBoundingClientRect(); const pad = 6;
    Object.assign(spot.style, { display: 'block', top: `${r.top - pad}px`, left: `${r.left - pad}px`, width: `${r.width + pad * 2}px`, height: `${r.height + pad * 2}px` });
    if (window.innerWidth < 640) { card.style.top = ''; card.style.left = ''; return; } // phone: the card sits at the bottom (CSS)
    const cw = card.offsetWidth; const ch = card.offsetHeight;
    let top = r.bottom + 14; if (top + ch > window.innerHeight - 10) top = Math.max(10, r.top - ch - 14);
    const left = Math.min(Math.max(10, r.left), window.innerWidth - cw - 10);
    card.style.top = `${top}px`; card.style.left = `${left}px`;
  }
  function draw() {
    const st = steps[i]; const el = target(st.sel);
    if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    const last = i === steps.length - 1;
    card.replaceChildren(
      h('div.ht-top', h('span.ht-badge', icon('info'), ` ${TIPS[key].title}`), h('span.small.muted', `${i + 1} of ${steps.length}`)),
      h('h3.ht-title', st.title), h('p.ht-text', st.text),
      h('div.ht-foot',
        h('button.btn.btn-ghost.btn-sm', { type: 'button', onclick: () => finish('skipped') }, 'Skip tips'),
        h('div.grow'),
        i > 0 ? h('button.btn.btn-secondary.btn-sm', { type: 'button', onclick: () => go(-1) }, 'Back') : null,
        h('button.btn.btn-primary.btn-sm', { type: 'button', onclick: () => (last ? finish('finished') : go(1)) }, last ? 'Got it' : 'Next')));
    setTimeout(place, el ? 250 : 0); place();
    const btn = card.querySelector('.btn-primary'); if (btn) btn.focus({ preventScroll: true });
  }
  function go(d) { const n = i + d; if (n < 0 || n >= steps.length) return; i = n; draw(); }
  window.addEventListener('resize', place);
  window.addEventListener('scroll', place, true);
  document.addEventListener('keydown', onKey, true);
  running = { key };
  draw();
}

// Profile: "Show the tips again"
export async function resetTips() {
  await post('/me/help/reset', {});
  if (state) state.seen.clear();
  try { localStorage.removeItem(localKey()); } catch (_) { /* private mode */ }
}
