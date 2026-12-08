// Profile: who I am, my signed-in devices (max 5, D-030), change password.
import { h, icon, clear } from '../assets/js/core/dom.js';
import { get, post, del } from '../assets/js/core/api.js';
import { session } from '../assets/js/core/session.js';
import { ago, busy, toast, toastError, confirmBox, errorBox, initials } from '../assets/js/core/ui.js';
import { passwordFields } from './changePassword.js';
import { signOut } from '../components/shell.js';

export default async function profile({ el, title }) {
  title('Profile');
  const me = session.me;
  const roleText = (r) => `${r.role.replace(/_/g, ' ').toLowerCase()}${r.scope_type && r.scope_type !== 'tenant' ? ` · ${r.scope_type} ${r.scope_id}` : ''}`;

  const head = h('div.card.card-pad', h('div.row', { style: { gap: '16px' } },
    h('div.avatar', { style: { width: '64px', height: '64px', fontSize: '22px', cursor: 'default' } }, initials(me.name)),
    h('div', { style: { flex: '1', minWidth: '0' } }, h('h1', me.name), h('div.muted', me.email),
      h('div.row', { style: { marginTop: '8px', gap: '6px' } }, me.roles.map((r) => h('span.badge.plain.b-indigo', roleText(r))))),
    h('button.btn.btn-secondary.desktop-only', { type: 'button', onclick: signOut }, icon('logout'), 'Sign out')));

  // devices
  const devBox = h('div.stack', { style: { gap: '8px' } });
  const devCard = h('div.card', { id: 'devices' }, h('div.card-head', h('h2', 'My devices'), h('span.small.muted.devmax')), h('div.card-body', devBox));
  async function loadDevices() {
    clear(devBox).append(h('div.center', h('div.spinner')));
    try {
      const res = await get('/auth/sessions');
      devCard.querySelector('.devmax').textContent = `${res.items.length} of ${res.maxSessions} used`;
      clear(devBox);
      for (const s of res.items) {
        const phone = /iPhone|Android|iPad/.test(s.device);
        devBox.append(h('div.device', { class: s.current ? 'current' : '' }, h('div.ico', icon(phone ? 'phone' : 'laptop')),
          h('div', { style: { flex: '1', minWidth: '0' } }, h('div.nm', s.device, s.current ? h('span.small', { style: { color: 'var(--success)', marginLeft: '8px' } }, 'This device') : null),
            h('div.small.muted', `Signed in ${ago(s.signedInAt)} · last active ${ago(s.lastSeenAt)}${s.ip ? ` · ${String(s.ip).replace(/^::ffff:/, '')}` : ''}`)),
          s.current ? null : h('button.btn.btn-sm.btn-danger', { type: 'button', onclick: async (e) => {
            const stop = busy(e.currentTarget);
            try { await del(`/auth/sessions/${s.id}`); toast('Device signed out'); await loadDevices(); } catch (x) { toastError(x); stop(); }
          } }, 'Sign out')));
      }
      if (res.items.length > 1) {
        devBox.append(h('div', { style: { textAlign: 'right' } }, h('button.btn.btn-sm.btn-ghost', { type: 'button', onclick: async () => {
          if (!(await confirmBox('Sign out other devices?', 'Every device except this one will be signed out.', { okLabel: 'Sign out others', kind: 'danger' }))) return;
          try { const r = await del('/auth/sessions/others'); toast(`${r.signedOut} device(s) signed out`); loadDevices(); } catch (x) { toastError(x); }
        } }, 'Sign out all other devices')));
      }
    } catch (e) { clear(devBox).append(errorBox(e, loadDevices)); }
  }

  // password
  const f = passwordFields({ withCurrent: true });
  const msg = h('div.error-box.hidden', { role: 'alert' });
  const save = h('button.btn.btn-primary', { type: 'submit' }, 'Change password');
  const pwForm = h('form.stack', { novalidate: true, style: { maxWidth: '440px' } }, msg, f.el, h('div', save),
    h('p.small.muted', 'Your other devices are signed out after a password change.'));
  pwForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = f.check(); if (err) { msg.replaceChildren(icon('alert'), h('div', err)); msg.classList.remove('hidden'); return; }
    msg.classList.add('hidden');
    const stop = busy(save);
    try { await post('/auth/change-password', { currentPassword: f.current(), newPassword: f.value() }); f.reset(); toast('Password changed'); loadDevices(); }
    catch (x) { msg.replaceChildren(icon('alert'), h('div', x.message)); msg.classList.remove('hidden'); } finally { stop(); }
  });

  el.append(h('div.stack', head, devCard, h('div.card', { id: 'password' }, h('div.card-head', h('h2', 'Change password')), h('div.card-body', pwForm))));
  loadDevices();
  if (location.hash) setTimeout(() => { const t = document.querySelector(location.hash); if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 100);
}
