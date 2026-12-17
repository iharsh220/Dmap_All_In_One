# Item 104: E2E tests in the browser (2026-12-16)

**Status: tests done. Waiting for the user to choose which bugs to fix.** No file in `backend/` or `frontend/` was changed.

## What the user asked
- Test D-Map with Playwright, based on `docs/DMap_UAT_Test_Cases.docx` (111 cases), plus every button.
- Most important: every action on the screen is saved correctly in the database and the admin can see it.
- Use existing users, divisions and old projects. Try to break the flow: sister teams, reassign, cancel, overdue, late, people who cheat.
- List the bugs first; fix only what the user chooses.

## Result (final run, 9.6 minutes)
| | Tests | Passed | Failed | By hand |
|---|---|---|---|---|
| Document cases | 111 | 88 | 19 | 4 |
| Extra cases | 149 | 113 | 36 | 0 |

In Playwright this is 282 tests (some cases have more than one): 223 passed, 59 failed. The failed tests are the findings in the bug list.
To check by hand: COM-05, SRC-06, MIG-01, MIG-05.

**With D-Map V03 (0.77.0):** 283 tests, 248 passed, 34 failed, 1 skipped. See `BUGS-104.md`. The Word document still shows the 0.76.0 run.

## Files
- `docs/DMap_UAT_Test_Results_2026-12-16.docx`: the filled document. Sign-off is empty.
- `docs/progress/BUGS-104.md`: 44 bugs and gaps (B-01 to B-44).
- `storage/e2e/report/`: HTML report with screenshots. Not in git, because it shows real names.
- `tests/e2e/`: the tests. `tests/e2e/support/`: database copy, test app, helpers.

## Run it again
1. `npm run test:e2e:copy` in one terminal; leave it open. It only reads the database of `.env` and makes a local copy.
2. When it has finished copying: `npm run test:e2e` in a second terminal.
3. `npm run test:e2e:report` opens the report.
4. Stop the first terminal (Ctrl+C). The copy is deleted.
5. Delete `storage/e2e/mail.jsonl` (test mails with real names).

Run one group: `npm run test:e2e -- 21-sister`. Check that the tests can fail: `E2E_CONTROL=1 npm run test:e2e -- 99-control` (must fail).

## Different from the plan
- The tests ran on a local copy, not on the database on the server. So there is nothing to put back and no `test:e2e:restore` script.
- The copy is MySQL 8.4; the server has MariaDB. Do a short check on the server before go-live.
- 119 write routes: 62 were used by clicks, 46 only by direct calls (most have no button), 11 were not seen by the recorder (password pages, tested in another way, and actions that are refused).
- Several full runs, each on a new copy, gave the same 59 failures. Two tests (MGR-05, COM-04) clicked too early or on the wrong line; both are repaired and passed 5 times in a row.

## Next
1. The user chooses B-numbers. Suggested first: B-01 to B-08.
2. After the fixes, run the tests again and update the Word document.
