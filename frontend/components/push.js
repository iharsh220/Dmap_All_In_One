// Item 163 (user 2026-12-23): D-Map as an app (PWA) + push alerts on phone and computer.
// - initPwa(): registers the service worker (sw.js), keeps the "Install app" prompt, handles alert clicks
// - pushBar(): banner under the top bar "Get D-Map alerts on this device" (Not now = hidden for 14 days on this device)
// - alertsCard(): Profile > Alerts: install, turn alerts on / off on this device, test alert, my devices
// - resumePush(): after sign-in, a browser that already allowed alerts is linked to the signed-in person again
// - pushSignOut(): sign out = this device gets no more alerts for this person
// Every bell notification is sent as an alert. The server logs every step (PUSH.* events).
import { h, icon, clear } from '../assets/js/core/dom.js';
import { get, post, del } from '../assets/js/core/api.js';
import { go } from '../assets/js/core/router.js';
import { refreshSummary } from '../assets/js/core/session.js';
import { toast, toastError, busy, confirmBox, fmtDateTime } from '../assets/js/core/ui.js';

const OFF_KEY = 'dmap.push.off';     // the person turned alerts off on this device: never turn them on by itself
const LATER_KEY = 'dmap.push.later'; // "Not now" time
const LATER_DAYS = 14;
const ls = { get: (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } }, set: (k, v) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (_) { /* private mode */ } } };

const swOk = () => 'serviceWorker' in navigator && window.isSecureContext;
const pushOk = () => swOk() && 'PushManager' in window && 'Notification' in window;
export const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isInstalled = () => (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
let installEvt = null;
let info = null; // GET /me/push (per page load)

function deviceLabel() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox\//.test(ua) ? 'Firefox'
    : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) || /CriOS/.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ? 'iPad'
    : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'computer';
  return `${browser} on ${os}${isInstalled() ? ' (app)' : ''}`;
}

function keyBytes(b64) {
  const s = (b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(s);
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}
const sameKey = (sub, key) => {
  try {
    const k = sub.options && sub.options.applicationServerKey;
    if (!k) return true;
    const a = new Uint8Array(k); const b = keyBytes(key);
    return a.length === b.length && a.every((x, i) => x === b[i]);
  } catch (_) { return true; }
};

async function serverInfo(force) {
  if (!info || force) info = await get('/me/push');
  return info;
}
async function browserSub() {
  if (!pushOk()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}
async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

// call once at start (before the router)
export function initPwa() {
  // an alert opened a new window: mark that bell row read, keep the address clean
  try {
    const u = new URL(location.href); const id = Number(u.searchParams.get('from_push'));
    if (id) { u.searchParams.delete('from_push'); history.replaceState(history.state, '', u.pathname + u.search + u.hash); setTimeout(() => post(`/notifications/${id}/read`, {}).catch(() => {}), 3000); }
  } catch (_) { /* ignore */ }
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; document.dispatchEvent(new CustomEvent('dmap:installable')); });
  window.addEventListener('appinstalled', () => { installEvt = null; toast('D-Map is installed on this device'); document.dispatchEvent(new CustomEvent('dmap:installable')); });
  if (!swOk()) return;
  navigator.serviceWorker.register('sw.js', { scope: './' }).catch(() => { /* no app mode in this browser */ });
  navigator.serviceWorker.addEventListener('message', (e) => {
    const d = e.data || {};
    if (d.type === 'dmap:push') refreshSummary();
    if (d.type === 'dmap:open' && d.path) {
      if (d.id) post(`/notifications/${d.id}/read`, {}).catch(() => {});
      go(d.path);
    }
  });
}

// after sign-in: this browser already allows alerts -> link it to the person who is signed in now
export async function resumePush() {
  try {
    if (!pushOk() || Notification.permission !== 'granted' || ls.get(OFF_KEY)) return;
    const s = await serverInfo();
    if (!s.available) return;
    const sub = await browserSub();
    if (!sub) { await turnOn(true); return; }
    const hsh = await sha256(sub.endpoint);
    if (!s.devices.some((d) => d.endpoint_hash === hsh)) await post('/me/push/subscribe', { subscription: sub.toJSON(), label: deviceLabel() });
  } catch (_) { /* next sign-in tries again */ }
}

export async function turnOn(quiet = false) {
  const s = await serverInfo(true);
  if (!s.available) throw new Error('Push alerts are not switched on for D-Map yet.');
  if (!pushOk()) throw new Error(isIos() && !isInstalled() ? 'On iPhone / iPad, first add D-Map to the Home Screen and open it from there.' : 'This browser cannot show D-Map alerts.');
  const perm = quiet ? Notification.permission : await Notification.requestPermission();
  if (perm !== 'granted') {
    throw new Error(perm === 'denied' ? 'Alerts are blocked for D-Map in this browser. Allow notifications in the site settings (lock icon next to the address), then try again.' : 'Alerts were not allowed.');
  }
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && !sameKey(sub, s.publicKey)) { await sub.unsubscribe().catch(() => {}); sub = null; } // the server key changed
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(s.publicKey) });
  await post('/me/push/subscribe', { subscription: sub.toJSON(), label: deviceLabel() });
  ls.set(OFF_KEY, null);
  info = null;
}

export async function turnOff() {
  const sub = await browserSub();
  if (sub) {
    await post('/me/push/unsubscribe', { endpoint: sub.endpoint, reason: 'turned_off' });
    await sub.unsubscribe().catch(() => {});
  }
  ls.set(OFF_KEY, '1');
  info = null;
}

// sign out: no more alerts for this person on this device (the browser keeps its permission)
export async function pushSignOut() {
  try {
    const sub = await Promise.race([browserSub(), new Promise((r) => setTimeout(() => r(null), 1500))]);
    if (sub) await post('/me/push/unsubscribe', { endpoint: sub.endpoint, reason: 'signed_out' });
  } catch (_) { /* signing out anyway */ }
  info = null;
}

// banner under the top bar (once per shell)
export function pushBar() {
  const el = h('div.push-bar.hidden', { role: 'status' });
  const later = () => { ls.set(LATER_KEY, String(Date.now())); el.classList.add('hidden'); };
  const waiting = () => { const t = Number(ls.get(LATER_KEY)); return t && Date.now() - t < LATER_DAYS * 86400000; };
  (async () => {
    try {
      if (!swOk() || ls.get(OFF_KEY) || waiting()) return;
      const s = await serverInfo();
      if (!s.available) return;
      let line = null;
      if (pushOk() && Notification.permission === 'default') {
        line = h('div.push-line', icon('bell'), h('span.grow', h('b', 'Get D-Map alerts on this device'), ', even when D-Map is closed.'),
          h('button.btn.btn-sm.btn-primary', { type: 'button', onclick: async (e) => {
            const stop = busy(e.currentTarget);
            try { await turnOn(); el.classList.add('hidden'); toast('Alerts are on for this device'); } catch (x) { toastError(x); } finally { stop(); }
          } }, 'Turn on'),
          h('button.btn.btn-sm.btn-secondary', { type: 'button', onclick: later }, 'Not now'));
      } else if (!pushOk() && isIos() && !isInstalled()) {
        line = h('div.push-line', icon('phone'), h('span.grow', h('b', 'Alerts on iPhone / iPad: '), 'tap Share, then "Add to Home Screen". Open D-Map from the new icon and turn on alerts.'),
          h('button.btn.btn-sm.btn-secondary', { type: 'button', onclick: later }, 'Not now'));
      }
      if (line) { el.replaceChildren(line); el.classList.remove('hidden'); }
    } catch (_) { /* no banner */ }
  })();
  return { el };
}

// Profile > Alerts
export function alertsCard() {
  const body = h('div.card-body.stack');
  const card = h('div.card', { id: 'alerts' }, h('div.card-head', h('h2', 'Phone & computer alerts')), body);
  const btn = (label, kind, fn) => h(`button.btn.btn-sm.${kind}`, { type: 'button', onclick: async (e) => { const stop = busy(e.currentTarget); try { await fn(); } catch (x) { toastError(x); } finally { stop(); paint(); } } }, label);

  async function paint() {
    clear(body).append(h('p.muted', 'Loading…'));
    let s; let sub = null; let mine = '';
    try { s = await serverInfo(true); sub = await browserSub().catch(() => null); if (sub) mine = await sha256(sub.endpoint); } catch (e) { clear(body).append(h('p.muted', e.message)); return; }
    const parts = [];

    // 1. install
    const inst = h('div.stack.alerts-part', h('h3', 'D-Map app'));
    if (isInstalled()) inst.append(h('p', icon('check'), ' D-Map is installed on this device.'));
    else if (installEvt) {
      inst.append(h('p.muted', 'Install D-Map like an app: its own icon and window, without the browser bar.'),
        h('div', btn('Install D-Map app', 'btn-primary', async () => { const e = installEvt; installEvt = null; e.prompt(); await e.userChoice; })));
    } else if (isIos()) inst.append(h('p.muted', 'iPhone / iPad: open D-Map in Safari, tap Share, then "Add to Home Screen".'));
    else inst.append(h('p.muted', 'To install: open the browser menu and choose "Install D-Map" (or "Add to Home screen" on a phone). Chrome and Edge show it on computers and Android.'));
    parts.push(inst);

    // 2. alerts on this device
    const al = h('div.stack.alerts-part', h('h3', 'Alerts on this device'),
      h('p.muted', 'Everything that comes in your bell also comes as an alert on this phone or computer, even when D-Map is closed.'));
    const onHere = Boolean(sub && s.devices.some((d) => d.endpoint_hash === mine));
    if (!s.available) al.append(h('p.muted', 'Alerts are not switched on for D-Map yet. Please ask the D-Map admin.'));
    else if (!pushOk()) al.append(h('p.muted', isIos() && !isInstalled() ? 'On iPhone / iPad, alerts work only in the installed app (iOS 16.4 or newer): add D-Map to the Home Screen first and open it from there.' : 'This browser cannot show alerts. Use Chrome, Edge, Firefox or Safari.'));
    else if (Notification.permission === 'denied') al.append(h('p.muted', 'Alerts are blocked for D-Map in this browser. Allow notifications in the site settings (lock icon next to the address), then come back here.'));
    else if (onHere) {
      al.append(h('p', icon('check'), h('b', ' Alerts are on for this device.')),
        h('div.row.alerts-btns', btn('Send a test alert', 'btn-secondary', async () => { const r = await post('/me/push/test', {}); toast(r.sent ? `Test alert sent to ${r.sent} device(s)` : 'The test alert could not be sent'); }),
          btn('Turn off on this device', 'btn-secondary', async () => { await turnOff(); toast('Alerts are off for this device'); })));
    } else {
      al.append(h('p', 'Alerts are off for this device.'), h('div', btn('Turn on alerts', 'btn-primary', async () => { await turnOn(); toast('Alerts are on for this device'); })));
    }
    parts.push(al);

    // 3. my devices
    if (s.devices.length) {
      parts.push(h('div.stack.alerts-part', h('h3', 'My devices with alerts on'),
        h('ul.alerts-devices', ...s.devices.map((d) => h('li', h('div.grow', h('b', d.label || 'Browser'), d.endpoint_hash === mine ? h('span.muted', ' (this device)') : null,
          h('div.muted.small', `Turned on ${fmtDateTime(d.created_at)}${d.last_success_at ? ` · last alert ${fmtDateTime(d.last_success_at)}` : ''}`)),
        btn('Remove', 'btn-secondary', async () => {
          if (!(await confirmBox('Remove this device?', `${d.label || 'This device'} gets no more D-Map alerts.`, { okLabel: 'Remove' }))) return;
          if (d.endpoint_hash === mine) await turnOff(); else await del(`/me/push/devices/${d.id}`);
          toast('Device removed');
        }))))));
    }
    body.replaceChildren(...parts);
  }
  document.addEventListener('dmap:installable', () => { if (card.isConnected) paint(); });
  return { el: card, onShow: paint };
}
