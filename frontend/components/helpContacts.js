// Item 166 (user 2026-12-23): "Help required" in the side menu (and the account menu on the phone), for everyone.
// A popup: a short message + the people to contact for a D-Map issue (role, email, phone, WhatsApp; click = mail / call / chat).
// An admin (settings.manage) edits it in the same popup; the server logs every change.
import { h, icon } from '../assets/js/core/dom.js';
import { get, put } from '../assets/js/core/api.js';
import { modal, initials, toast, toastError } from '../assets/js/core/ui.js';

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
    lines.length ? h('div.hc-lines', lines) : h('div.small.light', 'Contact details will be added soon.'));
}

function editForm(data, onSaved) {
  const rows = [];
  const list = h('div.hc-edit-list');
  const inp = (v, ph, type = 'text') => h('input.input', { type, value: v || '', placeholder: ph });
  const addRow = (c = {}) => {
    const r = { name: inp(c.name, 'Name *'), role: inp(c.role, 'Role (e.g. Manager)'), email: inp(c.email, 'Email', 'email'),
      phone: inp(c.phone, 'Phone'), whatsapp: inp(c.whatsapp, 'WhatsApp number') };
    const box = h('div.hc-edit-row', r.name, r.role, r.email, r.phone, r.whatsapp,
      h('button.btn.btn-ghost.btn-sm', { type: 'button', title: 'Remove this person', onclick: () => { box.remove(); rows.splice(rows.indexOf(r), 1); } }, icon('trash'), ' Remove'));
    rows.push(r); list.append(box);
  };
  data.contacts.forEach(addRow);
  const msg = h('textarea.textarea', { rows: 2, maxlength: 300 }, data.message);
  const body = h('div.hc-edit',
    h('label.small.muted', 'Message at the top'), msg,
    h('label.small.muted', 'People to contact'), list,
    h('button.btn.btn-secondary.btn-sm', { type: 'button', onclick: () => (rows.length < 6 ? addRow() : toast('At most 6 people', 'err')) }, icon('plus'), ' Add a person'),
    h('div.small.light', 'Everyone in D-Map sees these details. The change is saved in the logs.'));
  modal({ title: 'Edit help contacts', wide: true, body, actions: [
    { label: 'Cancel' },
    { label: 'Save', kind: 'primary', onClick: async () => {
      const contacts = rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, el]) => [k, el.value.trim()])));
      const saved = await put('/help/contacts', { message: msg.value.trim(), contacts });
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
    data.contacts.length ? h('div.hc-grid', data.contacts.map(card)) : h('div.small.light', 'No contacts yet.'));
  const m = modal({ title: 'Help required', wide: true, body, actions: [
    ...(data.canEdit ? [{ label: 'Edit contacts', onClick: () => { editForm(data, () => openHelpContacts()); } }] : []),
    { label: 'Close', kind: 'primary' },
  ] });
  return m;
}
