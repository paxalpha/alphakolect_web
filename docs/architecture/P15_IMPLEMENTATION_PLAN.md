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
