/*
 * Item 147 (user 2026-12-22): ONE calendar for every date in D-Map, the one of "When do you want to go live?".
 * Plain script (no imports) so the app (index.html) and every Dashboard page (admin-app.js loads it) use the same file.
 *
 * window.DMapDate.picker(opts)  -> { el, value (get / set), min (get / set), max (get / set), disabled (set), off(day) }
 *   opts: id, value, min, max, holidays [{ date, name }], soft (weekends / holidays may be chosen, default false),
 *         clearable (shows "Clear"), foot (text below the days), label (aria), className (extra classes of the button),
 *         onChange(day)
 *         only [{ date, name }] (item 168: ONLY these days can be chosen, e.g. the optional holidays)
 *   p.rules({ holidays, soft, only, foot }) changes them later (item 168).
 * Item 168: an <input type="date"> can carry data-holidays='[{"date","name"}]', data-strict (weekends + holidays cannot be
 * chosen), data-only='[{"date","name"}]' and data-foot (text below the days); changing them updates the calendar.
 * Item 169: data-work = a WORK date (deadline, start, go live ...): Saturdays, Sundays and the regional holidays cannot be
 * chosen. The app gives the holiday list once with DMapDate.setWorkHolidays([{ date, name }]); every work box follows it.
 * Every <input type="date"> that appears on a page is turned into this calendar by itself (upgrade). The input stays
 * in the page (hidden): its value, min, max, required and disabled keep working, "input" and "change" events fire as
 * before, and code that sets input.value moves the calendar too. Add data-native to an input to keep the browser box.
 */
(function () {
  'use strict';
  if (window.DMapDate) return;
  var MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var SVGNS = 'http://www.w3.org/2000/svg';
  var PATH = { calendar: 'M4 5h16v16H4zM16 3v4M8 3v4M4 10h16', next: 'm9 18 6-6-6-6', prev: 'm15 18-6-6 6-6' };
  var DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

  function iso(y, m, d) { return new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10); }
  function plus(v, n) { return new Date(Date.parse(v + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10); }
  function todayIndia() { return new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10); }
  // same text as the app's fmtDate: "05 Jan 2027"
  function fmt(v) { return v ? v.slice(8, 10) + ' ' + SHORT[Number(v.slice(5, 7)) - 1] + ' ' + v.slice(0, 4) : ''; }
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'text') n.textContent = v; else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? '' : v);
    });
    (kids || []).forEach(function (c) { if (c) n.append(c); });
    return n;
  }
  function svg(name) {
    var s = document.createElementNS(SVGNS, 'svg');
    [['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '2'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true'], ['class', 'svg-icon day-ico']]
      .forEach(function (a) { s.setAttribute(a[0], a[1]); });
    var p = document.createElementNS(SVGNS, 'path'); p.setAttribute('d', PATH[name]); s.append(p);
    return s;
  }

  // ---------------------------------------------------------------- the calendar
  function picker(o) {
    o = o || {};
    var hol = new Map((o.holidays || []).map(function (x) { return [x.date, x.name]; }));
    var only = o.only ? new Map(o.only.map(function (x) { return [x.date, x.name]; })) : null;
    var val = DAY_RE.test(o.value || '') ? o.value : '';
    var low = o.min || ''; var high = o.max || '';
    var view = null; var focusDay = null; var onChange = o.onChange || function () {};
    var text = el('span', { class: 'grow' });
    var btn = el('button', { type: 'button', id: o.id || null, class: 'day-btn ' + (o.className || 'input'), 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-label': o.label || null, disabled: Boolean(o.disabled) }, [text, svg('calendar')]);
    var pop = el('div', { class: 'day-pop hidden', role: 'dialog', 'aria-label': 'Choose a day' });
    var wrap = el('div', { class: 'day-pick' }, [btn, pop]);

    function off(d) {
      var w = new Date(d + 'T00:00:00Z').getUTCDay();
      if (low && d < low) return 'Too early';
      if (high && d > high) return 'Too late';
      if (only) return only.has(d) ? '' : 'Not on the list';
      return w === 0 || w === 6 ? 'Weekend' : hol.has(d) ? 'Holiday: ' + hol.get(d) : '';
    }
    // soft: weekends and holidays can be chosen (shown light); too early / too late never
    function blocked(d) { var why = off(d); return o.soft && !only && why !== 'Too early' && why !== 'Too late' ? '' : why; }
    function label() { text.textContent = val ? fmt(val) : (o.placeholder || 'Choose a day'); text.classList.toggle('muted', !val); btn.dataset.value = val || ''; }
    function isOpen() { return !pop.classList.contains('hidden'); }
    function outside(e) { if (!wrap.contains(e.target)) close(); }
    function onMove() { if (isOpen()) place(); }
    function close(back) {
      if (!isOpen()) return;
      pop.classList.add('hidden'); btn.setAttribute('aria-expanded', 'false');
      document.removeEventListener('mousedown', outside); document.removeEventListener('touchstart', outside);
      window.removeEventListener('scroll', onMove, true); window.removeEventListener('resize', onMove);
      if (back) btn.focus();
    }
    function set(d) { val = d; label(); onChange(d); }
    function pick(d) { set(d); close(true); }
    // fixed to the screen so no table, card or window can cut it; opens above the box when there is no room below
    function place() {
      var r = btn.getBoundingClientRect(); var vw = document.documentElement.clientWidth; var vh = window.innerHeight;
      var w = Math.min(330, vw - 16); pop.style.width = w + 'px';
      var left = Math.max(8, Math.min(r.left, vw - w - 8)); pop.style.left = left + 'px';
      var hgt = pop.offsetHeight || 360;
      var top = r.bottom + 6;
      if (top + hgt > vh - 8 && r.top - 6 - hgt >= 8) top = r.top - 6 - hgt;
      pop.style.top = Math.max(8, Math.min(top, vh - hgt - 8)) + 'px';
    }
    function paint(keepFocus) {
      var y = view[0]; var m = view[1];
      var first = iso(y, m, 1); var lead = (new Date(first + 'T00:00:00Z').getUTCDay() + 6) % 7; // Monday first
      var n = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); var last = iso(y, m, n);
      var days = []; for (var i = 1; i <= n; i += 1) days.push(iso(y, m, i));
      if (days.indexOf(focusDay) < 0) focusDay = days.indexOf(val) >= 0 ? val : days.filter(function (d) { return !blocked(d); })[0] || first;
      function move(k) { var d = new Date(Date.UTC(y, m + k, 1)); view = [d.getUTCFullYear(), d.getUTCMonth()]; paint(); }
      // month + year lists in the head: far dates (filters, leaves) in two taps
      var ySel = el('select', { class: 'day-sel', 'aria-label': 'Year', onchange: function () { view = [Number(ySel.value), m]; paint(); } });
      var y0 = low ? Number(low.slice(0, 4)) : Math.min(y, Number(todayIndia().slice(0, 4))) - 10;
      var y1 = high ? Number(high.slice(0, 4)) : Math.max(y, Number(todayIndia().slice(0, 4))) + 5;
      for (var yy = Math.min(y0, y); yy <= Math.max(y1, y); yy += 1) ySel.append(el('option', { value: yy, selected: yy === y, text: String(yy) }));
      var mSel = el('select', { class: 'day-sel', 'aria-label': 'Month', onchange: function () { view = [y, Number(mSel.value)]; paint(); } });
      MONTH.forEach(function (name, k) { mSel.append(el('option', { value: k, selected: k === m, text: name })); });
      var grid = el('div', { class: 'day-grid', role: 'grid' });
      ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].forEach(function (x) { grid.append(el('span', { class: 'day-wd', text: x })); });
      for (var j = 0; j < lead; j += 1) grid.append(el('span'));
      days.forEach(function (d) {
        var why = off(d); var no = blocked(d);
        var tip = only && only.has(d) ? only.get(d) : why;
        grid.append(el('button', { type: 'button', 'data-day': d, class: 'day' + (d === val ? ' on' : '') + (hol.has(d) && !only ? ' hol' : '') + (only && only.has(d) ? ' opt' : '') + (why && !no ? ' soft' : '') + (d === todayIndia() ? ' today' : ''),
          tabindex: d === focusDay ? '0' : '-1', 'aria-disabled': no ? 'true' : null, 'aria-label': fmt(d) + (tip ? ', ' + tip : ''), title: tip || null,
          onclick: function () { if (!no) pick(d); } }, [document.createTextNode(String(Number(d.slice(8))))]));
      });
      var t = todayIndia();
      var acts = el('div', { class: 'day-acts' }, [
        blocked(t) ? null : el('button', { type: 'button', class: 'day-link', text: 'Today', onclick: function () { pick(t); } }),
        o.clearable && val ? el('button', { type: 'button', class: 'day-link', text: 'Clear', onclick: function () { pick(''); } }) : null]);
      var footText = o.foot || (o.soft ? 'Light days are weekends or holidays.' : 'Grey days cannot be chosen.');
      pop.replaceChildren(
        el('div', { class: 'day-head' }, [
          el('button', { type: 'button', class: 'icon-btn day-nav', 'aria-label': 'Month before', disabled: Boolean(low) && first <= low, onclick: function () { move(-1); } }, [svg('prev')]),
          el('div', { class: 'day-title', 'aria-live': 'polite' }, [mSel, ySel]),
          el('button', { type: 'button', class: 'icon-btn day-nav', 'aria-label': 'Next month', disabled: Boolean(high) && last >= high, onclick: function () { move(1); } }, [svg('next')])]),
        grid,
        el('div', { class: 'day-foot' }, [el('span', { class: 'small muted', text: footText }), acts]));
      if (keepFocus) { var b = pop.querySelector('[data-day="' + focusDay + '"]'); if (b) b.focus(); }
      place();
    }
    btn.addEventListener('click', function () {
      if (isOpen()) { close(); return; }
      var at = val || (low && low > todayIndia() ? low : '') || (high && high < todayIndia() ? high : '') || todayIndia();
      view = [Number(at.slice(0, 4)), Number(at.slice(5, 7)) - 1]; focusDay = val || null;
      pop.classList.remove('hidden'); btn.setAttribute('aria-expanded', 'true'); paint(true);
      document.addEventListener('mousedown', outside); document.addEventListener('touchstart', outside);
      window.addEventListener('scroll', onMove, true); window.addEventListener('resize', onMove);
    });
    pop.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.stopPropagation(); close(true); return; }
      var step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
      if (!step || !e.target.dataset.day) return;
      e.preventDefault(); focusDay = plus(e.target.dataset.day, step); view = [Number(focusDay.slice(0, 4)), Number(focusDay.slice(5, 7)) - 1]; paint(true);
    });
    label();
    return {
      el: wrap, button: btn, off: off, close: close,
      get value() { return val; }, set value(v) { val = DAY_RE.test(v || '') ? v : ''; label(); },
      get min() { return low; }, set min(v) { low = v || ''; },
      get max() { return high; }, set max(v) { high = v || ''; },
      set disabled(v) { btn.disabled = Boolean(v); if (v) close(); },
      rules: function (r) {
        r = r || {};
        if (r.holidays) hol = new Map(r.holidays.map(function (x) { return [x.date, x.name]; }));
        only = r.only ? new Map(r.only.map(function (x) { return [x.date, x.name]; })) : null;
        if (r.soft !== undefined) o.soft = Boolean(r.soft);
        o.foot = r.foot || null;
        if (isOpen()) paint();
      },
    };
  }

  // ---------------------------------------------------------------- every <input type="date"> becomes the calendar
  var VALUE = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  var WORK_HOL = []; var workSyncs = []; // item 169
  var WORK_FOOT = 'Saturdays, Sundays and company holidays cannot be chosen.';
  function setWorkHolidays(list) {
    WORK_HOL = (list || []).filter(function (x) { return x && DAY_RE.test(x.date || ''); }).map(function (x) { return { date: x.date, name: x.name || 'Holiday' }; });
    workSyncs = workSyncs.filter(function (w) { return w.input.isConnected; }); // boxes of closed windows go
    workSyncs.forEach(function (w) { w.sync(); });
  }
  function upgrade(input) {
    if (input.dataset.dp || input.hasAttribute('data-native') || input.type !== 'date') return;
    input.dataset.dp = '1';
    var small = input.classList.contains('dm-input-sm');
    var admin = input.classList.contains('dm-input') || Boolean(input.closest('.dm-app, .dm-shell, [data-admin]'));
    var cls = admin ? 'dm-input' + (small ? ' dm-input-sm' : '') : 'input';
    var aria = input.getAttribute('aria-label');
    var p = picker({
      value: VALUE.get.call(input), min: input.min, max: input.max, disabled: input.disabled, soft: true, clearable: !input.required,
      className: cls, label: aria, placeholder: input.getAttribute('placeholder') || (aria ? aria : null),
      onChange: function (d) {
        VALUE.set.call(input, d || '');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      },
    });
    // code that sets input.value moves the calendar too
    Object.defineProperty(input, 'value', { configurable: true, get: function () { return VALUE.get.call(this); }, set: function (v) { VALUE.set.call(this, v); p.value = VALUE.get.call(this); } });
    input.classList.add('day-native'); input.tabIndex = -1; input.setAttribute('aria-hidden', 'true');
    if (input.style.width) p.el.style.width = input.style.width;
    var json = function (k) { try { return input.dataset[k] ? JSON.parse(input.dataset[k]) : null; } catch (e) { return null; } };
    var sync = function () {
      p.min = input.min; p.max = input.max; p.disabled = input.disabled;
      if (input.hasAttribute('data-work')) { // item 169
        p.rules({ holidays: WORK_HOL, only: null, soft: false, foot: input.dataset.foot || WORK_FOOT });
      } else if (input.dataset.holidays || input.dataset.only || input.hasAttribute('data-strict') || input.dataset.foot) {
        p.rules({ holidays: json('holidays') || [], only: json('only'), soft: !input.hasAttribute('data-strict'), foot: input.dataset.foot || null });
      }
      p.el.classList.toggle('hidden', input.classList.contains('hidden') || input.hidden);
      p.value = VALUE.get.call(input);
    };
    sync();
    workSyncs.push({ input: input, sync: sync });
    new MutationObserver(sync).observe(input, { attributes: true, attributeFilter: ['min', 'max', 'disabled', 'class', 'hidden', 'value', 'data-holidays', 'data-only', 'data-strict', 'data-foot', 'data-work'] });
    // a <label for> or a form check that focuses the input lands on the calendar button
    input.addEventListener('focus', function () { p.button.focus(); });
    input.after(p.el);
    input._dayPick = p;
  }
  function scan(root) {
    if (!root || root.nodeType !== 1) return;
    if (root.matches && root.matches('input[type="date"]')) upgrade(root);
    if (root.querySelectorAll) root.querySelectorAll('input[type="date"]').forEach(upgrade);
  }
  function start() {
    scan(document.body);
    new MutationObserver(function (list) {
      list.forEach(function (m) {
        m.addedNodes.forEach(scan);
        // an input taken out of the page on its own takes its calendar with it
        m.removedNodes.forEach(function (n) {
          if (n.nodeType !== 1) return;
          var gone = n.matches && n.matches('input[type="date"]') ? [n] : [];
          gone.forEach(function (i) { if (i._dayPick && i._dayPick.el.isConnected && !i.isConnected) i._dayPick.el.remove(); });
        });
      });
    }).observe(document.body, { childList: true, subtree: true });
  }

  // ---------------------------------------------------------------- look (one place for the app and the Dashboard)
  var CSS = [
    '.day-pick{position:relative;min-width:0}',
    '.day-pick.hidden{display:none}',
    '.day-btn{display:flex;align-items:center;gap:10px;width:100%;text-align:left;cursor:pointer;font:inherit}',
    '.day-btn .grow{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.day-btn .muted{color:var(--text-3,#7c8396)}',
    '.day-btn[disabled]{opacity:.6;cursor:not-allowed}',
    '.day-btn .day-ico{width:16px;height:16px;flex:none;color:var(--text-3,#7c8396)}',
    '.day-native{position:absolute!important;width:1px!important;height:1px!important;padding:0!important;margin:0!important;border:0!important;opacity:0!important;pointer-events:none!important;overflow:hidden}',
    '.day-pop{position:fixed;z-index:3000;padding:12px;background:var(--surface,#fff);color:var(--text-1,#10131f);border:1px solid var(--border,#e4e7ef);border-radius:12px;box-shadow:0 12px 32px rgba(20,16,50,.18);box-sizing:border-box}',
    '.day-pop.hidden{display:none}',
    '.day-head{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:8px}',
    '.day-nav{display:inline-grid;place-items:center;width:32px;height:32px;border:0;border-radius:8px;background:none;color:inherit;cursor:pointer}',
    '.day-nav:hover{background:var(--primary-bg-2,var(--brand-soft,#ede9fe))}',
    '.day-nav[disabled]{opacity:.35;cursor:not-allowed}',
    '.day-nav svg{width:18px;height:18px}',
    '.day-title{display:flex;gap:4px}',
    '.day-sel{font:inherit;font-weight:700;font-size:14px;color:inherit;background:transparent;border:1px solid transparent;border-radius:6px;padding:2px 4px;cursor:pointer}',
    '.day-sel:hover,.day-sel:focus{border-color:var(--border,#e4e7ef)}',
    '.day-sel option{color:#10131f;background:#fff}',
    '.day-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:3px}',
    '.day-wd{font-size:11px;font-weight:600;text-align:center;color:var(--text-3,#77748a);padding:4px 0}',
    '.day{height:38px;border:0;border-radius:8px;background:none;color:inherit;font:inherit;font-size:14px;cursor:pointer}',
    '.day:hover,.day:focus-visible{background:var(--primary-bg-2,var(--brand-soft,#ede9fe))}',
    '.day.today{box-shadow:inset 0 0 0 1px var(--primary,var(--brand,#5b2be0))}',
    '.day.soft{color:#8a4100;background:var(--review-bg,var(--warning-bg,#fff3df))}',
    '.day.on,.day.soft.on{background:var(--primary,var(--brand,#5b2be0));color:#fff;font-weight:700}',
    '.day[aria-disabled=true]{color:#b3b0c0;background:var(--surface-3,#f4f3f8);cursor:not-allowed}',
    '.day.hol{text-decoration:line-through}',
    '.day.opt{font-weight:700;box-shadow:inset 0 0 0 1.5px var(--brand,#5b2be0)}',
    '.day-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:8px;font-size:12px}',
    '.day-foot .muted{color:var(--text-3,#7c8396)}',
    '.day-acts{display:flex;gap:4px;flex:none}',
    '.day-link{border:0;background:none;color:var(--primary,var(--brand,#5b2be0));font:inherit;font-weight:600;padding:4px 6px;border-radius:6px;cursor:pointer}',
    '.day-link:hover{background:var(--primary-bg-2,var(--brand-soft,#ede9fe))}',
    '@media (max-width:480px){.day{height:42px}}',
  ].join('\n');
  function addCss() { if (document.getElementById('day-pick-css')) return; var s = el('style', { id: 'day-pick-css' }); s.textContent = CSS; document.head.append(s); }

  window.DMapDate = { picker: picker, upgrade: upgrade, scan: scan, fmt: fmt, setWorkHolidays: setWorkHolidays,
    workHolidays: function () { return WORK_HOL.slice(); } };
  addCss();
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
}());
