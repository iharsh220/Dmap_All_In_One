'use strict';
/*
 * Email: template lookup + rendering + SMTP send (Nodemailer).
 * Templates: notification_templates (tenant row overrides the platform row),
 * code = lower-cased event code (TASK.ASSIGNED -> task.assigned).
 * Subject placeholders {{request_no}}, {{task_no}}, {{change_no}}, {{title}}.
 * The body comes from src/email-templates/ (escaped text + a button link), so no
 * HTML from users ever reaches an email unescaped.
 * Tests replace the transport with setTransport().
 */
const nodemailer = require('nodemailer');
const env = require('../config/env');
const { one } = require('../utils/db');
const templates = require('../email-templates');
const appUrl = require('../utils/appUrl');

let transport = null;
function getTransport() {
  if (transport) return transport;
  if (!env.mail.host) throw new Error('SMTP_HOST is not set');
  transport = nodemailer.createTransport({
    host: env.mail.host, port: env.mail.port, secure: env.mail.secure,
    auth: env.mail.user ? { user: env.mail.user, pass: env.mail.password } : undefined,
    connectionTimeout: 15000, greetingTimeout: 10000, socketTimeout: 30000,
  });
  return transport;
}
const setTransport = (t) => { transport = t; };
// item 95: SMTP login check at start (utils/startupStatus.js)
const verify = () => getTransport().verify();

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const mask = (email) => {
  const [u, d] = String(email || '').split('@');
  return d ? `${u.slice(0, 2)}***@${d}`.slice(0, 190) : null;
};

async function template(tenantId, code) {
  return one(`SELECT code, subject, is_active FROM notification_templates
               WHERE code = ? AND channel = 'email' AND (tenant_id = ? OR tenant_id IS NULL)
               ORDER BY tenant_id IS NULL LIMIT 1`, [code, tenantId]);
}
const fill = (s, vars) => String(s || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => (vars[k] == null ? '' : String(vars[k])));

// returns { subject, html, text, topic } built from email-templates/ (item 50)
async function render(n, recipient, vars = {}) {
  const code = String(n.template_code || n.event_code).toLowerCase();
  const tpl = await template(n.tenant_id, code);
  if (tpl && !tpl.is_active) return null; // template switched off => do not send
  const subject = (tpl && fill(tpl.subject, { ...vars, title: n.title })) || n.title;
  const site = appUrl.configured(); // worker: no request, FRONTEND_URL (+ base path when missing)
  const link = n.link_path && site ? site + n.link_path : null;
  const out = templates.notification({ eventCode: n.event_code, title: n.title, body: n.body, link, name: recipient.name,
    info: vars, frontendUrl: site });
  return { subject: subject.slice(0, 250), html: out.html, text: out.text, topic: out.topic };
}

// sender name shows what the email is about: "D-Map Project Request", "D-Map Forgot Password" ... (user 2026-12-09)
const TOPICS = [[/^PMT\.REVIEW_PENDING_REMINDER$/, 'Approval Reminder'], [/^DIGEST\./, 'Daily Digest'], [/^RAW_FILE\./, 'Raw File'], [/^QC\./, 'QC Questions'], [/DEADLINE_NEAR|OVERDUE/, 'Deadline Alert'], [/HOLD_CHECK/, 'Hold Alert'],
  [/REMINDER/, 'Reminder'], [/^WORK_REQUEST\./, 'Project Request'], [/^(TASK|REVIEW|CHANGE_REQUEST)\./, 'Task Update'], [/^LEAVE\./, 'Leave'],
  [/^COMMENT\./, 'Comment'], [/^SUPPORT\./, 'Support'], [/^(ACCESS|USER|AUTH)\./, 'Account'], [/^MASTER_DATA/, 'Master Data']];
const topicFor = (eventCode) => { const c = String(eventCode || '').toUpperCase(); const x = TOPICS.find(([re]) => re.test(c)); return x ? x[1] : null; };
function fromFor(topic) {
  const raw = String(env.mail.from || '').trim();
  const m = raw.match(/<([^>]+)>/);
  const addr = m ? m[1].trim() : raw;
  if (!addr) return raw;
  return `"${(topic ? `D-Map ${topic}` : 'D-Map').replace(/["<>]/g, '')}" <${addr}>`;
}

// opts.cc: extra addresses (leave emails); opts.topic: sender name "D-Map <topic>"
async function send(to, msg, opts = {}) {
  const started = Date.now();
  const cc = opts.cc && opts.cc.length ? opts.cc : undefined;
  const attachments = [...templates.attachmentsFor(msg.html), ...(opts.files || [])]; // logo + banner as inline cid images; item 213: screenshots
  const info = await getTransport().sendMail({ from: fromFor(opts.topic), to, cc, subject: msg.subject, html: msg.html, text: msg.text,
    ...(attachments.length ? { attachments } : {}) });
  return { messageId: info && info.messageId ? String(info.messageId).slice(0, 255) : null, durationMs: Date.now() - started };
}

module.exports = { render, send, setTransport, verify, mask, esc, fromFor, topicFor };
