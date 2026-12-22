# Item 152: request form: types with their description, live word count; manager edits project details (open)

Part A built in 0.106.1 (2026-12-22). No database change, no patch. Part B waits for the user's answers.

User request (2026-12-22): "What type of project do you need? ke niche comma separated task list chahiye taki PMT ko samjhe", then with two screenshots: "jo dropdown hai aisa kuch chahiye, easy to understand, UI me dropdown ek ke niche ek, aur jo 10 word required hai realtime change hona chahiye kitna baki hai, kitne likhe."

## A. Built
- **What type of work do you need?** and **What type of project do you need?** are lists with a search box, one below the other, full width.
- Each choice shows its name in bold and a grey line below:
  - type of work: its description from Dashboard > Master data > Request types (for example "VA, LBL, Standees, SNS post, Magazine, etc.");
  - type of project: its description from Dashboard > Master data > Project types (for example "Tool to generate framed or templated videos"). User 2026-12-22: "description dikhao" (a first build showed the linked task types; removed).
- Typing searches the names and the grey lines. Arrow keys + Enter work. The project list opens only after the type of work is chosen ("Not needed for this work" when the work has no project types).
- The chosen type keeps its grey line under the field.
- Description of the project: the count changes while typing: "7 more words needed" -> "Looks good · 85 words left" -> "3 words too many", with a small bar and "12 words written".

## B. Open (questions sent to the user)
Manager edits the project details when the requester entered something wrong, and the requester gets a mail "the entry was wrong, the manager updated it":
1. Who: the project's manager, Creative Head, admin, a Creative Lead while covering?
2. Which fields: name, brand, type of work / project, description, where used, who it is for, urgency, go live date?
3. Reason required (goes into the mail)?
4. Mail: each changed field "before -> now" + reason?

## Files
`frontend/components/workForm.js` (searchSelect: description line, changing list, disabled), `frontend/pages/requestNew.js`, `frontend/assets/css/app.css`. No backend change.

## Tests
Lint clean. Screen change only: API tests not run again (1476 passed in 0.106.0). Not opened in a browser (user tests).
