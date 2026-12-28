# PLAN-200: "What's new" window off for now

Written for: the D-Map team.

## Ask
The user (2026-12-28): "whats new bar bar mat dikhao ... sab log dekh dekh kar bore ho jayenge for now bandh karo dikhana".

## Change
- `frontend/assets/js/core/features.js`: `WHATS_NEW_POPUP = false`.
- `frontend/components/whatsNew.js` `promptWhatsNew()`: returns at once when the switch is off. No window, no call to the server.
- The What's new page (account menu) still shows every release for the person's role.

## To turn it on again
Set `WHATS_NEW_POPUP = true`. People then see, once, the releases they have not seen yet (the last one they closed is kept on the user).

## Not changed
- Server, `users.whats_new_seen`, the tenant setting `whats_new.popup`, logs. No DB change, no patch.
