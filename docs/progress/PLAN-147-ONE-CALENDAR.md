# Item 147: one calendar for every date

Built in 0.104.0 (2026-12-22). No database change, no patch.

User request (2026-12-22): "jo date ka UI 'When do you want to go live' me use kiya hai, wahi har ek date me chahiye, sab ke liye universal."

## What changed
- The calendar of the request form is now in one file, `frontend/assets/js/datePick.js`. The app (`index.html`) and every Dashboard page (`admin/admin-app.js` loads it) use it.
- Every `<input type="date">` on a page becomes this calendar by itself, also the ones made later and the ones in windows and filters. New date fields get it without extra code.
- The hidden input stays in the page: value, min, max, required and disabled keep working, `input` / `change` events fire as before, and code that sets `input.value` moves the calendar too. `data-native` on an input keeps the browser box (not used anywhere now).
- Same look as "When do you want to go live?": Monday first, weekends shown light, today marked, the chosen day filled.
- Added for all: month and year lists in the head (far dates in two taps), **Today**, and **Clear** for fields that are not required. Days before `min` or after `max` are grey and cannot be chosen.
- The calendar opens on top of everything and above the box when there is no room below, so tables, windows and filter panels do not cut it.
- Rules are unchanged: weekends and holidays can be chosen wherever they could before. The "send on a later day" calendar of the request form still blocks weekends and holidays.

## Where (35 date fields)
- App: deadline / start date windows (actions, project page, task form), Away "until a date", leave backup from / to (profile), reports from / to, field visit dates, admin "Correct data" dates.
- Dashboard: every date filter (from / to with the quick ranges), Task / Change deadline windows, Leaves, Holidays, Work report pivot dates, Logs from / to, user role dates.

## Files
- New: `frontend/assets/js/datePick.js`.
- Changed: `frontend/components/dayPicker.js` (uses the common file), `frontend/index.html`, `frontend/admin/admin-app.js`, `frontend/assets/css/app.css` (old calendar CSS moved into the common file).

## Tests
- Lint clean. Screen change only: the API tests were not run again (1454 passed in 0.103.0).
- Not opened in a browser (user tests): please check the request form, a deadline window, Away, a Dashboard date filter and the Leaves / Holidays forms, on laptop and phone.
