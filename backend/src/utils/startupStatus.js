'use strict';
/*
 * Item 95 (user 2026-12-11): if the mail service or the worker is not on, say it in the terminal (cmd).
 *   - at start: mail ON/OFF, SMTP settings present, allow list, worker running or not, SMTP login check
 *   - while running (API process): warns when emails wait in the outbox (no worker is picking them up)
 *   - worker: warns (at most every 10 min) when emails are skipped because mail is OFF
 * Never prints a value from .env (no host, user, password, addresses): only ON/OFF, counts and error codes.
 */
const env = require('../config/env');

const say = (tag, msg) => console.log(`[${tag}] ${msg}`);
const warn = (tag, msg) => console.warn(`[${tag}] !!! WARNING: ${msg}`);

// lines about mail; returns the list of problems (empty = all fine)
function mailLines(tag) {
  const problems = [];
  if (!env.mail.enabled) {
    problems.push('mail_off');
    warn(tag, 'MAIL IS OFF - no email is sent (they are only logged as SKIPPED mail_disabled).');
    warn(tag, '         Set MAIL_DELIVERY_ENABLED=true in .env and restart the server + worker.');
  } else if (!env.mail.host) {
    problems.push('smtp_missing');
    warn(tag, 'MAIL IS ON but SMTP_HOST is empty - every email will FAIL. Fill the SMTP_* settings in .env and restart.');
  } else {
    say(tag, 'Mail: ON');
  }
  if (env.mail.allowList.length) {
    problems.push('allow_list');
    warn(tag, `MAIL_ALLOWED_RECIPIENTS is set - email goes ONLY to those ${env.mail.allowList.length} address(es), everybody else is SKIPPED.`);
  }
  return problems;
}

// item 163: push alerts ON / OFF and whether the keys are there (never prints a key)
function pushLines(tag) {
  if (!env.push.enabled) { say(tag, 'Push alerts: OFF (PUSH_DELIVERY_ENABLED is not true) - the bell still works.'); return ['push_off']; }
  const missing = [!env.push.publicKey && 'VAPID_PUBLIC_KEY', !env.push.privateKey && 'VAPID_PRIVATE_KEY', !(env.push.subject || env.frontendUrl) && 'VAPID_SUBJECT (or FRONTEND_URL)'].filter(Boolean);
  if (missing.length) { warn(tag, `PUSH IS ON but ${missing.join(', ')} is empty - no push alert is sent. Fill it in .env and restart.`); return ['push_keys_missing']; }
  say(tag, 'Push alerts: ON');
  return [];
}

// SMTP login check in the background (does not block the start); prints only OK or the error code
function checkSmtp(tag) {
  if (!env.mail.enabled || !env.mail.host || env.nodeEnv === 'test') return;
  require('../services/mail.service').verify()
    .then(() => say(tag, 'Mail: SMTP login OK'))
    .catch((e) => warn(tag, `SMTP check FAILED (${e.code || e.responseCode || 'error'}) - emails will fail. Check the SMTP_* settings in .env.`));
}

// API process start
function api() {
  const tag = 'dmap';
  mailLines(tag);
  pushLines(tag);
  if (env.workers.inApi) say(tag, 'Worker: running inside the API (emails + daily jobs)');
  else {
    warn(tag, 'WORKER IS NOT RUNNING inside the API (WORKERS_IN_API=false).');
    warn(tag, '         Start it with: npm run worker  - otherwise NO email and NO daily job runs.');
  }
  checkSmtp(tag);
  watchOutbox(tag);
}

// standalone worker start
function worker() {
  const tag = 'dmap-worker';
  mailLines(tag);
  pushLines(tag);
  if (env.workers.inApi) say(tag, 'Note: the API also runs a worker (WORKERS_IN_API=true). Both are safe together; keep MAIL settings the same for both.');
  checkSmtp(tag);
}

// API process: every 5 min, warn when emails wait in the outbox for more than 10 min (= no worker is running)
let outboxTimer = null;
function watchOutbox(tag) {
  if (env.nodeEnv === 'test' || outboxTimer) return;
  const { one } = require('./db');
  let lastWarn = 0;
  const check = async () => {
    try {
      const r = await one(`SELECT COUNT(*) AS n FROM outbox_jobs WHERE status = 'PENDING'
                            AND available_at < UTC_TIMESTAMP(3) - INTERVAL 10 MINUTE`);
      const n = Number(r && r.n) || 0;
      // item 133: mail OFF -> no email waits for the worker (new ones are skipped at once); old waiting ones are skipped by the worker
      if (!env.mail.enabled) return;
      if (n && Date.now() - lastWarn > 30 * 60000) {
        lastWarn = Date.now();
        warn(tag, `${n} email(s) are waiting for more than 10 min - the WORKER is not running. Start it: npm run worker (or WORKERS_IN_API=true).`);
      }
      if (!n) lastWarn = 0;
    } catch (_) { /* db down: the API logs that elsewhere */ }
  };
  outboxTimer = setInterval(check, 5 * 60000);
  if (outboxTimer.unref) outboxTimer.unref();
  setTimeout(check, 60000).unref();
}
function stopWatch() { if (outboxTimer) clearInterval(outboxTimer); outboxTimer = null; }

// worker: an email was skipped because mail is OFF; say it at most every 10 min with the count
let skipped = 0; let lastSkipSay = 0;
function mailSkipped() {
  skipped += 1;
  if (env.nodeEnv === 'test') return;
  if (Date.now() - lastSkipSay > 10 * 60000) {
    lastSkipSay = Date.now();
    warn('dmap', `MAIL IS OFF - ${skipped} email(s) skipped so far (MAIL_DELIVERY_ENABLED is not true).`);
  }
}

module.exports = { api, worker, mailLines, pushLines, mailSkipped, stopWatch };
