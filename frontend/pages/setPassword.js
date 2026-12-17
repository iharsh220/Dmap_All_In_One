// Invite / reset link (D-029): /set-password?token=...
import { h, icon } from '../assets/js/core/dom.js';
import { post } from '../assets/js/core/api.js';
import { go, query } from '../assets/js/core/router.js';
import { busy, setTitle, toast } from '../assets/js/core/ui.js';
import { authLayout } from './login.js';
import { passwordFields } from './changePassword.js';

export default async function setPassword({ el }) {
  setTitle('Set password');
  const tok = query().get('token') || '';
  const box = h('div.auth-box', h('div.center', h('div.spinner')));
  el.append(authLayout(box));
  // remove the token from the address bar / history
  history.replaceState({}, '', location.pathname);

  let info;
  try { info = await post('/auth/password-link/check', { token: tok }); } catch (e) {
    box.replaceChildren(h('h2', 'Link not valid'), h('div.error-box', icon('alert'), h('div', 'This link has expired, was used already, or is wrong. Ask for a new one: it comes by email.')),
      h('a.btn.btn-primary.btn-lg.btn-block', { href: document.baseURI + 'forgot-password' }, 'Ask for a new link'),
      h('a.btn.btn-secondary', { href: document.baseURI + 'login' }, 'Go to sign in'));
    return;
  }
  const f = passwordFields();
  const msg = h('div.error-box.hidden', { role: 'alert' });
  const submit = h('button.btn.btn-primary.btn-lg.btn-block', { type: 'submit' }, 'Save password');
  const form = h('form.stack', { novalidate: true }, msg, f.el, submit);
  box.replaceChildren(h('div', h('h2', info.purpose === 'invite' ? 'Welcome to D-Map' : 'Choose a new password'),
    h('p.muted', { style: { marginTop: '6px' } }, info.name ? `Hi ${info.name}, choose your password.` : 'Choose your password.')), form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = f.check(); if (err) { msg.replaceChildren(icon('alert'), h('div', err)); msg.classList.remove('hidden'); return; }
    const stop = busy(submit);
    try {
      await post('/auth/password-link/use', { token: tok, newPassword: f.value() });
      toast('Password saved. Sign in now.');
      go('/login', { replace: true });
    } catch (x) { msg.replaceChildren(icon('alert'), h('div', x.message)); msg.classList.remove('hidden'); } finally { stop(); }
  });
}
