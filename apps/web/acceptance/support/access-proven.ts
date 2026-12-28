// Where each item of the access, isolation and privacy brief is proven: an existing test, or a scenario of this area.
export const PROVEN = `# Where each item is proven

| Item | Proven by |
|---|---|
| Owner, administrator, cashier, agent sign-in | A-01, A-04; e2e sign-in.spec |
| Second factor: set up, wrong code, reused code | A-01, A-02, A-03; set-up offered twice: e2e sign-in.spec |
| Sign-out | A-02, A-04 |
| Session expiry in mid-task | A-05; e2e refusals.spec "after a session has ended" (cookies removed: expiry by the server's clock is not tried) |
| Access removed while signed in | A-06, A-07 |
| Access changed while signed in | e2e refusals.spec "a staff member is offered, shown and allowed"; walk release-withdrawn (role, permission, branch) |
| Password reset | A-08; e2e onboarding.spec |
| Invitation used twice | A-09; withdrawn and replayed: e2e staff-management.spec |
| Invitation expired | not tried: 24 hours, and no clock can be moved through the pages |
| Another business's ids, page addresses | I-01 |
| Another business's ids, forms and requests | I-02; e2e refusals.spec "another business reaches none" |
| Branch member against the other branch | I-03, I-04 |
| Payout and hand-in against the other branch | I-04, I-05 |
| Restricted roles: hidden is also refused | R-01 to R-07 |
| Removal with waiting collections or a balance | P-01, P-02 |
| What remains visible after removal | P-03; walk release-removal |
`;
