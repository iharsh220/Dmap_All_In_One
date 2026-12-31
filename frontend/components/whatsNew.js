// Item 101 (user 2026-12-15): "What's new" after an update, for the person's role, in feature words.
// The window comes once per release ("Got it" is kept on the user, every device); the full list is the page /whats-new.
import { h, icon } from '../assets/js/core/dom.js';
import { get, post } from '../assets/js/core/api.js';
import { href, go } from '../assets/js/core/router.js';
import { modal, fmtDate } from '../assets/js/core/ui.js';
import { WHATS_NEW_POPUP } from '../assets/js/core/features.js';

// one release: version + date, its title, and the items (title, text, optional "Show me")
export function releaseCard(r, { latest = false, onLink } = {}) {
  return h('article.wn-rel',
    h('header.wn-rel-head', h('span.wn-ver', `v${r.version}`), h('span.small.muted', fmtDate(r.date)), latest ? h('span.wn-latest', 'Latest') : null),
    h('h3.wn-rel-title', r.title),
    h('ul.wn-items', r.items.map((i) => h('li.wn-item',
      h('span.wn-dot', icon('sparkles')),
      h('div.wn-body', h('b', i.title), h('p', i.text),
        i.link ? h('a.wn-link', { href: href(i.link), onclick: (e) => { if (onLink) { e.preventDefault(); onLink(i.link); } } }, 'Show me', icon('chevronRight')) : null)))));
}

let asking = false;
// item 223 (user 2026-12-31): at most once a day (kept on the server): when D-Map opens, or at 09:00 when it is already open
// (the summary says whatsNewDue). Once seen, it comes again only with a new release. Waits while another window is open.
export async function promptWhatsNew() {
  if (asking || !WHATS_NEW_POPUP) return;
  asking = true;
  try { await ask(); } finally { asking = false; }
}
async function ask() {
  let d;
  try { d = await get('/me/whats-new'); } catch (_) { return; }
  if (!d.popup || !d.unseen.length) return;
  for (let i = 0; i < 40 && document.querySelector('.modal-backdrop'); i += 1) await new Promise((r) => setTimeout(r, 1500));
  if (document.querySelector('.modal-backdrop')) return; // the next summary asks again
  const latest = d.unseen[0].version;
  const s = await post('/me/whats-new/shown', { version: latest }).catch(() => null);
  if (!s || !s.changed) return; // already shown today (another tab / device)
  let done = false;
  const markSeen = () => { if (done) return; done = true; post('/me/whats-new/seen', { version: latest }).catch(() => {}); };
  const m = modal({
    title: 'What\'s new in D-Map', wide: true, onClose: markSeen,
    body: h('div.wn-pop',
      h('p.small.muted', { style: { margin: 0 } }, d.seen ? 'Since your last visit:' : 'The latest updates for you:'),
      ...d.unseen.map((r, i) => releaseCard(r, { latest: i === 0, onLink: (p) => { m.close(); go(p); } }))),
    actions: [{ label: 'See all updates', onClick: () => { markSeen(); go('/whats-new'); } }, { label: 'Got it', kind: 'primary' }],
  });
}
