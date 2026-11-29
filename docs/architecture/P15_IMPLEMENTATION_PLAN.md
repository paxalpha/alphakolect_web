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

### Dependency pins (policy: a reviewed, intentional baseline, never merely the newest head)

| Upstream | Commit relied on | Path relied on | Class | What invalidates it | How P15 learns of a change |
|---|---|---|---|---|---|
| P9 | `7a80448022bd88d4c34d99645b4066f0b18aaf9d` (the base of this branch) | `apps/api/src/worker.ts`, `platform/config.ts`, `packages/db/sql/**`, the payments migrations, `docs/architecture/P9_IMPLEMENTATION_PLAN.md` §16 | implementation-required | any change to the worker's startup, role grants, bootstrap or configuration schema | the parent's notice; P15 re-reads those paths at each re-pin |
| The decision register | `3965061` on `feat/p9-paystack` (read in this lane) | `docs/architecture/CROSS_PHASE_DECISIONS.md` | planning-only | a changed decision | the parent |

### The pin table by path and last-change commit (X-20, refreshed 30 November)

**A pin names the path and the commit that last changed it** (`git log -1 --format=%H -- <path>` on the named branch, run on 30 November 2026 after `git fetch`), not a branch head. "In tree" says whether the path is present in **this** branch (`git ls-tree HEAD`). "Read at" is the commit this lane actually read; where it differs from "last change", **the file has changed since this lane read it and statements here about it may be out of date**. Nothing was rebased or merged; documents from other branches were read with `git show`.

| Path | Branch | Last change now | In tree | Read at | Used for |
|---|---|---|---|---|---|
| `apps/api/src/worker.ts` | this branch | `0c39db468316c73a9b5b92c548d8718b72770b71` | **yes** | same | the worker's startup (§5) |
| `apps/api/src/platform/config.ts` | this branch | `2477c03a26184a80bc514299185a57f9a861f55f` | **yes** | same | the configuration schema (F1) |
| `packages/db/sql/bootstrap/roles.sql` | this branch | `dc3934eae817342c1a46b9a3cadebd9a671d1ea1` | **yes** | same | roles |
| `packages/db/sql/checks/worker-role.sql` | this branch | `d3391ff01e30b240ab4483cc640b6caba5cf687a` | **yes** | same | the check, which does not reject excess function privilege |
| `packages/db/prisma/migrations/20261028000200_payments_functions/migration.sql` | this branch | `426fc437e9257c3b1ed528c06aab9e498016e5e9` | **yes** | same | the payments functions and their grants |
| `packages/db/prisma/migrations/20261119000100_payments_provider_scoped_claims/migration.sql` | this branch | `c5a66885ed22e8efef3ec976e2d62546711b89bb` | **yes** | same | provider-scoped claims; dropped overloads |
| `docs/architecture/P9_DEPENDENCY_CONTRACT.md` | `feat/p9-paystack` | `540532b343d8c76f59776f62cc5295fffa9ace40` | **absent** | read at `ae3e7cf`; **changed since** | §5, §6, §6.1 (the planned per-role check) |
| `docs/architecture/CROSS_PHASE_DECISIONS.md` | `feat/p9-paystack` | `0d0341f0cab2e87be2233a79d094f3db20fe30b8` | **absent** | §12 read at this commit; §10 read at `cc71cea`; **§11 not read** | decisions D-01 to D-11, X-01 to X-21 |
| `docs/architecture/P9_HOSTILE_VALIDATION.md` | `feat/p9-paystack` | `379830ee34b9ca83a367d0a27b434cccc4f7ca24` | **absent** | **not read** | named only |
| `docs/architecture/P10_IMPLEMENTATION_PLAN_REV9.md` | `feat/p10-billing-paystack` | `4ba39e9909abe50f6f4472fc037f7b722b5d41bc` | **absent** | read at `655b168`; **changed since** | the WAT functions (§4B) and P10's function names (§4A.4) |
| `docs/architecture/P11_IMPLEMENTATION_PLAN.md` | `feat/p11-loans-investments` | `4652c7450b5963a895d34a1bfb833ac0c5039659` | **absent** | **not read for this matrix**; P11 has not named its maturity function | the maturity function (a MISSING row) |
| `docs/architecture/P12_IMPLEMENTATION_PLAN.md` | `feat/p12-platform-services` | `a16f9f21a7deae446cd1ad51291b43cdc3ce7670` | **absent** | **read at this commit** (§4.1, §6.5, §20.1, §20.2 and parts of §21) | `jobs.enqueue_event`, the relay, the scheduler, P12's function rows (§4C, §4A.5) |
| `docs/validation/CROSS_PHASE_PAIR_REGISTER.md` | `feat/p14-validation` | `fa926d68b64ca56e41cc1597a687afffd9340743` | **absent** | read at an earlier commit (`8ce7f8b` branch head); **changed since** | scenario H-33 |

**Plainly:** every "absent" document is not in this lane's tree; each statement here about it is from a read through `git show`. Three files this lane relied on (P9's dependency contract, P10's revision 9, P14's pair register) **changed after this lane read them**; their rows are marked, and the statements that rest on them (the per-role check design, §4B, the H-33 condition) are to be re-read before the reviewer relies on them. Pins move only to a commit the reviewer has seen, by a commit that says so.

**Earlier note:** this lane had not re-pinned. `feat/p9-paystack` has moved past `7a80448` (the head read on 29 November was `322135d`, which this lane has not read). This plan's code facts were read at `7a80448` and stay pinned there **until the reviewer names a head they have seen**; then the changed files are re-read and the pin is moved by a commit saying so. The other lanes' SHAs in §20.1 (P10 `ee42e1d`, whose head is now later; P11, P12, P13, P14) are **stale reading records, not pins**.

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

## 5. The worker runtime and credential separation (conditions 9 and 10)

### 5.1 What condition 10 requires, taken apart

P9 §10 condition 10 gives five obligations. This plan states each as a thing that can be *shown*, and says where the show happens.

| Obligation | Becomes the test | Where it is shown |
|---|---|---|
| A separate process | The worker is its own container with its own entry point (`node dist/worker.js`); the API image's command is `dist/server.js` | CI: both containers run side by side (§13, job **I2**) |
| A separate service identity | A different host account / container user and a different secret scope for each; neither can read the other's secret files | CI: file-permission and mount checks inside the containers; staging: the deploy's own check |
| **No worker credentials in the API's container** | `WORKER_DATABASE_URL` and the worker's password appear in no environment variable, mounted file, image layer or process argument of the API container | CI: after start, `env`, the mounted secret directory and `docker history` of the API image are searched for the marker password the job generated (the test creates a random password, so a leak is a positive match) |
| **No API credentials in the worker's container** (the mirror, new: F1) | `DATABASE_URL`, `AUTH_SIGNING_JWK*`, `MFA_ENCRYPTION_KEY*`, `SMTP_URL` appear in nothing the worker can read | CI: the same search in the other direction; only possible after §5.3 |
| Database access limited to its endpoint | `pg_hba.conf` lets `alphakolect_worker` connect only from the worker's address, over TLS, and `alphakolect_app` only from the API's | CI: a third container on the network tries each role and must be refused; the API container tries the worker's role (given the password by the test, to prove the *network* refuses, not just the password) |
| Independent rotation | The worker's password rotates without touching the API's, and the reverse; old password refused after the grace window | CI: a rotation drill (§7.4) |

Condition 9 (bootstrap and `worker-role.sql` in every real environment) is a *procedure* in each environment, with its output kept as evidence; §7.2 gives the procedure. Its CI counterpart runs the same two commands against the CI database.

### 5.2 Topology [R]

```
internet ── proxy (TLS, 443) ──┬── web      (Next.js; P13)      no database
                               ├── api      (dist/server.js)   → DB as alphakolect_app
                               └── (nothing else is reachable)
worker  (dist/worker.js)  ──→ DB as alphakolect_worker      → Paystack (outbound only), no inbound port
migrate (one-off release step) ──→ DB as alphakolect_migrator   exists only during a release
operator (a named person's machine) ──→ DB as migrator, over the operator path (audit purge; §9.3), never from a server container
```

- The worker has **no listening port**. Its only inbound path would be a health probe, which is a process check, not a socket. [R]
- The worker's only outbound destinations are the database and `api.paystack.co`. An egress allowlist is applied where the host allows it (§6.2). [A: the host can filter egress]
- The API's outbound: the database, the SMTP provider, Paystack for verification. The API image **cannot** reach the worker's secrets, because they are never mounted into it.

### 5.3 Configuration the worker must not need (F1) [R]

Today `loadConfig()` is one schema for both processes. P15 proposes that the worker load its own, smaller schema: `NODE_ENV`, `LOG_LEVEL`, `WORKER_DATABASE_URL`, `WORKER_PASS_SECONDS`, `WORKER_RECONCILE_SECONDS`, `PAYMENT_PROVIDER` and the `PAYSTACK_*` set, nothing else. Rules, each testable:

1. The worker refuses to start when `DATABASE_URL`, `AUTH_SIGNING_JWK`, `AUTH_SIGNING_JWK_PREVIOUS`, `MFA_ENCRYPTION_KEY`, `MFA_ENCRYPTION_KEY_PREVIOUS` or `SMTP_URL` is **present** in production (the inverse of `assertApiConfig`), with a message naming the variable and never its value.
2. The worker starts and runs a pass with only its own variables set (a test in `apps/api/test/`, run in CI).
3. The existing API behaviour, `assertApiConfig`, is unchanged; local development, where one `.env` serves both, keeps working (outside production the extra variables are tolerated, as ruling 4 already does for the worker's URL).
4. The worker receives no webhooks, so `PAYSTACK_WEBHOOK_SIGNING_SECRET` belongs to the API only: the worker's schema excludes it and the API's keeps it. [A: the worker's code never reads it; confirmed when the schema is written]
5. **P12 will change this.** An outbox relay that sends email from the worker needs `SMTP_URL`. The worker's schema is therefore a list the lane that adds a duty extends, with this plan's rule that each addition is a reviewed change (§17).

This is a change in P9-owned files. P15 does not make it until (a) the reviewer approves this plan and (b) the P9 lane agrees to receive it, because P9 is still open and may be editing `config.ts`. Sequencing: P15 sends the P9 lane the exact change as a proposal (a short note in the shared folder); whichever lane's branch is merged first carries it, and the other rebases.

### 5.4 What cannot be proved by P15 alone

- That a real host's operator has not copied the worker's secret somewhere else. That is a process control (named access, no shared accounts, E6) the runbook states and a review checks; it is not a technical proof.
- That the Paystack **secret key** is not too powerful. It is shared by design between the API (verification) and the worker (everything), and a live key can move money out of Paystack's balance if payouts are ever enabled. Today `PAYSTACK_PAYOUTS` is off and refused in production [E17]. If Paystack lets the key be restricted (scoped or IP-limited) the plan adopts it; **whether it can is a [Q] for Paystack** (Q-P1).

## 6. Containers and secret injection

### 6.1 Where it runs: the decision this plan cannot make [Q]

Hosting is "to choose" (`TARGET_ARCHITECTURE` §29), and the owner's recovery condition (E12e: automatic standby, RPO ≤ 5 minutes, RTO ≤ 1 hour) constrains it more than anything else. Options, in the order this lane would weigh them. None is chosen; the table is for the project lead and the owner.

| Option | Database | Meets E12e? | Cost and effort | Main risk |
|---|---|---|---|---|
| **A [R]** One dedicated VPS or cloud VM pair for the containers, plus a **managed PostgreSQL with high availability and point-in-time recovery** | The vendor's standby and PITR; the lane writes the restore drill against it | **Yes**, if the vendor's published failover and PITR numbers meet 5 min / 1 h; the drill measures it | Medium; the lowest operations load for a small team | Vendor lock-in is low (Postgres); roles are cluster-wide, so the vendor must allow creating roles and running `roles.sql` (a **[Q] for each candidate**: managed services often give no true superuser, while `roles.sql` creates roles and sets their attributes and passwords, and `database.sql` revokes from `PUBLIC`) |
| B One VM, Postgres in a container or on the host, WAL archived to separate storage, no standby | Self-run | **No** (no automatic takeover); restore within an hour is plausible, 5 minutes RPO is possible with WAL streaming | Lowest cost | Fails the owner's condition; would need the owner to change C1/C2 |
| C Two VMs with a self-run standby (Patroni or equivalent) | Self-run | Yes, in principle | High effort, and a failover system a two-person team must operate | Operating a failover tool badly is the usual cause of the outage it was meant to prevent |

The plan's runbooks and CI are written to be **host-agnostic** where they can be (container images, a secret contract, a proxy file, a Postgres contract), and name the host-specific parts as "host adapter" steps that wait for Q-L1. If Option A is chosen, the managed service's role rules decide whether `roles.sql` runs unchanged (§7.2).

**A data-location question is also open [Q]:** whether Nigerian data-protection law or the owner's own privacy policy requires the database to stay in a particular country. This lane does not answer it and does not assume it; Q-O2 asks the owner, and the project lead decides if it needs a lawyer.

### 6.2 The images [R]

- **One Dockerfile, multi-stage, three final targets:** `api` (`dist/server.js`), `worker` (`dist/worker.js`), and `migrate` (the Prisma migration step and `packages/db/sql`). `web` is added by P13's output. Separate final targets keep `devDependencies`, test code, `legacy/` and every `.env*` out of every image; a new `.dockerignore` at the repository root excludes them (the only one today is inside `legacy/`).
- Pinned base image by digest (Node 24 per `engines`), non-root user, read-only root filesystem, no shell tools beyond what the health probe needs, `tmpfs` for `/tmp`, all Linux capabilities dropped, `no-new-privileges`.
- Built **once** in GitHub Actions on `main`, tagged with the commit SHA (never `latest`), pushed to a private registry. [A: GitHub Container Registry, as the repository is on GitHub; [Q] if the owner prefers another]. The deploy pulls by digest.
- Image scanning (a pinned scanner, its checksum verified, as `ci.yml` does for gitleaks and oasdiff) fails the build on a high or critical finding in the final image that has a fix; an accepted exception is a reviewed list with a reason, like `oasdiff-ignore.txt`.
- An SBOM is produced and stored as a build artifact. [R] Signing the image (keyless, in CI) is recommended; whether the deploy verifies signatures depends on the host (§11.2).
- **No secret is ever in an image or build argument.** A CI job proves it: it builds the image with a unique marker string in the build environment and fails if the marker appears in any layer (§13, job **I1**).

### 6.3 Secret injection design [R]

The configuration loader reads **environment variables** and refuses to boot when one is missing (E7). The simplest injection that keeps that contract and the separation of §5:

1. The deployment's secret store (host-specific; Q-L1) holds each secret under a name scoped to a **service**, not an environment-wide pool: `api/*` and `worker/*` are disjoint sets, and a `migrate/*` set exists only for a release.
2. At deploy time the host adapter writes **one env file per service**, mode 0400, owned by that service's own user, on a `tmpfs` or a root-only directory, and starts the container with that file only (Docker's `--env-file`, or the platform's equivalent). The file is never copied into the repository, the image, the CI log or the deploy tool's output.
3. The worker's file contains no API secret and the API's none of the worker's (§5.3). A deploy step lists the **names** (never the values) in each file and fails if a name is outside its service's allowed list; the allowed lists live in the repository under `infrastructure/` and are reviewed like code.
4. Rotation changes the store and re-runs step 2 for the one service concerned (§7.4).
5. Operators see secret **names**, ages and last-rotation dates, never values. Reading a value takes a named operator and leaves a record (the host's audit, or the store's).

An alternative is reading each secret from a file path (`*_FILE`, as many images do), which avoids environment variables, which can leak through a process listing or a crash report. It needs a change in the loader; this plan does **not** propose it now and records it as a possible later hardening [R: not needed for first release].

### 6.4 Which secrets exist, and who holds each [V from `config.ts`, `compose.yaml`, `roles.sql`]

| Secret | Holder | Notes |
|---|---|---|
| `DATABASE_URL` (role `alphakolect_app`) | api | |
| `WORKER_DATABASE_URL` (role `alphakolect_worker`) | **worker only** | the API refuses to start with it in production |
| `DATABASE_MIGRATOR_URL` (role `alphakolect_migrator`) | the migrate step; the operator machine for the audit purge | never in a long-running container |
| Postgres superuser, and the four role passwords at bootstrap | the operator doing the bootstrap | used once per environment and on rotation; not a runtime secret |
| `AUTH_SIGNING_JWK`, `AUTH_SIGNING_JWK_PREVIOUS` | api | overlapping validity by key id |
| `MFA_ENCRYPTION_KEY`, `MFA_ENCRYPTION_KEY_PREVIOUS` | api | |
| `SMTP_URL` | api (and the worker once P12 adds the relay) | may contain credentials |
| `PAYSTACK_SECRET_KEY` | api and worker | live key in production only (P9-19); shared by design |
| `PAYSTACK_WEBHOOK_SIGNING_SECRET` | api only | |
| Registry credentials, deploy credentials, backup-storage credentials, monitoring and alerting tokens, Sentry DSN | the CI, the host adapter, the backup job, the monitor | each separate; the backup writer cannot read data, the monitor cannot change it |

The environment files of the **legacy** system and `apps/api/.env.prod` are outside this table and handled by §14.

## 7. The database in each environment: roles, access and rotation (conditions 9 and 10)

### 7.1 The network contract

- The database listens on a private address only; no public port. [R]
- `pg_hba.conf` (or the managed service's equivalent) has one line per role and per source: `alphakolect_app` from the API host(s), `alphakolect_worker` from the worker host, `alphakolect_migrator` from the migrate step's host and the operator's address, `alphakolect_readonly` from the reporting address; all `hostssl`, SCRAM, nothing else. The default `host all all` line is absent. [R; condition 10's "database access limited to its endpoint"]
- TLS to the database is verified by the client (`sslmode=verify-full`). A managed service that cannot be reached over a private network but only a public address would need an IP allowlist and TLS instead; that is host-specific (Q-L1).

### 7.2 Condition 9 as a procedure (per environment)

In order; each step's output is saved without secrets to the environment's evidence record:

1. Run `packages/db/sql/bootstrap/bootstrap.psql` (which runs `roles.sql` then `database.sql`) as the database administrator, passing four fresh passwords of at least 16 characters (the file refuses fewer). `roles.sql` creates the roles, re-applies their attributes and passwords, and **revokes every membership of `alphakolect_worker` or in it** (P9-27).
2. Apply migrations as `alphakolect_migrator` (the migrate image).
3. Run `psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -f packages/db/sql/checks/worker-role.sql`. It must end with the notice "alphakolect_worker: attributes, memberships and privileges are as required".
4. Start the worker; its first pass proves it connects. Start the API; in production it must start **without** the worker's URL.
5. Record: the date, the commit of the files used, the three outputs, and who ran it. No password or URL is recorded.

**Order matters:** a migration grants to `alphakolect_worker` and stops if the role is missing (P9 cond. 9). So bootstrap precedes migrations, on every new environment and after every restore (§8.5).

**CI counterpart:** a job (I3, §13) starts a clean PostgreSQL 16, runs steps 1–3 against it with `ci-only` passwords, and then **mutates** it (grants the worker a membership, then a table privilege, then drops its CONNECT right) and checks that `worker-role.sql` fails each time with the named reason. That shows the check can fail, not only that it passed once. [V: P9's `packages/db/test/worker-role.test.ts` already covers a membership, a missing CONNECT, a table privilege and a create right, inside the database package. I3 adds only what that test does not: the same `psql` invocation the operator will run, from the release image, in the environment's own sequence.]

**A managed service may change step 1** (Q-L1). If it cannot run `roles.sql` as written, the difference is recorded as a reviewed change to the bootstrap, tested in CI against a plain Postgres, and not edited on the day.

### 7.3 Per-environment separation

Staging and production each have **their own** four passwords, their own signing keys, their own provider keys (a test key in staging, a live key only in production; the code already refuses a mismatch, P9-19), their own database and their own backup storage. Nothing is copied from production to staging except through §8.6's anonymised path. [E7]

### 7.4 Rotation (the runbook this lane writes to `docs/operations/KEY_ROTATION.md`)

| Secret | Method | Overlap | Proof |
|---|---|---|---|
| Worker DB password | `ALTER ROLE alphakolect_worker PASSWORD …` (the bootstrap does it, idempotently); write the new worker env file; restart the worker. **API untouched** | Short: the old password stops working at the `ALTER`, so the worker is restarted at once; because work is leased in the rows, a stopped worker loses nothing (P9-1) | CI drill I4: rotate, restart, confirm the old password is refused and the worker's next pass succeeds |
| App DB password | Same, for `alphakolect_app`; API rolling restart | Two API instances behind the proxy, so one always serves | drill |
| Migrator password | Same; only the release step and the operator hold it | none needed | drill |
| Access-token signing key | Add the new key as current, keep the old as `AUTH_SIGNING_JWK_PREVIOUS` until the longest access token has expired, then drop it (E8) | One token lifetime | the existing P3 key-rotation tests plus a runbook walk-through |
| MFA encryption key | Same pattern with `MFA_ENCRYPTION_KEY_PREVIOUS`; re-encryption of stored secrets is **not** automatic: the runbook says what must be re-saved before the previous key is dropped | until every secret is re-encrypted | [Q-L4: does a re-encryption tool exist? not found in `apps/api/scripts/`; if not, rotation of this key is a P3-area gap] |
| Paystack key (test and live) | Create the new key on the dashboard, deploy to api **and** worker, revoke the old one | minutes | staging drill with the test key |
| Paystack signing secret | Set the new one on the dashboard and in the API; the older signature keeps verifying with the secret key meanwhile (P9-15) | by design | staging drill |
| SMTP, registry, backup, monitoring tokens | provider-specific; each in the runbook | | |

**A rotation is also triggered by a suspected leak.** The runbook's first page is the emergency path: who is called, which secret is rotated first (the worker's role can fabricate a confirmed credit to any wallet, per P9's own description of condition 10, so it is first), and how to check the books afterwards (reconciliation run; ledger projection check).

## 8. Backups and restore testing

### 8.1 What is protected, and the targets

- **Targets [E]:** at most **5 minutes** of activity lost (RPO) and service back within **1 hour** (RTO) if the main database fails (E12e). Backups keep deleted activity entries **no longer than 35 days** (E12a).
- **What the database holds that cannot be recreated:** the ledger and its projections, payments (`payments.provider_events`, `provider_transactions`, `live_wallets`, receipts), identity and tenancy, the activity record, documents' metadata. Money records are subject to BR-11.1 / 11.2 retention, not the 35-day cap, so **35 days is the cap on how long a backup *copy* survives, not on the data's own retention** [E20; the distinction is stated in the runbook so no one deletes a record's only copy by reading the number wrongly].

### 8.2 The three layers [R, on E9]

| Layer | What | Frequency | Kept |
|---|---|---|---|
| **Continuous** | WAL archiving to storage in a **different failure domain** from the database (another provider account or another region), for point-in-time recovery | continuous; archive timeout ≤ 60 seconds, so the 5-minute RPO has margin | **35 days** of WAL and base backups, then expired automatically |
| **Base backups** | Physical base backup that PITR starts from | daily | 35 days |
| **Logical dump** | `pg_dump` of the application database, schema and data, without role passwords (a safety net against a corrupt physical backup and a way to restore one table) | daily | 35 days |

Rules:
1. **Encrypted** at rest and in transit, with a key that is not on the database host and is rotated by the runbook (§7.4).
2. The backup writer holds **write-only** credentials to the storage; it cannot delete or read old backups. Deletion happens only by the storage's own lifecycle rule (35 days) so a compromised database host cannot erase its own backups. [R]
3. Backups of **staging** contain no production data (§8.6).
4. A **role dump is not part of the backups**: passwords are rebuilt by the bootstrap after a restore (§8.5), so a leaked backup never contains a usable password.

### 8.3 What the 35-day rule means for the purge [F3]

The monthly activity-record purge (D9: entries kept two years, then deleted in full) deletes in the live database. A purged entry stays recoverable in a backup for up to 35 days, which is the owner's decided limit (O10). The privacy notice must therefore say "deleted from live data at once and from backups within 35 days"; that wording is a [Q-O3] for the owner's policy owner to confirm against `ACTIVITY_RECORD_PRIVACY_POLICY_DRAFT.md`.

### 8.4 Restore tests: two kinds, because only one can run in CI

**(a) The procedure, proved in GitHub Actions on synthetic data [R] (job I5, §13).** A job starts a PostgreSQL 16, bootstraps and migrates it, loads a small synthetic dataset, takes a base backup with WAL archiving, makes changes, records a timestamp, makes more changes, then **restores to the recorded timestamp** into a second instance and checks: the data match the state at that timestamp, the bootstrap and `worker-role.sql` pass after the restore, the migrations table is intact, and the ledger's own integrity checks pass (the projection check and the journal's balance property the P6 tests already encode, run through their existing queries). It fails if restoration takes longer than a recorded budget (so a slowdown is noticed), but the budget is for the synthetic size and is **not** a proof of RTO on real data.

**(b) The drill in a real, non-production environment [gated].** Monthly (E9), from the first staging environment: restore the latest backup to a fresh instance, point a staging worker and API at it, run the checks of (a) plus the provider reconciliation in test mode, and record: start time, time to usable service, the newest transaction present (the RPO actually achieved), and who did it. **Only this measures the 5-minute and 1-hour targets**; (a) cannot. A failed or skipped monthly drill raises an alert (§9). The first drill must pass before the first real money flows; that is a gate in §16.

### 8.5 After any restore [F3, condition 9]

In order: run the role bootstrap with **new** passwords, apply any migrations the restored database lacks (the restored `_prisma_migrations` says which), run `worker-role.sql`, **check, from the operator machine and by the audit purge's own runbook, whether the backup resurrected entries past retention**, and delete them by that runbook before the system takes traffic, run the provider reconciliation, rotate every runtime secret if the restore was an incident response (§7.4), and only then switch the proxy to the restored database's users.

### 8.6 Staging data

Staging uses fixtures (the P1 fixtures) and the provider's test mode; it receives no production backup. If a production-shaped dataset is ever needed, an anonymisation step is built and reviewed first, because customer names, phone numbers and payer details are personal data. [R; no such step is planned in P15]

### 8.9 Restore and replay procedure (decision D-10)

P15 owns this procedure; P12 owns durable event and delivery deduplication and says where it happens and how long its state lives; P14 validates duplicate delivery after a restore. The aim is **safe at-least-once with durable deduplication**, never a promise of exactly-once, and **never a blind replay of pending rows**.

1. **Stop every runtime that acts** (payments, platform, and the API's writes behind the proxy's maintenance state) before and during the restore. Nothing sends, charges or relays while the database is not trusted.
2. Restore (§8.5): roles, migrations, the role check. Record the **restore point** (timestamp or WAL position) and the **gap** between it and the failure.
3. **Money first, from the provider's truth.** For the payments schema nothing is replayed from stored rows: stored notifications are only leads (P9-2). Run the provider reconciliation; look up every order whose outcome is `unknown`, and every transaction in the gap, by reference with Paystack. An order is never sent again, only looked up (P9-25). A credit the restore lost is re-created only by the normal confirmation path, which is idempotent by the provider reference.
4. **Outbox and notification rows are not re-enabled by starting the relay.** The platform runtime stays **off**. P12 supplies a read-only listing of rows still pending or in flight at the restore point, with their dedupe keys and ages. A person reviews it: rows past their useful life (a password-reset or verification link) are **closed, not sent**; rows whose dedupe state shows a delivery after the restore point are **closed as delivered**; the rest are released in small batches. The relay runs only when P12's dedupe is confirmed to hold across the restore. Its state lives in the same database, so it moves back in time with the restore: P12 must say what that means, and its answer is a dependency of this procedure, not an assumption.
5. **Sessions and one-time tokens** issued after the restore point no longer exist; users sign in again. No token is recreated.
6. **The audit purge** due-check (§8.5) runs from the operator machine before traffic returns.
7. Re-enable in order: the API read-only, the API, the payments runtime, then the platform runtime after step 4. Each step has its check (`/v1/health`, the reconciliation result, the outbox listing).
8. Record the evidence: times, the gap, what was closed or released and by whom. **A restore that is not recorded is an incident.**

**Test (CI, plan §21):** a restore of the synthetic dataset that includes pending payment events, an `unknown` order and pending rows of a stand-in outbox table. The test fails if any runtime sends or posts before step 7, or if a pending row is released without the review step. The outbox part waits for P12's schema and its dedupe contract.

### 8.7 Failover (the standby)

Depends on Q-L1. With Option A the vendor's standby provides it, and the drill (b) triggers a failover in staging and measures the interruption. With Options B or C the lane writes the failover procedure and the drill proves it. In every case the application's connection handling must survive a failover (reconnect with back-off); that is tested in the I-jobs by stopping the database container mid-run and checking the API's readiness and the worker's recovery. [R; the worker's reconnect behaviour is **not yet verified** and is part of that test]

## 9. Monitoring and alerting

### 9.1 What must be watched

From `TARGET_ARCHITECTURE` §28, the P5 obligations (E12b, c, f) and the P9 plan. Each row names the **signal** (what is measured), where it **comes from today** and the **gap**.

| # | Alert | Signal | Source today | Gap |
|---|---|---|---|---|
| M1 | The API is down or unready | An external check of `GET /v1/health` through the proxy, every minute, from outside the host | route exists [V] | none; the monitor is infrastructure |
| M2 | 5xx rate high | Proxy status counts (no addresses logged, F7) | proxy | proxy log format (§10.3) |
| M3 | **Audit unavailable** (E12b) | `audit_write_failure`, `audit_validation_failure`, `audit_denial_write_failure` signals, and 500s on sign-in, refresh and MFA **together with** that signal | the signal is a logged field [V `audit-log.ts:39`] | log shipping and a rule that joins the signal and the 500s |
| M4 | Worker not running or stuck | A worker **heartbeat**: the worker's last completed pass time | **none** (F8) | a small, reviewed addition: either a log line per pass read by the log rule, or a table the worker's function updates (a new function and grant: a P9/P10-lane change) [Q-L2] |
| M5 | Pending payment orders older than N minutes; events stuck in `received`/`pending`; wallets stuck `provisioning` | counts of rows by status and age | rows exist (`provider_events_due_idx`, `live_wallets_due_idx`) [V] | `alphakolect_readonly` can read `live_wallets`, `payment_orders`, `provider_transactions`, `receipts` and `reconciliation_findings` but **has no grant on `provider_events`** (migration `…000100`, lines 292–297) [V], so wallets and orders can be counted that way, **events cannot**. And that role reads **across all tenants**, so giving it to a monitor gives the monitor every business's money rows. Both argue for a **counts-only definer function** the monitor's own narrow role executes; it is a new P9-area function [Q-L2] |
| M6 | Reconciliation difference | `payments.reconciliation_findings` has an open row | table exists, readable by the readonly role [V] | the same counts-only function (a finding's existence, not its content); note P9-35: with T+1 settlement every deposit is a difference until settled, so this alert **will be noisy until the settlement-aware reconciliation (P9, not built) exists** |
| M7 | Ledger projection mismatch | the nightly projection check (§20 job) | not in the P9 jobs list as built [A] | P6-area; the monitor reads its result |
| M8 | Backups | newest base backup older than 26 h; WAL archive lag over 5 minutes; storage-side expiry not running; **monthly restore drill overdue** (§8.4) | none | a backup-side check, host-specific |
| M9 | Certificates, disk, memory, CPU, connection counts, replication lag of the standby | host or vendor metrics | | host adapter |
| M10 | Failed-login spikes, signup spikes (fake-signup detection, §28) | counts by audience per minute | the API logs them [A: confirm the event names] | log rule |
| M11 | **(Owner amended in §20.5: P12 builds this reminder logic; P15 supplies only the alert transport.)** The purge is due, or a copy is awaited, or a copy unreceived for 7 days** (E12f) | the purge's own state in the database (`audit:purge-reports` lists it) | the operator command exists [V] | a read-only status function, or the operator's own reminder (§9.3) |
| M12 | The worker's database role drifted | a daily run of `worker-role.sql` against production, read-only, as the migrator or admin, from the **operator path** | the script exists [V] | a scheduled run whose failure alerts; it needs a privileged credential, so it runs from the operator machine or the release step, **never from the worker or the API** |
| M15 | Host clock skew (P10 compares our clock with Paystack's, allowance 5 minutes) | the host's time-sync status | none | host adapter; threshold set with P10 |
| M13 | Secrets near their rotation date | the secret store's age list | | host adapter |
| M14 | Webhook door | count of notifications received and refused (bad signature) per hour; a drop to zero while deposits are expected; a spike of refusals | API logs [A] | log rule |

### 9.2 Principles

1. **Alerts go to named people** (the owner and the son, E6), by at least two channels, and an alert that nobody acknowledges is escalated. Who, and how, is Q-O4.
2. **No personal data in an alert and none in error tracking.** Sentry (or its replacement) is configured to send **no IP address and no user agent** (E12c): a setting, plus a test that builds an event with those fields and checks the outgoing payload (a unit test in the API, a P15 code change after approval). Request bodies, headers and cookies are not sent either.
3. **The monitor is not the thing it monitors.** Uptime checks come from outside the host; the alert path does not depend on the database or the API.
4. **Every alert has a runbook entry** (`docs/operations/ALERTS.md`): what it means, how to look, who decides, what is safe to do. An alert without one is not enabled.
5. **A metrics endpoint is not assumed.** The plan prefers log-based and database-count alerts first, because a metrics endpoint is a new public-or-internal surface in the API. If the reviewer wants metrics, it is a separate, reviewed change that binds to a private address only.

### 9.3 The audit purge: a reminder, not a runner (F2) [Q-L3]

The purge runs from the designated operator machine with the migrator credential and a physical handover to the owner (`AUDIT_PURGE.md`). It cannot be a container job, and P15 will **not** make it one without a change to that runbook approved by whoever owns it (the project lead, as P5's delegate). What P15 builds instead is M11: an alert on the first working day of the month if the purge has not run, a daily alert while a requested copy is awaited, and an alert on day 7 of an unreceived copy. If the project lead prefers an unattended runner, the P5 privacy and handover design would have to change; that is outside P15.

### 9.4 What is proved before launch

Each alert is **fired once on purpose** in staging (stop the worker, fill a quota, make the audit write fail with a revoked privilege, make the backup lag) and the page is received by the named people. The evidence is a record per alert in the environment's evidence folder. A CI job can only prove the **rules parse** and fire against a synthetic log stream (job I6, §13), not that a human is reached.

## 10. The reverse proxy and Paystack's addresses

### 10.1 Choice [R]

Caddy, because it obtains and renews certificates itself, has a short readable file, and its `remote_ip` matcher and log filtering cover the two rules this lane has to meet. [E5 allows Caddy or nginx; the reviewer may prefer nginx, in which case §10.2–10.3 translate directly.] The proxy runs as its own container and is the **only** container with a public port (80 and 443).

### 10.2 The webhook route and the allowlist (condition 7, E14)

- The route `POST /v1/webhooks/paystack` is matched **by method and exact path**. A request to it is passed to the API **only if its source address is one of Paystack's three** (52.31.139.75, 52.49.173.169, 52.214.14.220); any other source gets a bare 404 with no body, as the development door does (P9-28), so the route does not reveal itself to a scanner. [V: the three addresses and the 404 behaviour are in `webhook-proxy.ts`]
- The route has its own **64 KiB body limit** (the database check also caps a stored body at 65,536 characters), a short timeout and a small concurrency limit. Other routes keep the API's own limits.
- The allowlist is a **second wall**: the signature check at the API is the first (P9-15), and the API still confirms every event with Paystack's own API (P9-2). An address that is on the list proves nothing about the notification.
- **The list is configuration, not code**, stored in one file under `infrastructure/`, with a test that fails when the production list differs from the three addresses in this plan (so a change is a reviewed change). The test for the *behaviour* uses test addresses on a private Docker network and asserts that an unlisted source gets 404 and a listed one reaches a stub API (job I7).
- **Paystack's list can change.** Before the first live use and then at an agreed interval, the three addresses are re-read from Paystack's webhook documentation (read on 19 November 2026 [V: P9 §16.4 cond. 7]) and compared. If Paystack's IPv6 or additional addresses are published, the list is extended by a reviewed change. [A: no change is detected automatically; the interval is Q-L5]
- **If a CDN or another proxy ever sits in front** of `api.alphakolect.com`, the proxy would see that front's address, not Paystack's, and the allowlist would block every genuine notification. The plan assumes **no CDN in front of the API** [A], and the runbook states the consequence of adding one. The web application may use a CDN; the API host does not.
- **`TRUST_PROXY`** (the API's client-IP rule) is set to the proxy's address on the private network, **never a hop count** (the code rejects a hop count by design: `config.ts` comment at line 74–76). [V]

### 10.3 Logging without addresses (F7, E12d)

- The proxy's access log is a **structured log with an explicit field list**: time, method, the matched route name (not the full path with identifiers), status, duration, response size and the API's **`x-request-id` from the response**. The client address, the `User-Agent`, cookies and the `Authorization` header are **not** in the format.
- The same applies to the proxy's **error** log and to the denied-webhook case: a refused request logs "webhook refused: source not listed" and the status, never the address. This means the team cannot see *who* probed the route; that is the owner's rule and is accepted. [E12d]
- A CI job (I7) sends requests carrying a distinctive User-Agent and a distinctive `X-Forwarded-For` through the proxy to a stub and then searches the proxy's log output for those strings; a match fails the build.
- Rate limiting and blocking by address (for example fail2ban) are **not** used at the proxy, since they need the address; abuse limits stay in the API (its rate limits use the client IP in memory or in the database, within the P3 rules, which the P5 obligation 3 and the audit policy already govern). Whether DDoS protection is needed is a [Q-L6] for after launch.

### 10.4 Everything else the proxy does

TLS 1.2+ with a modern cipher set, HSTS after the first successful issue, HTTP to HTTPS redirect, `api.alphakolect.com` to the API, `alphakolect.com` to the web container, security headers (S8/S9 call for helmet-style headers; **a search of `apps/api` finds no helmet use and no header middleware, so the proxy sets the baseline headers for the API as well, and whether the API should set its own is noted for the P9/P3 lane** [V: grep]), a refusal of any `/docs` or explorer path (no public Swagger, §27; none exists in the API today [V: grep]), maximum header size, and `Server` header removed. WebSocket and long-lived connections are not used, so none is enabled.

### 10.5 What this plan does not decide

The domain layout beyond the OPEN-17 default, and any use of `app.` or `www.` subdomains, is the owner's (OPEN-17). Email DNS records (§15.3) are separate from the proxy.

## 11. Deployment and rollback

### 11.1 The release pipeline [R, on E2]

```
merge to main ─▶ CI (existing gates) ─▶ build api, worker, migrate (and web) images, once
              ─▶ scan, SBOM, push by SHA ─▶ deploy to STAGING automatically
              ─▶ release checks on staging ─▶ [approval] ─▶ PRODUCTION: the same digests
```

- Production receives **the same image digests** staging ran. Nothing is rebuilt for production.
- **Merging is not deploying.** Production deployment is a separate, approved, recorded action (E19), taken by a named person following `docs/operations/DEPLOY.md`.
- Order inside a release: (1) take a **pre-release restore point** (a labelled base backup and the WAL position); (2) run the **migrate** step as `alphakolect_migrator` (stops on any failure); (3) start the new API instances beside the old; (4) wait for `/v1/health` on each; (5) switch the proxy; (6) **drain and replace the worker** (SIGTERM; it finishes its pass and closes; work is leased in the rows so nothing is lost, P9-1); (7) smoke checks (§11.3); (8) record the release.
- **Worker and API versions may differ briefly**, so a migration must keep the old and the new code both working (§11.4).

### 11.2 Verification before the switch

The deploy fails, and the old version keeps serving, if: an image digest is not the one staging ran; an env file's variable **names** fall outside the service's allowed list (§6.3); the API starts with `WORKER_DATABASE_URL` (it already refuses); the worker starts with any of the API's secrets (§5.3); `worker-role.sql` fails; or `/v1/health` is not healthy within the limit. If the host can verify image signatures, that is added (§6.2).

### 11.3 Smoke checks after a release

Health through the proxy; a sign-in with a synthetic monitoring account that exists **only** to test (no personal data; a platform-side account created by the operator bootstrap, with a recorded purpose; Q-L7 whether the owner accepts one in production); the worker's heartbeat advances (M4); a **Paystack test-mode** round trip in staging only. **In production no payment is made as a smoke test**: real money is never the test.

### 11.4 Migrations and rollback [R]

- The database migrations are **forward-only** (Prisma has no down; P1–P9 are written that way). **The rule for a rollback to be "the previous tag" (E2) is that every release's migrations are backward-compatible with the previous release's code**: add before use, remove only in the *next* release after nothing reads it (the usual expand-then-contract). A migration that cannot meet this is marked in its pull request and handled as a *planned downtime* release with the pre-release restore point as its rollback.
- A CI job (I8) enforces what it can: it applies the migrations of the commit under test to a database prepared by the **previous release's** schema, then runs the **previous release's** API and worker test subset against the new schema. It cannot prove semantic compatibility, only that the old code's database tests still pass; the reviewer's checklist for a migration adds the rest.
- **Rollback**, in order: switch the proxy back to the old API instances (still running until the release is judged good, a stated period); redeploy the previous worker digest; do **not** reverse a migration; if data were written that the old code misreads, restore from the pre-release restore point only when the project lead decides (this loses the writes since it).
- **What cannot be rolled back:** a payout that went out, and a posted ledger entry. Both are forward-corrected by reversal entries, never edited (ADR-5); payouts are off in production anyway (E17).
- **Rehearsed**: the exit criterion says "rollback rehearsed". The rehearsal is on staging: deploy release N, then N+1 with a deliberately failing smoke check, and watch the rollback restore service, with times recorded. The first rehearsal is a gate before production (§16).

### 11.5 Access to the host [E6]

Named SSH keys per person, no root login, no passwords, a key's removal part of the leaver checklist; deploy credentials are a CI-held, narrowly scoped identity, not a person's key; every administrator action is recorded by the host (shell audit or the vendor's log), and **that log is itself protected**: only the owner can turn it off. Both the owner and the son have accounts; neither shares one.

### 11.6 Runbooks this section produces (in `docs/operations/`)

`DEPLOY.md`, `ROLLBACK.md`, `KEY_ROTATION.md` (§7.4), `BACKUP_RESTORE.md` (§8), `ALERTS.md` (§9), `INCIDENT.md` (who is called, the first containment steps, including the existing `AUTHORIZATION_CONTAINMENT.md`), `WORKER_ROLE_CHECK.md` (§7.2), `CUTOVER.md` and `LEGACY_DECOMMISSION.md` (§15), `TRANSACTPAY_DECOMMISSION.md` (§14). Each is a runbook a person can follow at three in the morning: numbered steps, the command, the expected output, the stop condition and who to call.

## 12. The retention rule for stored payment events

### 12.1 What is stored today [V: `20261028000100_payments_core/migration.sql`, lines 98–121; `…000200_payments_functions`, line 201]

`payments.provider_events` keeps **each notification exactly as received**: the request headers (as JSON, including the signature headers), the **full body as text** (up to 65,536 characters), an extracted `reference`, a status (`received`, `pending`, `done`, `rejected`), attempt counters, lease columns, an `outcome` text and `processed_at`. No foreign key points at it, and the application role has no table privilege on it (it works through functions, P9 §3.3); the **readonly role is revoked from it** so reporting never sees the raw provider text. Nothing deletes or shrinks a row: there is **no retention rule today**.

What the body holds, in Paystack's `charge.success` shape, is documented rather than seen (P9 §16.4 cond. 1): the transaction reference, amount in kobo, fees, channel, the receiving account number and **details of the sender's account** (name and a masked account number, as Paystack describes the dedicated-account authorization) [A: the sender fields are Paystack's documented shape, not yet observed]. That is **personal data of the people who pay a business** (customers of merchants), held with no stated purpose after the work is done.

### 12.2 The rule this plan proposes [R]

1. **Purpose.** The raw notification is a *lead* (P9-2): its job is to be confirmed with the provider and then to prove what arrived and when, if a dispute or an investigation asks. The facts that matter for the books are copied out at confirmation into `provider_transactions`, `receipts` and the journal, which keep their own retention (E20).
2. **While it is working** (`received` or `pending`): kept without limit, because deleting a notification that has not been settled would lose a lead. A row stuck for more than the alert's age is an incident (M5), not a retention question.
3. **After it is finished** (`done` or `rejected`, with `processed_at` set): the **headers and body are kept for 90 days** from `processed_at`. [A: 90 days; the reasoning is dispute and chargeback windows and an investigation of a forged-event attempt, balanced against holding payer details; the owner decides, Q-O5]
4. **After 90 days the body and headers are removed, and the row stays** with `id`, `provider`, `received_at`, `reference`, `status`, `outcome` and `processed_at`. The row is the audit trail that a notification existed, was decided and how; the transaction it led to is in the books. [R] Removing the row entirely is the alternative; it is not recommended because the surviving row costs nothing and answers "was this reference ever notified?".
5. **Rows are never removed by hand and never by a role with table rights.** The removal is **one definer function** in the `payments` schema, written in a forward migration, that sets `body` and `headers` to a fixed redaction marker for finished rows older than the cutoff. Today `body` is `NOT NULL` with a size check; the marker satisfies both, so no constraint is relaxed. The function is executable by `alphakolect_worker` (the worker's existing pattern, P9-10) and by no other role; it deletes nothing; it returns the count.
6. **A hold.** If the project lead or the owner records a dispute or an investigation that needs a notification kept, the row is marked held; the function skips held rows. [R; this adds a column and a function, to be justified in the build review.]
7. **Backups.** Redacted bodies survive in backups for up to 35 days (§8.3); the privacy notice says so.
8. **It does not touch money records or the activity record.** Their rules are BR-11.1/11.2 and D9 respectively.

### 12.3 Decisions needed

- **Q-O5 (owner):** the 90-day figure, and whether the owner wants a longer or shorter period. Per the standing rule, the form is written now (`docs/business/P15_OWNER_INFRASTRUCTURE.md`) and no answer is assumed.
- **Q-L8 (project lead):** whether the redaction is done by the worker's own loop (simple, one process, but the worker then holds a destructive function) or by a scheduled one-off job with its own narrow role (more infrastructure, a separate credential). This plan recommends the worker's loop, **with the function limited to the redaction of finished rows**, and records that this adds a destructive function to the worker's role, which condition 10's separation makes tolerable, since it is already the strongest role.
- The build is a **migration and a worker pass**, so it is a P9-area change and is sequenced like §5.3. It is **not** done in P15's first commits.

### 12.4 Tests the build must carry (named now so the reviewer can judge the rule)

A finished row older than the cutoff is redacted and a younger one is not; a `received` or `pending` row is never redacted whatever its age; a held row is skipped; the function cannot be executed by the app or readonly role (privilege test); a second run changes nothing; `reference` and `outcome` survive; the check constraints still hold after redaction; and **a replayed notification with the same reference after redaction is still recognised as already handled** (it is, through `provider_transactions`; the test makes it explicit, since replay protection must not depend on the raw body).

## 13. Environments, and the CI that proves the infrastructure

### 13.1 Environments [E4]

| | Local | CI | Staging | Production |
|---|---|---|---|---|
| Purpose | development | the proof | UAT with the owner (P14), release rehearsal, restore drills | live |
| Database | `infrastructure/compose.yaml` | a service container or a job-scoped compose | its own, vendor or self-run per Q-L1 | its own, HA |
| Provider | FakeProvider or Paystack test | FakeProvider; Paystack test only in the on-demand workflow | **Paystack test mode** | **Paystack live**, `PAYMENT_PROVIDER=paystack`, wallet creation and payouts as P9 allows |
| Data | fixtures | synthetic | fixtures, no production data (§8.6) | real |
| Secrets | `generate-local-secrets` | `ci-only-*` values in the workflow | the staging store | the production store |
| Who may deploy | a developer | automatic | automatic on merge | **a named person, with approval (E19)** |

Staging is **P15's to create** and does not exist [V]. Creating it needs a host (Q-L1) and a domain name for it (Q-O6), and is therefore a **gated** step (§16 stage S2), though far lighter than production: no real money, no real customers.

### 13.2 New CI jobs (a new workflow file, `.github/workflows/infrastructure.yml`; `ci.yml` is untouched)

Every proof in this plan that can run without a real host runs here, on the pull request, on the exact head. A claim is made only after the result is read.

| Job | Proves | Notes |
|---|---|---|
| **I1 images** | The three final images build; run as non-root with a read-only root; contain no `.env*`, no `legacy/`, no test files, no dev dependencies; a **marker secret** passed at build time appears in no layer; the scanner passes or lists only reviewed exceptions; an SBOM is produced | Builds the images for real but **pushes nothing** from a pull request |
| **I2 separation** (condition 10) | With the API and worker containers running against a CI PostgreSQL: the API has none of the worker's secrets and the worker none of the API's (searched in `env`, mounted files, `docker history`, process arguments); each cannot read the other's mounted secret; the worker starts with only its own variables and **refuses** to start if any API secret is present in production mode; the API refuses the worker's URL | Needs the §5.3 code change first; until then this job is written to **expect failure** for the worker-side search and a comment says why, so the gap is visible rather than skipped |
| **I3 role check** (condition 9) | Bootstrap, migrate, `worker-role.sql` pass in the order of §7.2 from the migrate image; the same run **fails** when the database is mutated in each of the ten ways listed in the matrix §7.2 | uses the real `psql` command line |
| **I4 network and rotation** (condition 10) | With `pg_hba` as §7.1 on a private network: the worker's role is refused from the API's container and the app's role from the worker's, and each is accepted from its own; the rotation drill of §7.4 (worker, app, migrator) | |
| **I5 backup and restore** | §8.4(a): base backup + WAL, restore to a timestamp, integrity checks, bootstrap and role check after the restore, a time budget | synthetic data only |
| **I6 alert rules** | The alert rules parse and fire against a synthetic stream (including M3's join of the signal and the 500s) | tool depends on the monitoring choice (Q-L1) |
| **I7 proxy** | `caddy validate` (or `nginx -t`) on the production file; the webhook route allows a listed test source and 404s an unlisted one; 64 KiB limit; **no client address or user agent in the proxy's log**; `x-request-id` from the response is logged; the production allowlist equals the three documented addresses; an explorer path is refused | uses a private Docker network with fixed addresses to simulate sources |
| **I8 migration compatibility** | §11.4: the previous release's tests pass against the new schema | needs a previous release; skipped, and said so, until there is one |
| **I9 runbook lint** | Every runbook the plan lists exists, has the sections the template requires (steps, expected output, stop condition, contacts), and every command it names that is a repository script actually exists | catches a runbook that drifts from the code |
| **I10 secret scan** | The existing `secrets` job, unchanged, scans the history including the new files | |

**What CI cannot prove**, said once so it is not forgotten: that a real host's accounts and firewall match the contract; that the people named will answer a page; that a vendor's failover meets 5 minutes; the real RPO and RTO; and anything about DNS. Those are the rehearsals and drills of §8.4(b), §9.4, §11.4 and §15, each recorded as evidence from the real environment.

### 13.3 Where local checks are allowed

Minor checks only, in a container, while writing: `docker compose config`, `caddy validate`, `shellcheck`, a Markdown link check. Nothing a reviewer relies on is established on a laptop [E: lane rule 3].

## 14. Decommissioning TransactPay (P9 condition 12; owner Q7)

**Nothing in this section is done by the lane unaided.** Revoking a key and closing an account are actions at TransactPay and in secret stores the lane has no access to, and several are the owner's. The lane writes the checklist, checks the repository half, and records the evidence people bring back. Status today: the code path is removed (P9 revision 8); **no live TransactPay key is known to have been revoked and none is known to be live** [V: the P9 plan lists condition 12 as open].

| Step | Who | Evidence kept |
|---|---|---|
| 1. **Inventory every place a TransactPay credential could be**: the legacy server's environment files and PM2 settings, `apps/api/.env.prod` and any other local environment file on the project lead's or the owner's machine, GitHub repository and organisation secrets, CI variables, the old VPS's shell history and backups, password managers, anyone's notes, and **the git history of both repositories** (the quarantined legacy tree was imported with a "clean" history, ADR-12/13, but the original `mayowae/Alphaweb` history contained keys: RECOVERY_BASELINE) | project lead and owner | the list, with "checked / not present / present, to revoke" per place; **no value is copied into any document** |
| 2. **Look inside the unread local file**: whether `apps/api/.env.prod` holds a TransactPay key (P9 condition 12 says it may). The lane did not and will not read it; the person who owns the file answers yes or no | project lead | the answer, not the key |
| 3. **Revoke** each key at TransactPay's dashboard or by their support, and record the time | owner (holds the account) | TransactPay's confirmation, redacted |
| 4. **Close the old virtual accounts** (owner Q7: ask TransactPay to close all before the relationship ends). Recorded elsewhere: about 197 fake-signup accounts (BR-2.4) and the 4 verified test merchants' accounts (OPEN-14) | owner with TransactPay | their written confirmation |
| 5. **Confirm nothing still calls TransactPay**: the legacy server stays frozen (no outbound calls expected); a final search of outbound traffic logs, if any exist, for `transactpay`, and the proxy and firewall's egress rules do not allow it from the new hosts | project lead | the result |
| 6. **Repository half (the lane's):** no `apps/api/src` file names it; the remaining mentions are the accepted contract exception, one test and the two payments migrations (F11) and are left as history; the rotation list in `TARGET_ARCHITECTURE` §22 is corrected; a CI check (inside I9) fails if a new file outside `legacy/` and `docs/` mentions a TransactPay credential variable name | lane | the commit and the CI result |
| 7. **Close condition 12** in the P9 plan only when steps 1–5 are done; the lane sends the evidence list to the P9 lane and the project lead; **P15 does not mark P9's condition closed** | project lead | the P9 plan's own entry |

Closing the accounts must not precede step 3, since a closed account's key might still authenticate for other calls; revocation first. The dates of both steps are recorded against the cutover (§15) because **the legacy system, frozen, would fail at TransactPay once its keys are revoked, which is the intended end state** [E: TARGET_ARCHITECTURE §27, "harmless while frozen"].

## 15. DNS cutover and legacy decommissioning (gated)

**Every step in this section is a production or third-party action and is gated: none is taken without a separate, written approval for that step (E19).** The lane writes the plan and the runbooks (`CUTOVER.md`, `LEGACY_DECOMMISSION.md`) and rehearses what can be rehearsed on staging. The people who act are the project lead and the owner, who holds the registrar (Namecheap, TARGET_ARCHITECTURE §29).

### 15.1 Preconditions for the cutover (all must be true and recorded)

1. P14 closed: the BR traceability report complete, the security review done (it must include this lane's infrastructure) and **the owner has signed UAT** [E: RESTRUCTURING_MAP P14].
2. Production exists and has been proved by the lane's rehearsals: the release pipeline (§11), a **rollback rehearsal** passed, the **restore drill** passed with measured RPO and RTO within the owner's 5 minutes and 1 hour (§8.4b), every alert fired once (§9.4), the key-rotation drill done (§7.4).
3. Conditions 9 and 10 of P9 are met in production: the bootstrap and `worker-role.sql` outputs recorded, the separation test of §5 passed in the production topology.
4. **Paystack:** the live account approved, custody confirmed in writing with Paystack and a lawyer (P9 cond. 11), Paystack's category and customer requirements settled (cond. 3), the webhook URL and signing secret set, the allowlist re-read against Paystack's current documentation (§10.2). **Wallet creation and payouts remain off until their own gates** (E17): the cutover does not switch them on.
5. TransactPay keys revoked (§14 step 3).
6. The first-use obligations of earlier phases: the audit-purge operator machine and the hardware rehearsal of the report handover done (P5 closure note: required before the first real handover).
7. **Go/no-go meeting recorded** with the owner and the project lead, naming the cutover window and the person who runs each step.

### 15.2 What the cutover is [E18, R]

Because nothing is live (BR-1.1, 1.2) and there is **no data migration** (§25), the cutover is the switch of names and the end of the old system, not a data move.

1. **A week or more before:** lower the TTL on the records to be changed to a short value (for example 300 seconds), so a switch and a switch back are fast. Done by the owner at the registrar's DNS panel; the lane supplies the exact records.
2. **Window:** announce to the (very few, since nothing is live) users; place the old site in its frozen/maintenance state.
3. **Point `alphakolect.com` and `api.alphakolect.com`** (OPEN-17) at the new proxy's address; **do not touch** the records that belong to mail and to the other clients' sites (§15.3).
4. Wait for certificate issue on the new proxy (it needs the DNS to resolve to it; staging proves the process, but a first issue in production is a real event); verify with the smoke checks of §11.3.
5. **Hold** for a stated period with the old system still intact but unused.
6. **Rollback until step 7:** put the old records back (fast, because of the short TTL). The old system's state is unchanged, since it was frozen, not modified. **After real customer money has entered the new system, rolling the names back would hide that money from the people who hold it**; so the plan says, in the runbook, that after the first real deposit a rollback is an incident decision by the project lead and the owner, not a switch. [R]
7. After the hold, **end of cutover**: raise the TTL back to normal; the legacy decommission (below) becomes possible.

### 15.3 Email and the other tenants of the old host

The owner's sender domain `paxalphaltd.com` and the platform's own mail (verification and reset messages, ADR-14 D1) depend on the SMTP provider and on **SPF, DKIM and DMARC records** that must be correct before the first real message. The old host also serves **other clients' websites and mail** (OPEN-18, "out of scope; not migrated"). Therefore:

- No DNS record outside AlphaKolect's own names is changed by the lane. An inventory of the zone (every record, who uses it) is made **first**, by the owner at the registrar, and the cutover changes only named records.
- The old VPS **is not switched off** by this plan, since other clients use it. Only AlphaKolect's components are removed from it, and only when the owner has settled OPEN-18's scope [Q-O7].
- Whether the new system's mail is sent from a new domain or the owner's existing one, and who sets up the DNS records for it, is a [Q-O8]; this plan assumes the SMTP provider's own records are added to the AlphaKolect domain and not to `paxalphaltd.com`'s zone. [A]

### 15.4 Decommissioning the legacy system

Order, each step separately approved and recorded:

1. **Before touching anything:** a final **backup of the legacy database and application files**, stored encrypted with the owner, and a written list of what it contains. It is expected to hold the records behind the roughly 197 fake-signup virtual accounts and the four verified test merchants (§25 step 5; BR-2.4, OPEN-14) [A: not inspected], and the old checkout has a `backups/` directory that may hold database or mailbox archives and whose web exposure was an open item in the recovery baseline (`RECOVERY_BASELINE.md`, open item 2) [V that the item is open]. **How long that backup is kept, and who may read it, is a [Q-O9]**; no deletion before the owner answers.
2. Stop and disable the PM2 processes `alphaweb-backend` and `alphaweb-frontend` (RECOVERY_BASELINE) [V], keeping them stoppable and restorable until the hold ends.
3. Remove AlphaKolect's Nginx sites and any scheduled jobs; leave other clients' sites untouched [Q-O7].
4. Revoke every remaining credential the legacy system held: database passwords, JWT secret, mail credentials, GitHub deploy keys, SSH keys of people who no longer need access; confirm the security track's SEC items are closed.
5. **Legacy code:** `legacy/` stays in this repository as the behavioural reference until the new system "has run in production for an agreed period" (§26 step 5); that period is a [Q-L9]. **The git-history purge** of secrets and PII (§26 step 4) is **its own owner-coordinated step**: it rewrites history and force-pushes, which the lane does not do, and which would invalidate every open pull request, including this one. It is listed here so it is not forgotten and is **not** part of P15's technical completion.
6. Record the date, the person, the evidence and the state of each item in `LEGACY_DECOMMISSION.md`.

### 15.5 What is in the lane's hands and what is not

The lane can finish: the runbooks, the rehearsed steps on staging and the checklists. It cannot: change a DNS record, stop a process on the old host, revoke a key at a third party or delete anything there. P15 is **technically complete** when the runbooks and rehearsals are accepted by the reviewer; the **release** (cutover and decommission) is complete only when each approved step above has its recorded evidence.

## 16. The work breakdown: stages, steps and acceptance criteria

Three kinds of stage, in the lane's own terms: **R** (repository only, proved in GitHub Actions on this pull request; can begin when the reviewer approves this plan and the project lead authorises implementation); **S** (needs a non-production environment or a third party; gated on the named question); **G** (production or irreversible; separately approved). Every step is a small commit or a few.

### Stage R: repository-side, CI-proved

| Step | What | Acceptance criterion (all read from the CI result on the exact head) | Depends on |
|---|---|---|---|
| **P15-R1** | `.dockerignore`, the multi-stage Dockerfile with `api`, `worker`, `migrate` targets, hardening of §6.2 | I1 green: images build, non-root, read-only root, no `.env*` / `legacy` / tests / dev dependencies, marker secret absent from layers | none |
| **P15-R2** | **Worker-specific configuration** (§5.3) in `config.ts` / `worker.ts`, with its tests; agreed with the P9 lane first | Unit tests: the worker starts with only its own variables, refuses an API secret in production, the API's behaviour unchanged; the full existing suite stays green | R1; **P9 lane agreement**; reviewer approval of this plan |
| **P15-R3** | Per-service allowed-names lists and the deploy-time name check (§6.3, §11.2) | A test fails when a name is outside a service's list or when a value would be printed | R2 |
| **P15-R4** | The test compose: API + worker + Postgres with `pg_hba`, a probe container (§5, §7.1) | **I2** and **I4** green, including the mutation cases and the rotation drill | R1–R3 |
| **P15-R5** | `I3` role-check job in the release image's order | I3 green incl. the four mutations | R1 |
| **P15-R6** | Proxy file (Caddy) with the webhook allowlist and no-address logging (§10) | **I7** green: listed source passes, unlisted 404, 64 KiB limit, no address / user agent in the log, `x-request-id` logged, the allowlist equals the three documented addresses | none |
| **P15-R7** | Backup scripts and the synthetic restore job (§8) | **I5** green with a recorded time | R5 |
| **P15-R8** | Alert rules as files, and the Sentry no-IP/no-user-agent test (§9) | **I6** green; the Sentry payload test green | tool choice (Q-L1) for I6; **R8a** below for M4/M5 |
| **P15-R8a** | The worker heartbeat and the counts-only function (§9.1 M4, M5), **if the reviewer and the P9 lane accept them** | the function's privilege test; no new table privilege; the worker role check (`worker-role.sql`) still passes | **P9 lane**; Q-L2 |
| **P15-R9** | Event retention: the migration, the function, the worker pass and the tests of §12.4 | the §12.4 tests green; `worker-role.sql` still passes; the migration carries a forward-compatibility note | **Q-O5 answered**; P9 lane |
| **P15-R10** | Release pipeline workflow (`release.yml`): build, scan, SBOM, push by SHA (pushing to a registry on `main` only, with the registry credential held as a repository secret that **the project lead creates**) | a dry-run on this pull request that builds and stops before the push; the first real push happens on `main` after merge, by someone with authority, **not claimed here** | R1; Q-L1 (registry) |
| **P15-R11** | Migration-compatibility job (§11.4) | **I8** green once a previous release exists | first release |
| **P15-R12** | The runbooks of §11.6, and **I9** to lint them | I9 green; each runbook has steps, expected output, stop condition and contacts | all above for content |
| **P15-R13** | Documentation corrections the lane owns: `TARGET_ARCHITECTURE` §22 (rotation list), §23 (as built), and a note listing §12/§20/§21/§24/§29 to P9 (F5) | the commits; a reviewer reads them | none |
| **P15-R14** | The hostile suite of §21 (jobs I11–I13 and the extensions to I2–I7), written to be **green on the exact head** or recorded as a finding in §21.9, never weakened | Every §21 scenario owned by P15 has a CI job; the run id and head SHA are entered in §21.8; failures are findings with an owner | R1–R7 |

### Stage S: non-production environments

| Step | What | Acceptance criterion | Gate |
|---|---|---|---|
| **P15-S1** | Staging environment up with the host adapter (§6, §13) | Staging reachable; the release pipeline deploys the same digests; conditions 9 and 10 procedures run and recorded; TLS issued | Q-L1 (hosting), Q-O6 (staging name), the project lead's authorisation |
| **P15-S2** | **Rollback rehearsal** (§11.4) | Release N, then N+1 with a failing smoke check, restored by rollback; times recorded; evidence stored | S1 |
| **P15-S3** | **Restore drill** (§8.4b) and **a failover drill** (§8.7) | RPO and RTO measured and within 5 min and 1 h; evidence stored | S1 |
| **P15-S4** | **Every alert fired once** (§9.4) | one record per alert showing a named person received it | S1, Q-O4 (who is paged) |
| **P15-S5** | Worker-role separation proof in the staging topology (condition 10, real host) | I2/I4's checks repeated by the deploy's own verifier; the output recorded | S1 |
| **P15-S6** | **Key-rotation drill** on staging (§7.4) | each rotation done with no service interruption beyond the stated one | S1 |
| **P15-S7** | **Paystack test-mode round trip** via the proxy's webhook route on staging | a notification from the demo bank app reaches the API through the allowlist, is verified and confirmed, and credits (the P9 §16.12 D2 steps, with the proxy rather than a tunnel) | P9 closure roadmap; the Paystack sandbox; the lane does **not** switch on wallet creation or payouts |

### Stage G: production and cutover (each step separately approved)

| Step | What | Gate |
|---|---|---|
| **P15-G1** | Production environment built and its conditions-9 and -10 evidence recorded | approval; Q-L1; Q-O1 (cost); data-location answer |
| **P15-G2** | The same drills as S2–S4, **in production**, before any real money | approval |
| **P15-G3** | TransactPay decommissioning (§14) | owner and project lead |
| **P15-G4** | DNS cutover (§15.2) | go/no-go record; all §15.1 preconditions |
| **P15-G5** | Legacy decommissioning (§15.4) | owner (data disposition, OPEN-18) |
| **P15-G6** | First live-money use | **not P15's.** It is the end of P9's §16.4 gates, P14, and the owner's decision; P15 supplies conditions 9, 10 and 12 and the proxy |

### Exit criteria for P15 ("technically complete")

All of stage R and S accepted by the independent reviewer; every runbook present and rehearsed where a rehearsal is possible; P5's six obligations met and their evidence listed one by one (a traceability table is added to this plan at that point); conditions 9 and 10 proved in CI **and** in the staging topology; the proxy allowlist and the retention rule built and tested. Stage G is the **release**, reported separately.

## 17. Dependencies and cross-lane interfaces

| Lane or party | What P15 needs or gives | Pinned or named | Status |
|---|---|---|---|
| **P9 (payments)** | P15 builds on its branch. It needs the worker, its role and its configuration unchanged under it, or told of any change. P15 **proposes three P9-area changes**: the worker-specific configuration (§5.3), a worker heartbeat and a counts-only function (§9.1), the event-redaction function (§12). P15 gives conditions 7 (proxy), 9, 10, 12 and the retention rule back for P9's checklist | **`7a80448022bd88d4c34d99645b4066f0b18aaf9d`** (`feat/p9-paystack`) | P9 open; closure roadmap §16.12–16.14; D2a–D2c still to run |
| **P10 (billing)** | Will add payouts, VA-to-wallet transfers and probably more worker functions and jobs; every function added to `alphakolect_worker` must keep `worker-role.sql` green. P10's plan must be redone for Paystack (P9 §16.6) | none yet (its branch is `feat/p10-billing`, not read) | not read; **the lane has not seen P10's current plan** |
| **P11 (loans, investments)** | May add scheduled work; any job must run through the worker and the same separation | not read | not read |
| **P12 (notifications, documents, KYC, support)** | The outbox relay sends email, so the worker would then need `SMTP_URL`; **object storage for documents** needs credentials and a backup rule P15 has not designed (§18 R-9); the scheduled purge job decision (F2) | not read | the worker's schema is extended by that lane through a reviewed change (§5.3 rule 5) |
| **P13 (frontend)** | The web image (a `web` target), its domain and headers; the web's CDN question (§10.2) | not read | P15 leaves a place for the target and the proxy route |
| **P14 (integration, UAT, security review)** | UAT needs staging (S1); the security review must include this lane's infrastructure; the BR traceability report | not read | P15 supplies staging and the evidence |
| **P5 (authorization, audit)** | The six obligations (E12) and `AUDIT_PURGE.md`'s constraints (F2, F3) | P5 closed 23 October 2026 (map addendum); its pull request awaits the owner's merge [user-reported, not re-checked here] | the obligations are inputs, not open questions |
| **Owner** | Hosting cost, retention figure, alert recipients, DNS access, legacy data, OPEN-18 | — | `P15_OWNER_INFRASTRUCTURE.md` |
| **Paystack** | Whether the secret key can be scoped (Q-P1); the current webhook addresses; custody and category (P9) | — | open |
| **A host vendor** | Hosting, managed Postgres, registry, secret store, monitoring | — | not chosen |

**Rule for shared changes** (lane file, rule 5): the three P9-area changes and every new worker function are **reviewed before they are integrated**, as proposals in writing to the P9 lane, with the exact SQL and tests; P15 does not write into P9's files on its own judgement.

## 18. Assumptions, questions and risks

### 18.1 Assumptions [A], any of which the reviewer may reject

| # | Assumption | Where used |
|---|---|---|
| A1 | The host can filter outbound traffic per container, so the worker's egress can be limited to the database and Paystack | §5.2 |
| A2 | The registry is GitHub Container Registry | §6.2 |
| A3 | Caddy rather than nginx | §10.1 |
| A4 | No CDN sits in front of the API host | §10.2 |
| A5 | Paystack's three addresses are still the documented sources at go-live | §10.2 |
| A6 | A 90-day body-and-header retention after processing | §12 |
| A7 | The sender's account details appear in the stored notification body (Paystack's documented shape, unobserved) | §12.1 |
| A8 | One managed PostgreSQL with HA and PITR meets the RPO and RTO and allows the role bootstrap | §6.1 |
| A9 | The legacy database holds the ~197 fake-signup records and four test merchants' records | §15.4 |
| A10 | The SMTP provider's DNS records go on the AlphaKolect domain, not the owner's `paxalphaltd.com` zone | §15.3 |
| A11 | The nightly projection check exists (P6 area) and its result can be read | §9.1 M7 |
| A12 | The API logs the failed-login and signup events under names that a rule can match | §9.1 M10 |

### 18.2 Questions: for the project lead (L), the owner (O), or a third party (P)

| # | To | Question | Needed by |
|---|---|---|---|
| **Q-L1** | L (then O for cost) | Which hosting model: Option A (VMs plus managed HA Postgres), B or C of §6.1; which vendor; which registry, secret store and monitoring tool; where the data may sit | S1 |
| **Q-L2** | L, P9 lane | May P15 propose a worker heartbeat and a counts-only monitoring function (§9.1)? Or should alerts rely on logs alone? | R8a |
| **Q-L3** | L | Confirm that the monthly purge stays on the operator machine and P15 builds only reminders and alerts (§9.3, F2) | R8 |
| **Q-L4** | L, P3 lane | Is there a way to re-encrypt stored MFA secrets under a new key? None was found in `apps/api/scripts` | §7.4 drill |
| **Q-L5** | L | How often is Paystack's address list re-read, and who? | R6, G4 |
| **Q-L6** | L | Is DDoS protection needed at launch, given that the proxy keeps no client addresses? | after launch |
| **Q-L7** | L | Is one synthetic monitoring account acceptable in production for smoke checks? | §11.3 |
| **Q-L8** | L | The event redaction by the worker's loop or by a separate scheduled job (§12.3)? | R9 |
| **Q-L9** | L | The agreed period of production use before `legacy/` is deleted | G5 |
| **Q-O1** | O | The monthly cost range you accept for hosting and the managed database | S1 |
| **Q-O2** | O | Must the data stay in Nigeria, or any named place? | S1 |
| **Q-O3** | O | The privacy notice's wording about backups (deleted from live data at once, from backups within 35 days) | before the first user |
| **Q-O4** | O | Who is paged, by which channels, and who is the second contact | S4 |
| **Q-O5** | O | The retention of a stored payment notification's contents: 90 days after processing, or another figure | R9 |
| **Q-O6** | O | The name staging is reached at | S1 |
| **Q-O7** | O | What happens to the other clients' sites and mail on the old VPS (OPEN-18) | G5 |
| **Q-O8** | O | Which domain AlphaKolect's email is sent from, and who edits the DNS for it | G4 |
| **Q-O9** | O | How long the final backup of the legacy system is kept and who may read it | G5 |
| **Q-P1** | P (Paystack) | Can a secret key be limited (to an address, to non-payout use)? Which are the current webhook source addresses, including IPv6? | R2 follow-up, G4 |

The owner's questions are put in **plain language, with tick boxes, in `docs/business/P15_OWNER_INFRASTRUCTURE.md`**, written now and left unanswered, as the standing rule requires. The project lead's are in this table; the lane takes the recommended option only where the project lead's standing instruction says to (decisions that would go to the lead), and **records each such choice**; it picks none of the owner's.

### 18.3 Risks

| # | Risk | Effect | What reduces it |
|---|---|---|---|
| R-1 | F1 stays unfixed: the worker runs with the API's keys | A compromise of the worker exposes sessions and MFA | R2, I2 expected-to-fail until fixed |
| R-2 | The worker's database role can fabricate a confirmed credit to any wallet (P9's own words) | Theft by whoever holds it | separation, short rotation, network limit, alert on reconciliation difference; payouts off |
| R-3 | Managed Postgres cannot run `roles.sql` | The role model changes | decided before S1; tested against a plain Postgres first |
| R-4 | The 5-minute RPO is not met in practice | A condition of the owner's rule for audit failure is broken | the drill measures; if it fails, the audit rule is revisited by the owner, not hidden |
| R-5 | A restore resurrects purged entries (F3) | Privacy rule broken | §8.5 |
| R-6 | The allowlist blocks real notifications (CDN, an address change) | Deposits not credited by notification; found later by the balance difference | monitor M14; the reconciler; the runbook |
| R-7 | The proxy's no-address logging hides an attack's source | Slower incident response | accepted by the owner's rule (E12d); the API's own audit keeps what the privacy policy allows |
| R-8 | A forward-only migration breaks the previous release (rollback "by tag") | Rollback fails | §11.4 rule; I8; planned-downtime path |
| R-9 | **Object storage for documents (P12) has no backup rule** | KYC and loan documents unrecoverable or over-retained | P12 and P15 decide together; flagged, not designed here |
| R-10 | Lanes P10–P13 add worker functions, secrets and services without telling P15 | The separation erodes | §17 rule; I2 and the allowed-names lists fail the build |
| R-11 | The reviewer's verdict or the P9 branch moves under this plan | stale plan | the baseline is re-pinned by a commit (§2) |
| R-12 | A `legacy/` secret or a TransactPay key remains in a place nobody listed | A live key outlives the decommission | §14 inventory; gitleaks history scan stays on |
| R-13 | Hosting cost exceeds what the owner accepts | Option A is not affordable | Q-O1 answered before S1; B changes the owner's recovery condition, so only the owner may choose it |

## 19. For the reviewer

**What is asked:** a verdict on this plan, in particular on: (1) F1 and the proposal to give the worker its own configuration before any container is built; (2) the reading of condition 10 as a two-way separation (§5.1); (3) the hosting options and the recovery targets they must meet (§6.1), since the owner's condition constrains the choice; (4) the retention rule and the choice to redact rather than delete (§12); (5) the reconciliation of F2 (the purge stays on the operator machine); (6) the proxy design and the no-address logging next to an address allowlist (§10); (7) the gating of stage G; and (8) the three proposed changes to P9-owned files and the rule for making them (§17).

**What is not claimed:** that any container exists; that any proof in §13 has run; that any host, key, backup, alert or DNS record exists; that any P9 condition has moved. CI on the pull request's head at the time of writing passed on documentation-only changes and proves nothing about infrastructure (§2).

**What the lane will do next, on approval:** start P15-R1, R6 and R12's skeletons (no P9-file changes), send the three P9-area proposals to the P9 lane in writing, and stop again at the first point that needs Q-L1.

**Revision log**

| Rev | Date | Change |
|---|---|---|
| 5 | 2026-11-30 | Applies the 30 November verdict: the WAT functions corrected to P10 revision 9 (no PUBLIC, invoker, volatility), the `jobs.enqueue_event` contract written for P12 to confirm (matrix §4C), one missing line per item, pins by path and last-change commit |
| 6 | 2026-11-30 | Applies the way-forward (`CROSS_PHASE_DECISIONS.md` §12 at `0d0341f`): matrix §4C replaced with P12's current contract; P12's function rows and the X-06 conflict; fifteen explicit present or MISSING lines; ten mutation tests; the pooler mode and startup identity checks; pins refreshed; decisions P15 needs |
| 4 | 2026-11-29 | Applies the reviewer's verdict (`CROSS_PHASE_DECISIONS.md` §10 at `cc71cea`): CF-15 direct `kyc.*` grants removed from the matrix and the call chain recorded; the matrix stated incomplete; the WAT functions' PUBLIC EXECUTE conflict recorded for a decision in the matrix; CF-13 pin table; P14's H-33 added as row H-B6 and as a condition |
| 3 | 2026-11-29 | Applies the cross-phase decisions (`CROSS_PHASE_DECISIONS.md` at `3965061`): D-11 integration proposal rewritten as a later, parent-owned step; D-01 billing limit temporary and per workload; D-02 and D-07 role and runtime matrix written (`P15_ROLE_RUNTIME_MATRIX.md`), role name not approved; D-10 restore and replay procedure (§8.9); pin record and no re-pin (§2); HV-6 |
| 2 | 2026-11-28 | Adds §20 (dependency classification, integration proposal, worker ownership, shared services) and §21 (hostile validation) at the parent's and reviewer's request; amends M11 ownership and adds M15 |
| 1 | 2026-11-28 | First complete draft, written from the recovery of §2 at P9 `7a80448` and this branch at `3957d98` |

## 20. Cross-phase dependencies, worker ownership and shared services (revision 2)

Added at the parent's and reviewer's request (28 November 2026). §17 listed the lanes; this section classifies each dependency and states the architecture assumptions a cross-phase review needs. Pinning a SHA records which version the plan relies on; it does **not** put that code on this branch (this branch holds P9's code at `7a80448` and nothing from P10–P14).

### 20.1 Dependency classification

"Planning-only" means the plan reads the other lane's document to avoid contradicting it; no code of that lane is needed to do P15 stage R. "Implementation-required" means P15's build, test or release needs that lane's **code** to exist in the tree it builds from.

| Dependency | Read at (SHA) | Class | Exactly what is needed | Present on this branch? |
|---|---|---|---|---|
| P9 worker entry point, loop, tasks, config, the four roles, `roles.sql`, `worker-role.sql`, the migrations, the webhook route | `7a80448022bd88d4c34d99645b4066f0b18aaf9d` (`feat/p9-paystack`) | **Implementation-required** (images, I2–I5, I7, I11–I13 run it) | Those files unchanged, or P9 telling P15 of any change | **Yes**, it is this branch's base [V] |
| P5 audit module, its signals and `audit:purge` | in the P9 base (`apps/api/src/modules/audit/audit-log.ts` read at `7a80448`) | Implementation-required (alerts M3, the purge reminder) | the signal names | Yes [V] |
| P9 closure state: conditions 3, 8, 11, 13; D2a–D2c | P9 plan at `7a80448` | **Planning-only** | nothing in code; they gate stage G, not R or S | n/a |
| P10 billing (billing worker tasks, `BILLING_CHARGES`, payouts, clock allowance) | `feat/p10-billing-paystack` `ee42e1d7b7ac629bde6c13a0d86dae0339645a2b` (plan only; `feat/p10-billing` `11ea6b4` is the older TransactPay plan, treated as superseded) [V that both branches exist] | **Planning-only now; implementation-required from stage S1** (staging must run billing to be rehearsed) | the billing tasks, their `alphakolect_worker` grants, the setting names | **No** |
| P11 loans and investments (investment maturity by the worker) | `feat/p11-loans-investments` `7a785327c72407ff4ed9436e883950d3cce248b8` (plan) | Planning-only now; implementation-required at S1 if its worker task ships | the maturity task and its function grant | **No** |
| P12 platform services (outbox relay, scheduler, object storage, KYC documents, purge reminders) | `feat/p12-platform-services` `40350f270ff8a67d0e5cd49f951b4c2ed174e743` (plan) | Planning-only now; **implementation-required for the worker's final shape (§5.3 rule 5), the object-storage backup rule and the alert logic** | its worker duties, `SMTP_URL` use, storage credentials, MinIO service, scheduler | **No** |
| P13 web | `feat/p13-frontend` `109e1b79855aa0a259cf9663d762a6387ccd2682` (plan) | Planning-only now; implementation-required for the `web` image target at S1 | the web build output and its start command | **No** |
| P14 validation | `feat/p14-validation` `d51574f` (not read beyond its existence) | Planning-only: the security review takes this plan's infrastructure as input; UAT needs staging | none | **No** |

### 20.2 Integration strategy (rewritten for decision D-11; a later step, not now)

1. **Stage R needs only P9's code**, so it proceeds on this branch as it is. R1–R7, R9 (after P9 agreement), R12 and the hostile suite of §21 touch no other lane's code.
2. **The integration branch is the parent's and is not created now (D-11).** It is made only when the first implementation units are ready, from `main`, merging reviewed phase heads in the dependency order of `CROSS_PHASE_DECISIONS.md` §4 and recording every integrated SHA. Phase branches and PR bases do not change. It is for integration testing only and **authorises no merge, deployment or provider action**. P15 plays no part in it until then.
3. **Stage S (staging) is the later step that depends on it:** staging needs P9 to P13 running together. When the parent has such a branch, P15 builds staging images from it and re-pins this plan's baseline to a head the reviewer has seen, by a commit that says so. Until then nothing in this plan assumes the branch exists.
4. **A lane that adds a worker duty registers it** in `infrastructure/worker-duties.md` and in the role and runtime matrix (`P15_ROLE_RUNTIME_MATRIX.md`); no lane grants EXECUTE to `alphakolect_worker` or any new role in its plan until that matrix is approved (D-07). I2 and the deploy name check read both.

### 20.3 Worker ownership and deployment assumptions

What the plans say today [V from the three plans]: every lane adds its duties to **one** worker entry point, `apps/api/src/worker.ts`, connecting as **one** role, `alphakolect_worker` (P9-1, P9-10; P12 E3 and §4.1 grant its relay functions to the same role). P10 states that P15 runs **one billing worker process at a time** (its §6; also line 711: "so two processes' rows never interleave"). P9 states several workers may run, with leases.

| Question | Today's assumption | This lane's position |
|---|---|---|
| Who owns the worker's **code** | P9 for the loop and the payments tasks; P10, P11, P12 for the duties they add | unchanged; P15 owns none of it |
| Who owns the **runtime** (image, instances, restart policy, secrets, network, deployment) | nobody has been named | **P15**, entirely |
| Single runtime or several | One, by accumulation | **Two runtimes from one image, with two roles: approved as a principle (D-02); the role name is not.** The shape: A *payments* runtime: P9, P10's charges, P11's maturity posting (anything that talks to Paystack or posts money), holding the Paystack key and role `alphakolect_worker`. A *platform* runtime: P12's outbox and email relay, the scheduler's reminders, orphan expiry and retention tasks, holding `SMTP_URL` and any storage credential, with a **new** role (name **not approved**: `<platform-role>` in the matrix; `alphakolect_jobs` was only a suggestion) that has no payments functions. Reason: one process holding the Paystack key, the SMTP credential and a storage credential, plus a role that can fabricate a confirmed credit, is the widest credential in the system; the split costs one role, one env file and one container |
| Credentials per role | one database credential for everything | `alphakolect_worker`: payments runtime only. The platform role (not yet named): platform runtime only. Neither is in the API's container, the API's `DATABASE_URL` is in neither. Each has its own rotation (§7.4) |
| Instances | P9: any number; P10: exactly one at a time | **Temporary, per workload (D-01):** the *billing* workload is deployed as one instance, and its releases stop the old before starting the new, as a precaution only. There is no universal "exactly one worker" rule. **This ends when P10 demonstrates overlap safety in CI** (different workers on different jobs; two on one job; duplicate delivery; retry after an interrupted run; termination mid-process; two attempts on one subscription and period), and P15 then removes the limit by a reviewed change. P9's own tasks are lease-claimed and are not limited. The platform runtime may have two |
| Clock | P10 compares our clock with Paystack's and allows K = 5 minutes | hosts run a time-sync service, and an alert fires on skew (new alert **M15**, below) |
| Deployment order | not stated by P10/P12 | migrate, API, then runtimes (§11.1); a lane's migration must keep the previous runtime working (§11.4) |

The split is a **change to P12's plan** (its grants name `alphakolect_worker`) and to `roles.sql` (a P9-area shared file); P15 owns the **role and runtime matrix** (`P15_ROLE_RUNTIME_MATRIX.md`) that fixes it with P9, and the role's name stays open (**Q-L10**). Until decided, this plan's single-runtime tests (§5, I2) are written so they pass with either shape, and §5.3's worker schema becomes "one schema per runtime".

### 20.4 Infrastructure objects this lane owns

Production, staging and CI compose files; the Dockerfile (all targets, including P13's `web` and any runtime); the registry and release pipeline; the proxy and its certificates; the database host or service, `pg_hba`/network rules, backups, WAL archive, restore tooling and drills; the secret store, per-service env files and the allowed-names lists; the deploy tool and host access; monitoring, uptime checks, the alert transport and the on-call list; log collection and its redaction rules; host time sync; DNS records for AlphaKolect's names (executed by the owner); the object-storage *deployment, access policy and backup* (the bucket's creation and credentials; P12 states that P15 deploys them); the decommissioning of TransactPay and the legacy system (checklists).

### 20.5 Shared services this lane could duplicate, and the single owner of each

| Service | Risk of duplication | Owner | The other lanes' part |
|---|---|---|---|
| **Alert transport and on-call list** | P10 and P12 each describe alerts | **P15** (one channel, one escalation) | each lane defines its **signals and thresholds** and supplies the runbook line (§9.2 rule 4) |
| **Purge reminders (M11)** | P12 builds the reminder and its two alerts (its §4.7); §9.3 of this plan also described them | **P12 builds the logic**; P15 supplies the transport only. §9.3 and M11 are amended by this section: P15 builds **no** second reminder | P12 |
| **Scheduler** | P12 builds one; P15 must not add cron containers | **P12** (inside the platform runtime) | P15 only runs the runtime |
| **Retention passes** | P12 deletes outbox rows after 30 days (D11); P15 redacts `provider_events` (§12) | each owns its own table's rule; the **mechanism** (a bounded, counted pass in a worker) is P12's pattern. The event redaction runs in the payments runtime (the table is the payments schema's), or in P12's scheduler if the project lead prefers (Q-L8) | |
| **Object storage** | P12 puts MinIO in compose and CI; P15 deploys the real bucket | P12: the code, the dev/CI stand-in. **P15: production and staging buckets, credentials, access policy, backup** | |
| **Dockerfile and image build** | P13 may add its own for the web | **P15**; P13 supplies the build and start commands | |
| **Compose file** | P12 adds MinIO to `infrastructure/compose.yaml` | one file, edited by each lane for its own service; P15 owns the production variants | |
| **Email sending** | P12's adapter; the SMTP account and DNS (SPF/DKIM/DMARC) are the owner's, deployed by P15 | P12 code; P15 deployment | |
| **Secrets store** | each lane could invent its own | **P15** | each lane lists its variable **names** in `worker-duties.md` or the API's list |
| **Error tracking** | each runtime could configure Sentry differently | **P15** configures once (no IP, no user agent, E12c) | |
| **Time sync / clock** | P10's clock rule | **P15** | P10 |

### 20.6 Recovery (the cross-phase view)

- **Worker down while a notification arrives:** the API, not the worker, receives and stores it (`store_event`, P9-10), so a stopped worker loses nothing; the payments runtime catches up from the rows, which are leased. If the **API or database** is down at that moment, Paystack must retry; whether and for how long it retries is **not verified** [A: to be read from Paystack's documentation before the first live use; Q-P1]. The balance difference found by the reconciler is the backstop (P9 §3.6, with the settlement caveat P9-35).
- **Database failover:** both runtimes and the API must reconnect without a person. Not yet verified in code; tested in §21 (H-W4).
- **Restore:** the order of §8.5 holds for every lane's schemas, including `jobs` (P12): a restored outbox may re-send emails that were already sent; P12 must make the relay idempotent by `dedupe_key` so a restore does not duplicate sends [dependency on P12; flagged in its plan lane].
- **Object storage:** has no backup rule yet (R-9 of §18); proposal in §21 (H-B6).

## 21. Hostile validation (revision 2)

**Rules for this section.** Every row is a scenario an attacker or a fault could produce, the control that should stop it, what happens if the control fails, and the test that would show it. All major tests run **in GitHub Actions on this pull request, in isolated containers**, never in production; docker on a laptop is for minor checks only. Nothing here is run against a real environment: no production fault injection, no destructive test on staging beyond its own drills (§8.4b, §11.4), no credential change. **A failed hostile test is a finding recorded in §21.9 and fixed in the code or the control; the test is never weakened to pass.** "Evidence" is stated as the **CI run on the exact head SHA that contains the test**; today none exists, because nothing is built and the branch is not pushed (§2), so every Evidence cell reads "none yet" except where an existing P9 test at `7a80448` is named [V].

Severity (S) and likelihood (L) are High, Medium or Low, each with a reason. "Owner" is the phase that must deliver the control; shared controls have one owner (§20.5).

### 21.1 Worker and infrastructure hostility (dimension F)

Columns: **Asset** · **Actor** · **Entry** · **Preconditions** · **Scenario** · **Control** · **On failure** · **Test** · **Evidence** · **Owner** · **S / L**.

| ID | Asset | Actor | Entry | Preconditions | Scenario | Expected control | Failure behaviour | Test strategy | Evidence | Owner | S / L |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **H-F1** | Wallet credits | Fault | Worker process | A task has claimed an event and the worker is killed between the provider call and the answer's write | Hard kill (SIGKILL) mid-task, restart | Lease expires; the row is re-claimed; the credit is idempotent by the provider reference; no open transaction spans a network call (P9-4) | A duplicate credit, or a row stuck `pending` forever | **I11**: the real worker image against a CI Postgres and a stub provider; kill at each of three points (after claim, after provider answer, before commit); restart; assert exactly one journal credit and the row `done` | none yet; P9 has an in-process two-worker test (`worker.test.ts`, child worker at line 934, at `7a80448`) [V], not a container kill | P9 (logic); **P15 (container kill harness)** | H / M: loss or double credit is the worst money outcome; a kill is routine on every deploy |
| **H-F2** | Wallet credits | Fault / attacker | Two workers | Two instances overlap during a deploy or a mistake (P10 says one at a time) | Both claim the same rows | `FOR NO KEY UPDATE SKIP LOCKED` leases (P9-1); the deploy never overlaps the payments runtime (§20.3) | Double processing | I11 runs two instances against the same rows under load and compares totals; and the deploy step's refusal to start a second payments instance | none yet; CI runs a `test:concurrency` suite [V], but whether it covers P9's claims was not checked | P9 (leases); P15 (no overlap) | H / L |
| **H-F3** | Queue health | Attacker or provider | A stored notification | A valid-looking event that always fails processing (a **poison** job: bad amount, unknown account, malformed body) | The worker retries it forever, or crashes on it, blocking others | Attempts are counted; a bounded backoff; a terminal state with an alert; other rows are not blocked | A crash loop; head-of-line blocking; hot loop that exhausts the provider's rate limit | I11 feeds 100 good events and 5 poison ones of different kinds; asserts all good ones complete, poison ones reach a terminal or alerting state within N passes, the worker's CPU stays bounded and the process never exits | none yet; P9 has worker-loop tests [V] (`worker-loop.test.ts`) | P9; alert threshold **P15** | M / M |
| **H-F4** | Availability | Fault | Database | The database restarts, fails over or drops connections | Stop and start the Postgres container mid-run; and a TCP reset | The API reports unready and recovers; the worker reconnects with back-off, loses no claimed row, does not crash-loop | The worker exits and a restart policy hides a loop; the API serves 500s after the database returns | I12: stop Postgres 20 s during a stream of requests and passes; assert the API recovers without restart, the worker resumes, no duplicate credit | none yet; reconnect behaviour **not verified** [V that no test was found] | **P15** (test); P9 fixes if it fails | H / H: failover is part of the owner's recovery rule |
| **H-F5** | Money correctness | Fault | Network between services | A partition between the worker and Paystack, or the worker and the database, mid-task | `docker network disconnect` for the worker, then reconnect | Timeouts; no open transaction during a network call; an unknown outcome stays unknown and is looked up, never re-sent (P9-25) | A resent order (double payout), or a held row lock | I12 variant: the stub provider answers slowly or not at all; assert no second send, no idle-in-transaction session longer than a limit | none yet | P9; P15 harness | M / M (payouts are off in production, E17, which lowers S today) |
| **H-F6** | Release safety | Operator error | Deploy | A new API runs with the previous worker, or reverse, on a migrated schema | Partial deployment | Backward-compatible migrations (§11.4); the previous release's tests pass on the new schema (I8) | A worker that fails on a column it does not know | I8 (when a previous release exists) plus I13's "old worker, new schema" case on the current code | none yet | P15 (the check); each lane (compatible migrations) | M / M |
| **H-F7** | Configuration | Operator error | Env files | API and worker disagree on shared switches: provider, key mode (test/live), `PAYSTACK_PAYOUTS`, `PAYSTACK_WALLET_CREATION`, `WORKER_PASS_SECONDS` | Config mismatch between P9's worker assumptions and the runtime | Both refuse a test key in production and a live key outside it (P9-19, tested in `config.test.ts` [V]); the deploy compares the **non-secret** switch values across services and refuses a mismatch | A wallet request made by the worker while the API believes creation is off; a live key in staging | I13: start the two services with each mismatched pair; assert refusal or the documented safe behaviour; the deploy comparison tested with a synthetic mismatch | none yet; P9's per-process refusals exist [V] | P15 (comparison); P9 (refusals) | H / M |
| **H-F8** | Credentials | Attacker with API container access | API container | The API is compromised (code execution) | Look for the worker's credential: `env`, mounted files, `/proc`, image layers | Never present: the worker's URL, password and Paystack-only secrets are not in the API's environment or mounts; the API refuses `WORKER_DATABASE_URL` in production (P9 ruling 4, `config.test.ts` [V]); network rule refuses the worker role from the API's address (§7.1) | The attacker can fabricate a confirmed credit to any wallet (P9's own words for the worker role) | I2 and I4: marker search in the API container's env, files, process list and image history; then try to log in as the worker role from the API container with the password supplied to the test, expecting a **network** refusal | none yet | **P15** | **H / M**: this is condition 10; the API is the internet-facing process |
| **H-F9** | Credentials | Attacker with worker container access | Worker container | The worker is compromised (a poisoned provider response, a dependency) | Look for the API's credentials: `DATABASE_URL`, signing keys, MFA key, `SMTP_URL`, the webhook signing secret | Not present; the worker's schema refuses them in production (§5.3); the app role is refused from the worker's address | Forged sessions for any user; every MFA secret decryptable | I2 (worker side) and I4; **today this scenario fails by design (F1)**: the worker cannot start without them | **expected failing until R2**, recorded as a finding (§21.9) | **P15 (R2, with P9 agreement)** | **H / M** |
| **H-F10** | Credentials | Operator error / expiry | Env files, DB | A missing, expired, rotated-out or wrongly scoped credential: the worker's URL points at the *app* role, the API's at the *worker* role, a revoked Paystack key, a password changed while running | Wrong credential at start or mid-run | Missing = refuse to boot (E7). **New control:** each process checks at start that `current_user` is its own role (API: `alphakolect_app`; worker: `alphakolect_worker`) and refuses otherwise. A mid-run authentication failure raises an alert and a bounded backoff, not a hot loop and not a silent stop | A worker running as the wrong role silently, with more or less power than intended; a hot retry loop | I13: start each process with each wrong-role URL and assert refusal; rotate the password mid-run and assert alert-then-recovery after the new file is loaded | none yet; the role-name self-check is a **new proposal** in R2 | P15 (proposal, test); P9 area (code) | H / M |
| **H-F11** | Recoverability | Fault / attacker | Backup storage | A backup is corrupt, a WAL segment missing, the key lost, or the database host's credentials used to delete backups | Truncated WAL; wrong key; deletion attempt | Backups are written with write-only credentials and expire only by the storage rule (§8.2); checksum verified; the restore detects a gap and the dump is the fallback | Discovered only during a real incident | I5 negative cases: truncate a WAL file, flip a byte in a base backup, supply a wrong key; assert the restore **fails loudly** and the fallback restores; assert the writer's credential cannot delete (storage stub) | none yet | **P15** | **H / M**: a backup nobody has restored is not a backup |
| **H-F12** | Recoverability | Fault | Restore | A restore resurrects purged entries or loses the roles | Restore an older backup | §8.5's sequence: bootstrap with new passwords, `worker-role.sql`, purge due-check; password hashes are not in the backup (§8.2 rule 4) | Expired data back in service; the worker role with an old password | I5 end state: after restore the bootstrap and role check pass, and a planted "expired" activity entry is flagged by the due-check | none yet | P15; P5/P12 (purge logic) | M / M |
| **H-F13** | Detection | Fault | Monitoring | The alert pipeline is itself down, or an alert rule is wrong | A silent failure: a stopped worker, a failed backup, a dead monitor | A **dead-man's switch**: an external monitor expects a periodic heartbeat and pages when it stops; every alert fired once in staging (§9.4); rules tested against synthetic streams (I6) | Nobody knows for days | I6: replay a synthetic log in which each failure happens and assert each rule fires, and that **removing the heartbeat fires the dead-man alert**; a rule with no runbook line fails I9 | none yet | P15 (transport, rules); each lane (signals) | H / M |
| **H-F14** | Provider events | Provider or attacker | Webhook route | A notification arrives while the **worker is down** | Stop the payments runtime, send a signed notification through the proxy, start the runtime | The API stores it (`store_event`); the worker processes it later; exactly one credit | A lost or double credit; a 5xx to Paystack | **I12**: end to end in CI with a stub Paystack that signs with a test secret | none yet; P9 has route and door tests [V] (`webhook-proxy.test.ts`) | P9 (logic); P15 (topology test) | H / M |
| **H-F15** | Provider events | Attacker | Webhook route | Capture of one genuine notification | **Replay** it, repeatedly and out of order, also after redaction (§12) and after a worker restart | Verified by signature and age (P9-15: five minutes for the newer signature); confirmed with the provider before any effect (P9-2); idempotent by reference; replay protection does not depend on the stored raw body | A second credit | I12: replay the same signed body 50 times, concurrently; then redact it and replay; assert one credit | none yet; P9's exit criterion names forged and replayed events, but this lane did not locate the tests' files, so none is cited | P9; P15 (post-redaction case) | H / M |
| **H-F16** | Provider events | Attacker | Webhook route | Any internet host | Send forged, unsigned or wrong-signature bodies, wrong method or path, oversize bodies; from an unlisted address | Proxy: 404 to an unlisted source, method and path match, 64 KiB cap (§10.2); API: signature refused and **nothing stored** (P9-15) | Rows created by strangers; a CPU-burning flood | I7 and I12: 10,000 bad requests of mixed kinds; assert zero rows, bounded memory and CPU, the API still answers `/v1/health` | none yet | P15 (proxy); P9 (door) | M / H: the route is public and scanned |

### 21.2 Resource exhaustion (dimension H)

| ID | Asset | Actor | Entry | Preconditions | Scenario | Control | On failure | Test | Evidence | Owner | S / L |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **H-H1** | Database disk | Attacker or fault | Webhook, sign-ups, logs | Stored events grow; WAL archive fails and `pg_wal` grows | Disk fills; the database stops (taking the audit-backed security changes with it, by the owner's own rule) | Body cap (64 KiB, P9); disk and WAL-archive-lag alerts at set thresholds (M8, M9); event redaction frees body space (§12); quotas | An outage that is also a security-change outage | I5 variant: break the archive command in CI and assert the lag rule fires before a limit; a synthetic fill rule in I6 | none yet | P15 | H / L |
| **H-H2** | Database connections | Fault | Pools | API, worker, migrate and operator share `max_connections` | A runaway worker or a connection leak starves the API | Per-process pool caps summing below the limit; **`ALTER ROLE … CONNECTION LIMIT`** per role (a **proposal** for `roles.sql`, a P9-area file; recorded in §17's rule) | The API cannot connect; everything fails | I13: open connections as the worker role until refused and assert the API role still connects | none yet | P15 proposes; P9 area edits | M / M |
| **H-H3** | CPU, memory | Attacker or bug | Proxy, API, worker | Slow bodies, huge headers, many connections, a task that allocates | Resource exhaustion | Container memory and CPU limits and a restart policy that backs off; proxy timeouts, header and body limits, a per-route concurrency cap on the webhook; per-IP limits are **not** used at the proxy (F7) | A noisy neighbour on the host takes the API down | I7: slow-loris and oversize cases against the proxy; I1: run the worker image with a low limit and assert it is restarted rather than killing the host | none yet | P15 | M / M |
| **H-H4** | Worker throughput | Fault | Queue | A burst of events or a provider slow-down | Backlog and lease expiry storms | Bounded batch size per pass; lease duration above the longest call; an age alert (M5) | Rows processed twice after lease expiry, or never | I11 under a slow stub: lease shorter than the call is refused by configuration validation, and a long call keeps its lease | none yet | P9; P15 (alert) | M / M |
| **H-H5** | Proxy and API | Attacker | Public routes | Many sign-in attempts or sign-ups | Credential stuffing or fake-signup flood | API rate limits (P3); no per-address blocking at the proxy; DDoS protection is a launch question (Q-L6) | Account lockout abuse or an outage | outside P15's tests beyond I7's concurrency cap; recorded as a **gap** | none | P3 (limits); P15 (Q-L6) | M / M |

### 21.3 Service and job authorization (dimension B)

| ID | Asset | Actor | Entry | Preconditions | Scenario | Control | On failure | Test | Evidence | Owner | S / L |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **H-B1** | Worker functions | The API role | A SQL injection or code flaw in the API | The API's login can run SQL | Call a worker function (a fabricated confirmed credit) | Only `alphakolect_worker` may execute them; the API keeps `store_event` alone (P9-10) | Fabricated money | P9-era grant tests exist [V] (`packages/db/test/function-grants.test.ts`, effective EXECUTE per role); I3 repeats them from the release image and after every new lane's migration, by enumerating `pg_proc` grants | none yet from P15 | P9; P15 (re-run each release) | H / L |
| **H-B2** | Tables | The worker role | A compromised worker | Worker's SQL | Read or write tables directly | No table, view or sequence privilege (`worker-role.sql`, §7.2) | A direct write to ledger rows | I3 mutations (P9's `worker-role.test.ts` [V] covers the four cases) | none yet from P15 | P9 | H / L |
| **H-B3** | A second job role (if §20.3 is adopted) | Platform runtime | A compromised relay | It holds `SMTP_URL` and `alphakolect_jobs` | Execute a payments function | `alphakolect_jobs` has no payments grants; an extended role check lists exactly its permitted functions | Money from an email relay | a `jobs-role.sql` check, written with the role and run in I3 with mutations | none; **depends on Q-L10** | P15 (check); P12 (functions) | H / L |
| **H-B4** | Release | A compromised CI or a stolen deploy credential | Registry, deploy | Push rights | Replace an image or run a forged release | Images pinned by digest; the registry credential can push only from `main`; protected `main`; the deploy credential has no database or secret-store read; optional signature verification | Malicious code in production | R10 dry-run job; a test that the workflow refuses to push from a pull request (a workflow assertion); a documented **manual** review of branch protection (an owner-held GitHub setting, cannot be checked by CI) | none yet | P15; owner (GitHub settings) | H / L |
| **H-B6** | Tenant data | None, or an attacker reaching a runtime misconfiguration | The API's database connection and any pooler | The API connects as a bypass role or the migrator; a pooler in statement mode drops the transaction-local tenant setting; a pooled connection keeps the previous tenant's setting | RLS does not apply in the deployed runtime | The app role has no `BYPASSRLS`, owns nothing and is the only role in the API's configuration; the setting is transaction-local; each process refuses to start as the wrong role or with a bypass-capable role (H-F10); statement-mode pooling is refused | Cross-tenant reads | **Condition from P14 (H-33):** run the isolation matrix and `row-level-security.test.ts` through a pooler container **in the deployed mode** (transaction mode assumed, matrix §7.4; session mode also run; statement mode refused); a `BYPASSRLS` mutation must make the startup check refuse; a query with no tenant setting returns no rows | none yet; P14 found direct-connection tests only (`CROSS_PHASE_PAIR_REGISTER.md`, H-33) [U] | P4/P5 (controls); **P15 (runtime, pooler decision, startup check)**; P14 verifies deployed | Critical / Low-Medium (P14's rating): every tenant's data, but it needs a misconfiguration |
| **H-B5** | Migrator credential | Operator machine | `audit:purge`, release step | The migrator password is the most powerful runtime credential | It sits on a laptop or in a long-running container | Only the release step and the designated machine hold it (§6.4); never in the API or worker | Total database control | I2 searches every runtime image and env list for the migrator's variable name; the deploy name check | none yet | P15 | H / L |

### 21.4 Secrets and personal data (dimension G)

| ID | Asset | Actor | Entry | Preconditions | Scenario | Control | On failure | Test | Evidence | Owner | S / L |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **H-G1** | Secrets in logs | Anyone reading logs | API, worker, proxy, deploy output, CI | A startup failure, a config error, a crash dump, a verbose proxy | A secret is printed | Config errors name variable and rule, never the value (P9 `config.test.ts` [V]); pino redaction; the deploy tool prints names only; the proxy's format has no headers | A key in a log aggregator | I1/I2/I7: run each process with marker secrets, force each failure (bad config, bad URL, crash), collect all output and assert no marker appears | none yet; P9 config tests exist at `7a80448` [V] | P15 (cross-process sweep); P9 (messages) | H / M |
| **H-G2** | IP and user agent | The team, a log reader | Proxy, error tracking, alerts | P5 obligations 3 and 4 | Client addresses or user agents land in the proxy log, a Sentry event or an alert | Explicit log fields (§10.3); Sentry configured to send neither; alert text carries counts and ids only | A breach of the owner's rule that the team never sees them | I7 distinctive User-Agent and forwarded-for markers through the proxy; a Sentry payload unit test with those fields set; alert fixtures scanned for emails and addresses | none yet | P15 | M / M |
| **H-G3** | Backups | Attacker with storage access | Backup storage | A leaked bucket or a stolen disk | Read personal data from backups | Encryption at rest with a key off the host; no role passwords in a backup; 35-day expiry | Plaintext personal data and password hashes | I5: assert marker strings planted in synthetic data do not appear in the backup artefacts in clear; assert the restore needs the key | none yet | P15 | H / L |
| **H-G4** | Stored payment events | Anyone with database read | `payments.provider_events` | Payer details in raw bodies (A7) | Raw bodies kept indefinitely | The 90-day redaction (§12), no role but the worker's function can read the bodies, the readonly role has no grant (verified at the migration) | A growing store of third parties' details | the §12.4 tests, plus a privilege test that readonly and app cannot select the table | none yet; the grant fact is [V] | P15 (rule), P9 area (build) | M / M |
| **H-G5** | Outbox rows | Reader of the jobs schema | P12 outbox | Emails carrying raw single-use tokens (P12 G9) | A token at rest in a retained table | P12's rule (encrypt or defer, erase by one hour) | A usable sign-in link in a backup | outside P15's tests; P15 verifies the backup retention (35 days) is **longer** than the erasure, so a token never reaches a backup in clear: the dependency is named and **tested by P12** | none | P12 | H / L |
| **H-G6** | Staging | Developer | Staging data | Production data is copied "to test" | Real personal data in staging | None allowed (§8.6); backup storage separate; staging has only fixtures | A leak from a weaker environment | a deploy-time check that staging's database is not restored from production's backup location (credential scope: staging cannot read production storage) | none yet | P15 | M / L |

### 21.5 What P15 owns, and what it depends on

| P15 owns (one owner each) | Depends on | From |
|---|---|---|
| The container kill/restart, partition, failover and flood harnesses (I11–I13) | The worker's idempotency, leases and terminal states | P9 at `7a80448` |
| Cross-process secret and address sweeps (H-G1, H-G2) | Error messages that never echo values; redaction | P9, P3 |
| Role-name self-check, the worker-specific config, per-role connection limits | Agreement to edit P9-area files | P9 lane |
| Restore, WAL, key-loss, deletion-resistance and negative drills (I5) | Nothing beyond the schema | — |
| The alert transport, dead-man switch, and every alert's runbook line | Each lane's signals (M4–M7, M10, M14) | P9, P10, P12 |
| The proxy's allowlist, caps and silent logs | The API's signature check and 64 KiB cap | P9 |

### 21.6 Acceptance criteria added by this section

Added to §16 (stage R) as **P15-R14**: every scenario above that is marked as a P15 test exists as a CI job, **green on the exact head SHA**, and the run's id and the SHA are written into §21.8; every scenario expected to fail today (H-F9 at least) is recorded in §21.9 as a **finding with an owner and a fix**, and the job is not weakened or skipped; for each row a reviewer can find the test by its ID in the workflow file. Rehearsals that need a real non-production environment (§8.4b, §9.4, §11.4) are recorded with their dates and operators. **No production scenario is run.**

### 21.7 Reasoning behind the ratings

High severity is given where the failure is money fabricated or lost, a credential that moves money or signs sessions exposed, or data the owner promised to delete or never see kept; likelihood is High where the event is routine (a deploy kills the worker; a database fails over) and Low where an attacker must already hold a foothold. The ratings are the lane's judgement and are open to the reviewer.

### 21.8 Evidence ledger (to be filled as tests run; nothing is claimed until a row is complete)

| Scenario IDs | Commit SHA containing the test | CI run id | Result read by (name, date) | Result |
|---|---|---|---|---|
| — | — | — | — | none yet |

### 21.9 Findings from hostile validation

| # | Finding | Owner | Status |
|---|---|---|---|
| HV-1 | H-F9 fails by design today: the worker needs the API's credentials to start (F1) | P15 with P9 | open |
| HV-2 | The worker's reconnect behaviour after a database failover has no test (H-F4) | P15 test; P9 fix if it fails | open |
| HV-3 | No process checks its own database role name at start (H-F10) | P15 proposal | open |
| HV-4 | No per-role connection limit (H-H2) | P15 proposal, P9-area edit | open |
| HV-5 | Paystack's webhook retry policy is unverified (§20.6) | owner/P15 reading Paystack's documentation | open |
| HV-6 | `worker-role.sql` does not list the functions the worker may execute, so an extra EXECUTE grant would pass it (D-07 requires rejecting excess); the revised per-role check is specified in `P15_ROLE_RUNTIME_MATRIX.md` §7 | P15 (spec), P9 area (script) | open |
