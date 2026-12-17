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

export async function api(path, { method = 'GET', body, headers = {}, signal, query } = {}) {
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
    if (res.status === 401 && !path.startsWith('/auth/login') && !path.startsWith('/auth/password-link')) { token.clear(); onAuthLost(err); }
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
export function uploadWithProgress(path, formData, onProgress = () => {}, { onStart } = {}) {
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
      if (x.status === 401) { token.clear(); onAuthLost(err); }
      reject(err);
    });
    x.addEventListener('error', () => reject(new ApiError(0, null)));
    x.addEventListener('abort', () => { const e = new ApiError(0, null); e.cancelled = true; e.message = 'Upload cancelled'; reject(e); });
    x.send(formData);
  });
}

// a file as a Blob (file preview); the token is a header, never in the URL
export async function fetchBlob(path) {
  const res = await fetch(API + path, { headers: { Authorization: `Bearer ${token.get()}` } });
  if (!res.ok) { let j = null; try { j = await res.json(); } catch (_) { /* binary */ } throw new ApiError(res.status, j); }
  return res.blob();
}

// downloads go through fetch (the token is a header, never in the URL)
export async function download(path, fallbackName = 'file') {
  const res = await fetch(API + path, { headers: { Authorization: `Bearer ${token.get()}` } });
  if (!res.ok) { let j = null; try { j = await res.json(); } catch (_) { /* binary */ } throw new ApiError(res.status, j); }
  const cd = res.headers.get('Content-Disposition') || '';
  const m = cd.match(/filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i);
  const name = m ? decodeURIComponent(m[1] || m[2]) : fallbackName;
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
