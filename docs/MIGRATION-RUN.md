# Purana data naye DB me kaise daalna hai (step by step)

> Final, 2026-12-07. Saari files local copy par test ho chuki hai (2 Dec ka dump).
> Technical details: `docs/MIGRATION.md` aur `docs/progress/MIGRATION-PROGRESS.md`.

## Item 165 (0.116.0): sirf is financial year ka data
- Project tabhi aayega jab uska koi task / change 1 Apr ke baad khatam hua ho (end date), end date na ho to 1 Apr ke baad koi activity hui ho, ya abhi bhi open ho. Aisa project poora aata hai (saare task + changes).
- Bina task wala project sirf tab aayega jab 1 Apr ke baad request hua ho.
- Last FY ka band kaam nahi aata; report me "financial_year" issue (har project ek line) aur `[02_work_requests]` me `skipped_last_fy_*` counts.
- Dusra start chahiye: `npm run migrate:legacy -- --apply --from 2026-04-01`.

## Final run 2026-12-18 (v0.85.0, item 122): aaj raat ka checklist
Naya kya hai (part 09 apne aap karta hai, details `docs/progress/PLAN-122-MIGRATION-FINAL.md`):
- **Completed project** → uske saare task, change, round, assignment completed. Khaali start / end / deadline paas wali date se bhar jati hai (P06).
- **In-progress project jiske saare task done** → project Completed (P02, pehle se).
- **Old project jiske saare task / change old D-Map mein "completed" hain, review pending ho to bhi** → tasks Completed (P08, item 167), phir P02 project Completed (date = last task). Dump: 418 tasks, 347 projects.
- **Project Cancelled / Rejected par task abhi open** → task Cancelled (artist released, open change cancelled), P09 (item 218), sabse last.
- **Start date > end date** → start = end (T07), har purane task aur round par.
- **Excel** `storage/migration-reports/missing-dates-count-<date>.xlsx`: sheet Tasks (V1), Changes (V2+), Fixes done. Jisme start / end / work pages nahi hai.
- **Old / New**: Dashboard me "Data source" column, app me "Old D-Map" tag.
- **v0.90.0 (item 127)**: purani history ke steps (accepted, submitted, approved, change asked...) naye step codes ke saath save hote hain, to Dashboard me old rows ke times / TAT / counters dikhte hain. Report me part 07 ka `work_steps` (2 Dec dump: 21649). Details `docs/progress/PLAN-127-OLD-STEPS.md`.
- Cancelled task / round jaise hai waise rehte hai.
- **v0.131.0 (item 184)**: jo user naye DB me pehle se hai, uski details har run par old D-Map se overwrite hoti hai: name, phone, department, job role, designation, location, status (active / inactive). Missing division + role add hote hai. Report me `migration_issues` field `profile_updated` = kaun se users badle aur kya. Password / email nahi badalte. Details `docs/progress/PLAN-184-MIGRATE-USER-DETAILS.md`.
- **v0.98.0 (item 138)**: purane D-Map ke `pending` users nahi aate (2 Dec dump: 15). Report me users ka difference = `skipped` count hona chahiye. Trial run me aayi unki copy soft delete hoti hai.

Steps:
1. Naya code server par (git pull), `npm install`, app **band**.
2. Backup: naya DB `alembicdigilabs_Digi_dmap_revamp` → phpMyAdmin Export.
3. Server terminal: `npm run migrate:legacy` → last line `DRY RUN OK`.
4. `npm run migrate:legacy -- --apply` → `YES`.
5. Dekho: last line `SUCCEEDED`; `[09_data_fixes]` line me P06 / T07 counts; `[gaps] Excel:` line ki file download karo.
6. App start, Cmd+Shift+R, 2-3 purane projects kholo (Old D-Map tag dikhega).
7. Excel dobara chahiye (kuch badle bina): `npm run migrate:legacy -- --gaps`.

Local test (2 Dec dump, 2 baar): P06 dates 4, T07 1, P03 20, P02 1, P05 26; Excel Tasks 57, Changes 44; sab checks 0; dono run same.

## NAYA TAREEKA (item 59, 2026-12-11): ek command, `npm run migrate:legacy`
Ab SQL files haath se chalane ki zaroorat nahi. Server par app ke folder me terminal kholo:

1. **Ek baar setup**
   - `.env` me `LEGACY_DB_NAME` (default `alembicdigilabs_Digi_dmap`) sahi ho.
   - App ka DB user (`DB_USER`) ko purane DB par sirf **SELECT** right do: cPanel → MySQL Databases → "Add User To Database" → user + purana DB → sirf SELECT tick.
   - Purani files bhi chahiye to: `.env` me `LEGACY_UPLOAD_DIR=<purane API ka uploads folder>` ya command me `--files <folder>`.
2. **Pehle dry run** (kuch nahi badalta): `npm run migrate:legacy`
   - Dikhata hai: naya DB up to date hai ya nahi, purana DB padh sakta hai ya nahi, purane DB me kitni rows hai, naye DB me abhi kya hai (jo saaf hoga), files folder me kitni files.
   - Last line `DRY RUN OK` honi chahiye. `PROBLEM:` aaye to pehle wo theek karo.
3. **Backup lo** (naya DB: phpMyAdmin → Export).
4. **App band karo**, phir: `npm run migrate:legacy -- --apply`
   - Puchega: `Type YES` → `YES` likho.
   - Har run **pura naya load** hai: pehle naye DB ka kaam ka data saaf (projects, tasks, files ki rows, comments, leaves, reports, logs, sessions), **users, roles, master data, settings rehte hai**. Phir 01 → 08, files copy + check, last me 99 validate.
   - Purana DB sirf padha jata hai, kabhi badalta nahi. Files **copy** hoti hai (move nahi) → `<UPLOAD_DIR>/legacy/`.
   - Har step ka time aur counts screen par, aur report `storage/migration-reports/migrate-legacy-apply-<date>.md` (+ `.json`) me.
   - Result `SUCCEEDED` = sab counts match + sab checks OK. `SUCCEEDED WITH CHECKS` = report me "CHECK" wali line dekho. `FAILED` = error dikhega; theek karke dobara chalao (har run saaf state se shuru hota hai).
5. App start karo, login karo, 2-3 purane projects kholo. Jinka password nahi tha: Admin → Users → Send password link.

**2026-12-15 (v0.74.0) schema check DONE:** naye schema par local test OK (counts diff 0, sirf sales 1; 7/7 checks). Reset ab image pins bhi saaf karta hai; brand library, task templates, holidays rehte hai. **Migration ke baad file expiry dry run me hi rakho** (1616 purane projects already khatam hai, ON karte hi unki files expire ho jayegi).

**2026-12-16 live apply (v0.76.0) SUCCEEDED, 79.1 s:** counts diff 0 (sirf sales 1 + deferrals -1, dono known), 7/7 checks, 09_data_fixes: P03 20, P02 2, P05 29, T06 1, R02 2. 8735 issues, jisme 8571 missing files (decision ke hisaab se).

**2026-12-15 decision: purani files copy NAHI karni.** `LEGACY_UPLOAD_DIR` / `--files` mat do. Sirf records aayenge; jo file nahi hai wo app me "File not available" dikhegi aur PMT / manager "Upload again" se daal sakte hai (v0.74.1). Report me `missing_file` issues aana normal hai.

**Agar `PROBLEM: another migrate:legacy is running right now (it holds the DB lock)` aaye** aur koi run sach me nahi chal raha
(pichla run network toot ne se ruk gaya, jaise `EHOSTUNREACH`): `npm run migrate:legacy -- --free-lock`.
Ye sirf wahi atka connection band karta hai jo **isi DB user** ka ho, **idle (Sleep)** ho aur **60 s se zyada** idle ho; data kuch nahi badalta.
Phir `-- --apply` dobara. phpMyAdmin ka `KILL` kaam nahi karega agar phpMyAdmin doosre DB user se login hai (#1095).
Network drop se bachne ke liye migration **server ke terminal** par chalao, laptop se nahi.

Go-live ke din bhi yahi: purana app band → `npm run migrate:legacy -- --apply` → app start. Test ke liye jitni baar chaho chala sakte ho (har baar naye app ka test data hat jayega).

Neeche purana manual tareeka (phpMyAdmin) abhi bhi kaam karta hai, zaroorat ho to.

## Pehle ye samjho
- **Purana DB (`alembicdigilabs_Digi_dmap`) badalta nahi hai.** Saari SQL files usse sirf padhti hai.
- Saara data **naye DB (`alembicdigilabs_Digi_dmap_revamp`)** me jata hai.
- Har file **do baar chalana safe hai.** Dusri baar wo sirf wahi daalti hai jo pehle reh gaya tha, duplicate nahi banata.
- Order zaroori hai: 01 → 02 → 03 → 04 → 05 → 06 → 07 → 08 → 99.
- Kaam karne se pehle **dono DB ka backup lo**.
- Migration ke time naye app par koi kaam na kare (best: raat ko ya chhutti ke din).
- Kisi file me laal error aaye to **aage mat badho**: error ka screenshot bhejo.
  Error ke baad usi file ko dobara chalana safe hai.

## Go-live ke din (zaroori)
Jab tak purana app chal raha hai, import ek **trial copy** hai. Files dobara chalane se sirf nayi rows judti hai: purane projects ke badle hue status update nahi hote, aur part 08 (leaves, feedback, reports) dobara chalane par nayi rows bhi nahi judti.
Go-live ke din:
1. Purana app band karo (naya data na aaye).
2. Naye DB ko **import se pehle wale backup** se restore karo.
3. 01 → 08 phir chalao, last me 99. Tab `difference` sab jagah 0 hoga (sirf `sales` me 1).

## Step 1: Backup
1. phpMyAdmin → `alembicdigilabs_Digi_dmap_revamp` → **Export** → Quick → SQL → Go. File sambhal ke rakho.
2. `alembicdigilabs_Digi_dmap` ka bhi same karo.

## Step 2: SQL files chalao (phpMyAdmin)
Folder: `database/legacy-migration/sql/`

Har file ke liye:
1. phpMyAdmin me left side **`alembicdigilabs_Digi_dmap_revamp`** select karo.
2. **Import** tab → file choose karo → **Go**.
3. Last me ek line dikhegi, jaise `part 01 done {...}`, jisme counts hote hai (phpMyAdmin me `# Rows: 1`: ye sahi hai).

| # | File | Kya daalti hai | Local test ke counts (2 Dec dump) |
|---|---|---|---|
| 1 | 01_setup_and_users.sql | users, field user, divisions, roles | users 222, field user 1, roles 209 |
| 2 | 02_work_requests.sql | work requests, managers, deferrals | 2194 / 2308 / 61 |
| 3 | 03_tasks.sql | tasks, pehla version, artist | 2812 tasks |
| 4 | 04_changes.sql | changes (purane issues), naye versions | 1836 changes |
| 5 | 05_reviews.sql | submissions, reviews, delivery numbers | 4562 submissions, 5206 decisions |
| 6 | 06_files.sql | file records (files khud nahi) | 8053 files |
| 7 | 07_history.sql | purani history (timeline + audit log) | 33423 events (1-2 min lagega) |
| 8 | 08_others.sql | feedback, leaves, work reports, weekly, activity, master data, reminder emails | 410 / 697 / 4 / 4 / 1 / 1 / 17114 |
| 9 | 09_data_fixes.sql | purana galat data theek (item 103, user 2026-12-16): Completed project ke open task -> Completed (P03), sab task done -> project Completed (P02), bina task ke In progress -> Accepted (P05), galat dates (T04 / T06 / R02). Item 164 (P07): manager approved par requester ko kabhi share nahi -> Completed + internal (P07a), last change share nahi -> change closed (P07b), completed aur kabhi share nahi -> "Closed in old D-Map" (P07c), change ke liye P07d, project ke liye P07e. Har fix migration_issues mein "Data fix ..." + timeline | 2 Dec: P03 18, P02 1, P05 26, T04 2, T06 2, R02 2; 0.115.0: P07a 84, P07b 5, P07c 115, P07d 24, P07e 29, P02 8 |
| 10 | 99_validate.sql | **sirf check**, kuch nahi badalta | neeche dekho |

Live ke counts thode zyada ho sakte hai, kyunki 2 Dec ke baad naya data aaya hai.
Agar phpMyAdmin "timeout" bole (badi file, 07), to wahi file dobara Import karo: jo ho chuka hai wo skip hoga.

## Step 3: Check (99_validate.sql)
99 teen tables dikhata hai:
1. **Counts:** har table ka `difference` 0 hona chahiye. Sirf `sales (field users)` me 1 hoga (legacy ki duplicate test row, reported).
2. **Issues:** admin ke liye list (errors nahi hai), jaise:
   - `password`: 15 users ka legacy me password nahi tha → go-live ke baad unko invite link bhejo (Admin → Users → Send password link).
   - `job_role_id`: 1 user ka role nahi bana → Admin → Users me role do.
   - `secret_in_text`: 20 tasks / changes / requests me logon ne password **khud likha tha**.
     Logs me ye chhupa diya hai, lekin wo password badal dena chahiye.
3. **Sanity checks:** har line `OK` honi chahiye.

Phir login karke 2-3 purane projects aur tasks khol ke dekho.

## Step 4 (OPTIONAL, abhi nahi): purani files
Aapne decide kiya hai ki purani files abhi nahi jayengi, sirf nayi files use hongi.
DB me file ka record hai, lekin file na hone par us file ka download "file not found" dega. Baaki sab normal chalega.

Jab purani files chahiye ho:
1. cPanel → **File Manager** → purane API ke folder me `uploads` folder hai (URL `/digilabs/dmap/api/uploads/...`).
2. `uploads` ko **Copy** karo (Move nahi!) naye app ke `storage/uploads/` ke andar, naam **`legacy`** rakho.
   Final path: `<naya app>/storage/uploads/legacy/<project folders...>`
   (Agar `.env` me `UPLOAD_DIR` alag set hai to us folder ke andar `legacy` banao.)
3. Naye app ke folder me terminal se: `npm run migrate:check-files`
   Ye batayega: `Migrated file records: 8053, found: ..., missing: ...`.
   Missing files ki list DB me save karni ho to: `npm run migrate:check-files -- --record`.
   (Command bhoolo to puchh lena.)
