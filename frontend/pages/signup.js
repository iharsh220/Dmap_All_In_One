// Item 37: self sign-up like the legacy 4 steps: 1 work email -> verify link, 2 about you, 3 work info, 4 password.
//   /signup            -> email form, then "check your email"
//   /signup?token=...  -> link from the email: about you / work / password, then "account ready"
import { h, icon } from '../assets/js/core/dom.js';
import { get, post } from '../assets/js/core/api.js';
import { go, query } from '../assets/js/core/router.js';
import { busy, setTitle } from '../assets/js/core/ui.js';
import { authLayout } from './login.js';
import { passwordFields } from './changePassword.js';
import { multiPick } from '../components/multiPick.js';

const errBox = () => h('div.error-box.hidden', { role: 'alert' });
const showErr = (box, text) => { box.replaceChildren(icon('alert'), h('div', text)); box.classList.remove('hidden'); };
const field = (label, input, hint) => h('div.field', h('label', { for: input.id }, label), input, hint ? h('p.small.muted', hint) : null);
const head = (title, text, step) => h('div', step ? h('p.small.muted.su-step', `Step ${step} of 4`) : null, h('h2', title), text ? h('p.muted', { style: { marginTop: '6px' } }, text) : null);
const signIn = () => h('p.small.muted', { style: { textAlign: 'center' } }, 'Already have an account? ', h('a', { href: document.baseURI + 'login' }, 'Sign in'));

export default async function signup({ el }) {
  setTitle('Create account');
  // the token leaves the address bar, but stays in this tab (sessionStorage) so a refresh continues the form
  const KEY = 'dmap.signup.token';
  const store = { get: () => { try { return sessionStorage.getItem(KEY) || ''; } catch (e) { return ''; } },
    set: (v) => { try { if (v) sessionStorage.setItem(KEY, v); else sessionStorage.removeItem(KEY); } catch (e) { /* private mode */ } } };
  const fromUrl = query().get('token') || '';
  if (fromUrl) store.set(fromUrl);
  const tok = fromUrl || store.get();
  const box = h('div.auth-box');
  el.append(authLayout(box));
  if (!tok) return emailStep(box);
  history.replaceState({}, '', location.pathname); // keep the token out of the address bar / history
  box.append(h('div.center', h('div.spinner')));
  let info; let opts;
  try { [info, opts] = await Promise.all([post('/auth/signup/check', { token: tok }), get('/auth/signup/options')]); } catch (e) {
    store.set(''); // used / expired: forget it
    box.replaceChildren(head('Link not valid', null), h('div.error-box', icon('alert'), h('div', e.message || 'This link is used, expired or wrong.')),
      h('a.btn.btn-primary.btn-block', { href: document.baseURI + 'signup' }, 'Start again'), signIn());
    return;
  }
  detailSteps(box, tok, info, opts);
}

// step 1: work email -> verify link
function emailStep(box) {
  const email = h('input.input', { type: 'email', id: 'su-email', autocomplete: 'email', placeholder: 'name@alembic.co.in' });
  const msg = errBox();
  const submit = h('button.btn.btn-primary.btn-lg.btn-block', { type: 'submit' }, 'Send verification link');
  const form = h('form.stack', { novalidate: true }, head('Create your D-Map account', 'First, let’s verify your work email.', 1), msg,
    field('Work email', h('div.input-icon', icon('mail'), email)), submit, signIn());
  form.querySelector('label').setAttribute('for', 'su-email');
  box.replaceChildren(form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); msg.classList.add('hidden');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())) { showErr(msg, 'Enter your work email.'); return; }
    const stop = busy(submit);
    try {
      const r = await post('/auth/signup/start', { email: email.value.trim() });
      box.replaceChildren(h('div.stack', head('Check your email', null), h('div.ok-box', icon('mail'),
        h('div', `We sent a link to ${r.email}. Open it on this or any device to finish your account. It works once and expires in ${r.minutes || 30} minutes.`)),
      h('button.btn.btn-secondary.btn-block', { type: 'button', onclick: () => emailStep(box) }, 'Use another email'), signIn()));
    } catch (x) { showErr(msg, x.message); } finally { stop(); }
  });
}

// steps 2-4 after the link
function detailSteps(box, tok, info, opts) {
  const inp = (id, type = 'text', extra = {}) => h('input.input', { id, type, ...extra });
  const sel = (id, ph, items) => h('select.input', { id }, h('option', { value: '' }, ph), items.map((o) => h('option', { value: String(o.id) }, o.name)));
  const first = inp('su-first', 'text', { autocomplete: 'given-name' }); const last = inp('su-last', 'text', { autocomplete: 'family-name' });
  const phone = inp('su-phone', 'tel', { autocomplete: 'tel', inputmode: 'numeric', placeholder: '10-digit mobile number' });
  const dep = sel('su-dep', 'Choose department', opts.departments);
  const des = sel('su-des', 'Choose designation', []);
  const loc = sel('su-loc', 'Choose office location', opts.locations);
  // item 52: divisions in a dropdown with search (a department can have many)
  const divPick = multiPick({ id: 'su-divs', placeholder: 'Choose a department first', empty: 'No division in this department.' });
  divPick.setOptions([]);
  const pw = passwordFields();
  dep.addEventListener('change', () => {
    const d = Number(dep.value);
    // designations linked to the department; none linked -> every designation (once each)
    let dl = opts.designations.filter((x) => x.department_id === d);
    if (!dl.length) { const seen = new Set(); dl = opts.designations.filter((x) => !seen.has(x.id) && seen.add(x.id)); }
    des.replaceChildren(h('option', { value: '' }, dl.length ? 'Choose designation' : 'No designation set up yet'),
      ...dl.map((o) => h('option', { value: String(o.id) }, o.name))); // spread: replaceChildren does not take an array
    const divs = opts.divisions.filter((x) => x.department_id === d);
    divPick.setOptions(divs, divs.length ? 'Choose division(s)' : 'No division in this department');
  });
  const divisionIds = () => divPick.values();

  const steps = [
    { n: 2, title: 'Tell us about yourself', body: [field('First name', first), field('Last name', last), field('Mobile number', phone)],
      check: () => (!first.value.trim() || !last.value.trim() ? 'Enter your first and last name.' : !/^\+?\d{10,13}$/.test(phone.value.replace(/[\s-]/g, '')) ? 'Enter a 10-digit mobile number.' : null) },
    { n: 3, title: 'Your work', body: [field('Department', dep), h('div.field', h('label', { for: 'su-divs' }, 'Division (one or more)'), divPick.el), field('Designation', des, 'Your access in D-Map comes from your designation.'), field('Office location', loc)],
      check: () => (!dep.value ? 'Choose your department.' : !divisionIds().length ? 'Choose at least one division.' : !des.value ? 'Choose your designation.' : !loc.value ? 'Choose your office location.' : null) },
    { n: 4, title: 'Create your password', body: [pw.el], check: () => pw.check() },
  ];
  let i = 0;
  const msg = errBox();
  const holder = h('div.stack');
  const back = h('button.btn.btn-secondary', { type: 'button' }, 'Back');
  const next = h('button.btn.btn-primary.grow', { type: 'submit' }, 'Next');
  const form = h('form.stack', { novalidate: true }, h('p.small.muted', icon('checkCircle', 'small-ico'), ` ${info.email} verified`), holder, msg,
    h('div.row', { style: { gap: '8px' } }, back, next));
  const show = () => {
    const s = steps[i];
    holder.replaceChildren(head(s.title, null, s.n), ...s.body);
    back.classList.toggle('hidden', i === 0);
    next.textContent = i === steps.length - 1 ? 'Create account' : 'Next';
    msg.classList.add('hidden');
  };
  back.addEventListener('click', () => { if (i > 0) { i--; show(); } });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = steps[i].check(); if (err) { showErr(msg, err); return; }
    if (i < steps.length - 1) { i++; show(); return; }
    const stop = busy(next);
    try {
      const r = await post('/auth/signup/complete', { token: tok, firstName: first.value.trim(), lastName: last.value.trim(), phone: phone.value.trim(),
        password: pw.value(), departmentId: Number(dep.value), divisionIds: divisionIds(), designationId: Number(des.value), locationId: Number(loc.value) });
      try { sessionStorage.removeItem('dmap.signup.token'); } catch (x) { /* private mode */ }
      box.replaceChildren(h('div.stack', head('Your account is ready', null), h('div.ok-box', icon('checkCircle'),
        h('div', r.needsAdmin ? 'Your account is active. An administrator will give you your access.' : `You can sign in now${r.granted && r.granted.length ? ` (${r.granted.map((g) => `${g.role.toLowerCase()} · ${g.division}`).join(', ')})` : ''}.`)),
      h('button.btn.btn-primary.btn-lg.btn-block', { type: 'button', onclick: () => go('/login', { replace: true }) }, 'Sign in')));
    } catch (x) { showErr(msg, x.details && x.details.length ? `${x.message}: ${x.details.join(', ')}` : x.message); } finally { stop(); }
  });
  box.replaceChildren(form);
  show();
}
