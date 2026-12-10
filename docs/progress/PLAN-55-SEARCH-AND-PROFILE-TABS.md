# Item 55: Universal search + profile in tabs

Asked by the user on 2026-12-10:
- "profile me my details, my work and team, hr leave backup / hand over, my device, change password ek line me diya hai, usko thik karo". The profile page should use tabs instead of one long page.
- "universal search jisme kuch bhi search kare mil jana chahiye: projects ka name, task ke names, file upload ka name, kuch bhi. Manager ko bhi same: PMT ka name, user ka name, projects, everything".

## Decisions
1. **Profile tabs** (in this order):
   - **My details**: details card, my work and team, my team list.
   - **Leave backup / hand over**: only shown when it applies, as before.
   - **My devices**
   - **Change password**

   The links `/profile#devices`, `#password` and `#cover` open the right tab, and `#team` opens My details.
2. **Search box in the top bar** for every user with `search.global`.
   - On PC: `Ctrl K` / `⌘K` or `/` focuses it. On a phone: a search icon opens it full width.
   - One call returns 4 groups: **Projects, Tasks, Files, People**. Each group shows up to 6 results, with "Show more" for up to 25.
   - Typed words are highlighted. Arrow keys move, Enter opens, Esc closes. Files have a download button.
3. **Visibility is the same as in the lists.** Search never shows more than the user can already open:
   - projects and tasks use the same `rbac.scopeFilter` as `/work-requests` and `/tasks`;
   - files: the PMT side sees only files shared with PMT or uploaded by PMT; raw files are for the creative side only; artists see only files of their own tasks;
   - people: an admin sees everyone. Others see people who share a division with them, or who raise or work on projects they can see, so a manager finds PMT names too. A PMT also finds the managers of the divisions that handle their projects;
   - a PMT never sees artist names (the existing rule). Field users are not shown.
   - A person whose page cannot be opened shows as info only (name, role, division, email).
4. **What it searches:**
   - project no, title, brand, description, request type, division, requester name;
   - task no, task title, the project's no and title;
   - file name;
   - person name, email, phone, designation.

   `%` and `_` are plain letters. At least 2 letters are needed.
5. **Log:** `DATA.SEARCH_PERFORMED` (already in the catalog). It stores the length of the search text and the result counts, not the text itself.

## Phases
- ✅ A API `GET /search` (`services/search.service.js`, route in `me.routes.js`)
- ✅ B top-bar search (`components/search.js`, CSS in theme.css)
- ✅ C profile tabs (`pages/profile.js`)
- ✅ D tests: 16 new checks. API 862/862, DB 52/52. Chrome check at 1366 and 390 for admin, mgr, pmt and art: no errors, no sideways scroll.
- ✅ E docs: API.md, CHANGELOG 0.49.0, STATUS.

No DB change and no patch: the event code and the `search.global` permission already exist.

## Later (not built)
- Comments text in search: this needs the internal / PMT comment visibility per row. Add it if the user asks.
