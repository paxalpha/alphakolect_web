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
