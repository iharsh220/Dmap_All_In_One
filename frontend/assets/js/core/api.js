// API client: bearer token, JSON in / out, one error shape.
// The token is kept under the same localStorage key as the legacy admin panel
// ("accessToken"), so one sign-in works for the app and the admin panel.

import { progressPanel, leaveGuard } from './transferPanel.js';

const TOKEN_KEY = 'accessToken';
export const BASE_PATH = new URL(document.baseURI).pathname.replace(/\/?$/, '/'); // "/digilabs/dmap/"
export const API = `${BASE_PATH}api`;

export class ApiError extends Error {
  constructor(status, body) {
    const e = (body && body.error) || {};
    super(e.message || (status === 0 ? 'No connection. Check your internet and try again.' : `Request failed (${status})`));
    this.status = status;
    this.code = e.code || (status === 0 ? 'OFFLINE' : 'HTTP_' + status);
    this.details = e.details;
    this.requestId = e.requestId;
  }
}

export const token = {
  get() { try { return localStorage.getItem(TOKEN_KEY); } catch (_) { return null; } },
  set(v) { try { localStorage.setItem(TOKEN_KEY, v); } catch (_) { /* private mode */ } },
  clear() { try { ['accessToken', 'refreshToken', 'userData'].forEach((k) => localStorage.removeItem(k)); } catch (_) { /* ignore */ } },
};

// item 213: the last failed call (no body, no token): "Report an issue" sends its error id so support finds it in the logs
let lastError = null;
export const lastApiError = () => lastError;
const remember = (path, err) => { if (err && err.status !== 401) lastError = { id: err.requestId || null, correlationId: err.correlationId || null, code: err.code, status: err.status, path: String(path).split('?')[0].slice(0, 200), message: String(err.message || '').slice(0, 200), at: new Date().toISOString() }; };

let onAuthLost = () => {};
let onPasswordChange = () => {};
export function setAuthHandlers(lost, pw) { onAuthLost = lost; onPasswordChange = pw; }

// item 170 "Keep me signed in": the refresh token is an HttpOnly cookie the browser sends to /auth/refresh by itself.
// One renewal at a time for all callers. true = new token saved, false = not kept signed in / ended, null = offline.
let refreshing = null;
export function tryRefresh() {
  if (!refreshing) {
    refreshing = (async () => {
      let res;
      try { res = await fetch(`${API}/auth/refresh`, { method: 'POST', headers: { Accept: 'application/json' }, credentials: 'same-origin' }); } catch (_) { return null; }
      if (!res.ok) return false;
      let j = null; try { j = await res.json(); } catch (_) { /* empty */ }
      if (!j || !j.token) return false;
      token.set(j.token);
      return true;
    })();
    refreshing.finally(() => { refreshing = null; });
  }
  return refreshing;
}
const NO_RENEW = ['/auth/login', '/auth/password-link', '/auth/refresh', '/auth/logout'];
const NO_LOST = ['/auth/login', '/auth/password-link']; // a wrong password there is not a lost session
const canRenew = (path) => !NO_RENEW.some((p) => path.startsWith(p));
// a 401 on a normal call: renew once and say whether to send the call again (else the sign-in page opens)
async function renewOr401(err) {
  const r = await tryRefresh();
  if (r === true) return true;
  if (r === null) throw new ApiError(0, null);
  token.clear(); onAuthLost(err);
  return false;
}

export async function api(path, opts = {}) {
  try { return await call(path, opts); } catch (e) {
    if (e.status !== 401 || NO_LOST.some((p) => path.startsWith(p))) throw e;
    if (canRenew(path) && (await renewOr401(e))) {
      try { return await call(path, opts); } catch (e2) {
        if (e2.status === 401) { token.clear(); onAuthLost(e2); }
        throw e2;
      }
    }
    if (!canRenew(path)) { token.clear(); onAuthLost(e); }
    throw e;
  }
}

async function call(path, { method = 'GET', body, headers = {}, signal, query } = {}) {
  const h = { Accept: 'application/json', ...headers };
  const t = token.get();
  if (t) h.Authorization = `Bearer ${t}`;
  let payload = body;
  if (body !== undefined && !(body instanceof FormData)) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  let url = API + path;
  if (query) {
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== ''));
    if ([...qs].length) url += (url.includes('?') ? '&' : '?') + qs;
  }
  let res;
  try { res = await fetch(url, { method, headers: h, body: payload, signal }); } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError(0, null);
  }
  let json = null;
  if (res.status !== 204) { try { json = await res.json(); } catch (_) { json = null; } }
  if (!res.ok) {
    const err = new ApiError(res.status, json);
    err.correlationId = res.headers.get('X-Correlation-Id') || null;
    remember(path, err);
    if (res.status === 403 && err.code === 'PASSWORD_CHANGE_REQUIRED') onPasswordChange();
    throw err;
  }
  return json;
}

export const get = (p, query, o) => api(p, { ...o, query });
export const post = (p, body, o) => api(p, { ...o, method: 'POST', body });
export const put = (p, body, o) => api(p, { ...o, method: 'PUT', body });
export const del = (p, o) => api(p, { ...o, method: 'DELETE' });
export const idemKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);

// item 105 (U17): one file with progress (0-100). fetch() cannot tell the progress of an upload, XMLHttpRequest can.
// item 111: onStart(xhr) gives the request, so the person can cancel it (xhr.abort() -> error with cancelled = true);
// onProgress(percent, sentBytes, totalBytes)
export function uploadWithProgress(path, formData, onProgress = () => {}, opts = {}) {
  return xhrSend('POST', path, formData, onProgress, opts);
}
// item 191: one request with upload progress (a whole file, or one part of a big one); headers = extra request headers
function xhrSend(method, path, payload, onProgress = () => {}, { onStart, headers = {} } = {}, again = false) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    if (onStart) onStart(x);
    x.open(method, API + path);
    x.setRequestHeader('Accept', 'application/json');
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    if (token.get()) x.setRequestHeader('Authorization', `Bearer ${token.get()}`);
    x.upload.addEventListener('progress', (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100), e.loaded, e.total); });
    x.addEventListener('load', () => {
      let j = null; try { j = JSON.parse(x.responseText); } catch (_) { /* empty */ }
      if (x.status >= 200 && x.status < 300) { resolve(j); return; }
      const err = new ApiError(x.status, j);
      err.correlationId = x.getResponseHeader('X-Correlation-Id') || null;
      remember(path, err);
      if (x.status === 401 && !again) { // item 170: renew the access token once and send the file again
        renewOr401(err).then((ok) => (ok ? xhrSend(method, path, payload, onProgress, { onStart, headers }, true) : Promise.reject(err))).then(resolve, reject);
        return;
      }
      if (x.status === 401) { token.clear(); onAuthLost(err); }
      reject(err);
    });
    x.addEventListener('error', () => reject(new ApiError(0, null)));
    x.addEventListener('abort', () => { const e = new ApiError(0, null); e.cancelled = true; e.message = 'Upload cancelled'; reject(e); });
    x.send(payload);
  });
}

// ---------------------------------------------------------------- item 191: big files in parts
// user 2026-12-28 "file upload and download me chunks": a slow or broken line only costs the part that failed.
export const PART_BYTES = 5 * 1024 * 1024; // the server says the real part size; files up to this size go in one request
const TRIES = 5; // per part; the count starts again whenever bytes arrive
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const backoff = (n) => Math.min(8000, 1000 * 2 ** (n - 1)); // 1 s, 2 s, 4 s, 8 s
// worth trying again: no connection / timeout / too many requests / server busy (never a refusal like 403, 404, 410)
const retryable = (e) => !e.cancelled && [0, 408, 429, 500, 502, 503, 504].includes(Number(e.status));
const slow = (n) => `Slow connection: trying again (${n} of ${TRIES})…`;
const cancelError = (what) => { const e = new ApiError(0, null); e.cancelled = true; e.message = `${what} cancelled`; return e; };

// upload in parts: start (/uploads) -> parts (PUT, in order, each with progress) -> the normal upload route with
// header X-Upload-Id and the form fields as JSON (the server runs every check there). Choosing the same file again
// within a day goes on from the last part the server has. onStart gets { abort() } like an XMLHttpRequest.
export async function uploadInParts(path, file, fields = {}, onProgress = () => {}, { onStart, onNote = () => {} } = {}) {
  let xhr = null; let cancelled = false;
  if (onStart) onStart({ abort: () => { cancelled = true; if (xhr) xhr.abort(); } });
  const size = file.size;
  const tell = (n) => onProgress(Math.min(99, Math.floor((n / size) * 100)), n, size);
  const s = await api('/uploads', { method: 'POST', body: { name: file.name, size, fingerprint: `${file.name}|${size}|${file.lastModified || 0}` } });
  const id = s.uploadId; let got = s.receivedBytes; let tries = 0; let jumps = 0;
  const giveUp = async () => { await api(`/uploads/${id}`, { method: 'DELETE' }).catch(() => {}); throw cancelError('Upload'); };
  tell(got);
  while (got < size) {
    if (cancelled) await giveUp();
    const from = got;
    try {
      const r = await xhrSend('PUT', `/uploads/${id}/chunk?offset=${from}`, file.slice(from, Math.min(from + s.chunkBytes, size)),
        (n, sent) => tell(from + sent), { onStart: (x) => { xhr = x; }, headers: { 'Content-Type': 'application/octet-stream' } });
      got = r.receivedBytes; tries = 0;
    } catch (e) {
      if (cancelled || e.cancelled) await giveUp();
      // the server has a different amount: go on from there (a few times at most, then stop)
      if (e.status === 409 && e.code === 'CHUNK_OFFSET' && e.details && Number.isFinite(e.details.receivedBytes) && jumps < 5) { jumps += 1; got = e.details.receivedBytes; continue; }
      tries += 1;
      if (!retryable(e) || tries >= TRIES) throw e;
      onNote(slow(tries + 1)); await wait(backoff(tries));
    } finally { xhr = null; }
  }
  if (cancelled) await giveUp();
  onProgress(100, size, size);
  const body = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)]));
  return api(path, { method: 'POST', body, headers: { 'X-Upload-Id': id } });
}

// item 170: GET with the token; one renewal + retry on 401
async function authGet(path) {
  const go = () => fetch(API + path, { headers: { Authorization: `Bearer ${token.get()}` } });
  let res = await go();
  if (res.status === 401 && (await renewOr401(new ApiError(401, null)))) res = await go();
  return res;
}

// a file as a Blob (file preview); the token is a header, never in the URL
export async function fetchBlob(path) {
  const res = await authGet(path);
  if (!res.ok) { let j = null; try { j = await res.json(); } catch (_) { /* binary */ } throw new ApiError(res.status, j); }
  return res.blob();
}

// downloads go through fetch (the token is a header, never in the URL)
// item 191 (user 2026-12-28): with the same progress window as uploads (MB, %, Cancel). Stored files (project files,
// brand library) come in parts of 5 MB: a part that fails is fetched again from the byte where it stopped, up to 5 times,
// and at the end the file is checked against the server's sha256. Other downloads (Excel exports ...) come in one piece,
// with progress. A second click on the same file while it loads does nothing. Cancel = no error message.
const IN_PARTS = /\/(attachments|brand-assets)\/[^/?]+\/download$/;
const busy = new Set();
async function authFetch(path, headers, signal) {
  const go = () => fetch(API + path, { headers: { ...headers, Authorization: `Bearer ${token.get()}` }, signal });
  let res;
  try { res = await go(); } catch (e) { if (signal && signal.aborted) throw cancelError('Download'); throw new ApiError(0, null); }
  if (res.status === 401 && (await renewOr401(new ApiError(401, null)))) res = await go();
  return res;
}
async function failOf(res) { let j = null; try { j = await res.json(); } catch (_) { /* binary */ } return new ApiError(res.status, j); }
// reads a response body, telling every piece; a broken line keeps what arrived (the caller goes on from there)
async function readInto(res, parts, onBytes, signal) {
  const rd = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await rd.read();
      if (done) return;
      parts.push(value); onBytes(value.byteLength);
    }
  } catch (e) { if (signal && signal.aborted) throw cancelError('Download'); throw new ApiError(0, null); }
}
const nameOf = (res, fallback) => {
  const m = (res.headers.get('Content-Disposition') || '').match(/filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i);
  return m ? decodeURIComponent(m[1] || m[2]) : fallback;
};
async function sha256Hex(blob) {
  const d = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function download(path, fallbackName = 'file') {
  if (busy.has(path)) return null; // already loading: the window shows it
  busy.add(path);
  const ctl = new AbortController();
  const p = progressPanel([{ name: fallbackName, size: 0 }], { verb: 'Downloading', onCancel: () => ctl.abort() });
  window.addEventListener('beforeunload', leaveGuard);
  let ok = false;
  try {
    const parts = []; let got = 0; let total = null; let name = fallbackName; let type = 'application/octet-stream'; let sum = null;
    const tell = (n) => { got += n; p.set(0, total ? Math.min(99, Math.floor((got / total) * 100)) : null, got, total); };
    if (IN_PARTS.test(path)) {
      let tries = 0;
      while (total === null || got < total) {
        const before = got;
        try {
          const res = await authFetch(path, { Range: `bytes=${got}-${got + PART_BYTES - 1}` }, ctl.signal);
          if (res.status === 416 && total !== null) break; // nothing left
          if (res.status !== 206 && res.status !== 200) throw await failOf(res);
          if (total === null) {
            name = nameOf(res, fallbackName); type = res.headers.get('Content-Type') || type; sum = res.headers.get('X-Checksum-SHA256');
            const cr = /\/(\d+)$/.exec(res.headers.get('Content-Range') || '');
            total = res.status === 206 && cr ? Number(cr[1]) : Number(res.headers.get('Content-Length')) || null;
            p.rename(0, name); p.size(0, total);
          }
          if (res.status === 200) { parts.length = 0; got = 0; await readInto(res, parts, tell, ctl.signal); total = got; break; } // the whole file came at once
          await readInto(res, parts, tell, ctl.signal);
          tries = 0;
        } catch (e) {
          if (ctl.signal.aborted || e.cancelled) throw cancelError('Download');
          if (got > before) tries = 0; // bytes came: the line works, go on from there
          tries += 1;
          if (!retryable(e) || tries >= TRIES) throw e;
          p.note(0, slow(tries + 1)); await wait(backoff(tries));
        }
      }
    } else {
      const res = await authFetch(path, {}, ctl.signal);
      if (!res.ok) throw await failOf(res);
      name = nameOf(res, fallbackName); type = res.headers.get('Content-Type') || type;
      total = Number(res.headers.get('Content-Length')) || null;
      p.rename(0, name); p.size(0, total);
      await readInto(res, parts, tell, ctl.signal);
    }
    const blob = new Blob(parts, { type });
    if (total && blob.size !== total) throw Object.assign(new Error('The file did not arrive completely. Please download it again.'), { status: 0 });
    p.set(0, 100, blob.size, blob.size);
    if (sum && window.crypto && crypto.subtle && blob.size <= 200 * 1048576 && (await sha256Hex(blob)) !== sum.toLowerCase()) {
      throw Object.assign(new Error('The file arrived damaged. Please download it again.'), { status: 0 });
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    p.ok(0); ok = true;
    return { name, size: blob.size };
  } catch (e) {
    if (ctl.signal.aborted || e.cancelled) { p.cancelled(0); return null; } // the person stopped it: no error message
    p.bad(0, e.message);
    throw e;
  } finally {
    busy.delete(path); window.removeEventListener('beforeunload', leaveGuard);
    setTimeout(() => p.end(), ok ? 1200 : 2500);
  }
}
