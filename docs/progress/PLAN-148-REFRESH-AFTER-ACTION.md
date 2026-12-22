# Item 148: the page refreshes after pin / unpin and after feedback

Built in 0.104.1 (2026-12-22). No database change, no patch.

User request (2026-12-22): "pin karta hu proper hota hai, fir unpin karta hu to page refresh hona chahiye. Same feedback dene ke baad bhi. Manager feedback deta hai to vo udhr hi reh jata hai. After action refresh hona chahiye."

## Found
Most actions already reload the page (task / project actions, files, links, brief, raw file, Correct data, Away). Three did not:
1. **Pin / Unpin** (lists, Home, project and task page): only the pin icon changed. The row did not move and Home's "Pinned" kept the old rows.
2. **Manager's QC questions window** (opens by itself after the requester approves): after "Send answers" or "Later" the page behind still showed the old state (Home box, task page).
3. **Requester's feedback window when it opened by itself**: after "Send feedback" or "Later" the page behind still showed "Give feedback".

## Changed
- After pin / unpin the page reloads: pinned rows go to the top, unpinned rows go back, Home's "Pinned" follows.
- After Send / Later in the QC window and in the feedback window the page behind reloads once, and the counts in the menu too.
- A reload keeps the page where it was scrolled (it no longer jumps to the top). This also applies to every other reload after an action and to the live update.
- Pages that reloaded themselves after feedback (project page, Home, My feedback) no longer do it a second time.

## Files
`frontend/assets/js/core/ui.js` (refreshPage keeps the scroll), `frontend/components/list.js`, `frontend/components/qc.js`, `frontend/components/feedback.js`, `frontend/pages/requestDetail.js`, `frontend/pages/home.js`, `frontend/pages/myFeedback.js`.

## Tests
Lint clean. Screen change only: API tests not run again (1454 passed in 0.103.0). Not opened in a browser (user tests): pin and unpin on Projects / My work / Home, the QC window as a manager, the feedback window as a requester.
