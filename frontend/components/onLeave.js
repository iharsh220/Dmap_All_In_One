// Item 169 (user 2026-12-24): "if koi optional leave par ya leave par hai to dmap me dikhna chahiye ke ye leave par hai sare jaghe".
// Who is on leave / WFH / short hours TODAY, loaded once after sign-in and again every 5 minutes (GET /leaves/today).
// leaveTag(idOrName) gives the small tag shown next to a name: "On leave (Full day)", "On leave (Optional)", "WFH", "Short hours".
// Everyone sees the type (user decision). Lists that only have the name (the "With" column) look the person up by name.
import { h, icon } from '../assets/js/core/dom.js';
import { get } from '../assets/js/core/api.js';
import { fmtDate } from '../assets/js/core/ui.js';

let byId = new Map(); let byName = new Map(); let at = 0; let loading = null;

export function loadLeaves(force = false) {
  if (loading) return loading;
  if (!force && at && Date.now() - at < 5 * 60000) return Promise.resolve();
  loading = get('/leaves/today').then((r) => {
    byId = new Map(); byName = new Map();
    for (const x of r.items || []) { byId.set(Number(x.userId), x); byName.set(String(x.name || '').trim().toLowerCase(), x); }
    at = Date.now();
  }).catch(() => { /* no tags this time */ }).finally(() => { loading = null; });
  return loading;
}

export const leaveOf = (who) => (who === null || who === undefined || who === '' ? null
  : typeof who === 'number' || /^\d+$/.test(String(who)) ? byId.get(Number(who)) || null : byName.get(String(who).trim().toLowerCase()) || null);

// "On leave (Half day)" / "WFH" / "Short hours"; dayType = leaves.day_type
export function leaveText(dayType) {
  if (!dayType) return '';
  if (dayType === 'WFH') return 'WFH';
  if (dayType === 'Short Hours') return 'Short hours';
  return `On leave (${dayType === 'Optional Leave' ? 'Optional' : dayType})`;
}

export function leaveTag(who, { dayType, from, to } = {}) {
  const l = dayType ? { dayType, from, to, away: !['WFH', 'Short Hours'].includes(dayType) } : leaveOf(who);
  if (!l) return null;
  const until = l.to && l.from && l.to !== l.from ? `${fmtDate(l.from)} to ${fmtDate(l.to)}` : l.to ? fmtDate(l.to) : '';
  return h('span.ptag', { class: l.away ? 't-leave' : 't-wfh', title: `${leaveText(l.dayType)}${until ? ` · ${until}` : ''}` }, icon('calendar'), ` ${leaveText(l.dayType)}`);
}

// the name with its tag (or the plain name when the person works today); id is better than the name when known
export const nameWithLeave = (name, id) => {
  if (!name) return name;
  const tag = leaveTag(id !== undefined && id !== null ? id : name);
  return tag ? h('span.nm-leave', name, ' ', tag) : name;
};
