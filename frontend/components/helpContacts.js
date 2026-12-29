// Item 166 (user 2026-12-23): "Help required" in the side menu (and the account menu on the phone), for everyone.
// A popup: a short message + the people to contact for a D-Map issue (role, email, phone, WhatsApp; click = mail / call / chat).
// An admin (settings.manage) picks the people (registered Digilabs users) in the same popup; the server logs every change.
import { h, icon } from '../assets/js/core/dom.js';
import { get, put } from '../assets/js/core/api.js';
import { modal, initials, toast, toastError } from '../assets/js/core/ui.js';
import { go } from '../assets/js/core/router.js';
import { openReportIssue } from './reportIssue.js'; // item 213

const digits = (v) => String(v || '').replace(/[^0-9]/g, '');
// a 10-digit Indian mobile gets 91 in front for WhatsApp
const waLink = (v) => { const d = digits(v); return `https://wa.me/${d.length === 10 ? `91${d}` : d}`; };

function card(c) {
  const lines = [
    c.email ? h('a.hc-line', { href: `mailto:${c.email}`, title: `Email ${c.name}` }, icon('mail'), h('span', c.email)) : null,
    c.phone ? h('a.hc-line', { href: `tel:${c.phone.replace(/[^0-9+]/g, '')}`, title: `Call ${c.name}` }, icon('phone'), h('span', c.phone)) : null,
    c.whatsapp ? h('a.hc-line', { href: waLink(c.whatsapp), target: '_blank', rel: 'noopener', title: `WhatsApp ${c.name}` }, icon('message'), h('span', `WhatsApp ${c.whatsapp}`)) : null,
  ].filter(Boolean);
  return h('div.hc-card',
    h('div.hc-top', h('span.avatar.hc-avatar', initials(c.name)), h('div', h('b', c.name), c.role ? h('div.small.muted', c.role) : null)),
    lines.length ? h('div.hc-lines', lines) : h('div.small.light', 'No email or phone in the profile yet.'));
}

// user 2026-12-23: the admin only PICKS registered Digilabs users; their details come from the user record
async function editForm(data, onSaved) {
  let opts;
  try { opts = await get('/help/contacts/people'); } catch (e) { toastError(e); return; }
  const byId = new Map(opts.items.map((u) => [u.id, u]));
  const rows = [];
  const list = h('div.hc-edit-list');
  const addRow = (id) => {
    const sel = h('select.select', h('option', { value: '' }, `Pick a person (${opts.department})`),
      opts.items.map((u) => h('option', { value: String(u.id), selected: Number(id) === u.id }, u.role ? `${u.name} · ${u.role}` : u.name)));
    const info = h('div.hc-pick-info');
    const show = () => {
      info.replaceChildren();
      const u = byId.get(Number(sel.value));
      if (u) info.append(card(u));
      else info.append(h('span.small.light', 'Pick a person to see their details.'));
    };
    sel.addEventListener('change', show);
    const row = { sel };
    const box = h('div.hc-edit-row', h('div.hc-pick', sel,
      h('button.btn.btn-ghost.btn-sm', { type: 'button', title: 'Remove this person', onclick: () => { box.remove(); rows.splice(rows.indexOf(row), 1); } }, icon('trash'), ' Remove')), info);
    rows.push(row); list.append(box); show();
  };
  (data.userIds && data.userIds.length ? data.userIds : [null]).forEach(addRow);
  const msg = h('textarea.textarea', { rows: 2, maxlength: 300 }, data.message);
  const body = h('div.hc-edit',
    h('label.small.muted', 'Message at the top'), msg,
    h('label.small.muted', `People to contact (registered users of ${opts.department})`), list,
    h('button.btn.btn-secondary.btn-sm', { type: 'button', onclick: () => (rows.length < 6 ? addRow(null) : toast('At most 6 people', 'err')) }, icon('plus'), ' Add a person'),
    h('div.small.light', 'Name, designation, email and phone come from the user\'s profile, so they stay up to date. Everyone in D-Map sees them. The change is saved in the logs.'));
  modal({ title: 'Pick help contacts', wide: true, body, actions: [
    { label: 'Cancel' },
    { label: 'Save', kind: 'primary', onClick: async () => {
      const userIds = rows.map((r) => Number(r.sel.value)).filter(Boolean);
      const saved = await put('/help/contacts', { message: msg.value.trim(), userIds });
      toast(saved.changed ? 'Help contacts saved' : 'Nothing changed');
      onSaved(saved);
    } },
  ] });
}

export async function openHelpContacts() {
  let data;
  try { data = await get('/help/contacts'); } catch (e) { toastError(e); return; }
  const body = h('div.hc',
    h('div.hc-msg', icon('info'), h('span', data.message)),
    data.contacts.length ? h('div.hc-grid', data.contacts.map(card)) : h('div.small.light', data.canEdit ? 'No one picked yet. Use Pick people.' : 'Contacts will be added soon.'),
    // item 213: facing an issue? send it with screenshots; the people above get it by email
    h('div.hc-report', icon('alert'), h('div', h('b', 'Facing an issue?'), h('div.small.muted', 'Send it to the support team with screenshots. You get a ticket number and every reply here.'))));
  const m = modal({ title: 'Help required', wide: true, body, actions: [
    ...(data.canEdit ? [{ label: 'Pick people', onClick: () => { editForm(data, () => openHelpContacts()); } }] : []),
    { label: 'My issues', onClick: () => { go('/support'); } },
    { label: 'Report an issue', kind: 'primary', onClick: () => { setTimeout(openReportIssue, 0); } },
  ] });
  return m;
}
