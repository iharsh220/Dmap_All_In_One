# Deployment

Only the database part exists so far. Backend/frontend deployment (Node process, reverse proxy for `/digilabs/dmap` and `/api`) will be added in their phases. Redis is not needed (D-026). The background worker runs inside the API; optionally add a cPanel cron every minute: `cd <app> && npm run worker:once` (docs/WORKERS.md).

## Database (new, empty server-side database)

1. **Back up nothing / touch nothing in the legacy DB.** The new database has a different name: `alembicdigilabs_Digi_dmap_revamp`.
2. Import `database/build/alembicdigilabs_Digi_dmap_revamp.sql`:
   - phpMyAdmin: *Import* → choose file → *Go* (do not pre-select a database; the file creates it). If the upload limit is too low the file is only 320 KB, so the default 2 MB limit is enough.
   - CLI: `mysql -u <admin> -p < database/build/alembicdigilabs_Digi_dmap_revamp.sql`
   - The importing user needs `CREATE`, `CREATE VIEW`, `TRIGGER`, `CREATE ROUTINE`, `ALTER`, `INSERT`, `REFERENCES`. On MariaDB with binary logging enabled, creating triggers may also need `log_bin_trust_function_creators=1` or the `SUPER`/`BINLOG ADMIN` privilege.
3. DBA: create the least-privilege users from a copy of `database/grants.TEMPLATE.sql` (type real passwords only at run time; put them in the server `.env`).
4. Optional first admin: copy `database/seeders/900_bootstrap_admin.TEMPLATE.sql`, put in a bcrypt hash, run it, delete the copy.
5. Run `database/validation/001_schema_checks.sql` and compare with the expected values in its comments.

## Re-building after a change

Edit the source files in `database/migrations` or `database/seeders`, then `npm run db:build`. For a database that already exists, apply only the **new** migration file(s) and record them in `schema_migrations`; do not re-import the whole build file over live data.
