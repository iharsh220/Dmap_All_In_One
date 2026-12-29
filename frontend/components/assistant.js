// Item 214 (user 2026-12-29): the D-Map helper, a chat bot in the bottom right corner for everyone signed in.
// Rule-based: the server reads the question and answers from the person's own D-Map data (same rules as the lists).
// - a friendly bot button (its own drawn face: blinking eyes, glowing antenna), a red number = overdue + due today
// - the first sign-in of the day: the bot waves and a bubble says hello by name with today's work
// - the panel: welcome card (numbers you can tap, the top work), quick buttons, a box to type any question
// Every hello / question is logged by the server (DATA.REPORT_VIEWED, resource "assistant").
import { h, icon } from '../assets/js/core/dom.js';
import { get, post } from '../assets/js/core/api.js';
import { go, href } from '../assets/js/core/router.js';
import { session } from '../assets/js/core/session.js';
import { openReportIssue } from './reportIssue.js';
import { openHelpContacts } from './helpContacts.js';

const NS = 'http://www.w3.org/2000/svg';
const s = (tag, attrs = {}, ...kids) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); kids.forEach((k) => el.append(k)); return el; };
let seq = 0;
// the bot face (drawn here, no picture file): round head, screen face, two eyes that blink, a smile, an antenna with a light
function botFace(size = 40) {
  const id = `bg${++seq}`;
  return s('svg', { viewBox: '0 0 64 64', width: size, height: size, class: 'bot-face', 'aria-hidden': 'true', focusable: 'false' },
    s('defs', {}, s('linearGradient', { id, x1: '0', y1: '0', x2: '1', y2: '1' },
      s('stop', { offset: '0', 'stop-color': '#8b6cff' }), s('stop', { offset: '1', 'stop-color': '#3b10b0' }))),
    s('line', { x1: '32', y1: '6', x2: '32', y2: '14', stroke: '#fff', 'stroke-width': '3', 'stroke-linecap': 'round' }),
    s('circle', { cx: '32', cy: '6', r: '4', class: 'bot-light' }),
    s('rect', { x: '8', y: '14', width: '48', height: '40', rx: '16', fill: `url(#${id})` }),
    s('rect', { x: '3', y: '28', width: '6', height: '12', rx: '3', fill: '#fff', opacity: '.9' }),
    s('rect', { x: '55', y: '28', width: '6', height: '12', rx: '3', fill: '#fff', opacity: '.9' }),
    s('rect', { x: '14', y: '21', width: '36', height: '26', rx: '11', fill: '#fff' }),
    s('g', { class: 'bot-eyes' }, s('ellipse', { cx: '25', cy: '32', rx: '3.6', ry: '4.4', fill: '#2a1170' }), s('ellipse', { cx: '39', cy: '32', rx: '3.6', ry: '4.4', fill: '#2a1170' })),
    s('circle', { cx: '19.5', cy: '38', r: '2.4', fill: '#ff8fb1', opacity: '.75' }), s('circle', { cx: '44.5', cy: '38', r: '2.4', fill: '#ff8fb1', opacity: '.75' }),
    s('path', { d: 'M26.5 39.5q5.5 4.5 11 0', fill: 'none', stroke: '#2a1170', 'stroke-width': '2.4', 'stroke-linecap': 'round' }));
}

const greeting = () => { const hr = new Date().getHours(); return hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening'; };
const todayKey = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const store = { get: (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (_) { /* private mode */ } } };
const isPhone = () => window.matchMedia('(max-width: 768px)').matches;


export function assistant() {
  const me = session.me;
  const helloKey = `dmap.bot.hello.${me.id}`;
  let open = false; let started = false; let hello = null; let busy = false;

  const badge = h('span.bot-badge.hidden');
  const fab = h('button.bot-fab', { type: 'button', 'aria-label': 'Open the D-Map helper', title: 'D-Map helper: ask me anything', 'aria-expanded': 'false' },
    h('span.bot-ring'), botFace(42), badge);
  const bubbleText = h('div.bot-bubble-text');
  const bubble = h('div.bot-bubble.hidden', { role: 'status' },
    h('button.bot-bubble-x', { type: 'button', 'aria-label': 'Close', onclick: (e) => { e.stopPropagation(); hideBubble(); } }, icon('x')),
    bubbleText, h('div.bot-bubble-hint', 'Tap me for more help 👉'));
  bubble.addEventListener('click', () => { hideBubble(); toggle(true); });

  const log = h('div.bot-log', { role: 'log', 'aria-live': 'polite' });
  const input = h('input.bot-input', { type: 'text', maxlength: '300', placeholder: 'Ask me anything… e.g. "my overdue tasks"', 'aria-label': 'Your question', autocomplete: 'off' });
  const send = h('button.bot-send', { type: 'submit', 'aria-label': 'Send' }, icon('send'));
  const form = h('form.bot-form', input, send);
  form.addEventListener('submit', (e) => { e.preventDefault(); const q = input.value.trim(); if (q) { input.value = ''; ask(q, q); } });
  const panel = h('section.bot-panel.hidden', { role: 'dialog', 'aria-label': 'D-Map helper' },
    h('header.bot-head', h('span.bot-head-face', botFace(34)), h('div.grow', h('b', 'D-Map Helper'), h('small', h('span.bot-online'), 'Here for you · answers from your D-Map data')),
      h('button.icon-btn.bot-close', { type: 'button', 'aria-label': 'Close the helper', onclick: () => toggle(false) }, icon('x'))),
    log, form);
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { toggle(false); fab.focus(); } });
  fab.addEventListener('click', () => toggle(!open));

  const root = h('div.bot-root', bubble, panel, fab);

  function scrollDown() { requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; }); }
  function openLink(path) { if (!path) return; if (isPhone()) toggle(false); go(path); }
  const linkTo = (path, kids, cls = 'a.bot-card') => h(cls, { href: href(path), onclick: (e) => { if (e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); openLink(path); } }, kids);

  function card(c) {
    const kids = [c.rank ? h('span.bot-rank', String(c.rank)) : h('span.bot-card-ic', icon({ project: 'folder', person: 'user', change: 'refresh', best: 'star' }[c.type] || 'checkSquare')),
      h('div.bot-card-body', h('b', c.title), c.sub ? h('span.bot-card-sub', c.sub) : null, c.meta ? h('span.bot-card-meta', c.meta) : null)];
    const tone = c.tone ? `tone-${c.tone}` : '';
    const el = c.link ? linkTo(c.link, kids) : h('div.bot-card', kids);
    if (tone) el.classList.add(tone);
    return el;
  }
  function chips(list) {
    return list && list.length ? h('div.bot-chips', list.map((c) => h('button.bot-chip', { type: 'button', onclick: () => ask(c.q, c.label) }, c.label))) : null;
  }
  function stats(list) {
    return list && list.length ? h('div.bot-stats', list.map((x) => h('button.bot-stat', { type: 'button', class: `tone-${x.tone || ''}`,
      onclick: () => (x.link ? openLink(x.link) : ask(x.q, x.label)) }, h('b', String(x.n)), h('span', x.label)))) : null;
  }
  function botMsg(...kids) {
    const m = h('div.bot-msg.from-bot', h('span.bot-msg-face', botFace(26)), h('div.bot-msg-body', kids));
    log.append(m); scrollDown(); return m;
  }
  function userMsg(text) { log.append(h('div.bot-msg.from-me', h('div.bot-msg-body', text))); scrollDown(); }
  function typing() { return botMsg(h('span.bot-typing', h('i'), h('i'), h('i'))); }

  function answer(r) {
    const extra = [];
    if (r.action === 'help-contacts') extra.push(h('button.btn.btn-sm.btn-secondary', { type: 'button', onclick: () => { toggle(false); openHelpContacts(); } }, icon('lifebuoy'), 'Help required'));
    if (r.action === 'report-issue') extra.push(h('button.btn.btn-sm.btn-primary', { type: 'button', onclick: () => { toggle(false); openReportIssue(); } }, icon('alert'), 'Report an issue'));
    if (r.link) extra.push(linkTo(r.link.href, [r.link.label, icon('chevronRight')], 'a.btn.btn-sm.btn-secondary'));
    botMsg(h('p.bot-text', r.text), stats(r.stats), r.cards && r.cards.length ? h('div.bot-cards', r.cards.map(card)) : null,
      extra.length ? h('div.bot-actions', extra) : null, chips(r.chips));
  }

  async function ask(q, shown) {
    if (busy) return;
    busy = true; send.disabled = true;
    userMsg(shown || q);
    const t = typing();
    try {
      const r = await post('/assistant/ask', { q });
      t.remove(); answer(r);
      if (!(r.chips && r.chips.length) && hello) log.lastChild.querySelector('.bot-msg-body').append(h('div.bot-more', chips(hello.chips.slice(0, 5))));
    } catch (e) {
      t.remove();
      botMsg(h('p.bot-text', e.status === 429 ? 'You asked a lot very fast. Please wait a minute. 🙏' : `Sorry, I could not answer that right now. ${e.message || ''}`.trim()));
    } finally { busy = false; send.disabled = false; if (!isPhone()) input.focus(); }
  }

  async function loadHello() {
    if (hello) return hello;
    hello = await get('/assistant/hello');
    const n = (hello.counts.overdue || 0) + (hello.counts.dueToday || 0);
    badge.textContent = n > 9 ? '9+' : String(n);
    badge.classList.toggle('hidden', !n);
    return hello;
  }

  async function start() {
    started = true;
    const t = typing();
    try {
      const x = await loadHello();
      t.remove();
      botMsg(h('p.bot-text', h('b', `${greeting()}, ${x.name}! 👋`), h('br'), "I'm your D-Map helper. Ask me about your work, your projects or how to do something."),
        h('p.bot-text', x.line),
        stats(x.stats),
        x.cards.length ? h('div.bot-cards', x.cards.map(card)) : null,
        h('p.bot-text.bot-small', 'Need more help? Pick one or type your question 👇'), chips(x.chips));
    } catch (e) {
      t.remove(); started = false;
      botMsg(h('p.bot-text', 'Sorry, I could not load your work right now. Please try again in a moment.'));
    }
  }

  function toggle(on) {
    open = on;
    panel.classList.toggle('hidden', !on);
    root.classList.toggle('is-open', on);
    fab.setAttribute('aria-expanded', String(on));
    fab.setAttribute('aria-label', on ? 'Close the D-Map helper' : 'Open the D-Map helper');
    if (on) { hideBubble(); if (!started) start(); if (!isPhone()) setTimeout(() => input.focus(), 50); }
  }

  let bubbleTimer = 0;
  function hideBubble() { bubble.classList.add('hidden'); clearTimeout(bubbleTimer); }
  // the first sign-in of the day: wave + hello bubble (after the page and any first-time popups have settled)
  async function greet(tries = 0) {
    if (!document.body.contains(root) || open) return;
    if (document.querySelector('.modal-backdrop, .ht-back') && tries < 20) { setTimeout(() => greet(tries + 1), 1500); return; }
    try {
      const x = await loadHello();
      if (open || store.get(helloKey) === todayKey()) return;
      store.set(helloKey, todayKey());
      bubbleText.replaceChildren(h('b', `${greeting()}, ${x.name}! 👋`), h('span', "I'm here to help you."), h('span', x.line));
      root.classList.add('is-waving');
      setTimeout(() => root.classList.remove('is-waving'), 2600);
      bubble.classList.remove('hidden');
      bubbleTimer = setTimeout(hideBubble, 15000);
    } catch (_) { /* the helper is optional: no bubble today */ }
  }
  if (store.get(helloKey) !== todayKey()) setTimeout(() => greet(), 1800);
  else setTimeout(() => { loadHello().catch(() => { /* badge is optional */ }); }, 2500);

  return { el: root };
}
