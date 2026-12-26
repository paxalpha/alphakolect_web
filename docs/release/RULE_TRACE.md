# First release: each business rule and the test that holds it

The rules are `docs/business/BUSINESS_RULES.md`. "db" means `packages/db/test`, "api" means `apps/api/test`. A test
named here runs in CI on every pull request.

## Rules in the first release

| Rule | What it says (short) | Held by |
|---|---|---|
| 2.1 | Anyone may sign up | api `identity/accounts-api`: signup → verification email → verify → login |
| 2.2 | A business is real once its email is confirmed | api `identity/accounts-api`: creates a pending business… activates on verification; db `merchant-lifecycle`: an unverified signup can be deactivated… |
| 2.5 | 90-day free trial | db `billing`: a new business is on trial for 90 days and is not invoiced |
| 3, platform staff | Only what is granted | api `authorization-matrix` (every permission route, with and without grants, and after revocation) |
| 3, owner and staff | Own business; staff only what the owner allows | api `authorization-matrix`; `tenancy/role-permissions-api`: a staff member gets exactly the role's set; staff cannot set permissions |
| 3, agents | Collections for their own customers only | db `savings`: D1, BR-3 (agents never approve); db `customers`: an agent sees only their own customers; api `identity/agent-auth-api`: an agent cannot sign in on the web; api `route-refusals` |
| 3, customers | Their own records only | api `savings/savings-api`: a customer sees nothing of another customer; api `route-refusals` |
| 3.1 | Never another business's data | api `tenancy/isolation-matrix` (every merchant and agent route) |
| 5.1 | One package at a time | db `savings`: one package at a time… |
| 5.2 | 31-day cycle | db `savings`: a cycle is 31 days from the first contribution |
| 5.3 | Agent records, business approves the cash | db `savings`: approves the collections the cash covers…; api `savings/savings-api`: the agent records for their own customer… |
| 5.5 | Approval is for cash | db `savings`: refuses a cash total that differs… |
| 5.6 | Counts once the remittance is approved | db `savings`: …savings do not move; savings grow only on approval |
| 6.1 | One fee type per package | db `savings`: BR-6.1 in the schema; Q4: the whole first contribution of a cycle is the fee |
| 6.2 | Each percentage fee is its own entry, with a description | db `savings`: the percentage… as its own entry with its narrative |
| 7.1, 7.3, 7.4 | Withdraw from savings or target; balance drops at once; never above it | db `savings`: cash from savings…; savings moved into target savings, and withdrawn; db `savings-races`: two withdrawals of the whole balance at once; db `ledger`: the non-negative rule |
| 7.2 | A withdrawal to cash | db `savings`: cash from savings (loan repayment comes with loans) |
| 9.1 | Accounting, support, FAQs, announcements kept | api `ledger/ledger-api`, `support-tickets/support-api`, `support-tickets/content-api` |
| 10.1 | Price by number of agents; 21 or more is custom | db `billing`: N active agents are billed…; 21 or more agents… |
| 10.2 | Prices edited by the platform; billing uses the current one | db `billing`: an invoice takes the price in force on its billing date; needs the prices grant |
| 10.6, 10.6a | Only agents active in the last 15 days are billed | db `billing`: the billable agents (both edges of the window); db `savings`: a recorded collection makes its agent active |
| 10.6b | A deactivated agent cannot sign in | api `identity/agent-auth-api`: deactivation; api `identity/authenticate`: on the very next request |
| 11.1 | Money records are never deleted; corrections reverse | db `ledger`: nothing is ever updated or deleted; an entry is reversed once |
| 11.2 | Kept for good, except the activity record (two years) and read or old notices (owner, P12 D11) | db `retention-states`, `retention-rules`: nothing younger than two years is removed; db `notification-purge`: 90 days after read, 180 unread; db `ledger` for money records |
| 11.3 | Personal details removed, money records stay | db `customers`: every personal detail and the sign-in go; the money records stay |
| 11.4 | Money and permission actions record who and when | api `audit/coverage`: every audited pair commits with its change, or neither does |
| 12.2 | Price changes are known in advance | db `billing`: a price starts at least 30 days ahead |

## Refusals, route by route

- api `route-refusals`: every route that takes a session refuses no credential, a forged one, the wrong transport,
  a session of another audience and a revoked session.
- api `authorization-matrix` and `authorization-policy`: every permission route, by each kind of member.
- api `tenancy/isolation-matrix`: every merchant and agent route, against another business's ids.

All three read the route registry, so a new route is covered or the test fails.

## Not held by a test on main

| Rule | Why |
|---|---|
| 10.4, 10.5 suspension and restoring | Not on main. In open pull requests, to ship switched off |
| 12.2, telling businesses | The 30 days are enforced; the telling is an announcement someone publishes, not automatic |
| 12.2, a business's own price | The 30 days apply to the price bands only. A custom price (21 or more agents) set or changed the day before a billing date is used on that date, as the P10 plan describes |
| 12.1, 12.3 | Commitments of conduct, not behaviour of the system |
| 2.3, 2.4, 4.x, 5.4, 8.2, 10.3 | Live wallets and payments, outside the first release |
| 7.2 to loan repayment, 8.x | Loans, outside the first release |
