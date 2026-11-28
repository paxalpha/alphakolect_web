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
