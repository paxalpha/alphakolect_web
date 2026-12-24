# @alphakolect/db

Database infrastructure only (RESTRUCTURING_MAP §1): the Prisma schema, migrations, the SQL that PostgreSQL enforces (row-level security, ledger triggers, grants), role bootstrap, and **test-only** fixtures. No business logic lives here.

## Roles (TARGET_ARCHITECTURE §19)

| Role                    | Used by                                | Can                                                                                                                                                                      |
| ----------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `alphakolect_migrator`  | `prisma migrate deploy` (release step) | Owns every schema, table and function. Not a superuser.                                                                                                                  |
| `alphakolect_app`       | API                                    | Data access only, per-table grants. Always subject to row-level security (`NOBYPASSRLS`, owns nothing). Journal entries, journal lines and audit events are INSERT-only. |
| `alphakolect_worker`    | Background worker                      | Only the worker's functions (P9-R1): what a provider confirmed is recorded through them, and the API cannot call them. No table privileges.                              |
| `alphakolect_core_jobs` | Scheduler (P12)                        | Claim a due task, run it, record the run: three functions. No table privileges, nothing of the API's.                                                                    |
| `alphakolect_platform`  | Relay (P12)                            | Claim an event, record what it became, or return it: three functions. It never names a person. No table privileges.                                                      |
| `alphakolect_readonly`  | Reporting/support                      | SELECT only, across tenants.                                                                                                                                             |

Roles are cluster-level, so they are created by `sql/bootstrap/roles.sql` (then `database.sql` per database), run by a superuser **before** migrations. Local compose does this automatically on first start. Anywhere else:

```bash
psql -v ON_ERROR_STOP=1 -d <database> \
  -v migrator_password=... -v app_password=... -v worker_password=... -v readonly_password=... -v core_jobs_password=... \
  -f packages/db/sql/bootstrap/bootstrap.psql
```

Re-running is safe and rotates the passwords.

### A cluster made before a role existed

A later migration may need a new role (`20261223020200_jobs_scheduler` needs `alphakolect_core_jobs`, `20261223020300_notifications` needs `alphakolect_platform`). Run the role bootstrap again, **before** that migration. Without it the migration stops at its first statement (`the role … does not exist: run the role bootstrap …`), with nothing created, and Prisma records it as failed.

1. Add to the database environment file every `DB_…_PASSWORD` that `infrastructure/server/compose.yaml` asks for and the file does not have (16 characters or more).
2. From the repository root, with `DATABASE_ENV` naming that file, `DATABASE_MIGRATOR_URL` set, and `FAILED_MIGRATION` naming the migration that stopped (leave the third command out if none has been tried):

```bash upgrade-role
docker compose --env-file "$DATABASE_ENV" -f infrastructure/server/compose.yaml up -d --wait
docker compose --env-file "$DATABASE_ENV" -f infrastructure/server/compose.yaml exec -T postgres bash /docker-entrypoint-initdb.d/10-alphakolect-bootstrap.sh
pnpm --filter @alphakolect/db exec prisma migrate resolve --rolled-back "$FAILED_MIGRATION"
pnpm --filter @alphakolect/db migrate:deploy
```

The bootstrap also sets the other roles' passwords to the ones in the file. These commands are rehearsed, as written here, by `infrastructure/server/rehearse-role-upgrade.sh` in CI.

### An upgrade stops: an account code is already in use

A release that adds system accounts to the chart does not renumber an account a business made with one of those codes. Its migration stops, naming the codes, with nothing of that step applied: `already use code 2310 or 5400`.

The product has no command that changes an account's code, so this is done by hand on the database. That is the one exception to "never edit the database by hand": it needs the project lead's decision and a backup taken first.

1. Find the accounts, as the migrator role:

   ```sql
   SELECT l.merchant_id, a.id, a.code, a.name FROM ledger.accounts a JOIN ledger.ledgers l ON l.id = a.ledger_id
    WHERE l.owner_kind = 'merchant' AND a.code IN ('2310', '5400') AND NOT a.is_system;
   ```

2. Agree a free code with each business and keep a note of it: this change writes no audit event.
3. Change only those accounts' codes. Their entries and balances stay with them:

   ```sql
   UPDATE ledger.accounts SET code = '<agreed code>' WHERE id = '<account id>' AND NOT is_system;
   ```

4. Mark the stopped migration rolled back and deploy again:

   ```bash
   pnpm --filter @alphakolect/db exec prisma migrate resolve --rolled-back 20261224040100_ledger_loan_investment_chart
   pnpm --filter @alphakolect/db migrate:deploy
   ```

`test/upgrade.test.ts` rehearses this: the stop, that nothing was renumbered, and the upgrade after the codes change.

## Tenant context

The application sets the tenant per transaction, from the session's membership (never from input):

```sql
SELECT set_config('app.merchant_id', '<merchant uuid>', true);  -- transaction-local
```

With no tenant context the app sees **no rows**; a malformed value is an error.

## Invariants PostgreSQL enforces

- Every tenant table has `merchant_id NOT NULL`, composite `(merchant_id, id)` foreign keys, RLS enabled and an app policy (a catalog test fails otherwise).
- Journal entries balance at COMMIT (≥ 2 lines, Σdebits = Σcredits, same ledger and currency).
- Journal entries, journal lines and audit events cannot be updated, deleted or truncated — by any role, including the owner.
- Amounts are `bigint` kobo > 0; currency is `NGN` only (ADR-11).

## Local development

```bash
docker compose -f infrastructure/compose.yaml up -d --wait   # needs infrastructure/.env
pnpm --filter @alphakolect/db test
```

The tests create a throwaway database, apply every migration from zero as the migrator (`prisma migrate deploy`), load deterministic fixtures, connect **as the real roles** to attempt what must be allowed and what must be refused, and drop the database. Passwords come from `infrastructure/.env` (CI sets them in the workflow).

## Adding a migration

1. Change `prisma/schema.prisma`.
2. Generate the SQL with a shadow database (local superuser URL):
   `SHADOW_DATABASE_URL=... DATABASE_MIGRATOR_URL=... pnpm exec prisma migrate dev --create-only --name <name>`
   or `pnpm exec prisma migrate diff --from-migrations prisma/migrations --to-schema prisma/schema.prisma --script`.
3. **In the same migration, for every new table:**
   - grant the app/readonly only what they need (there are no default grants — a table is invisible until granted);
   - if it is tenant-owned: `merchant_id NOT NULL`, composite `(merchant_id, id)` keys, `ENABLE ROW LEVEL SECURITY` and policies;
   - CHECK constraints for enums, amounts and currency.
4. Add tests that connect as the app role. The drift test fails if the schema and migrations disagree; the RLS guard fails if a tenant table lacks RLS.

Never edit a migration that has been merged; add a new one.
