// Forced password change (temporary / expired password). Also exports the
// password fields used by the profile page and the set-password page.
import { h, icon } from '../assets/js/core/dom.js';
import { post } from '../assets/js/core/api.js';
import { go } from '../assets/js/core/router.js';
import { session } from '../assets/js/core/session.js';
import { busy, setTitle, toast } from '../assets/js/core/ui.js';
import { authLayout } from './login.js';
import { signOut } from '../components/shell.js';

// policy (same as the API): at least 10 characters, letters and numbers
export function passwordFields({ withCurrent = false } = {}) {
  const cur = withCurrent ? h('input.input', { type: 'password', id: 'pw-cur', autocomplete: 'current-password' }) : null;
  const pw = h('input.input', { type: 'password', id: 'pw-new', autocomplete: 'new-password' });
  const pw2 = h('input.input', { type: 'password', id: 'pw-new2', autocomplete: 'new-password' });
  const rules = [
    [(s) => s.length >= 10, 'At least 10 characters'],
    [(s) => /[A-Za-z]/.test(s), 'Has a letter'],
    [(s) => /\d/.test(s), 'Has a number'],
  ];
  const list = h('div.small', { style: { display: 'flex', gap: '12px', flexWrap: 'wrap' } });
  const paint = () => list.replaceChildren(...rules.map(([ok, t]) => h('span', { style: { color: ok(pw.value) ? 'var(--success)' : 'var(--text-light)', display: 'inline-flex', gap: '4px', alignItems: 'center' } },
    icon(ok(pw.value) ? 'checkCircle' : 'info'), t)));
  pw.addEventListener('input', paint); paint();
  const el = h('div.stack', { style: { gap: '14px' } },
    cur ? h('div.field', h('label', { for: 'pw-cur' }, 'Current password'), cur) : null,
    h('div.field', h('label', { for: 'pw-new' }, 'New password'), pw, list),
    h('div.field', h('label', { for: 'pw-new2' }, 'Type it again'), pw2));
  return {
    el,
    value: () => pw.value,
    current: () => (cur ? cur.value : undefined),
    check: () => {
      if (cur && !cur.value) return 'Enter your current password.';
      const bad = rules.find(([ok]) => !ok(pw.value)); if (bad) return `New password: ${bad[1].toLowerCase()}.`;
      if (pw.value !== pw2.value) return 'The two new passwords are not the same.';
      return null;
    },
    reset: () => { [cur, pw, pw2].forEach((x) => { if (x) x.value = ''; }); paint(); },
  };
}

export default async function changePassword({ el }) {
  setTitle('Change password');
  const f = passwordFields({ withCurrent: true });
  const msg = h('div.error-box.hidden', { role: 'alert' });
  const submit = h('button.btn.btn-primary.btn-lg.btn-block', { type: 'submit' }, 'Save and continue');
  const form = h('form.auth-box', { novalidate: true },
    h('div', h('h2', 'Set your own password'), h('p.muted', { style: { marginTop: '6px' } },
      'Your password is temporary or has expired. Choose a new one to continue.')),
    msg, f.el, submit,
    h('button.btn.btn-ghost', { type: 'button', onclick: signOut }, icon('logout'), 'Sign out'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = f.check(); if (err) { msg.replaceChildren(icon('alert'), h('div', err)); msg.classList.remove('hidden'); return; }
    const stop = busy(submit);
    try {
      await post('/auth/change-password', { currentPassword: f.current(), newPassword: f.value() });
      session.me = null;
      toast('Password changed');
      go('/', { replace: true });
    } catch (x) { msg.replaceChildren(icon('alert'), h('div', x.message)); msg.classList.remove('hidden'); } finally { stop(); }
  });
  el.append(authLayout(form));
}
