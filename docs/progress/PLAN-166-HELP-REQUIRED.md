# Item 166: "Help required" in the side menu

Built in 0.117.0 (2026-12-23). **Patch needed:** `database/patches/2026-12-23_help_contacts.sql` (1 setting), run AFTER `2026-12-23_legacy_closed.sql`.

## User request (2026-12-23)
"side panel par ye bhi chahiye option ke help required for everyone ... 3 logo ka details: Kiran (my manager), Gautam and me (Harsh) ...
dmap ke related koi issue hai to please contact kare".
User choices: the admin can change the details (no code change); a popup; each person shows role, email, phone and WhatsApp.

## How it works
- Side menu: a new **Support** section with **Help required**, for every role. On the phone: account menu > Help required.
- The popup shows a message at the top ("Facing an issue with D-Map? Please contact us. We are happy to help.") and one card per person:
  name, role, email (click = mail), phone (click = call), WhatsApp (click = chat; a 10-digit number gets 91 in front).
  A person without details shows "Contact details will be added soon."
- An admin (permission `settings.manage`) sees **Edit contacts**: change the message, add / remove people (1–6), name required,
  email and numbers checked. Saved for everyone at once.
- The real email / phone numbers are NOT in the code or git: the patch adds the 3 names only; the admin fills in the details in D-Map.

## API / data
- `GET /help/contacts` (signed in): `{ message, contacts: [{ name, role, email, phone, whatsapp }], canEdit }`.
- `PUT /help/contacts` (`settings.manage`, tenant scope): same body; 400 with the reasons; 403 for others.
- Stored in `tenant_settings` `help.contacts` (JSON). Seeder 001 + patch.

## Logs
- Every save: `CONFIG.SETTING_CHANGED` (action `help_contacts`, before / after). Saving without a change writes nothing.
- A refused save: the usual permission / validation logs.

## Tests
API: 7 new item 166 tests. See CHANGELOG for the count.
