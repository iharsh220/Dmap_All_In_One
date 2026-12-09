// Item 37: "Forgot password" -> the normal set-password link by email (same answer for any email).
import { h, icon } from '../assets/js/core/dom.js';
import { post } from '../assets/js/core/api.js';
import { busy, setTitle } from '../assets/js/core/ui.js';
import { authLayout } from './login.js';

export default async function forgotPassword({ el }) {
  setTitle('Forgot password');
  const box = h('div.auth-box');
  el.append(authLayout(box));
  const email = h('input.input', { type: 'email', id: 'fp-email', autocomplete: 'email', placeholder: 'name@alembic.co.in' });
  const msg = h('div.error-box.hidden', { role: 'alert' });
  const submit = h('button.btn.btn-primary.btn-lg.btn-block', { type: 'submit' }, 'Send me a link');
  const back = h('p.small.muted', { style: { textAlign: 'center' } }, h('a', { href: document.baseURI + 'login' }, 'Back to sign in'));
  const form = h('form.stack', { novalidate: true },
    h('div', h('h2', 'Forgot your password?'), h('p.muted', { style: { marginTop: '6px' } }, 'Enter your work email. We will send you a link to set a new password.')),
    msg, h('div.field', h('label', { for: 'fp-email' }, 'Work email'), h('div.input-icon', icon('mail'), email)), submit, back);
  box.append(form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); msg.classList.add('hidden');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())) { msg.replaceChildren(icon('alert'), h('div', 'Enter your work email.')); msg.classList.remove('hidden'); return; }
    const stop = busy(submit);
    try {
      const r = await post('/auth/forgot-password', { email: email.value.trim() });
      box.replaceChildren(h('div.stack', h('h2', 'Check your email'), h('div.ok-box', icon('mail'), h('div', `${r.message} The link works once and expires in ${r.minutes || 30} minutes.`)), back));
    } catch (x) { msg.replaceChildren(icon('alert'), h('div', x.message)); msg.classList.remove('hidden'); } finally { stop(); }
  });
}
