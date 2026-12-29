'use strict';
/*
 * D-Map email templates (item 50, look from legacy Dmap_Backend/email-templates).
 *   base.html          layout: logo + topic chip, purple header, content, help box, banner, footer
 *   notification.html  every app notification (project / task / review / change / alerts / reminders / leave / comment)
 *   link.html          one-time links: sign-up, invite, password reset, forgot password
 *   images/            logo + banner, sent as inline (cid) attachments: Gmail / Outlook block data: images
 * {{x}} = text (HTML-escaped), {{{x}}} = HTML built here. Every email also has a plain-text part.
 * PMT emails never carry artist names: the details come from the project / task, not from people.
 */
const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const cache = new Map();
const read = (f) => { if (!cache.has(f)) cache.set(f, fs.readFileSync(path.join(DIR, f), 'utf8')); return cache.get(f); };
const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fill = (tpl, v) => tpl.replace(/\{\{\{(\w+)\}\}\}/g, (_, k) => (v[k] === undefined || v[k] === null ? '' : String(v[k])))
  .replace(/\{\{(\w+)\}\}/g, (_, k) => esc(v[k]));

const IMAGES = [
  { cid: 'dmap-logo@alembicdigilabs', filename: 'alembic-logo.jpg', path: path.join(DIR, 'images', 'alembic-logo.jpg'), contentDisposition: 'inline' },
  { cid: 'dmap-banner@alembicdigilabs', filename: 'mail-banner.jpg', path: path.join(DIR, 'images', 'mail-banner.jpg'), contentDisposition: 'inline' },
];
const attachmentsFor = (html) => IMAGES.filter((i) => html && html.includes(`cid:${i.cid}`) && fs.existsSync(i.path));
// item 183 (user 2026-12-24): a browser cannot show cid: images, so the admin's email preview gets the same images inline (data:).
// Only for the preview; the real mail keeps cid: + attachments.
const dataUri = new Map();
function inlineImages(html) {
  if (!html) return html;
  let out = html;
  for (const i of IMAGES) {
    if (!out.includes(`cid:${i.cid}`) || !fs.existsSync(i.path)) continue;
    if (!dataUri.has(i.cid)) dataUri.set(i.cid, `data:image/jpeg;base64,${fs.readFileSync(i.path).toString('base64')}`);
    out = out.split(`cid:${i.cid}`).join(dataUri.get(i.cid));
  }
  return out;
}

// ---- blocks ----------------------------------------------------------------------------------
const TONES = {
  info: { bg: '#f1ecff', bar: '#5b2be0', fg: '#2e1a6e' },
  success: { bg: '#e8f7ee', bar: '#16a34a', fg: '#14532d' },
  warn: { bg: '#fff6e5', bar: '#f59e0b', fg: '#7c4a03' },
  danger: { bg: '#fdecec', bar: '#dc2626', fg: '#7f1d1d' },
};
const notice = (tone, strong, text) => {
  const t = TONES[tone] || TONES.info;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin: 0 0 18px 0;"><tr>
<td bgcolor="${t.bg}" style="background-color: ${t.bg}; border-left: 4px solid ${t.bar}; border-radius: 6px; padding: 14px 18px; color: ${t.fg}; font-family: Arial, Helvetica, sans-serif; font-size: 14px; line-height: 21px;">
${strong ? `<strong>${esc(strong)}</strong>${text ? '<br>' : ''}` : ''}${text ? esc(text) : ''}</td></tr></table>`;
};
const paragraphs = (lines) => lines.map((l) => `<p style="margin: 0 0 12px 0;">${esc(l)}</p>`).join('\n');
const details = (rows) => {
  const r = rows.filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '');
  if (!r.length) return '';
  return `<table role="presentation" class="dm-kv" width="100%" cellpadding="0" cellspacing="0" border="0" style="width: 100%; border-collapse: collapse; margin: 6px 0 20px 0; border: 1px solid #edf0f5; border-radius: 8px;">
${r.map(([k, v]) => `<tr><td style="padding: 10px 14px; border-bottom: 1px solid #edf0f5; font-weight: bold; color: #374151; width: 38%; font-size: 14px;">${esc(k)}</td><td class="dm-v" style="padding: 10px 14px; border-bottom: 1px solid #edf0f5; color: #1f2937; font-size: 14px;">${esc(v)}</td></tr>`).join('\n')}
</table>`;
};
const list = (title, items) => (items && items.length ? `<p style="margin: 4px 0 8px 0; font-weight: bold; color: #111827;">${esc(title)}</p>
${items.map((i) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin: 0 0 8px 0;"><tr>
<td bgcolor="#f8f9fb" style="background-color: #f8f9fb; padding: 11px 14px; border: 1px solid #edf0f5; border-radius: 6px; font-size: 14px; line-height: 20px;">${esc(i)}</td></tr></table>`).join('\n')}` : '');
const button = (label, href) => (href ? `<table role="presentation" class="dm-btn" cellpadding="0" cellspacing="0" border="0" align="center" style="margin: 8px auto 22px auto;"><tr>
<td align="center" bgcolor="#5b2be0" style="background-color: #5b2be0; border-radius: 8px;">
<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${esc(href)}" style="height:46px; v-text-anchor:middle; width:260px;" arcsize="15%" stroke="f" fillcolor="#5b2be0"><w:anchorlock/><center style="color:#ffffff; font-family:Arial, Helvetica, sans-serif; font-size:15px; font-weight:bold;">${esc(label)}</center></v:roundrect><![endif]-->
<!--[if !mso]><!--><a href="${esc(href)}" target="_blank" style="display: inline-block; background-color: #5b2be0; color: #ffffff; font-family: Arial, Helvetica, sans-serif; font-size: 15px; font-weight: bold; line-height: 46px; padding: 0 30px; border-radius: 8px; text-decoration: none;">${esc(label)}</a><!--<![endif]-->
</td></tr></table>` : '');
const nextStep = (text) => (text ? notice('info', 'Next step', text) : '');

// ---- what each notification looks like (first match wins) -----------------------------------------------
const CATALOG = [
  [/^PMT\.REVIEW_PENDING_REMINDER$/, { topic: 'Approval Reminder', heading: 'Waiting for your approval', tone: 'warn', next: 'Open each item and approve it, or ask for changes.', btn: 'Review now' }],
  [/^DIGEST\.MONTHLY$/, { topic: 'Monthly Summary', heading: 'Last month at a glance', tone: 'info', next: 'Open the Dashboard reports for the details.', btn: 'Open D-Map' }], // item 179
  [/^DIGEST\.DAILY$/, { topic: 'Daily Digest', heading: 'Your team today', tone: 'info', next: 'Open D-Map to act on them.', btn: 'Open D-Map' }], // item 80
  [/^TASK\.OVERDUE_WEEKLY$/, { topic: 'Deadline Alert', heading: 'Your overdue work this week', tone: 'danger', next: 'Please finish them or agree a new date with your manager.', btn: 'Open my tasks' }], // item 75
  [/OVERDUE$/, { topic: 'Deadline Alert', heading: 'Overdue', tone: 'danger', next: 'Please finish it or update the plan with your manager.', btn: 'Open' }],
  [/DEADLINE_NEAR$/, { topic: 'Deadline Alert', heading: 'Deadline is close', tone: 'warn', btn: 'Open' }],
  [/HOLD_CHECK$/, { topic: 'Hold Alert', heading: 'On hold for a long time', tone: 'warn', next: 'Start it again, cancel it, or keep it on hold with a reason.', btn: 'Decide now' }],
  [/ACCEPT_REMINDER$/, { topic: 'Reminder', heading: 'Waiting to be accepted', tone: 'warn', btn: 'Open' }],
  [/^SLA\.BREACHED$/, { topic: 'Late Step', heading: 'A step is late', tone: 'danger', next: 'Check with the team and help it move.', btn: 'Open' }], // item 82
  [/REVIEW_REMINDER$/, { topic: 'Reminder', heading: 'Waiting for you to check', tone: 'warn', btn: 'Review now' }],
  [/^WORK_REQUEST\.(CREATED|SUBMITTED|RESUBMITTED)$/, { topic: 'Project Request', heading: 'New project request', tone: 'info', next: 'Read the request: accept it, or ask for more details.', btn: 'Open request' }],
  [/^WORK_REQUEST\.ACCEPTED$/, { topic: 'Project Request', heading: 'Your request was accepted', tone: 'success', next: 'The team is planning the work. You will hear about every step.', btn: 'Track project' }],
  [/^WORK_REQUEST\.DEFERRED$/, { topic: 'Project Request', heading: 'More details needed', tone: 'warn', next: 'Add the missing details and send the request again.', btn: 'Update request' }],
  [/^WORK_REQUEST\.(REJECTED|CANCELLED)$/, { topic: 'Project Request', heading: 'Request closed', tone: 'danger', btn: 'Open request' }],
  [/^WORK_REQUEST\.COMPLETED$/, { topic: 'Project Request', heading: 'Project completed', tone: 'success', btn: 'Open project' }],
  [/^WORK_REQUEST\.(HELD|HOLD_EXTENDED)$/, { topic: 'Project Request', heading: 'Project on hold', tone: 'warn', btn: 'Open project' }],
  [/^WORK_REQUEST\./, { topic: 'Project Request', heading: 'Project update', tone: 'info', btn: 'Open project' }],
  [/^TASK\.UNBLOCKED$/, { topic: 'Task Update', heading: 'Linked work is ready', tone: 'success', next: 'The work your task waited for is approved. You can start working on it now.', btn: 'Open task' }], // item 73
  [/^TASK\.(ASSIGNED|REASSIGNED|DELEGATED)$/, { topic: 'Task Update', heading: 'New task for you', tone: 'success', next: 'Open the task, check the brief and accept it.', btn: 'View task' }],
  [/^TASK\.SUBMITTED$/, { topic: 'Task Update', heading: 'Work is ready to check', tone: 'info', next: 'Check the work: approve it or send it back.', btn: 'Review work' }],
  [/^REVIEW\.MANAGER_APPROVED$/, { topic: 'Task Update', heading: 'Ready for your approval', tone: 'info', next: 'Check the work: approve it or ask for changes.', btn: 'Review work' }],
  [/^REVIEW\.MANAGER_REJECTED$/, { topic: 'Task Update', heading: 'Please fix this work', tone: 'warn', next: 'Fix what the manager asked and send it again.', btn: 'Open task' }],
  [/^REVIEW\.PMT_APPROVED$/, { topic: 'Task Update', heading: 'Work approved', tone: 'success', btn: 'Open task' }],
  [/^REVIEW\.PMT_CHANGES_REQUESTED$/, { topic: 'Task Update', heading: 'A change is asked', tone: 'warn', next: 'Read the changes and accept them.', btn: 'Open task' }],
  [/^QC\.ASKED$/, { topic: 'QC Questions', heading: 'Quick questions about the client', tone: 'info', next: 'Open the task and answer the short questions. The client never sees them.', btn: 'Answer now' }],
  [/^RAW_FILE\.OFFERED$/, { topic: 'Raw File', heading: 'Raw file available', tone: 'info', next: 'Open the task and tell the team if you want the raw (source) file.', btn: 'Answer now' }],
  [/^RAW_FILE\.REQUESTED$/, { topic: 'Raw File', heading: 'Raw file asked for', tone: 'warn', next: 'Upload the raw file on the task (or add a link) and send it.', btn: 'Send raw file' }],
  [/^RAW_FILE\.SHARED$/, { topic: 'Raw File', heading: 'Your raw file is ready', tone: 'success', next: 'Open the task to download it.', btn: 'Download' }],
  [/^TASK\.(HELD|HOLD_EXTENDED)$/, { topic: 'Task Update', heading: 'Task on hold', tone: 'warn', btn: 'Open task' }],
  [/^TASK\.CANCELLED$/, { topic: 'Task Update', heading: 'Task cancelled', tone: 'danger', btn: 'Open task' }],
  // item 94: change steps say clearly what to do
  [/^CHANGE_REQUEST\.CREATED$/, { topic: 'Task Update', heading: 'Changes asked', tone: 'warn', next: 'Read the changes and give them to an artist.', btn: 'Open task' }],
  [/^CHANGE_REQUEST\.REJECTED$/, { topic: 'Task Update', heading: 'Change not taken', tone: 'warn', next: 'Read the manager\'s reason on the task.', btn: 'Open task' }],
  [/^ATTACHMENT\.SHARED_WITH_PMT$/, { topic: 'Task Update', heading: 'Files shared with you', tone: 'info', next: 'Open the project to see or download the files.', btn: 'Open files' }],
  [/^(TASK|REVIEW|CHANGE_REQUEST)\./, { topic: 'Task Update', heading: 'Task update', tone: 'info', btn: 'Open task' }],
  [/^SUPPORT\.TICKET_CREATED$/, { topic: 'Support', heading: 'An issue was reported', tone: 'warn', next: 'Open the issue, look at the screenshots and reply to the person.', btn: 'Open issue' }], // item 213
  [/^SUPPORT\.TICKET_RECEIVED$/, { topic: 'Support', heading: 'We got your issue', tone: 'success', next: 'Our support team will help you out. You will hear from us here.', btn: 'See my issue' }],
  [/^SUPPORT\.STATUS_CHANGED$/, { topic: 'Support', heading: 'Issue update', tone: 'info', btn: 'Open issue' }],
  [/^SUPPORT\./, { topic: 'Support', heading: 'New reply on an issue', tone: 'info', btn: 'Reply' }],
  [/^LEAVE\./, { topic: 'Leave', heading: 'Leave update', tone: 'info', btn: 'Open D-Map' }],
  [/^COMMENT\./, { topic: 'Comment', heading: 'New comment', tone: 'info', btn: 'Reply' }],
  [/^(ACCESS|USER|AUTH)\./, { topic: 'Account', heading: 'Your account', tone: 'info', btn: 'Open D-Map' }],
];
const metaFor = (eventCode) => { const c = String(eventCode || '').toUpperCase(); const x = CATALOG.find(([re]) => re.test(c)); return x ? x[1] : { topic: null, heading: 'Update', tone: 'info', btn: 'Open D-Map' }; };

function page({ topic, heading, subheading, preheader, content, frontendUrl }) {
  return fill(read('base.html'), { title: heading, topic: topic ? `D-Map ${topic}` : 'D-Map', heading, preheader: preheader || heading,
    subheading: subheading ? `<p style="margin: 8px 0 0 0; color: #d9ccff; font-family: Arial, Helvetica, sans-serif; font-size: 14px; line-height: 20px;">${esc(subheading)}</p>` : '',
    content, frontend_url: frontendUrl || '#', year: new Date().getFullYear() });
}

/*
 * notification({ eventCode, title, body, link, name, info: { request_no, project, brand, priority, task_no, task, deadline, change_no, status }, items })
 * -> { html, text, topic }
 */
function notification({ eventCode, title, body, link, name, info = {}, items, frontendUrl }) {
  const m = metaFor(eventCode);
  const lines = String(body || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const listItems = items || (eventCode === 'PMT.REVIEW_PENDING_REMINDER' ? lines.filter((l) => !/^Approve them/.test(l))
    : eventCode === 'TASK.OVERDUE_WEEKLY' ? lines.filter((l) => !/^Please finish/.test(l))
    : eventCode === 'DIGEST.DAILY' ? lines.filter((l) => !/^Open D-Map/.test(l)) : null); // items 75 + 80: lists
  const rows = [['Project', info.project && info.request_no ? `${info.request_no} · ${info.project}` : info.request_no || info.project],
    ['Brand', info.brand], ['Task', info.task_no ? `${info.task_no}${info.task ? ` · ${info.task}` : ''}` : null], ['Change', info.change_no],
    ['Priority', info.priority ? String(info.priority).replace(/^./, (c) => c.toUpperCase()) : null], ['Deadline', info.deadline], ['Status', info.status]];
  const content = fill(read('notification.html'), {
    name: name || 'there',
    notice: notice(m.tone, title, null),
    lines: listItems ? '' : paragraphs(lines.filter((l) => l !== title)),
    details: details(rows),
    list: listItems ? list(`${listItems.length} item${listItems.length === 1 ? '' : 's'}`, listItems) : '',
    next: nextStep(m.next),
    button: button(m.btn, link),
  });
  const html = page({ topic: m.topic, heading: m.heading, subheading: info.request_no ? `${info.request_no}${info.project ? ` · ${info.project}` : ''}` : null,
    preheader: title, content, frontendUrl });
  const text = [`Hi ${name || 'there'},`, '', title, ...lines.filter((l) => l !== title), '',
    ...rows.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`), ...(m.next ? ['', `Next step: ${m.next}`] : []), ...(link ? ['', link] : [])].join('\n');
  return { html, text, topic: m.topic };
}

/*
 * linkEmail({ kind: 'verify' | 'invite' | 'reset' | 'forgot', name, link, minutes }) -> { subject, html, text, topic }
 */
const LINKS = {
  verify: { topic: 'Sign Up', subject: 'Verify your D-Map email', heading: 'Verify your email', btn: 'Verify email',
    intro: 'Thanks for signing up. Verify your work email to finish creating your D-Map account.', safety: 'If you did not ask for this, ignore this email: no account is made.' },
  invite: { topic: 'Account Invite', subject: 'Your D-Map account is ready: set your password', heading: 'Welcome to D-Map', btn: 'Set my password',
    intro: 'An account was created for you in D-Map. Set your password to sign in.', safety: 'If you did not expect this email, ignore it and tell your D-Map administrator.' },
  reset: { topic: 'Password Reset', subject: 'Set a new D-Map password', heading: 'Set a new password', btn: 'Set new password',
    intro: 'An administrator asked for a new password for your D-Map account.', safety: 'If you did not expect this email, tell your D-Map administrator.' },
  forgot: { topic: 'Forgot Password', subject: 'Reset your D-Map password', heading: 'Reset your password', btn: 'Reset password',
    intro: 'We got a request to reset the password of your D-Map account.', safety: 'If it was not you, ignore this email: your password stays the same.' },
};
function linkEmail({ kind, name, link, minutes, frontendUrl }) {
  const k = LINKS[kind] || LINKS.reset;
  const exp = `This link works once and expires in ${minutes} minutes.`;
  const content = fill(read('link.html'), { name: name || 'there', intro: k.intro, button: button(k.btn, link), notice: notice('warn', 'Valid for ' + minutes + ' minutes', 'The link works once. Ask for a new one if it expires.'),
    link, safety: k.safety });
  const html = page({ topic: k.topic, heading: k.heading, preheader: `${k.intro} ${exp}`, content, frontendUrl });
  const text = [`Hi ${name || 'there'},`, '', k.intro, exp, '', link, '', k.safety].join('\n');
  return { subject: k.subject, html, text, topic: k.topic };
}

module.exports = { notification, linkEmail, attachmentsFor, inlineImages, metaFor, IMAGES, esc };
