// Item 149 (user 2026-12-22, "important"): what I pinned shows on Home, My work and Projects.
// pinnedSection() -> { el, show(kinds) }: loads my pins once; show(['project'] | ['task'] | ['change'] | several) paints only
// those kinds (Projects: the open tab; My work: tasks + changes). Nothing pinned of those kinds -> the section is hidden.
import { h, icon } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { href } from '../assets/js/core/router.js';
import { statusBadge, typeMark, internalTag } from './list.js';

const isChange = (t) => Number(t.current_revision_no) > 1;
const taskLink = (t) => (isChange(t) && t.change_public_id ? `/tasks/${t.public_id}/v${t.current_revision_no}/changes/${t.change_public_id}` : `/tasks/${t.public_id || t.id}`);

function pinRow(link, t, sub, entity, status, mark, row = null) {
  return h('a.item-card.is-pinned', { href: href(link), style: { display: 'flex', gap: '10px', alignItems: 'center' } },
    h('span.pin-mark', icon('pin')), typeMark(mark),
    h('div', { style: { flex: '1', minWidth: '0' } }, h('div.t', t), h('div.small.light', sub)),
    internalTag(row), statusBadge(entity, status, null)); // item 153
}

export function pinnedSection({ kinds = ['project', 'task', 'change'] } = {}) {
  const el = h('section.pinned-section.hidden');
  let data = null; let want = kinds;
  function paint() {
    if (!data) return;
    const rows = [];
    if (want.includes('project')) data.workRequests.forEach((r) => rows.push(pinRow(`/work-requests/${r.public_id || r.id}`, r.title, r.request_no, 'work_request', r.status, 'project')));
    data.tasks.forEach((t) => {
      const k = isChange(t) ? 'change' : 'task';
      if (want.includes(k)) rows.push(pinRow(taskLink(t), t.title, `${t.task_no} · ${t.request_no}`, 'task', t.status, k, t));
    });
    el.classList.toggle('hidden', !rows.length);
    el.replaceChildren(...(rows.length ? [h('div.section-title.pin-title', icon('pin'), h('h2', `Pinned (${rows.length})`), h('div.grow')), h('div.list-wrap', rows)] : []));
  }
  get('/pins').then((x) => { data = { workRequests: x.workRequests || [], tasks: x.tasks || [] }; paint(); }).catch(() => { /* no pins box */ });
  return { el, show(k) { want = k; paint(); } };
}
