/*
 * Item 201 (user 2026-12-28): Assets and Output on the project, task and change pages.
 *  ASSETS = what the work is made from: a PROJECT asset (no task) or a CHANGE asset (sent with a change).
 *    Item 204 (user 2026-12-29 "sare assets sare task sare changes par dikhenge"): EVERY page shows every asset of the project:
 *    the change assets first (newest change on top), then the project's. Each is tagged Project or Change N · task.
 *    The requester, the creative manager and the creative team add assets any time (project page, task page = project asset,
 *    change page = change asset). A team asset reaches the requester only when the manager shares it (server rule).
 *  OUTPUT = what the creative team made, per task: the latest version open with its files and links, earlier versions
 *    one click away, each with version, date, who sent it, how many files and where it stands.
 * Comment files stay under their comment. Same list call and visibility rules as before (attachment.service list).
 */
import { h, icon } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { kind } from '../assets/js/core/session.js';
import { fmtDateTime, errorBox } from '../assets/js/core/ui.js';
import { statusBadge } from './list.js';
import { section } from './section.js';
import { fileRow, linkRow, fileDrop, uploadFiles } from './files.js';

const isAssetFile = (f) => f.purpose !== 'comment' && (f.purpose === 'change_reference' || (!f.task_id && ['pmt_upload', 'request_brief', 'other'].includes(f.purpose)));
const isOutputFile = (f) => Boolean(f.task_id) && ['submission', 'other', 'raw_file'].includes(f.purpose);

const PLACE = (pmt) => ({
  PMT_REVIEW: pmt ? 'Ready for your check' : 'With the requester for approval', COMPLETED: 'Approved', CANCELLED: 'Cancelled', ON_HOLD: 'On hold',
  MANAGER_REVIEW: pmt ? 'Being checked' : 'With the manager for check', MANAGER_REWORK: 'Being fixed',
});

/**
 * page: 'project' | 'task' | 'change'
 * wr (project page), task (task / change page), change (change page)
 * upload: { assets: bool, output: bool, purpose (project page asset purpose) }
 */
export function assetsOutput({ page, wr = null, task = null, change = null, upload = {}, showOutput = true, open = false }) {
  const pmt = kind() === 'pmt';
  const listPath = page === 'project' ? `/work-requests/${wr.id}/attachments` : `/tasks/${task.id}/attachments`;
  const changes = page === 'project' ? (wr.changes || []) : (task.changes || []);
  const changeOf = new Map(changes.map((c) => [Number(c.id), c]));
  const tasks = page === 'project' ? wr.tasks : [task];
  // version number of a file: from its revision (project: the change rounds; task: its revisions); V1 when not found
  const revNo = new Map();
  if (page === 'project') for (const c of changes) revNo.set(Number(c.revision_id), Number(c.revision_no));
  else for (const r of task.revisions || []) revNo.set(Number(r.id), Number(r.revision_no));
  const versionOf = (f) => Number(f.revision_no) || revNo.get(Number(f.revision_id)) || 1;
  const changeLabel = (id) => { const c = changeOf.get(Number(id)); return c ? `Change ${Number(c.revision_no) - 1}` : 'Change'; };

  const assetList = h('div.files'); const outBody = h('div.ao-out');
  const aCard = h('div.card', { id: 'files' }, h('div.card-head', h('h2', 'Assets')), h('div.card-body.stack', { style: { gap: '12px' } },
    h('p.small.muted', { style: { margin: 0 } }, page === 'task' ? 'Every asset of the project: the changes\' (newest first), then the project\'s.'
      : page === 'change' ? 'Every asset of the project: the changes\' (newest first), then the project\'s.' : 'Brief, references and files sent with a change. Tagged Project or Change.'),
    assetList));
  const oCard = h('div.card', { id: 'output-files' }, h('div.card-head', h('h2', 'Output')), h('div.card-body.stack', { style: { gap: '12px' } },
    h('p.small.muted', { style: { margin: 0 } }, 'Work made by the creative team, per task: the latest version first, earlier versions one click away.'), outBody));
  const assets = section(aCard, { key: `${page}.assets`, open });
  const output = showOutput ? section(oCard, { key: `${page}.output`, open }) : null;

  const tagged = (f) => {
    const row = fileRow(f, { canShare: state.canShare, canReupload: state.canReupload, onDone: load });
    // item 204: the change's number + its task (another task's change shows which task it is for)
    const n = Number(f.change_revision_no) - 1;
    const label = n > 0 ? `Change ${n}` : changeLabel(f.change_request_id);
    const other = page === 'project' || Number(f.task_id) !== Number(task && task.id);
    const tag = f.purpose === 'change_reference'
      ? h('span.mchip.c-change.ao-tag', label, other && f.change_task_title ? ` · ${f.change_task_title}` : '')
      : h('span.mchip.c-blue.ao-tag', 'Project');
    const meta = row.querySelector('.f-main .small');
    if (meta) meta.prepend(tag, ' ');
    return row;
  };

  const state = { canShare: false, canReupload: false };
  async function load() {
    assetList.replaceChildren(h('div.center', h('div.spinner'))); outBody.replaceChildren(h('div.center', h('div.spinner')));
    let r;
    try { r = await get(listPath, page === 'project' ? {} : { with: 'project_assets' }); } catch (e) {
      assetList.replaceChildren(errorBox(e, load)); outBody.replaceChildren(); return;
    }
    state.canShare = r.canShare; state.canReupload = r.canReupload;
    const items = r.items || [];
    const a = items.filter(isAssetFile);
    // item 204: the change assets first (newest change first), then the project's assets (oldest first)
    const isCh = (f) => f.purpose === 'change_reference';
    a.sort((x, y) => isCh(y) - isCh(x) || (isCh(x) ? (Number(y.change_request_id) - Number(x.change_request_id)) || y.id - x.id : x.id - y.id));
    assets.setHint(a.length ? String(a.length) : 'none yet');
    assetList.replaceChildren(...(a.length ? a.map(tagged) : [h('p.small.muted', { style: { textAlign: 'center', margin: 0 } }, 'No assets yet.')]));

    const outs = items.filter(isOutputFile);
    const links = (r.links || []).map((l) => ({ ...l, isLink: true }));
    if (output) output.setHint(outs.length + links.length ? String(outs.length + links.length) : 'none yet');
    const groups = tasks.filter((t) => t.status !== 'CANCELLED' || outs.some((f) => Number(f.task_id) === Number(t.id)))
      .map((t) => outputGroup(t, outs.filter((f) => Number(f.task_id) === Number(t.id)), links.filter((l) => Number(l.task_id) === Number(t.id))))
      .filter(Boolean);
    outBody.replaceChildren(...(groups.length ? groups : [h('p.small.muted', { style: { textAlign: 'center', margin: 0 } }, 'No output yet.')]));
  }

  // one task: its versions (newest first); the latest open, the earlier ones in a list that opens on click
  function outputGroup(t, files, links) {
    const byV = new Map();
    for (const f of [...files, ...links]) { const v = versionOf(f); if (!byV.has(v)) byV.set(v, []); byV.get(v).push(f); }
    if (!byV.size && page === 'project') return null; // project page: only tasks with output
    const vers = [...byV.keys()].sort((x, y) => y - x);
    const now = Number(t.current_revision_no) || 1;
    const info = (v, list) => {
      const at = list.map((f) => f.submitted_at || f.uploaded_at).filter(Boolean).sort().pop();
      const by = [...new Set(list.map((f) => f.submitted_by_name || f.uploaded_by_name).filter(Boolean))].join(', ');
      const nFiles = list.filter((f) => !f.isLink).length; const nLinks = list.length - nFiles;
      const where = v < now ? h('span.mchip.c-change', `Changes asked (V${v + 1})`)
        : t.phase !== undefined ? statusBadge('task', t.status, null, t.phase) : h('span.mchip.c-blue', PLACE(pmt)[t.status] || 'Being made');
      return h('div.ao-info', h('b', `Version ${v}`), v === 1 ? h('span.small.muted', ' (first work)') : h('span.small.muted', ` (change ${v - 1})`),
        where, h('span.small.muted', [at ? `Sent ${fmtDateTime(at)}` : '', by ? `by ${by}` : '', `${nFiles} file${nFiles === 1 ? '' : 's'}${nLinks ? ` + ${nLinks} link${nLinks === 1 ? '' : 's'}` : ''}`].filter(Boolean).join(' · ')));
    };
    const list = (fs) => h('div.files', fs.map((f) => (f.isLink ? linkRow(f) : fileRow(f, { canShare: state.canShare, canReupload: state.canReupload, onDone: load }))));
    const head = h('div.ao-task-head', h('span.kind-mark.km-task'), h('b', t.title), t.task_no ? h('span.small.light', ` ${t.task_no}`) : null);
    if (!vers.length) return h('div.ao-task', page === 'project' ? head : null, h('p.small.muted', { style: { margin: 0 } }, 'No output yet for this task.'));
    const [latest, ...older] = vers;
    return h('div.ao-task', page === 'project' ? head : null,
      h('div.ao-ver.is-latest', info(latest, byV.get(latest)), list(byV.get(latest))),
      older.length ? h('details.ao-old', h('summary', icon('clock'), ` Earlier versions (${older.length})`),
        h('div.ao-old-list', older.map((v) => h('details.ao-ver', h('summary', info(v, byV.get(v))), list(byV.get(v)))))) : null);
  }

  // drop zones: assets (anyone allowed) and output (the creative team on a task / change)
  if (upload.assets) {
    const fields = page === 'project' ? { purpose: upload.purpose || (pmt ? 'pmt_upload' : 'other') }
      : page === 'task' ? { assetOf: 'project' } : { purpose: 'change_reference', changeRequestId: change.id };
    aCard.querySelector('.card-body').insertBefore(fileDrop(async (fs) => { await uploadFiles(`${listPath}`, fs, fields); load(); },
      { label: page === 'change' ? `Add assets for ${changeLabel(change.id)}: drop here or tap to choose` : 'Add project assets: drop here or tap to choose' }), assetList);
  }
  if (upload.output && output) {
    oCard.querySelector('.card-body').insertBefore(fileDrop(async (fs) => { await uploadFiles(listPath, fs, { purpose: 'other' }); load(); },
      { label: 'Add work files: drop here or tap to choose' }), outBody);
  }
  load();
  return { assets, output, reload: load };
}
