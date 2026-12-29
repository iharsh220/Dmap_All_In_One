// Item 213 (user 2026-12-29): "Report an issue" (Support menu, Help required window, account menu).
// The person writes what goes wrong, picks the urgency and adds up to 3 screenshots: paste (Ctrl+V), drag and drop,
// choose a picture, or "Take screenshot" (computer browsers: the browser asks which screen / tab to share; the window hides
// while the picture is taken). D-Map adds the page, browser, screen and the last error id by itself (never a password or token).
// After sending: "Our support team will help you out" with the ticket number. The server logs every step.
import { h, icon } from '../assets/js/core/dom.js';
import { uploadWithProgress, lastApiError } from '../assets/js/core/api.js';
import { appPath, go } from '../assets/js/core/router.js';
import { modal, toast } from '../assets/js/core/ui.js';

const MAX = 3;
const MAX_MB = 10;
const TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const pageLoadedAt = new Date().toISOString();

const canCapture = () => Boolean(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) && !window.matchMedia('(max-width: 768px)').matches;
const mb = (n) => `${(n / 1024 / 1024).toFixed(n < 1024 * 1024 ? 2 : 1)} MB`;

// what D-Map adds by itself (fixed list; the server keeps only these keys)
function context() {
  const e = lastApiError();
  let theme = null; try { theme = document.documentElement.getAttribute('data-theme'); } catch (_) { /* none */ }
  return {
    url: location.href, browser: navigator.userAgent.slice(0, 300), userAgent: navigator.userAgent, platform: navigator.platform || '',
    language: navigator.language || '', screen: `${screen.width}x${screen.height}`, viewport: `${window.innerWidth}x${window.innerHeight}`,
    pixelRatio: String(window.devicePixelRatio || 1), online: navigator.onLine, theme,
    standalone: window.matchMedia('(display-mode: standalone)').matches, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
    pageLoadedAt,
    ...(e ? { lastErrorId: e.id, lastErrorCorrelationId: e.correlationId, lastErrorCode: e.code, lastErrorStatus: String(e.status), lastErrorPath: e.path, lastErrorAt: e.at, lastErrorMessage: e.message } : {}),
  };
}

// one frame of the screen / tab the person picks, as a PNG file
async function grabScreen() {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'browser' }, audio: false, preferCurrentTab: true, selfBrowserSurface: 'include' });
  try {
    const video = h('video', { muted: true, playsinline: true });
    video.srcObject = stream;
    await video.play();
    await new Promise((r) => setTimeout(r, 350)); // let the frame settle after the share picker closes
    const c = document.createElement('canvas');
    c.width = video.videoWidth; c.height = video.videoHeight;
    c.getContext('2d').drawImage(video, 0, 0);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    if (!blob) throw new Error('Could not take the picture');
    return new File([blob], `screenshot-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png`, { type: 'image/png' });
  } finally { stream.getTracks().forEach((t) => t.stop()); }
}

export function openReportIssue() {
  const shots = []; // File[]
  const desc = h('textarea.textarea', { rows: 5, maxlength: 3000, placeholder: 'What were you trying to do, and what went wrong? e.g. "I pressed Approve on task TSK-123 and got an error."' });
  const count = h('span.small.light', '0 / 3000');
  desc.addEventListener('input', () => { count.textContent = `${desc.value.length} / 3000`; });
  let urgency = 'normal';
  const urg = (val, title, text, ic) => {
    const b = h('button.ri-urg', { type: 'button', 'aria-pressed': String(val === urgency), onclick: () => { urgency = val; [...urgBox.children].forEach((x) => x.setAttribute('aria-pressed', String(x === b))); } },
      icon(ic), h('span', h('b', title), h('small', text)));
    return b;
  };
  const urgBox = h('div.ri-urgs', urg('normal', 'I can still work', 'Something is wrong or slow', 'info'), urg('blocked', 'My work has stopped', 'I cannot go on', 'alert'));

  const thumbs = h('div.ri-thumbs');
  const picker = h('input', { type: 'file', accept: TYPES.join(','), multiple: true, hidden: true });
  const note = h('div.small.light');
  const paint = () => {
    thumbs.replaceChildren(...shots.map((f, i) => {
      const url = URL.createObjectURL(f);
      const img = h('img', { src: url, alt: f.name, onload: () => URL.revokeObjectURL(url) });
      return h('div.ri-thumb', img, h('div.ri-thumb-name', h('span', f.name), h('small', mb(f.size))),
        h('button.icon-btn.ri-thumb-x', { type: 'button', title: `Remove ${f.name}`, 'aria-label': `Remove ${f.name}`, onclick: () => { shots.splice(i, 1); paint(); } }, icon('x')));
    }));
    note.textContent = shots.length >= MAX ? `${MAX} of ${MAX} screenshots added.` : `${shots.length} of ${MAX} screenshots · pictures only (PNG, JPG, WEBP), up to ${MAX_MB} MB each.`;
    drop.classList.toggle('full', shots.length >= MAX);
  };
  const add = (list) => {
    for (const f0 of list) {
      if (shots.length >= MAX) { toast(`At most ${MAX} screenshots`, 'err'); break; }
      if (!TYPES.includes(f0.type)) { toast(`${f0.name || 'This file'} is not a picture (PNG, JPG or WEBP)`, 'err'); continue; }
      if (f0.size > MAX_MB * 1024 * 1024) { toast(`${f0.name} is larger than ${MAX_MB} MB`, 'err'); continue; }
      // a pasted picture has no real name: give it one with the right ending
      const f = f0.name && /\.(png|jpe?g|webp)$/i.test(f0.name) ? f0 : new File([f0], `pasted-${shots.length + 1}.${EXT[f0.type]}`, { type: f0.type });
      shots.push(f);
    }
    paint();
  };
  picker.addEventListener('change', () => { add([...picker.files]); picker.value = ''; });

  let m;
  const takeBtn = canCapture() ? h('button.btn.btn-secondary.btn-sm', { type: 'button', onclick: async () => {
    if (shots.length >= MAX) { toast(`At most ${MAX} screenshots`, 'err'); return; }
    const back = m.el.parentElement;
    back.style.visibility = 'hidden'; // the window is not in the picture
    try { add([await grabScreen()]); toast('Screenshot added'); } catch (e) {
      if (e && e.name !== 'NotAllowedError' && e.name !== 'AbortError') toast('Could not take a screenshot. Use the Print Screen key and paste it here (Ctrl+V).', 'err');
    } finally { back.style.visibility = ''; }
  } }, icon('laptop'), ' Take screenshot') : null;
  const drop = h('div.ri-drop', { tabindex: 0, role: 'button', 'aria-label': 'Add screenshots: paste, drop or choose',
    onclick: (e) => { if (!e.target.closest('button')) picker.click(); },
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); picker.click(); } } },
  icon('upload'), h('div', h('b', 'Paste a screenshot here (Ctrl+V)'), h('small', 'or drop pictures here, or click to choose')),
  h('div.ri-drop-btns', h('button.btn.btn-secondary.btn-sm', { type: 'button', onclick: () => picker.click() }, icon('paperclip'), ' Choose picture'), takeBtn));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); add([...(e.dataTransfer.files || [])]); });

  const page = appPath();
  const pageTitle = document.title.replace(/ · D-Map$/, '');
  const body = h('div.ri',
    h('p.small.muted', 'Tell us what goes wrong. The support team gets it at once with your screenshots and will help you out.'),
    h('label.ri-label', 'What goes wrong? ', h('span.req', '*')), desc, h('div.ri-count', count),
    h('label.ri-label', 'How urgent is it?'), urgBox,
    h('label.ri-label', 'Screenshots (optional, up to 3)'), drop, picker, thumbs, note,
    h('div.ri-auto', icon('info'), h('span', 'D-Map adds by itself: this page (', h('b', pageTitle || page), '), your browser and screen size, the app version and the last error id. Never your password.')));
  const onPaste = (e) => {
    const items = [...((e.clipboardData && e.clipboardData.items) || [])].filter((it) => it.kind === 'file' && TYPES.includes(it.type));
    if (!items.length) return;
    e.preventDefault();
    add(items.map((it) => it.getAsFile()).filter(Boolean));
  };
  document.addEventListener('paste', onPaste);
  paint();

  m = modal({ title: 'Report an issue', wide: true, body, onClose: () => document.removeEventListener('paste', onPaste), actions: [
    { label: 'Cancel' },
    { label: 'Send to support', kind: 'primary', onClick: async () => {
      const text = desc.value.trim();
      if (text.length < 10) { toast('Please write what goes wrong (at least 10 characters)', 'err'); desc.focus(); return false; }
      const fd = new FormData();
      fd.append('description', text);
      fd.append('urgency', urgency);
      fd.append('pagePath', page);
      fd.append('pageTitle', pageTitle);
      fd.append('context', JSON.stringify(context()));
      shots.forEach((f) => fd.append('files', f, f.name));
      const r = await uploadWithProgress('/support/tickets', fd);
      done(r);
      return true;
    } },
  ] });
  return m;
}

function done(r) {
  modal({ title: 'Thank you', body: h('div.ri-done', h('div.ri-done-ico', icon('checkCircle')),
    h('h3', `Issue ${r.ticketNo} sent`),
    h('p', 'Our support team will help you out. You will get a message here and by email when they reply.'),
    h('p.small.muted', 'You can add details or see the status any time under Support > My issues.')),
  actions: [{ label: 'Close' }, { label: 'See my issue', kind: 'primary', onClick: () => { go(`/support/${r.publicId}`); } }] });
}
