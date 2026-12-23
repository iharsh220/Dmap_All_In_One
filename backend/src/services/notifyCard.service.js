'use strict';
/*
 * Item 163 (user 2026-12-23): one layout for the bell AND the phone / computer alert, so a person sees at once WHAT work came:
 *   heading : task name (or project name when there is no task)
 *   sub     : project name - TK-… (· Change N) · WR-…        (no task: WR-…)
 *   what    : what happened ("New task for you"; a full sentence stays as it is)
 *   meta    : Due … · High / Critical priority · by …
 *   extra   : the extra text of the bell row (reason …)
 * The requester side never sees an artist's name (D-016): "by the creative team".
 * cards(rows) works on many bell rows at once (3 queries, whatever the count). Rows need id, title, body, recipient_user_id, correlation_id.
 */
const { select } = require('../utils/db');

const plain = (s) => String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const BOSS = ['MANAGER', 'CREATIVE_LEAD', 'CREATIVE_HEAD', 'TENANT_ADMIN', 'SUPER_ADMIN', 'PMT'];
const ph = (a) => a.map(() => '?').join(',');

async function cards(rows) {
  const out = new Map();
  if (!rows.length) return out;
  const ids = rows.map((r) => Number(r.id));
  const work = new Map((await select(`SELECT x.id, wr.request_no, wr.title AS project, wr.priority, wr.requester_user_id, tk.task_no, tk.title AS task, cr.change_no,
        DATE_FORMAT(COALESCE(${require('./deadline.service').ROUND_SQL('tk')}, IF(tk.id IS NULL, ${require('../utils/phase').wrDeadlineSql('wr')}, NULL)), '%d %b %Y') AS due
      FROM notifications x LEFT JOIN work_requests wr ON wr.id = x.work_request_id LEFT JOIN tasks tk ON tk.id = x.task_id
      LEFT JOIN change_requests cr ON cr.id = x.change_request_id WHERE x.id IN (${ph(ids)})`, ids)).map((v) => [Number(v.id), v]));
  const cids = [...new Set(rows.map((r) => r.correlation_id).filter(Boolean))];
  const actors = new Map();
  if (cids.length) {
    const a = await select(`SELECT correlation_id, actor_user_id, actor_name, actor_role_code FROM audit_logs
                             WHERE correlation_id IN (${ph(cids)}) AND actor_type = 'user' AND actor_user_id IS NOT NULL ORDER BY id`, cids);
    for (const x of a) if (!actors.has(x.correlation_id)) actors.set(x.correlation_id, x);
  }
  const backups = new Map(); // requester -> their leave backups
  const requesterSide = async (reqId, uid) => {
    if (!reqId) return false;
    if (Number(reqId) === Number(uid)) return true;
    if (!backups.has(reqId)) backups.set(reqId, (await require('./cover.service').backupsOf(reqId)).map(Number));
    return backups.get(reqId).includes(Number(uid));
  };
  for (const n of rows) {
    const v = work.get(Number(n.id));
    const title = plain(n.title); const extra = plain(n.body);
    if (!v || (!v.task && !v.project)) { out.set(Number(n.id), null); continue; }
    const name = plain(v.task || v.project);
    const cut = title.indexOf(': ');
    const tail = cut > 0 ? title.slice(cut + 2) : '';
    const what = cut > 0 && [v.task_no, v.request_no, name].some((x) => x && tail.includes(x)) ? title.slice(0, cut) : title;
    const sub = v.task
      ? `${plain(v.project)} - ${[v.task_no ? `${v.task_no}${v.change_no ? ` · Change ${v.change_no}` : ''}` : null, v.request_no].filter(Boolean).join(' · ')}`
      : (v.request_no || '');
    let by = null;
    const a = n.correlation_id ? actors.get(n.correlation_id) : null;
    if (a && Number(a.actor_user_id) !== Number(n.recipient_user_id)) {
      by = (await requesterSide(v.requester_user_id, n.recipient_user_id)) && !BOSS.includes(String(a.actor_role_code || '').toUpperCase())
        ? 'by the creative team' : (a.actor_name ? `by ${plain(a.actor_name)}` : null);
    }
    const meta = [v.due ? `Due ${v.due}` : null, ['high', 'critical'].includes(v.priority) ? `${v.priority === 'high' ? 'High' : 'Critical'} priority` : null, by].filter(Boolean).join(' · ');
    out.set(Number(n.id), { heading: name.slice(0, 120), sub: sub.slice(0, 200), what: what.slice(0, 200), meta, extra: extra && extra !== what ? extra.slice(0, 300) : '' });
  }
  return out;
}

// the phone / computer alert: title = heading, text = the other lines
function pushText(n, c) {
  if (!c) return { title: plain(n.title).slice(0, 120) || 'D-Map', body: plain(n.body).slice(0, 300) };
  return { title: c.heading, body: [c.sub, c.what, c.meta, c.extra].filter(Boolean).join('\n').slice(0, 700) };
}

module.exports = { cards, pushText, plain };
