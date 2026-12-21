// History-API router. Paths are relative to the app base (/digilabs/dmap/).
import { BASE_PATH } from './api.js';

const routes = [];
let render = () => {};
let current = null;

export function route(pattern, load, opts = {}) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/\/:([a-zA-Z]+)/g, (_, k) => { keys.push(k); return '/([^/]+)'; }) + '/?$');
  routes.push({ pattern, re, keys, load, ...opts });
}

export function onRender(fn) { render = fn; }

// "/digilabs/dmap/tasks/5?x=1" -> "/tasks/5"
export function appPath(loc = window.location) {
  let p = loc.pathname;
  if (p.startsWith(BASE_PATH)) p = '/' + p.slice(BASE_PATH.length);
  else if (p + '/' === BASE_PATH) p = '/';
  return p.replace(/\/+$/, '') || '/';
}

export function match(path) {
  for (const r of routes) {
    const m = path.match(r.re);
    if (m) return { route: r, params: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])) };
  }
  return null;
}

export function href(path) { return BASE_PATH + String(path).replace(/^\//, ''); }

export function go(path, { replace = false } = {}) {
  const url = href(path);
  if (/^\/admin\/./.test(path)) { window.location.assign(url); return undefined; } // item 142: Dashboard pages are not pages of this app
  if (replace) history.replaceState({}, '', url); else history.pushState({}, '', url);
  return dispatch();
}

// user 2026-12-14: the browser always shows the public id (UUID), never the number. A page opened with a number
// swaps its own address (no reload, no new history entry): /tasks/12 -> /tasks/<uuid> (query + #hash kept).
export function showPublicId(prefix, given, publicId, suffix = '') {
  if (!publicId || String(given) === String(publicId)) return;
  history.replaceState(history.state, '', href(`${prefix}/${publicId}${suffix}`) + window.location.search + window.location.hash);
}

export const query = () => new URLSearchParams(window.location.search);
export function setQuery(params) {
  const q = query();
  for (const [k, v] of Object.entries(params)) { if (v === undefined || v === null || v === '') q.delete(k); else q.set(k, v); }
  const s = q.toString();
  history.replaceState({}, '', window.location.pathname + (s ? `?${s}` : ''));
}

export function dispatch() {
  const path = appPath();
  const m = match(path);
  current = { path, ...(m || {}) };
  return render(current);
}

export const currentRoute = () => current;

export function start() {
  window.addEventListener('popstate', dispatch);
  // same-app links: <a href="tasks/5"> (relative to <base>) without reload
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest('a[href]');
    if (!a || a.target || a.hasAttribute('download') || a.dataset.external !== undefined) return;
    const url = new URL(a.href, document.baseURI);
    if (url.origin !== location.origin || !url.pathname.startsWith(BASE_PATH) || url.pathname.startsWith(`${BASE_PATH}api/`)
        || url.pathname.startsWith(`${BASE_PATH}admin`)) return;
    e.preventDefault();
    history.pushState({}, '', url.pathname + url.search + url.hash);
    dispatch();
  });
  return dispatch();
}
