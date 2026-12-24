// API client: bearer token, JSON in / out, one error shape.
// The token is kept under the same localStorage key as the legacy admin panel
// ("accessToken"), so one sign-in works for the app and the admin panel.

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
export function uploadWithProgress(path, formData, onProgress = () => {}, { onStart } = {}, again = false) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    if (onStart) onStart(x);
    x.open('POST', API + path);
    x.setRequestHeader('Accept', 'application/json');
    if (token.get()) x.setRequestHeader('Authorization', `Bearer ${token.get()}`);
    x.upload.addEventListener('progress', (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100), e.loaded, e.total); });
    x.addEventListener('load', () => {
      let j = null; try { j = JSON.parse(x.responseText); } catch (_) { /* empty */ }
      if (x.status >= 200 && x.status < 300) { resolve(j); return; }
      const err = new ApiError(x.status, j);
      if (x.status === 401 && !again) { // item 170: renew the access token once and send the file again
        renewOr401(err).then((ok) => (ok ? uploadWithProgress(path, formData, onProgress, { onStart }, true) : Promise.reject(err))).then(resolve, reject);
        return;
      }
      if (x.status === 401) { token.clear(); onAuthLost(err); }
      reject(err);
    });
    x.addEventListener('error', () => reject(new ApiError(0, null)));
    x.addEventListener('abort', () => { const e = new ApiError(0, null); e.cancelled = true; e.message = 'Upload cancelled'; reject(e); });
    x.send(formData);
  });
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
export async function download(path, fallbackName = 'file') {
  const res = await authGet(path);
  if (!res.ok) { let j = null; try { j = await res.json(); } catch (_) { /* binary */ } throw new ApiError(res.status, j); }
  const cd = res.headers.get('Content-Disposition') || '';
  const m = cd.match(/filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i);
  const name = m ? decodeURIComponent(m[1] || m[2]) : fallbackName;
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
