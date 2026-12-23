# Item 166: "Help required" in the side menu

Built in 0.117.0 (2026-12-23). **Patch needed:** `database/patches/2026-12-23_help_contacts.sql` (1 setting), run AFTER `2026-12-23_legacy_closed.sql`.

## User request (2026-12-23)
"side panel par ye bhi chahiye option ke help required for everyone ... 3 logo ka details: Kiran (my manager), Gautam and me (Harsh) ...
dmap ke related koi issue hai to please contact kare".
User choices: the admin can change it (no code change); a popup; role, email, phone and WhatsApp per person.
Change (same day): "admin ko sirf user select karne ka option do ... department Digilabs ka list ... jo select karega uska details automatically
milega ... alag entry nai karni" and "add person par drop down aayega select karega sab details dikhega".

## How it works
- Side menu: a new **Support** section with **Help required**, for every role. On the phone: account menu > Help required.
- The popup shows a message at the top ("Facing an issue with D-Map? Please contact us. We are happy to help.") and one card per person:
  name, designation, email (click = mail), phone (click = call), WhatsApp (same phone; click = chat; a 10-digit number gets 91 in front).
- An admin (permission `settings.manage`) sees **Pick people**: change the message; per person a dropdown of the active registered users of the
  **Digilabs** department (their department, or a membership in a Digilabs division). Picking a person shows their details at once.
  "Add a person" adds another dropdown (1–6 people), "Remove" takes one out. Nothing is typed by hand.
- The details always come from the user record, so they stay current. A person who becomes inactive / is removed disappears from the popup.
- No personal details are in the code, the seeder or the patch: the patch adds the message only; the admin picks Kiran, Gautam and Harsh in D-Map.

## API / data
- `GET /help/contacts` (signed in): `{ message, contacts: [{ id, name, role (designation), email, phone, whatsapp }], userIds, canEdit }`.
- `GET /help/contacts/people` (`settings.manage`): `{ department: 'Digilabs', items: [...] }` for the dropdown.
- `PUT /help/contacts` (`settings.manage`, tenant scope): `{ message, userIds }`; 400 with the reasons (no person, more than 6, not an active
  Digilabs user); 403 for others.
- Stored in `tenant_settings` `help.contacts` = `{ message, userIds }`. Seeder 001 + patch.

## Logs
- Every save: `CONFIG.SETTING_CHANGED` (action `help_contacts`, before / after with the people's ids + names). Saving without a change writes nothing.
- A refused save: the usual permission / validation logs.

## Tests
API: 9 item 166 tests (1616 passed, 0 failed).
