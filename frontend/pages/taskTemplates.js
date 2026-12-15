// Item 98 (user 2026-12-14): "template list alag se dedo jidhr delete kar sake, edit bhi kar sake".
// Managers / Creative Leads keep their team's task templates ready here: search by name, filter by team,
// new / edit / delete. On a project, "Add task > From a template" then shows these as cards.
import { h, icon } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { errorBox, skeletonRows, empty } from '../assets/js/core/ui.js';
import { templateCard, templateEditor, deleteTemplate, matches } from '../components/templates.js';

export default async function taskTemplates({ el, title }) {
  title('Task templates');
  let data = { items: [], teams: [] };
  const q = h('input.input', { type: 'search', placeholder: 'Search by template name or task…', 'aria-label': 'Search templates' });
  const teamSel = h('select.select', { 'aria-label': 'Team' });
  const newBtn = h('button.btn.btn-primary', { type: 'button', onclick: () => templateEditor({ teams: data.teams, done: load }) }, icon('plus'), 'New template');
  const bar = h('div.toolbar', h('div.input-icon.search', icon('search'), q), teamSel);
  const box = h('div', skeletonRows(4));
  el.append(h('div.page-head',
    h('div.grow', h('h1', 'Task templates'), h('p', 'Ready sets of tasks for your team. On a project: Add task → From a template, pick one, assign artists, done.')),
    newBtn), bar, box);

  const paint = () => {
    const team = Number(teamSel.value);
    const shown = data.items.filter((t) => (!team || Number(t.division_id) === team) && matches(t, q.value));
    if (!data.items.length) {
      box.replaceChildren(empty({ icon: 'copy', title: 'No templates yet',
        text: 'Make one here, or open a project and press "Save as template" on its Tasks tab.',
        action: h('button.btn.btn-primary', { type: 'button', onclick: () => templateEditor({ teams: data.teams, done: load }) }, icon('plus'), 'New template') }));
      return;
    }
    if (!shown.length) { box.replaceChildren(h('div.empty-mini', icon('search'), h('span', 'No template matches the search.'))); return; }
    box.replaceChildren(h('p.small.muted.tpl-count', `${shown.length} of ${data.items.length} template${data.items.length === 1 ? '' : 's'}`),
      h('div.tpl-grid', shown.map((t) => templateCard(t, {
        team: data.teams.length > 1,
        onEdit: (x) => templateEditor({ tpl: x, teams: data.teams, done: load }),
        onDelete: async (x) => { if (await deleteTemplate(x)) await load(); },
      }))));
  };
  async function load() {
    try { data = await get('/task-templates'); } catch (e) { box.replaceChildren(errorBox(e, load)); return; }
    const keep = teamSel.value;
    teamSel.replaceChildren(h('option', { value: '' }, 'All teams'), ...data.teams.map((t) => h('option', { value: String(t.id), selected: String(t.id) === keep }, t.name)));
    teamSel.hidden = data.teams.length < 2;
    newBtn.disabled = !data.teams.length;
    paint();
  }
  q.addEventListener('input', paint);
  teamSel.addEventListener('change', paint);
  await load();
}
