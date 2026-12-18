// /admin: opens the admin dashboard (item 36, exact copy of the legacy admin panel, D-033).
// Admin, manager, creative team: straight to <app>/admin/overview (same sign-in, same token).
// PMT: "coming soon" (user 2026-12-09).
import { h } from '../assets/js/core/dom.js';
import { BASE_PATH } from '../assets/js/core/api.js';
import { kind } from '../assets/js/core/session.js';
import { href } from '../assets/js/core/router.js';
import { empty } from '../assets/js/core/ui.js';

export const ADMIN_URL = `${BASE_PATH}admin/overview`; // item 124: no "api" in the page address

export default async function adminPanel({ el, title }) {
  title('Dashboard');
  if (kind() === 'pmt') {
    el.append(h('div.page-head', h('div.grow', h('h1', 'Dashboard'))),
      empty({ icon: 'grid', title: 'Coming soon', text: 'The Dashboard for requesters comes later. See your projects in My work and Projects.',
        action: h('a.btn.btn-primary', { href: href('/') }, 'Go to My work') }));
    return;
  }
  el.append(empty({ icon: 'grid', title: 'Opening the dashboard…', text: 'If it does not open, use the button.', action: h('a.btn.btn-primary', { href: ADMIN_URL }, 'Open dashboard') }));
  window.location.assign(ADMIN_URL);
}
