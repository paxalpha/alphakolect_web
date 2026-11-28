# P15 implementation plan — infrastructure and cutover

**Status:** draft 1 for the independent reviewer. **Written:** 28 November 2026 (the session's date; the lane file is dated 29 November, a day ahead of it). **Branch:** `feat/p15-infrastructure` (pull request #19, a draft, based on `feat/p9-paystack`). **No code, no real environment, no credential, no deployment and no DNS change has been touched or made.** This is a plan; implementation waits for the reviewer's verdict and the project lead's authorisation.

## How to read this plan

Every statement carries one of five marks, so a reviewer can tell what is known from what is hoped:

| Mark | Meaning |
|---|---|
| **[V]** | Verified by reading the code, the CI result or a committed document in this repository; the source is named |
| **[E]** | An established decision, taken by the owner, the project lead or an approved plan; the source is named |
| **[A]** | An assumption this plan makes and the reviewer may reject; it is listed again in §18 |
| **[Q]** | A question that someone other than this lane must answer; it is listed again in §18 |
| **[R]** | This lane's recommendation, with its reason |

Nothing is marked [V] unless the file or run was read in this session.

## 1. Scope

The restructuring map (P15 row, `RESTRUCTURING_MAP.md` §7.2) gives P15: "dedicated infra, backups + restore test, monitoring, DNS cutover, old app decommissioned", with the exit criteria **runbooks in `docs/operations/`, rollback rehearsed, and the obligations passed on by P5 met** [E]. The lane brief adds the P9 obligations (conditions 9 and 10, the proxy allowlist, the retention rule for stored events, closing TransactPay) [E: P9 plan §16.4, §16.6].

**In this plan:** the dedicated worker runtime and credential separation (§5, §6, §7); containers and secret injection (§6); backups and restore testing (§8); monitoring and alerting (§9); the reverse proxy and Paystack's addresses (§10); deployment and rollback (§11); the retention rule for stored payment events (§12); environments and the CI that proves the infrastructure (§13); decommissioning TransactPay (§14); DNS cutover and decommissioning the legacy system, as gated steps (§15).

**Not in this plan:** any change to a payment, ledger, authorization or tenancy rule; the web application's own code (P13); Paystack's custody and category answers (P9 conditions 3 and 11); the payout accounting (P10); the choice of hosting vendor (a [Q], §18).

**What "done" means for P15:** the lane has two kinds of completion, kept apart as the lane file requires. *Technically complete* means every runbook and every piece of repository-side infrastructure exists and is proved in GitHub Actions or by a rehearsal in a non-production environment. *Released* means the gated steps of §15 were separately approved and done. P15 can be technically complete while the release stays blocked.

## 2. Baseline and evidence

| Item | Value | Source |
|---|---|---|
| This lane's branch head when the plan was started | `3957d989919ba0dba7c95faf2d38d00f519f1b7c` | `git rev-parse HEAD` [V] |
| **Dependency baseline: P9 branch `feat/p9-paystack`, pinned** | **`7a80448022bd88d4c34d99645b4066f0b18aaf9d`** (`docs(p9): plan §16.14 …`), which is also the merge base of this branch [V] | `git rev-parse origin/feat/p9-paystack`, `git merge-base` |
| Pull request #19 | open, draft, base `feat/p9-paystack`, head `3957d98` when read [V] | `gh pr view 19` |
| CI on `3957d98` | **All three jobs completed with SUCCESS**: "Format, lint, typecheck, test, build", "API contract (breaking-change check)", "Secret scan (gitleaks)"; run `46095171652` (finished 28 November 2026 01:56 UTC) [V] | `gh pr view 19 --json statusCheckRollup` |
| What that CI result proves | That the lane's five documentation commits changed nothing in the code. P15 has built nothing yet, so it proves nothing about infrastructure [V] | the five commits are `docs(p15)` only |

The P9 baseline is a moving target (P9 is open, with a closure roadmap in its §16.12–§16.14). Everything below that depends on a P9 file names it; when the P9 branch moves, the changed files are re-read and this baseline is re-pinned by a commit that says so. **P15 builds on the P9 branch, not on `main`**, so a P9 change that alters the worker, its role or its configuration changes this plan.

### What exists today (read, not assumed)

| Area | What is there | Source |
|---|---|---|
| The worker | `apps/api/src/worker.ts`, a second entry point; it reads `loadConfig()`, requires `WORKER_DATABASE_URL`, connects with it, runs `runWorkerLoop` (in `apps/api/src/modules/payments/worker-loop.ts`, not beside `worker.ts`), stops cleanly on SIGINT/SIGTERM and closes its connections [V] | `worker.ts` |
| The worker's role | `alphakolect_worker`: login only, no superuser, no create-role/db, no bypass of row security, no replication; `roles.sql` strips every membership on every run; the migrations grant it execute on its functions only [V] | `roles.sql`, plan P9-10, P9-27 |
| The check | `packages/db/sql/checks/worker-role.sql`: read-only; fails on wrong attributes, any membership, any table/view/sequence privilege, any create right, a missing CONNECT; prints no secret. It has been run only against the local compose database and in tests, never in a real environment [V] | `worker-role.sql`; evidence under `docs/architecture/evidence/` |
| API refusal | In production `assertApiConfig` makes the **API** refuse to start when `WORKER_DATABASE_URL` is set [V] | `config.ts:295-301`, called from `server.ts:13` |
| Local services | `infrastructure/compose.yaml`: Postgres 16 and Mailpit, bound to 127.0.0.1, development only; the four role passwords come from `infrastructure/.env` [V] | `compose.yaml` |
| A webhook door | `apps/api/scripts/webhook-proxy.ts`: a loopback-only Node tool for a development tunnel; forwards only `POST /v1/webhooks/paystack`, 64 KiB, three source addresses [V] | the script; P9-28 |
| CI | `.github/workflows/ci.yml` (format, lint, typecheck, unit and database tests on a PostgreSQL 16 service, concurrency suites, build, OpenAPI check, API contract, gitleaks) and `paystack-sandbox.yml` (on demand) [V] | the workflows |
| What does **not** exist | No Dockerfile outside `legacy/`; no image build in CI; no production or staging compose or manifest; no proxy configuration; no backup, restore, monitoring or alerting code; no runbook for deploy, rollback, backup or rotation (`docs/operations/` holds only `AUDIT_PURGE.md`, `AUTHORIZATION_CONTAINMENT.md` and the old `RECOVERY_BASELINE.md`); no metrics endpoint (the only health route is `GET /v1/health`) [V] | `git ls-files`, `docs/operations/` |

## 3. Findings from recovery: contradictions, gaps and stale assumptions

Noticed while reading, recorded so none is lost. Each says who must act.

| # | Finding | Evidence | Who acts |
|---|---|---|---|
| **F1** | **The worker cannot start without the API's credentials.** `worker.ts` calls `loadConfig()`, and `loadConfig()` requires `DATABASE_URL` (the API's application-role connection), `AUTH_SIGNING_JWK` (the access-token signing key) and `MFA_ENCRYPTION_KEY`, none optional; `WEB_ORIGINS` defaults to empty and is not required. So a worker container would have to be given the API's database password, the key that signs every session and the key that decrypts every MFA secret. That is the mirror image of condition 10: the worker's credentials must not reach the API, **and** the API's must not reach the worker. Condition 10's own wording ("no worker credentials in the API's container") is met by `assertApiConfig`, but nothing yet stops the larger exposure | `config.ts:137-146` (`DATABASE_URL`, `AUTH_SIGNING_JWK`, `MFA_ENCRYPTION_KEY` have no `.optional()` or default); `worker.ts:10-26` [V] | **P15 proposes** a worker-specific configuration (§5.3); it touches `apps/api/src/platform/config.ts` and `worker.ts`, which are P9 files, so the change is agreed with the P9 lane before it is made |
| **F2** | **The scheduled audit purge cannot be an unattended container job under its own runbook.** The P5 obligation says `audit:purge` "runs on the owner's chosen frequency (once a month, on the first working day)" and alerts [RESTRUCTURING_MAP P5 obligation 6]. `AUDIT_PURGE.md` says run it from "the persistent, designated operator machine", under one OS account, with the **migrator** credential, never in a container or a CI runner, with a physical report handover to the owner | `docs/operations/AUDIT_PURGE.md` lines 7–9 [V] | **The two are reconciled by what P15 builds**: P15 builds the *reminder and alert* (purge due, copy awaited, copy unreceived for 7 days), not an unattended runner (§9.3). Question Q-L3 asks the project lead to confirm |
| **F3** | **A restore can resurrect deleted activity entries.** Deleted entries live in backups for up to 35 days (O10, decided). Restoring a backup older than the last purge brings back entries the owner's rule says are gone | P5 obligation 1; `TARGET_ARCHITECTURE` §3.5 Part 2 [V] | P15: the restore runbook ends with the purge's due-check and the worker-role check (§8.5) |
| **F4** | **The recovery target is a real hosting decision, and none is made.** The owner's condition for keeping "security changes stop without their activity record" is a standby database that takes over automatically, continuous backups, **at most 5 minutes of activity lost and service back within an hour** (follow-up C1/C2) | `RESTRUCTURING_MAP` P5 obligation 5 [E]; hosting is "to choose" (`TARGET_ARCHITECTURE` §29) [V] | Project lead and owner (cost): §6.1, Q-L1, Q-O1 |
| **F5** | **Stale documents name TransactPay as if current.** `TARGET_ARCHITECTURE` §22 (rotation runbook list), §24 (provider tests), §29 (dependency table), §12 (the whole integration boundary) and the §21 tree (`integrations/transactpay`); §20 says pg-boss where P9-1 replaced it with leased rows in the domain's own tables | `TARGET_ARCHITECTURE` §12, §20–22, §29; P9 plan P9-1 [V] | P15 corrects the rotation list and §23 in its own commits (§16); §12/§20/§21/§24/§29 are P9's to correct, and are reported to the P9 lane |
| **F6** | **The webhook door and the proxy allowlist exist only as a development tool.** The Node script listens on loopback and reads a tunnel's header; in production the allowlist is a reverse-proxy rule, and the real client address is the proxy's to see, not the tunnel's. P9 condition 7 gives P15 "the proxy allows Paystack's three documented addresses" | `webhook-proxy.ts`; P9 §16.4 cond. 7 [V] | P15 (§10) |
| **F7** | **The proxy must filter by address without recording addresses.** P5 obligation 4: the proxy "does not record client IP addresses or user agents in its own access logs". An allowlist needs the address at decision time but not in the log, and a *denied* request's log line must not carry it either | `RESTRUCTURING_MAP` P5 obligation 4 [E] | P15 (§10.3) |
| **F8** | **The behaviours that make an outage visible have no signal yet.** `audit_write_failure` exists as a logged signal; there is no metrics endpoint and no worker heartbeat. The alerts P5 and §28 require (5xx rate, job lag, pending orders older than N, reconciliation differences, projection mismatches) need either log-based alerting or a small metrics surface. Any new surface is code, so it is a P15 proposal for P9/P10 review, not something to add silently | `audit-log.ts:39`; `http/app.ts`; a search for `metrics` finds none [V] | P15 proposes (§9.2), reviewer decides |
| **F9** | **`worker-role.sql` has run only against a laptop's database.** P9 condition 9 is "running both [bootstrap and check] in each real environment"; no real environment exists yet | P9 §16.4 cond. 9; evidence folders [V] | P15 (§7) |
| **F10** | **The brief says the worker loop is `apps/api/src/worker-loop.ts`; it is `apps/api/src/modules/payments/worker-loop.ts`.** Harmless, recorded so the reviewer reads the right file | `worker.ts:2` [V] | none |
| **F11** | **Tracked TransactPay remains outside the legacy folder.** `git grep` finds the name in `apps/api/test/scripts/webhook-proxy.test.ts`, `packages/contracts/openapi/oasdiff-ignore.txt` (the accepted removal) and the two payments migrations. These are history (an accepted exception and migration text that cannot be edited), not live use. No source file under `apps/api/src` mentions it | `git grep -il transactpay -- ':!legacy' ':!docs'` [V] | P15 §14 records them so decommissioning is not reported as "no mentions left" |
| **F12** | **Only one tracked file is named like a production environment file, and it is an example** (`legacy/current-system/env.production.example`). P9 condition 12 names `apps/api/.env.prod` as holding a TransactPay key; that file is not tracked and was **not read** in this session (a standing rule: never print environment files). Its contents are checked by the person who owns it at §14 step 2, never copied into a document | `git ls-files` [V]; the P9 plan, cond. 12 [V] | Owner/project lead at §14 |
| **F13** | **Docker is installed on this machine, but the lane does not use it for tests.** The lane's rule is that tests run in GitHub Actions; the plan's CI jobs (§13) are the proof, and a laptop is used only for minor checks such as `caddy validate` or `docker compose config` | `which docker` [V]; lane file rule 3 [E] | none |

## 4. Decisions already taken (not reopened here)

| # | Decision | Source |
|---|---|---|
| E1 | One modular-monolith API with a worker process from the same codebase; no microservices | ADR-1 |
| E2 | **Immutable, containerised deploys from CI** to infrastructure dedicated to AlphaKolect; production is never a git working copy; deploy is "pull tagged images, run migrations as a release step, health-checked switch"; **rollback is the previous tag** | ADR-10; `TARGET_ARCHITECTURE` §23 |
| E3 | Dedicated infrastructure, not the shared Webuzo host that serves other clients' sites and mail | §23 |
| E4 | Three environments: local (compose), staging (sandbox provider, anonymised or fixture data), production | §23 |
| E5 | A reverse proxy with TLS (Caddy or nginx); web on `alphakolect.com`, API on `api.alphakolect.com` (OPEN-17 default) | §23, §30 |
| E6 | Named SSH keys per person, no root login, no passwords; the owner holds admin and the son has an account | §23, BR-1.4 |
| E7 | Config only from the environment, validated at start; **missing secret = refuse to boot**; distinct secrets per environment; provider sandbox keys outside production; secrets only in the deployment secret store or server files outside the repository | §22 |
| E8 | A rotation runbook for signing keys (key ids, overlapping validity), DB passwords, provider keys, email provider keys and storage keys | §22 |
| E9 | Backups: PITR (WAL archiving or managed Postgres), a daily logical dump, restore **tested monthly** | §19 |
| E10 | Role split: `alphakolect_migrator` owns objects and applies migrations; `alphakolect_app` NOBYPASSRLS, never an owner; `alphakolect_worker` executes only the worker's functions; `alphakolect_readonly` reads | ADR-6; `roles.sql`; P9-10 |
| E11 | The worker has its own role and its own connection string; the API refuses to start in production with it set | P9-10, P9-R1, ruling 4; `config.ts` |
| E12 | **P5 obligations to P15** (a) backups keep deleted activity entries no longer than **35 days**; (b) alerts on `audit_write_failure` and on sign-in failures caused by audit unavailability; (c) error tracking sends **no IP and no user agent**; (d) the proxy records **no client IP or user agent** and logs the API's `x-request-id`; (e) a standby database that takes over automatically, continuous backups, **RPO ≤ 5 minutes, RTO ≤ 1 hour**; (f) the monthly purge runs on the first working day and alerts when a copy is awaited or unreceived for 7 days | `RESTRUCTURING_MAP` §7.2 |
| E13 | P9 §16.4 **condition 9** (bootstrap and `worker-role.sql` in every real environment, zero memberships) and **condition 10** (the worker's credentials reach its runtime alone: a separate process and service identity, no worker credentials in the API's container, database access limited to its endpoint, independent rotation) | P9 §16.4, §10 cond. 10 |
| E14 | The proxy allows Paystack's three documented addresses (52.31.139.75, 52.49.173.169, 52.214.14.220) as a second wall; the signature is the first | P9 §16.4 cond. 7, P9-15 |
| E15 | P15 decides a retention rule for stored events | P9 §16.6 |
| E16 | TransactPay's keys are revoked wherever kept and the old accounts closed (owner asked TransactPay to close all of them before the relationship ends) | P9 §16.4 cond. 12, §16.11 Q7 |
| E17 | Payouts are **off** and refused in production; wallet creation is **off** until Paystack's requirements are met; nothing in P15 changes either switch | P9-22, P9-23 |
| E18 | Cutover is: new infrastructure live, DNS switched, old app decommissioned, the old server's AlphaKolect components removed; other clients' sites are a separate decision; no data migration (nothing is live) | `TARGET_ARCHITECTURE` §25; BR-1.1, 1.2 |
| E19 | No production deployment, no production credential and no DNS cutover without separate approval; preparation is not deployment | lane file; brief |
| E20 | Money records keep their own retention (BR-11.1, BR-11.2) and are not covered by the D9 two-year rule for activity entries | `TARGET_ARCHITECTURE` §16 |
