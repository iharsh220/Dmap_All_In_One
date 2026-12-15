// Item 101: every update for my role, newest first (avatar menu > What's new). Opening it = the newest one is seen.
import { h } from '../assets/js/core/dom.js';
import { get, post } from '../assets/js/core/api.js';
import { go } from '../assets/js/core/router.js';
import { errorBox, skeletonRows, empty } from '../assets/js/core/ui.js';
import { releaseCard } from '../components/whatsNew.js';

export default async function whatsNew({ el, title }) {
  title('What\'s new');
  const box = h('div.wn-list', skeletonRows(3));
  el.append(h('div.page-head', h('div.grow', h('h1', 'What\'s new'), h('p', 'New things in D-Map for you, newest first.'))), box);
  let d;
  try { d = await get('/me/whats-new'); } catch (e) { box.replaceChildren(errorBox(e)); return; }
  if (!d.releases.length) { box.replaceChildren(empty({ icon: 'sparkles', title: 'Nothing new yet', text: 'Updates for you will show here.' })); return; }
  box.replaceChildren(...d.releases.map((r, i) => h('div.card', h('div.card-body', releaseCard(r, { latest: i === 0, onLink: (p) => go(p) })))),
    h('p.small.muted', `You are on D-Map v${d.current}.`));
  if (d.unseen.length) post('/me/whats-new/seen', { version: d.releases[0].version }).catch(() => {});
}
