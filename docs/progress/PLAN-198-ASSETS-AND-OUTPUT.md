# PLAN-198: Assets and Output

Written for: the D-Map team.

## Ask
The user (2026-12-28): "jo pmt file upload karte hai vo consider karenge as assets and jo user upload karega file vo output ... naming proper karte hai".
Decision: two separate cards, Assets and Output.

## Rule
- **Asset**: purpose `pmt_upload`, `request_brief` or `change_reference`, or any file uploaded by the requester side (`uploader_side = 'pmt'`, e.g. a comment file).
- **Output**: everything else (deliveries, the team's working files, raw files, the team's comment files) and the delivery links.
- Helper: `isAsset()` and `filesCards()` in `frontend/components/files.js`.

## Screens
- Project page: cards "Assets" (upload here: requester, the manager's own brief, admin) and "Output".
- Task page: "Assets" and "Output" (upload here: creative team).
- Change page: "Assets for this change" (files sent with this change), "Assets of the task", "Output of the task".
- File tags: Asset, Asset (brief), Change asset, Output, Raw file, Comment.
- Other words: new request form "Assets (optional)", ask-for-changes "Assets (optional)", send-work "Output files", help tip "Add assets".
- Links with `#files` open the page at the Assets card; both cards are open.

## Not changed
- Upload rules (item 193), visibility, logs, the database. Old release notes keep their old words (history).

## Item 197 fix in the same version
- The requester row in Details is one full-width block: initials, name, division, then email and phone pills with a copy button. On a phone the pills are full width.
- 0.139.0 hid "Started by", "Requester division" and "Creative team" by mistake (a comment swallowed the line). Fixed; the division now sits in the requester block.
