// Sign in. When the user is already signed in on the max number of devices (D-030)
// the API answers 409 SESSION_LIMIT with the device list: the user picks one to
// sign out and we send the login again with logoutSessionId.
import { h, icon } from '../assets/js/core/dom.js';
import { post, token } from '../assets/js/core/api.js';
import { go, query } from '../assets/js/core/router.js';
import { session } from '../assets/js/core/session.js';
import { busy, modal, ago, setTitle, toast } from '../assets/js/core/ui.js';

export function authLayout(form) {
  return h('div.auth',
    h('div.auth-art',
      h('div.orb', { style: { width: '380px', height: '380px', right: '-120px', top: '-120px' } }),
      h('div.orb', { style: { width: '220px', height: '220px', left: '-60px', bottom: '-60px' } }),
      h('div.brand', h('div.brand-mark', 'D'), h('span', 'D-Map', h('small', { style: { color: 'rgba(255,255,255,.75)' } }, 'Alembic Digilabs'))),
      h('div', h('h1', 'Ask for creative work and follow it in one place.'),
        h('p', 'Send a request in a minute. See what waits for you first. Check the work without calling anyone.'),
        h('div.feat', h('div', icon('checkCircle'), 'What waits for you is always on top'), h('div', icon('pin'), 'Pin the work you need often'),
          h('div', icon('phone'), 'Works on phone and PC'))),
      h('div.small', { style: { color: 'rgba(255,255,255,.6)' } }, '© Alembic Digilabs')),
    h('div.auth-form', form));
}

export default async function login({ el }) {
  setTitle('Sign in');
  const email = h('input.input', { type: 'email', id: 'email', autocomplete: 'username', required: true, placeholder: 'name@alembic.co.in' });
  const pw = h('input.input', { type: 'password', id: 'password', autocomplete: 'current-password', required: true, placeholder: 'Password', style: { paddingRight: '44px' } });
  const eye = h('button.icon-btn.pw-toggle', { type: 'button', 'aria-label': 'Show password' }, icon('eye'));
  eye.addEventListener('click', () => {
    const show = pw.type === 'password'; pw.type = show ? 'text' : 'password';
    eye.replaceChildren(icon(show ? 'eyeOff' : 'eye')); eye.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  });
  // item 170: "Keep me signed in on this device": on by default in the installed app (home screen), off in a browser
  const installed = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  const keep = h('input', { type: 'checkbox', id: 'remember', checked: installed });
  const msg = h('div.error-box.hidden', { role: 'alert' });
  const submit = h('button.btn.btn-primary.btn-lg.btn-block', { type: 'submit' }, 'Sign in');
  const form = h('form.auth-box', { novalidate: true },
    h('div', h('div.brand', { style: { padding: 0, marginBottom: '20px' } }, h('div.brand-mark', 'D'), h('span', 'D-Map')),
      h('h2', 'Welcome back'), h('p.muted', { style: { marginTop: '6px' } }, 'Sign in with your Alembic email.')),
    msg,
    h('div.field', h('label', { for: 'email' }, 'Email'), h('div.input-icon', icon('mail'), email)),
    h('div.field', h('label', { for: 'password' }, 'Password'), h('div.input-icon', icon('lock'), pw, eye)),
    h('label.check', { for: 'remember', style: { display: 'flex', gap: '8px', alignItems: 'flex-start', cursor: 'pointer' } }, keep,
      h('span', h('span', 'Keep me signed in on this device'),
        h('span.small.muted', { style: { display: 'block' } }, 'You stay signed in until you sign out, or 90 days without opening D-Map. Do not tick this on a shared computer.'))),
    submit,
    h('p.small.muted', { style: { textAlign: 'center' } }, h('a', { href: document.baseURI + 'forgot-password' }, 'Forgot password?')),
    h('p.small.muted', { style: { textAlign: 'center', marginTop: '-6px' } }, 'New here? ', h('a', { href: document.baseURI + 'signup' }, 'Create your account')));

  const showError = (text) => { msg.replaceChildren(icon('alert'), h('div', text)); msg.classList.remove('hidden'); };

  async function send(extra = {}) {
    const res = await post('/auth/login', { email: email.value.trim(), password: pw.value, remember: keep.checked, ...extra });
    token.set(res.token);
    session.me = null;
    const next = query().get('next');
    // item 70: the page we go back to may be gone (e.g. the DB was emptied): main.js then falls back to My work
    try { if (next && next !== '/') sessionStorage.setItem('dmap.afterLogin', next); } catch (_) { /* private mode */ }
    go(res.mustChangePassword ? '/change-password' : next && next.startsWith('/') && !next.startsWith('//') ? next : '/', { replace: true });
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    msg.classList.add('hidden');
    if (!email.value.trim() || !pw.value) { showError('Enter your email and password.'); return; }
    const stop = busy(submit);
    try { await send(); } catch (err) {
      if (err.code === 'SESSION_LIMIT') pickDevice(err, send);
      else if (err.code === 'ACCOUNT_LOCKED') showError('Too many wrong tries. Your account is locked for a while. Try again later.');
      else if (err.code === 'ACCOUNT_INACTIVE') showError(err.message + '. Ask your admin to activate it.');
      else showError(err.message);
    } finally { stop(); }
  });

  el.append(authLayout(form));
  setTimeout(() => email.focus(), 50);
}

// "You are signed in on 5 devices": choose one to sign out, then continue
function pickDevice(err, send) {
  const d = err.details || {};
  const list = d.sessions || [];
  let chosen = list.length ? list[list.length - 1].id : null; // oldest activity first suggestion
  const rows = list.map((s) => {
    const radio = h('input', { type: 'radio', name: 'device', value: String(s.id), checked: s.id === chosen });
    radio.addEventListener('change', () => { chosen = s.id; });
    const phone = /iPhone|Android|iPad/.test(s.device);
    return h('label.device', radio, h('div.ico', icon(phone ? 'phone' : 'laptop')),
      h('div', { style: { flex: '1', minWidth: '0' } }, h('div.nm', s.device), h('div.small.muted', `Last active ${ago(s.lastSeenAt)}${s.ip ? ` · ${String(s.ip).replace(/^::ffff:/, '')}` : ''}`)));
  });
  modal({
    title: `Already signed in on ${list.length} devices`,
    body: h('div.stack', { style: { gap: '12px' } },
      h('div.info-box', icon('info'), h('div', `You can be signed in on at most ${d.maxSessions || 5} devices. Choose one device to sign out, then you will be signed in here.`)),
      h('div.stack', { style: { gap: '8px' }, role: 'radiogroup', 'aria-label': 'Devices' }, rows)),
    actions: [
      { label: 'Cancel' },
      { label: 'Sign out that device & continue', kind: 'primary', onClick: async () => {
        if (!chosen) return false;
        await send({ logoutSessionId: chosen });
        toast('The other device was signed out');
        return true;
      } },
    ],
  });
}
