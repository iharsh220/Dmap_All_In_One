# Item 163: D-Map as an app (PWA) + push alerts on phone and computer

Built in 0.114.0 (2026-12-23). **Patch needed:** `database/patches/2026-12-23_push_alerts.sql` (migration `035_push_subscriptions.sql`), run AFTER `2026-12-23_help_tips.sql`.
**New npm package:** `web-push` (allowed by the user on 2026-12-23). Run `npm install` on the server after the deploy.

User request (2026-12-23): "please kardo implement PWA ... notification to aayega desktop par and mobile par".
User choices: package `web-push`; every bell notification also comes as a push alert; turn on with a banner + in Profile; app icon = the current purple "D".

## How it works
- **Install:** D-Map can be installed like an app (own icon and window, no browser bar). Chrome / Edge on computer and Android show "Install D-Map" in the browser menu, and Profile > Alerts & app has an "Install D-Map app" button when the browser offers it. iPhone / iPad: Safari > Share > "Add to Home Screen".
- **Offline:** page loads always come from the server (no old data is shown). Only when there is no internet a small "You are offline" page shows. API calls and data are never stored on the device.
- **Turn alerts on:** after sign-in a blue line under the top bar says "Get D-Map alerts on this device, even when D-Map is closed" with **Turn on** and **Not now** (Not now = hidden for 14 days on that device). The browser then asks "Allow notifications". Profile > **Alerts & app** has Turn on / Turn off, "Send a test alert", and the list of my devices with **Remove**.
- **What comes as an alert:** every bell notification (same title + text), on every device where the person turned alerts on. A click on the alert opens the right page in D-Map (an open D-Map window is reused) and marks the bell item read.
- **Not sent:** an alert already read in the bell, an alert older than 24 hours, a person who is not active.
- **Sign out:** that device gets no more alerts for that person. When someone else signs in on the same browser, the device moves to the new person (logged). Signing in again on a browser that already allowed alerts turns them on again by itself (unless the person turned them off there).
- **iPhone / iPad:** alerts work only in the installed app (iOS 16.4 or newer); the banner tells how to add D-Map to the Home Screen.
- A device the push service says is gone (404 / 410) is removed from the list by itself.

## Safety
- `PUSH_DELIVERY_ENABLED=false` (default) = no alert is ever sent, like `MAIL_DELIVERY_ENABLED`. Local / test servers stay quiet.
- Only push addresses of the browser push services are accepted (Google, Mozilla, Apple, Microsoft, https only), so the server never calls any other address.
- The push address and keys are stored only in `push_subscriptions`; logs keep only the device name and the push service host.
- The VAPID private key lives only in `.env` (the user fills it). It is never printed; the start screen shows only "Push alerts: ON / OFF" or which key is missing.
- Needs HTTPS on the live site (browsers allow install + push only on https).

## Setup on the server (user)
1. Run the patch, deploy, `npm install`.
2. Once: `npx web-push generate-vapid-keys` on the server. Put the two keys in `.env` as `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`, plus `VAPID_SUBJECT=mailto:<an IT mailbox>` (or leave empty to use `FRONTEND_URL`). Never change the keys later, else every device must turn alerts on again.
3. `PUSH_DELIVERY_ENABLED=true` in `.env`, restart. The start screen shows "Push alerts: ON".
4. Tenant setting `push.enabled = false` switches alerts off without a restart (bell only).

- 0.114.1: a worker without push keys (a local copy on the same database) does not take push jobs; they wait for the server that has the keys.

- 0.114.2 (user 2026-12-23): the alert shows the work first. Title = task name (or project name). Text lines: what happened / `TK-… · Change N · WR-… project` / `Due … · High priority · by …` / extra text of the bell row. Requester side: an artist is "the creative team" (D-016). Bell + email unchanged.

- 0.114.3 (user 2026-12-23): the bell uses the same layout as the alert. Order: task name / `project name - TK-… (· Change N) · WR-…` / what happened / `Due … · priority · by …` / extra. Built once in `services/notifyCard.service.js` for both.

## Logs
- `PUSH.SUBSCRIBED`, `PUSH.UNSUBSCRIBED` (turned_off / signed_out / removed / moved_to_other_user), `PUSH.SENT`, `PUSH.FAILED`, `PUSH.EXPIRED`, `PUSH.TEST_SENT` (audit_logs).
- Every device attempt: `notification_deliveries` with channel `push` (device name + host, status, error code, time). Attempt numbers now count per channel.
- Outbox job `push.deliver` per bell row (job_runs, JOB.FAILED / JOB.DEAD as for email; up to 3 tries). Admin > outbox job shows the push attempts.
- The admin email log counts email attempts only.

## API
- `GET /me/push` -> `{ available, publicKey, devices: [{ id, label, host, endpoint_hash, created_at, last_success_at }] }`
- `POST /me/push/subscribe` `{ subscription: { endpoint, keys: { p256dh, auth } }, label }` (400 bad address / keys, 422 `PUSH_NOT_AVAILABLE`)
- `POST /me/push/unsubscribe` `{ endpoint, reason: turned_off | signed_out }`
- `DELETE /me/push/devices/:id` (only own devices, else 404)
- `POST /me/push/test` (422 `NO_DEVICE`)

## Files
- Frontend: `frontend/manifest.webmanifest`, `frontend/sw.js` (service worker), `frontend/offline.html`, icons in `frontend/assets/img/` (icon-192, icon-512, icon-maskable-512, apple-touch-icon, badge-96), `frontend/components/push.js`; hooks in `main.js`, `shell.js` (banner + sign out), `profile.js` (tab "Alerts & app"), `index.html` (manifest + iPhone tags).
- Backend: `services/push.service.js`, `notify.service.js` (queues the push job), `worker/outbox.js` (job type), `config/env.js` + `.env.example`, `utils/startupStatus.js`.

## Database
- Table `push_subscriptions`; `notification_deliveries.channel` + 'push', unique key `(notification_id, channel, attempt_no)`; setting `push.enabled`; 6 `PUSH.*` events.
- Patch CHECK: `table_added = 1, devices = 0, channel_push = 1, attempt_per_channel = 1, setting = 1, events = 6, migration = 1`.

## Tests
- API tests (21 new, push service replaced by a fake): OFF = nothing; subscribe rules; job queued only with a device; alert content + delivery log; read = no alert; test alert; 500 = retry; 410 = device removed; device moves to another person; sign out; remove only own; tenant setting off.
- Install, banner, alert on a real phone / computer: to be checked by the user in the browser (needs https + keys).
