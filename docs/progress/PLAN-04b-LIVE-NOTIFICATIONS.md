# Work item 04b: live notifications (side popup), done 2026-12-08

## The user's ask
"kaam aata hai to side me popup aana chahiye taki samje request aa rahe; mail to aayenge hi but panel par dikhna chahiye; thoda seconds dikhao fir auto hide."

## What was built (D-035)
| Part | Where |
|---|---|
| `GET /me/updates?afterId=`: summary + newest id + new in-app notifications | `backend/src/services/pin.service.js` (`updates`), `routes/me.routes.js` |
| `POST /notifications/read-all` | `backend/src/routes/workflow.routes.js` |
| Bell shows only `in_app` rows | same file |
| Poll not logged when OK; does not move `last_seen_at` | `middleware/apiLogger.js`, `middleware/authenticate.js`, `auth.service.authenticate(token, { touch })` |
| Plain-word titles ("New task for you: TK-… title") | `services/workflow.service.js` (`SAYS`, `notifyTitle`) |
| Popup cards, 30 s poll, tab title count, list auto-refresh | `frontend/components/live.js`, CSS "live popups" in `assets/css/app.css` |
| Bell: Mark all read + icons; start / stop with the app frame | `frontend/components/shell.js`, `assets/js/main.js`, `setTitleCount` in `core/ui.js` |

## Behaviour
- First check after sign-in only remembers the newest id: no old popups.
- Every 30 s while the tab is visible, and at once when you come back to the tab.
- Popup: top right (PC) / top (phone), max 3, ~7 s with a progress bar, hover keeps it, ✕ closes, click = mark read + open.
- More than 3 at once: one "N new updates" card that opens the bell.
- My work / Requests / Tasks lists reload by themselves; forms and detail pages are not touched.
- Signed out: polling stops, popups removed, title count cleared.

## Checked
- API tests: 13 new (first call no items, afterId, nothing new, last_seen_at untouched, normal call still touches, bad afterId, needs sign-in, bell in_app only, read-all count, only own rows, not logged). Total API 473/473, DB 52/52.
- Chrome 1366 and 390 px (demo server): manager gives the artist a task → popup on screen within one check, hover keeps it, gone ~7 s after leaving, home list updated, Mark all read clears bell + title. No console or HTTP errors.

## Nothing to run on live
No DB change. Only code: restart the Node app after pulling.
