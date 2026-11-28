# P14 validation plan (draft for the independent reviewer)

**Phase:** P14, system validation. **Branch / PR:** `feat/p14-validation`, pull request #18 (draft, base `main`).
**Base:** `main` at `031e4db138c6955d16a17b27998c5dc54a26eb10`. **Status of this document:** a plan. No code, no test and no
production action exists or is authorized. It goes to the independent reviewer first.

**Companion documents in this folder** (each is a separate commit; the order below is the reading order):

| Document | What it is |
|---|---|
| `PROBLEMS_LOG.md` | Contradictions, gaps and stale assumptions found while recovering, each with its source |
| `LEGACY_PARITY_INVENTORY.md` | Every legacy behaviour, with its disposition in the new system |
| `BR_TRACEABILITY_MATRIX.md` | The matrix's design, and its first pass over every rule in `BUSINESS_RULES.md` |
| `SECURITY_REVIEW_PLAN.md` | What the security review covers, and what has to exist before it can finish |
| `INTEGRATION_TEST_PLAN.md` | The end-to-end journeys, and what each needs |
| `UAT_PLAN.md` | The owner's acceptance, scripted from the rules |

## 1. How to read the evidence in this phase

P14's exit criterion (restructuring map §7.2) is a **BR traceability report where every BR-x.y is covered, and the owner signs
UAT**. A report can honestly say two different things, and this phase keeps them apart everywhere:

| Class | Meaning | Who can establish it | Words the report may use |
|---|---|---|---|
| **IMPL** (implementation evidence) | The code does what the rule says, shown by a test that ran in GitHub Actions on an exact commit, against a database, a fake or a test-mode provider | CI on the pull request | "covered by", "proven in CI on `<sha>`" |
| **SANDBOX** | The same, against a provider's test mode, by a recorded run | A named run with its evidence folder | "observed in test mode on `<date>`" |
| **UAT** | The owner (or a delegate the owner names) carried out the script and signed | The owner | "accepted by the owner on `<date>`" |
| **PROD** | A property of the real environment: custody, live keys, backups, restore, monitoring, DNS, the provider's live approval | The operator, the provider, a lawyer, the owner | "ready for production" is allowed **only** here |

Rules for this document and the reports it leads to:

1. **A passing test is IMPL. It is never PROD.** The words "production ready", "validated" and "live" are reserved for rows
   whose evidence is PROD. A phase can be technically complete while its release is blocked (lane rule 6); the matrix records
   which.
2. **A claim carries its commit.** Every IMPL cell names the test file and the commit whose CI run was read; "green" without a
   run and a SHA is not accepted. CI is read, not assumed (lane rule 3).
3. **A rule with no test is a GAP, written as one.** It is not omitted and not softened. The matrix has no blank cells.
4. **A test that names a rule in a comment is not evidence by itself.** The first pass (matrix §3) separates a test that asserts
   the rule from a header comment that mentions it; the reviewer should expect to see both.
5. **Parity is intended behaviour, not bug compatibility.** The legacy system had confirmed defects (inventory §D, §G). The
   parity inventory's job is to show that each *intended* behaviour is kept or consciously changed, and that each *defect* is
   proven not reproduced.
6. **Unknowns stay unknown.** Where the documents disagree or are silent, the cell says so and names who decides.
