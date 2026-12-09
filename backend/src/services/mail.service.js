'use strict';
/*
 * Email: template lookup + rendering + SMTP send (Nodemailer).
 * Templates: notification_templates (tenant row overrides the platform row),
 * code = lower-cased event code (TASK.ASSIGNED -> task.assigned).
 * Subject placeholders {{request_no}}, {{task_no}}, {{change_no}}, {{title}}.
 * The body is one safe built-in layout (escaped text + a button link), so no
 * HTML from users ever reaches an email unescaped.
 * Tests replace the transport with setTransport().
 */
const nodemailer = require('nodemailer');
const env = require('../config/env');
const { one } = require('../utils/db');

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

function layout({ heading, lines, link, recipientName }) {
  const button = link ? `<p style="margin:24px 0"><a href="${esc(link)}" style="background:#1f4fd8;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">Open in D-Map</a></p>` : '';
  return `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#222;max-width:560px;margin:auto;padding:16px">
<p>Hi ${esc(recipientName || '')},</p><h2 style="font-size:18px">${esc(heading)}</h2>
${lines.map((l) => `<p>${esc(l)}</p>`).join('\n')}${button}
<p style="color:#888;font-size:12px">This is an automatic message from D-Map. Please do not reply.</p></body></html>`;
}

// returns { subject, html, text }
async function render(n, recipient, vars = {}) {
  const code = String(n.template_code || n.event_code).toLowerCase();
  const tpl = await template(n.tenant_id, code);
  if (tpl && !tpl.is_active) return null; // template switched off => do not send
  const subject = (tpl && fill(tpl.subject, { ...vars, title: n.title })) || n.title;
  const link = n.link_path && env.frontendUrl ? env.frontendUrl + n.link_path : null;
  const lines = [n.title, ...String(n.body || '').split('\n')].map((l) => l.trim()).filter(Boolean);
  return {
    subject: subject.slice(0, 250),
    html: layout({ heading: subject, lines: lines.filter((l) => l !== subject), link, recipientName: recipient.name }),
    text: `${subject}\n\n${lines.join('\n')}${link ? `\n\n${link}` : ''}`,
  };
}

// sender name shows what the email is about: "D-Map Project Request", "D-Map Forgot Password" ... (user 2026-12-09)
const TOPICS = [[/^PMT\.REVIEW_PENDING_REMINDER$/, 'Approval Reminder'], [/DEADLINE_NEAR|OVERDUE/, 'Deadline Alert'], [/HOLD_CHECK/, 'Hold Alert'],
  [/REMINDER/, 'Reminder'], [/^WORK_REQUEST\./, 'Project Request'], [/^(TASK|REVIEW|CHANGE_REQUEST)\./, 'Task Update'], [/^LEAVE\./, 'Leave'],
  [/^COMMENT\./, 'Comment'], [/^(ACCESS|USER|AUTH)\./, 'Account'], [/^MASTER_DATA/, 'Master Data']];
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
  const info = await getTransport().sendMail({ from: fromFor(opts.topic), to, cc, subject: msg.subject, html: msg.html, text: msg.text });
  return { messageId: info && info.messageId ? String(info.messageId).slice(0, 255) : null, durationMs: Date.now() - started };
}

module.exports = { render, send, setTransport, mask, esc, fromFor, topicFor };
