'use strict';
/*
 * Serves the vanilla-JS frontend (../../frontend) at APP_BASE_PATH (/digilabs/dmap).
 * - files (assets/, pages/, components/) are static, cached 1 h with no-cache revalidation; index.html is never cached
 * - every other GET that is not an API call gets index.html (client-side routing),
 *   with <base href> set to the public base path
 * cPanel/Passenger may strip the app path, so both "/x" and "/digilabs/dmap/x" work.
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const env = require('./config/env');

const DIR = path.join(__dirname, '..', '..', 'frontend');
const BASE = env.appBasePath.replace(/\/$/, '');

let html = null;
function indexHtml() {
  if (html && env.nodeEnv === 'production') return html;
  html = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8').replace(/%BASE%/g, `${BASE}/`);
  return html;
}

function mount(app) {
  if (!fs.existsSync(path.join(DIR, 'index.html'))) return;
  const files = express.static(DIR, { index: false, maxAge: 0, etag: true, lastModified: true });
  const page = (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.includes('/api/') || /\.[a-z0-9]{2,5}$/i.test(req.path)) return next();
    res.set({ 'Cache-Control': 'no-store', 'Content-Type': 'text/html; charset=utf-8' }).send(indexHtml());
  };
  app.use(BASE, files);
  app.use(files);
  app.use(BASE, page);
  app.use(page);
}

module.exports = { mount };
