// Item 96: the chain of a task and its changes, on the task page and on every change page.
// Task v1 -> Change 1 v2 -> Change 2 v3 ... ; the open page is marked, "Now" = the latest round.
// Many changes (user 2026-12-14: "v20 ya 10 ho to pura nahi"): Task, Change 1, "…", the last two
// (+ the open change when it sits in the middle). "…" goes to the task page's full list of changes.
import { h } from '../assets/js/core/dom.js';
import { href } from '../assets/js/core/router.js';

const SHOW_ALL_UPTO = 6; // Task + 5 changes are always shown in full

// chain: [{ label, version, path, selected, current, reason }] ; listPath: where "…" goes (the task's list)
export function changeChain(chain, { listPath, onMore } = {}) {
  const last = chain.length - 1;
  const sel = chain.findIndex((x) => x.selected);
  const keep = new Set(chain.length <= SHOW_ALL_UPTO ? chain.map((_, i) => i) : [0, 1, last - 1, last, sel].filter((i) => i >= 0));
  const step = (x) => h('li', { class: x.selected ? 'here' : '' },
    x.selected ? h('span.chain-step', { 'aria-current': 'page' }, h('b', x.label), h('span.small', x.version))
      : h('a.chain-step', { href: href(x.path), title: x.reason || x.label }, h('b', x.label), h('span.small', x.version)),
    x.current ? h('span.chain-now', 'Now') : null);
  const items = [];
  for (let i = 0; i <= last; i += 1) {
    if (keep.has(i)) { items.push(step(chain[i])); continue; }
    let j = i; while (j <= last && !keep.has(j)) j += 1;
    const n = j - i;
    const title = `${n} more change${n > 1 ? 's' : ''}: see the full list`;
    items.push(h('li.gap', onMore
      ? h('button.chain-more', { type: 'button', title, 'aria-label': title, onclick: onMore }, '…')
      : h('a.chain-more', { href: href(listPath), title, 'aria-label': title }, '…')));
    i = j - 1;
  }
  return h('nav.card.chg-chain', { 'aria-label': 'Task and its changes' }, h('div.card-body',
    h('div.label', `Task and its changes (${last})`), h('ol.chain', items)));
}
