# Cross-phase review package, P9 to P15

**Prepared:** 29 November 2026, by the parent session, for the independent reviewer. **Companion to** `CROSS_PHASE_DECISIONS.md` (the decisions and the reasoning) in this directory.
**It authorizes nothing:** no implementation, no merge of any PR, no D2a, D2b or D2c, no provider call, no real money, no deployment, no credential or DNS change. It is a request for an evidence-based verdict on the seven exact heads below.

**Four kinds of evidence, never mixed.** (1) *Plan and documentation*: what a lane intends. (2) *Cross-lane contract*: whether another lane may safely depend on that intention. (3) *Executable tests*: whether a behaviour is demonstrated. (4) *CI result*: whether the revision passes its configured checks. Every head below is documents only, so a green CI proves the build was not broken and **nothing about any design**.

**Honest limits of this package.** The parent read the cross-phase sections, the new contracts and the registers in full; it did **not** read every hostile-validation row or test body, and no control has been built. Statements marked **[V]** were read from the branches or GitHub on 29 November 2026; **[U]** are taken from a lane's own report.

## 1. The seven heads reviewed (read from GitHub, 29 November 2026 **[V]**)

| PR | Lane | Exact head | Base | CI on that exact head |
|---|---|---|---|---|
| #13 | P9 payments | `ae3e7cf35b4219171385ef76cc0070478e022119` (at the time of reading; this file is a later commit on the same branch) | `main` | 3 of 3 green |
| #14 | P10 billing | `3cec97d1eeb227aad7d3b8ff3ad28ae662326a3e` | `feat/p9-paystack` | 3 of 3 green |
| #15 | P11 loans and investments | `89b29b8aeb387ba95ed4ca393975ecf1cd51905f` | `main` | 3 of 3 green |
| #16 | P12 platform services | `1c1d6dfc9b5178aea79f4dc5332ec3b3a00c5392` | `main` | 3 of 3 green, **after a re-run** (see section 3) |
| #17 | P13 frontend | `397b3cb8be1fc43ee5afd5ffde54becdf84bd3a9` | `main` | 3 of 3 green |
| #18 | P14 validation | `8ce7f8beb8365dec5500d030f5333b97a68545a3` | `main` | 3 of 3 green |
| #19 | P15 infrastructure | `67f2e96e601c396701d8806c2ad61e5354ba1e5a` | `feat/p9-paystack` | 3 of 3 green |

All seven are draft. **The branch topology is a review requirement, not administration.** P10 and P15 inherit P9's code; P11, P12, P13 and P14 are cut from `main` (`031e4db`), which still holds the TransactPay-era P9, and do not. The plans cannot be approved and merged in an arbitrary order; each dependency must exist on the base where its dependent runs. P9's baseline: `7a80448` **is an ancestor** of P9's head, 28 commits earlier, and the commits between change documents only **[V]**; the current head, not the historical one, is the review target.
