'use strict';
/*
 * The app's public URL for links in emails (item 51, user 2026-12-09).
 *  - In a request (sign-up, forgot password, invite): the URL the app was opened on
 *    (protocol + host of the request + APP_BASE_PATH), so links keep working when the
 *    domain changes (localhost today, the real domain after deploy).
 *    Only a TRUSTED host is used: localhost / 127.x, the FRONTEND_URL host, or a host in
 *    APP_HOSTS. A forged Host header can never send a reset link to another domain.
 *  - Otherwise (worker mails, untrusted host): FRONTEND_URL.
 * FRONTEND_URL may be given with or without the base path: it is added when missing.
 */
const env = require('../config/env');
const ctx = require('./context');

const strip = (s) => String(s || '').replace(/\/+$/, '');
const base = () => strip(env.appBasePath);
const LOCAL = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/i;

function configured() {
  if (!env.frontendUrl) return '';
  try {
    const u = new URL(env.frontendUrl);
    let p = strip(u.pathname);
    if (base() && !p.endsWith(base())) p += base();
    return `${u.origin}${p}`;
  } catch (e) { return ''; }
}

function trusted(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h) return false;
  if (LOCAL.test(h)) return true;
  try { if (env.frontendUrl && new URL(env.frontendUrl).hostname.toLowerCase() === h) return true; } catch (e) { /* bad FRONTEND_URL */ }
  return (env.appHosts || []).includes(h);
}

// origin = "https://host[:port]" of the current request (set by requestContext), or none
function appUrl(origin = ctx.get().appOrigin) {
  if (origin) {
    try {
      const u = new URL(origin);
      if (/^https?:$/.test(u.protocol) && trusted(u.hostname)) return `${u.origin}${base()}`;
    } catch (e) { /* bad Host header: fall back */ }
  }
  return configured();
}

module.exports = { appUrl, configured, trusted };
