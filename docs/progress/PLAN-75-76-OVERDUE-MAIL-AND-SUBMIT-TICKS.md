# Items 75 + 76 (user 2026-12-11)

**State: ✅ BOTH DONE v0.60.0 (2026-12-14).** 75: weekly mail Monday 10:00 IST INSTEAD of the daily overdue alert for the artist (managers keep daily; setting notify.artist_overdue_daily brings back the daily one), only work the artist still has to do, one mail per artist. 76: ticked boxes with a number only (plain number fields unchanged).

---

## 75. Weekly overdue email to the artist
User: "artist ko bhi mail jana chahiye ki jo project overdue hua means deadline ke uper chala gaya date task or changes ka to artist ko mail jana chahiye weekly one time ke task overdue ho gaya hai".
- When a **task or a change** is past its deadline and not done, the **artist** who has it gets an **email once a week**: "These tasks / changes are overdue: ..." (one mail with the list, not one per task).
- Covers tasks and changes (each change has its own deadline).

What exists today (checked 2026-12-11, nothing changed yet):
- Job `deadline_alerts` (09:30 IST Mon-Sat, item 34) already sends `TASK.OVERDUE` **every day** to the artist (only while the work is on the artist's side: ASSIGNED, ARTIST_ACCEPTED, IN_PROGRESS, MANAGER_REWORK, CHANGE_ACCEPTED) and to the managers.

To decide on Monday:
- Weekly mail = **in addition** to today's daily alert, or **instead of** it for the artist (daily stays for managers)?
- Which day / time (suggestion: Monday 10:00 IST)?
- Overdue while waiting for review (manager / PMT side): still in the artist's weekly list or not? (Suggestion: only the work the artist still has to do.)
- One mail per artist with all their overdue tasks + changes (suggestion), with links.

## 76. Submit form: a ticked box needs its value (no 0)
User: "jab submit karta work tab if user tick kar raha kuch to usko value dalni padegi, 0 nai aayega".
- In the submit dialog (item 29, the team's numbers per division), when the artist **ticks** a box that has a number (e.g. "Resize" -> how many), the number becomes **required** and must be **more than 0**. Today it can stay empty or 0.
- Check both sides: the dialog (`frontend/components/actions.js`, submit form `checkInputs`) shows the error next to the box, and the server (`POST /tasks/:id/transitions/submit`, metrics) refuses a ticked box without a value > 0 (400), so it cannot be skipped.
- To confirm: also for the plain number fields (not ticks), or only ticked boxes? (User said ticks.)

## Must have (house rules)
- Logged, tests (API + Chrome 1366 + 390), docs. A new job / event code needs a phpMyAdmin patch (safe to run twice, check query).
