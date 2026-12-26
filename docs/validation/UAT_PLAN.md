# User acceptance test (UAT) plan

**Status:** draft for the independent reviewer. **Pins:** `main` `031e4db`. **Depends on:** the owner's answers to
`docs/business/P14_OWNER_UAT.md` (until then the plan uses the suggestions on that form).

## 1. What UAT is, and what it is not

UAT is the owner (or a person the owner names) carrying out written scripts against the system and signing what they saw. It
produces **UAT** evidence (plan §1): "the owner accepted these behaviours on this date, on this build, with this data".

It is **not** production approval. A signed UAT does not make custody safe, switch on a provider account, prove backups
restore, or authorize real money. The sign-off form (§7) says so in its own words, and lists the **release gates** that stay
open beside it, so a phase can be technically complete while its release stays blocked (lane rule 6).

## 2. When it can run

UAT needs complete features and an environment the owner can use. It **cannot finish now**; some of it can be prepared now.

| Entry criterion | Today |
|---|---|
| Billing (P10), loans and investments (P11), notifications/documents/KYC/support (P12) built and merged | No: documents only on each lane's branch (plan F9) |
| A way for the owner to see the system: the web application (P13) or, for a stated period, a scripted API client (owner form Q6) | No client in the repository (P-12) |
| A staging environment with synthetic data, the provider in test mode, no live key (P15) | No |
| Integration journeys J-01 to J-10 stable in CI (integration plan §7) | Not written yet |
| The traceability matrix has no GAP in a rule the UAT covers | One GAP today (4.5) |
| The security review's critical and high findings are closed or accepted by the lead | Not started |
| The owner's form `P14_OWNER_UAT.md` answered | Not yet |

**What can start now:** writing the scripts (§4) in the owner's language; dry-running the scripts that touch only built features
(S-01 to S-09) through the API in CI, so the scripts are known to work before the owner sees them; fixing the sign-off form.

## 2a. Owner decisions that scripts depend on (checked against the forms on each branch, 30 November 2026)

A script is written only against a decision that is **answered in the repository**. Where it is not, the script is **blocked** and says
which form it waits for; nothing is scripted on a guess, and **an unanswered form is never called confirmed**. Detail: matrix §6.

| Script | Depends on | State | Consequence |
|---|---|---|---|
| S-02 (wallet), S-13 (monthly charge), S-15 (Live-wallet payment, loans) | P9 wallet-flow confirmation (Q1 to Q4 of that form): funding via the customer's account; Ajo contribution and subscription as ledger movements | **Unanswered** | The expected steps and fees cannot be written; these scripts stay blocked |
| S-12, S-13 (suspension: what the owner, staff, agents, customers see) | P10 S11 form (`P10_OWNER_SUSPENSION_ACCESS.md`) | **Unanswered** | The "what a suspended business may use" steps stay blocked; only the Q13 scope already recorded is scriptable |
| S-15 (loans) | P11 Q4 (loan charge from the customer's Collection wallet) | **Answered and resolved** 30 November 2026 | The loan-handover step may be scripted on that rule (the charge still waits for P6's confirmation of the accounts and template) |
| S-15 (a cash repayment recorded while the business is suspended) | P11 cash-repayment form | **Ambiguous, unresolved**; the stricter rule applies | The script asserts the **refusal** as the behaviour in force and says it is not a confirmed business rule |
| S-16 (support, KYC, notifications, uploads) | P12 platform-services form | **Answered** 30 November 2026 ("I go with your suggestions" throughout) | May be scripted on the suggestions; the features are not built |
| Screens (every script on the web) | P13 frontend form | **Answered** 30 November 2026 (Q1 to Q5); **Q6 open** | May be scripted on the answers: agents record on the phone, the website only approves; charges are not a screen |
| Scope, volumes, who signs | `DECISIONS_TAKEN.md` | The owner tests and signs (Q4); scripted client now, a real device later (Q6); **volumes are a planning assumption** (Q5, the lead) | Scripts can be drafted; performance testing proceeds against the assumption; the signature is the owner's own act |

## 3. People

| Role | Who | Does |
|---|---|---|
| Acceptor | The owner (or the person named in form Q4) | Carries out the scripts and signs |
| Facilitator | A P14 session | Prepares the environment and the data, explains a step on request, **never performs a step for the acceptor**, records the result |
| Observer | The independent reviewer | May watch; not required to |
| Decider on a change request | The project lead | Decides what happens to anything the acceptor wants different from the rules |

A step performed by the facilitator is not acceptance. The acceptor's own words are copied into the record unchanged.

## 4. The scripts

Written like the owner's forms: plain words, numbered steps, a **What you do**, **What you should see**, and the **rule** it
checks, with boxes for Pass, Fail and a comment. One script is one short story. Scripts named below are designed now and
written when the owner's answers and the screens exist.

| Script | The story | Rules | Can be dry-run now |
|---|---|---|---|
| S-01 | A new business signs up and confirms its email. Before confirming it cannot do anything; after confirming it is a real business | 2.1, 2.2 | Yes |
| S-02 | The business gets its Live wallet only after confirming (test mode); an unconfirmed sign-up gets none | 2.3, 4.3 | Yes (fake provider); Paystack version waits |
| S-03 | The owner sets up a branch, a role with limited permissions, a staff member and an agent. The staff member cannot do what the role does not allow | 3.0 | Yes |
| S-04 | The owner deactivates the agent. The agent cannot sign in from that moment | 10.6b | Yes |
| S-05 | An agent records a customer's daily contributions in cash. The customer's savings do not grow yet. The agent hands over the cash; the owner approves it; now they do | 5.3, 5.5, 5.6 | Yes |
| S-06 | A package with a first-contribution fee, and one with a percentage fee: what the business keeps, what the customer keeps, and the entry for each percentage deduction with its description | 6.1, 6.2 (and the Q4 refinement) | Yes |
| S-07 | The customer withdraws cash; tries to withdraw too much and is refused; the balance falls at once | 7.1, 7.3, 7.4 | Yes |
| S-08 | A mistake: a collection is cancelled before approval; a mistake after approval is corrected with a visible reversing entry; nothing disappears | 11.1 | Yes |
| S-09 | A customer asks for their details to be removed; their name goes, the money records stay | 11.3 | Yes |
| S-10 | One business cannot see another's customers, agents or money; platform staff see only what they were granted | 3.1, 3.0 | Yes |
| S-11 | The owner reads the activity record: who did what and when, for the steps above | 11.4 | Yes |
| S-12 | The 90-day trial; the price by number of agents; changing a price in the platform console | 2.5, 10.1, 10.2 | No (P10) |
| S-13 | The monthly charge from the business's wallet to AlphaKolect's; not enough money: the business is suspended, and what the owner, staff, agents and customers each see; paying restores everything at once; the billing pause | 1.3, 10.3 to 10.5 | No (P10, P13) |
| S-14 | An agent with no activity for 15 days is not counted in the price | 10.6a | No (P10; "activity" must be defined first) |
| S-15 | A customer pays a contribution from their Live wallet; a loan is applied for, approved and repaid | 5.4, 8.1 to 8.3, 7.2 | No (P8b, P11, custody) |
| S-16 | Support ticket, FAQ, announcement, identity (KYC) check and upload | 9.1 | No (P12) |
| S-17 | The business's own books: accounts, entries, trial balance, balance sheet, profit and loss | 9.1 | Yes |

Scripts S-12 to S-16 are listed so nothing is forgotten; each is written when its phase merges. The agent and customer scripts
(S-03 to S-09, S-11) run through the scripted client until a mobile app exists (owner form Q6) and **must be run again on a real
device** before the agent and customer parts are signed as accepted on their real interface.

## 5. Data and environment

1. **Synthetic only.** Names, phone numbers and accounts are invented and marked as test. No legacy record is used (form Q1, Q2).
2. **Provider in test mode.** No live key exists in the environment. A step that would move real money does not exist in a
   script; if the acceptor asks for one, the facilitator stops the session and records it.
3. **A fixed starting state, restorable.** Each script begins from a named seed, so a repeat starts the same.
4. **A build named by its commit.** The sign-off names the commit; a later change to the build ends the validity of the sign-off
   for the scripts it touches (the matrix says which).
5. **Nothing of the owner's real business** (real customers, real accounts, real passwords) is entered. The owner is given test
   accounts only.

## 6. Results and changes

| What the acceptor says | What it is | What happens |
|---|---|---|
| "This does not do what my rules say" | A defect | Recorded with the script, the step and the rule; routed to the owning lane; re-tested; the script re-run |
| "This does what the rules say, but I want it different" | A change request | Not a defect; the project lead decides (and the owner's rules are updated if it is accepted); no silent change |
| "I cannot tell" | A script or screen defect | The script or screen is fixed; the step is repeated |
| A step cannot be run because the feature is missing | An exception | Recorded against the script; the script is **not** passed |

A script is **passed** only when every step passed with no open defect. A script with an exception is **not run**, whatever the
reason.

## 7. Sign-off

The form (to be placed in `docs/validation/uat/` when UAT begins) records: the build (commit), the date, the acceptor, each script
with Pass, Fail or Not run, every defect and change request with its outcome, and then, in the acceptor's own words, one of:

- ☐ I accept the behaviours listed as Passed, on this build and these test data.
- ☐ I accept them except: ______

**And, printed beside the signature, so the acceptance is never read as more:**

> This is acceptance of tested behaviour on test data. It is **not** approval to go live. The following are still open and
> separate: (1) custody of customers' money confirmed in writing by the provider and by a lawyer (OPEN-12); (2) the payment
> provider's live approval and its answer on identity requirements (P9 conditions 3 and 11); (3) the security acceptance
> (security plan §8) and any outside penetration test; (4) the production environment's backups, restore test, monitoring and
> worker separation (P15); (5) the owner's approval of the privacy policy and the first real report handover rehearsal (P5);
> (6) the old provider accounts closed and their keys revoked (P9 condition 12).

The release gates are tracked, with their current status and who holds each, in the validation report. Their status is **open**
until a record from the party that owns it exists; the validator never marks one passed.

## 8. Risks specific to UAT

1. **Only the API exists for agents and customers** (P-12): the real interface may behave differently. Mitigation: run again on a
   device; sign the interface parts only then.
2. **The owner's limited time.** Scripts are short, numbered, and can be paused; a script can be run in parts on different days
   without losing the starting state.
3. **Confusing a pass with readiness.** The sign-off wording above and the evidence classes (plan §1) are the control.
4. **Changing the rules by accident.** A change request goes to the lead and is written into the rules before the build changes;
   no script is rewritten to make a failing behaviour pass.
