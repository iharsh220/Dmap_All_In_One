# Item 170: "Keep me signed in" (installed app on phone / PC, browser)

Written for: the D-Map team (developer). Status: BUILT 2026-12-24 (0.120.0), go-ahead by the user ("Approve, abhi banao").

## Problem (user, 2026-12-24)
The app installed on the home screen (iPhone / Android) signs the person out again and again. Wanted: stay signed in, and be
signed out only when the app was not opened for 3 months. For phone and PC.

## Why it happens today
- A session ends after 60 minutes without activity (`auth.session_idle_minutes`) and in any case after 12 hours (`SESSION_TTL_HOURS`).
- The token is in localStorage; Safari on iPhone may also clear website storage after some days without use.
- `user_sessions` already has `refresh_token_hash` and `refresh_family`, not used yet.

## Proposal
1. Login page: tick "Keep me signed in on this device".
2. Two tokens:
   - access token as today (60 min idle / 12 h);
   - refresh token: when the access token ends, the app gets a new one without asking (the person sees nothing).
3. Sliding 90 days: every use renews the 90 days. Not opened for 90 days: signed out, sign in again.
4. Storage: the refresh token in an HttpOnly + Secure + SameSite cookie (JavaScript cannot read it; not removed by the Safari 7-day storage clean-up).
5. Rotation: a new refresh token at every use. An old one used again = theft: the whole device session is closed and a security event is logged.
6. Closed at once on: sign out, password change, user made inactive, role change, admin "Sign out".
7. Profile > Signed-in devices: each device (phone / PC, last used), "Sign out this device".
8. Not ticked (shared PC): works as today.
9. Logs: sign in (remember yes / no), refresh, sign out, reuse detected, device signed out.

## Decisions (user, 2026-12-24)
| Question | Answer |
|---|---|
| Days without opening before sign-out | 90 days, renewed at every use |
| Default of the tick | ON in the installed app (home screen, phone or PC), OFF in a browser tab |
| Super Admin | same 90 days as everyone |

## Built (0.120.0)
- Database: `039_keep_signed_in.sql`: `user_sessions.refresh_prev_hash`, `refresh_rotated_at`, `refresh_expires_at` (+ key).
  The existing unused setting `auth.refresh_token_days` (was 7) is now 90 and is the "days without use" value.
  Patch for the live database: `database/patches/2026-12-24_keep_signed_in.sql` (tested twice on an old build = same as a new build).
- Sign in (`POST /auth/login`, `remember: true`): also a refresh token `dmr_...`, sent ONLY as cookie `dmap_rt`
  (HttpOnly, SameSite=Strict, Secure on https, Max-Age 90 days, no Path = only `<app>/api/auth/...` of this app, so UAT and live keep separate cookies).
  Only its sha256 is stored. Not ticked: as before, and an old cookie is removed.
- Access token ends (12 h / 60 min idle): a kept session answers 401 `ACCESS_EXPIRED` and is NOT closed.
  The app calls `POST /auth/refresh` (one call at a time) and repeats the request; the person sees nothing.
- `POST /auth/refresh`: new access token + new refresh token (rotation), 90 days counted again. The previous token again within
  60 s (two tabs, lost answer on a weak network) is served again; later = stolen: session closed (`refresh_reuse`),
  `AUTH.REFRESH_REUSE_DETECTED`. 90 days without use, inactive user, signed-out / password changed: refused, cookie cleared.
- Sign out works also when the access token had ended (the cookie says which session); both are cleared.
- Kept sessions are not closed by the idle check or the nightly session job, and count in "My devices" (max 5) with
  "Kept signed in". Profile > My devices > Sign out closes a kept device at once.
- Login page: tick "Keep me signed in on this device", ON in the installed app, OFF in a browser tab.
- 0.121.1 (user 2026-12-24): the tick is called "Remember me" (no long text) and is ON by default for everyone (app and browser).
- App start without a token: tries the cookie first, then the sign-in page. Admin panel pages renew the same way.
- Logs (auth_events): `AUTH.LOGIN_SUCCEEDED` metadata remember / remember_days, `AUTH.TOKEN_REFRESHED` (repeat_within_grace),
  `AUTH.REFRESH_REUSE_DETECTED`, `AUTH.SESSION_EXPIRED` (remember_days_passed), `AUTH.SESSION_REVOKED` (user_disabled),
  `AUTH.TOKEN_INVALID` (refresh_token), `AUTH.LOGOUT` (by refresh_cookie).
- Tests: item 170 block in `tests/integration/api.test.js`.

## Server check (user)
- The app and the API are on the same site (`<app>/api`) and https is on: needed for the cookie. Nothing else to set.
- People must sign in once again with the tick to be kept signed in.
