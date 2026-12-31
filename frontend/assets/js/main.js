// Boot: routes, sign-in gate, page rendering.
// A page module exports default async ({ el, params, title }) and fills `el`.
import { BRAND_LIBRARY } from './core/features.js';
import { h, clear } from './core/dom.js';
import { token, setAuthHandlers, tryRefresh } from './core/api.js';
import { route, onRender, start, go, appPath } from './core/router.js';
import { session, loadSession, refreshSummary } from './core/session.js';
import { errorBox, setTitle, pageLoader, toast } from './core/ui.js';
import { shell, resetShell, goLive } from '../../components/shell.js';
import { promptFeedbackDue } from '../../components/feedback.js';
import { promptQc } from '../../components/qc.js';
import { promptWhatsNew } from '../../components/whatsNew.js';
import { promptChangeChecks } from '../../components/changeCheck.js'; // item 160
import { promptReviewBlock } from '../../components/reviewWait.js'; // item 161
import { autoHelp } from '../../components/helpTips.js'; // item 162
import { initPwa, resumePush } from '../../components/push.js'; // item 163
import { loadLeaves } from '../../components/onLeave.js'; // item 169

// item 63 / 145: an approved output or a completed project without feedback opens the form on any page,
// right after the approval (every action refreshes the summary); feedbackPrompt = without those put on "Later" today
document.addEventListener('dmap:summary', (e) => { if (e.detail && Number(e.detail.feedbackPrompt) > 0) promptFeedbackDue(); });
// item 160: a change the manager raised waits for my answer: a window on every page (not on the page of that change)
let checksWaiting = 0;
document.addEventListener('dmap:summary', (e) => { checksWaiting = Number(e.detail && e.detail.changeChecks) || 0; if (checksWaiting > 0) promptChangeChecks(); });
// item 161: shared work not answered in time: D-Map is paused (window on every page except the page of that work)
let reviewBlocked = 0;
document.addEventListener('dmap:summary', (e) => { reviewBlocked = Number(e.detail && e.detail.reviewBlocked) || 0; if (reviewBlocked > 0) promptReviewBlock(); });
// item 146: the Creative Lead's rights change when a manager goes away or comes back: load the rights again and redraw
let coverKey = null;
document.addEventListener('dmap:summary', async (e) => {
  const k = e.detail && typeof e.detail.coverKey === 'string' ? e.detail.coverKey : null;
  if (k === null) return;
  const changed = coverKey !== null && k !== coverKey;
  coverKey = k;
  if (!changed || !session.me) return;
  try { session.me = null; await loadSession(); resetShell(); (await import('./core/ui.js')).refreshPage(); } catch (_) { /* next refresh tries again */ }
});
// item 223: What's new at 09:00 (India) when D-Map is already open (at most once a day, the server keeps "shown")
document.addEventListener('dmap:summary', (e) => { if (e.detail && Number(e.detail.whatsNewDue) > 0) setTimeout(promptWhatsNew, 1000); });
// item 105 (U18): QC questions open by themselves for the manager (after the page had a moment to settle)
document.addEventListener('dmap:summary', (e) => { if (e.detail && Number(e.detail.qcDue) > 0) setTimeout(promptQc, 1500); });

const page = (name) => () => import(`../../pages/${name}.js`);

route('/login', page('login'), { public: true });
route('/set-password', page('setPassword'), { public: true });
route('/signup', page('signup'), { public: true }); // item 37
route('/forgot-password', page('forgotPassword'), { public: true });
route('/change-password', page('changePassword'), { bare: true });
route('/', page('home'));
route('/work-requests', page('requests'));
route('/work-requests/new', page('requestNew'));
route('/work-requests/:id/edit', page('requestNew'));
route('/work-requests/:id', page('requestDetail'));
route('/tasks', page('tasks')); // item 120: opens Projects > Tasks
route('/projects', page('projects')); // item 120
route('/my-work', page('myWork')); // item 120
route('/tasks/:id', page('taskDetail'));
route('/tasks/:id/:version/changes/:changeId', page('changeDetail')); // item 96: one change
route('/changes/:changeId', page('changeDetail')); // short / old link -> swaps to the full URL
route('/task-templates', page('taskTemplates')); // item 98
route('/whats-new', page('whatsNew')); // item 101
// item 87; item 108: hidden for now, an old link opens the home page
route('/brands', BRAND_LIBRARY ? page('brands') : page('home'));
route('/brands/:brand', BRAND_LIBRARY ? page('brands') : page('home'));
route('/team', page('team'));
route('/team/:id', page('teamMember'));
route('/profile', page('profile'));
route('/reports', page('reports'));
route('/feedback', page('myFeedback')); // item 90: PMT's own feedback
route('/admin', page('adminPanel'));
route('/field', page('field')); // item 54: field force for HO staff
route('/support', page('support')); // item 213: my issues / every issue (support team)
route('/support/:id', page('support'));

const app = document.getElementById('app');
let renderSeq = 0;

setAuthHandlers(
  () => { resetShell(); session.me = null; if (appPath() !== '/login') go(`/login?next=${encodeURIComponent(appPath() + location.search)}`, { replace: true }); },
  () => { if (appPath() !== '/change-password') go('/change-password', { replace: true }); },
);

onRender(async (cur) => {
  const my = ++renderSeq;
  const r = cur.route;
  window.scrollTo(0, 0);

  // public pages (sign in, set password)
  if (r && r.public) {
    // item 170: "Keep me signed in": no token (or an ended one) but the refresh cookie is there -> straight in
    if (r.pattern === '/login' && (token.get() || (await tryRefresh()) === true)) {
      try { await ensureSession(); if (my !== renderSeq) return undefined; const n = new URLSearchParams(location.search).get('next'); return go(n && n.startsWith('/') && !n.startsWith('//') ? n : '/', { replace: true }); } catch (_) { /* show login */ }
      if (my !== renderSeq) return undefined;
    }
    resetShell();
    clear(app);
    const el = h('div.page-enter');
    app.append(el);
    return runPage(r, cur.params, el, my);
  }

  // everything else needs a session
  if (!token.get() && (await tryRefresh()) !== true) { // item 170: a kept session gets a new token first
    if (my !== renderSeq) return undefined;
    return go(`/login?next=${encodeURIComponent(cur.path + location.search)}`, { replace: true });
  }
  if (my !== renderSeq) return undefined;
  try { await ensureSession(); } catch (e) {
    if (e.status === 401) return undefined; // handler already sent us to login
    clear(app).append(h('div.content', errorBox(e, () => location.reload())));
    return undefined;
  }
  if (my !== renderSeq) return undefined;
  if (session.me.mustChangePassword && cur.path !== '/change-password') return go('/change-password', { replace: true });
  if (r && r.bare) { resetShell(); clear(app); const el = h('div.page-enter'); app.append(el); return runPage(r, cur.params, el, my); }

  const f = shell();
  if (!app.contains(f.root)) { clear(app).append(f.root); refreshSummary(); goLive(); setTimeout(promptWhatsNew, 1200); setTimeout(resumePush, 2500); } // item 101; item 163: alerts follow the signed-in person
  f.setActive(cur.path);
  clear(f.content);
  const el = h('div.page-enter');
  f.content.append(el);
  if (!r) { notFound(el, f); return undefined; }
  if (checksWaiting > 0) setTimeout(promptChangeChecks, 300); // item 160: again on every page until answered
  if (reviewBlocked > 0) setTimeout(promptReviewBlock, 400); // item 161
  return runPage(r, cur.params, el, my, f);
});

async function ensureSession() {
  if (session.me) { loadLeaves(); return session.me; } // item 169: refreshed every 5 minutes
  const me = await loadSession();
  await loadLeaves(true); // item 169: "On leave" tags ready before the first page draws
  return me;
}

// while a page loads its data: the animated loader in the page + a thin bar on top; both go away
// as soon as the page puts its first content in (or fails)
function startLoading(el) {
  const loader = pageLoader();
  el.append(loader);
  document.body.classList.add('is-loading');
  const done = () => { loader.remove(); obs.disconnect(); document.body.classList.remove('is-loading'); };
  const obs = new MutationObserver(() => { if ([...el.children].some((c) => c !== loader)) done(); });
  obs.observe(el, { childList: true });
  return done;
}

async function runPage(r, params, el, my, f) {
  const stopLoading = startLoading(el);
  try {
    const mod = await r.load();
    if (my !== renderSeq) return;
    await mod.default({ el, params, title: (t) => { setTitle(t); if (f) f.setTitle(t); } });
    afterLogin(); // the page opened fine
    if (f) autoHelp(appPath()); // item 162: the page's help tips, the first time
    if (f) f.content.focus({ preventScroll: true });
  } catch (e) {
    if (my !== renderSeq || e.status === 401) return;
    // item 70: a project / task that no longer exists -> a clear message, never a raw error;
    // straight after sign-in we simply go to My work
    if (e.status === 404) {
      if (afterLogin()) { toast('The page you had open is no longer there. Showing My work.'); go('/', { replace: true }); return; }
      if (f) { clear(el); goneCard(el, f); return; }
    }
    afterLogin();
    clear(el).append(errorBox(e, () => location.reload()));
  } finally { stopLoading(); }
}

// item 70: true (once) when this page was opened by the sign-in redirect
function afterLogin() {
  try { const v = sessionStorage.getItem('dmap.afterLogin'); sessionStorage.removeItem('dmap.afterLogin'); return Boolean(v); } catch (_) { return false; }
}

function goneCard(el, f) {
  setTitle('Not found'); f.setTitle('Not found');
  el.append(h('div.empty', h('h3', 'This item is no longer here'),
    h('p', 'It may have been removed, or the link is old. Your other work is safe.'),
    h('a.btn.btn-primary', { href: document.baseURI }, 'Go to My work')));
}

function notFound(el, f) {
  setTitle('Not found'); f.setTitle('Not found');
  el.append(h('div.empty', h('h3', 'Page not found'), h('p', 'This link does not exist or was moved.'),
    h('a.btn.btn-primary', { href: document.baseURI }, 'Go to My work')));
}

initPwa(); // item 163: app mode (service worker) + alert clicks
start();
