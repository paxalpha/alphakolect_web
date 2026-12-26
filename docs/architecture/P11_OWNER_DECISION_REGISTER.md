# P11 owner decision register

The [signed questionnaire](../business/P11_OWNER_LOANS_INVESTMENTS.md) records the owner's selections and sign-off. The [signed Q4 clarification](../business/P11_OWNER_Q4_CLARIFICATION.md) governs the loan charge where earlier wording differs. References below are to the [implementation plan](P11_IMPLEMENTATION_PLAN.md). Slice A remains blocked.

| Question | Owner decision | Application and limits |
| --- | --- | --- |
| Q1 · Loan handover | The business hands over cash and staff record it. Wallet and bank handover remain refused pending payout approval. | Slice B. The cash-source decision G-1 remains open. |
| Q2 · Interest | Fix flat interest on principal for the whole term at approval. | Slice B and shared P6 arithmetic. |
| Q3 · Interest income | Recognize a proportional share to the kobo as each repayment is made. The last repayment absorbs the remainder. | Slice B and shared P6 arithmetic. |
| Q4 · Loan charge | Debit the customer's Collection wallet at handover and give the customer the full cash principal. Refuse handover if the wallet cannot cover the charge. | The signed clarification and §27 supersede the cash deduction described in §22. Slice A stores the package charge as a term. Posting it in Slice B requires the §31.1 P6 confirmation. |
| Q5 · Schedule | Each package sets daily, weekly or monthly frequency and instalment count. Split the amount evenly and put any remainder in the final instalment. | Slice A stores product terms. Slice B calculates the schedule using approved arithmetic and calendar rules. |
| Q6 · Concurrent loans | One running loan per customer. A new loan can follow full repayment of the previous one. | Slice B running-loan invariant. Slice A's pending-application constraint is specified separately in the plan. |
| Q7 · Staff authorities | Grant application, approval or rejection, and handover separately. One staff member can hold multiple grants. Staff apply on the customer's behalf until a customer application channel is approved. | Slice A includes staff application and rejection. Approval and handover belong to Slice B. |
| Q8 · Cash repayments | Authorized staff record cash received at the office. Agents retain their collections role. | Slice B, with the delegated billing-restriction decisions below. |
| Q9 · Early settlement | Allow early settlement at the original interest amount. Refuse overpayment. | Slice B. |
| Q10 · Default and write-off | Show overdue instalments, apply no late penalty, and let staff mark default manually. Require a separate permission and an accountant-approved Bad debts expense account for write-off. | Slice B and the outstanding P6/accountant disposition for account `5400`. |
| Q11 · Investments | A fixed amount from Collection earns flat interest over a fixed term. Record interest at maturity and retain principal and interest in the investment record until staff move them to Collection. The chosen option does not include top-ups. | Slice C, subject to dispatcher, restriction-state and arithmetic dependencies. |
| Q12 · Early withdrawal | Refuse withdrawal before maturity. | Slice C. Any external payout remains under the separate payments gate. |
| Q13 · Investment staff | Staff apply on the customer's behalf. Staff with the approval permission fund from available Collection funds. | Slice C. |
| Q14 · Permissions | Business owners may grant the proposed permissions to staff. Agents receive none. | The owner approved the [four Slice A descriptions](P11_SLICE_A_GATE_EVIDENCE.md#e-3--approved-slice-a-catalogue-wording) and selected `merchant.loans.reject` for rejection only. E-3 is satisfied for the design. |

## Delegated rulings and open decisions

- **Billing-restricted cash repayment.** The [owner's delegation](../business/P11_OWNER_CASH_REPAYMENT_WHILE_SUSPENDED.md) and §32 record the lead's S6b ruling for already-received cash. The §33.1 command uses a checked loan number. Savings-funded repayments remain subject to the S5 refusal.
- **Billing-restricted cash reversal.** §34 records the later delegated exception for the newest qualifying cash repayment recorded during the same active billing restriction. The command requires the exact restriction evidence and a reason. Ordinary reversals and other restriction types remain refused under the applicable rule. P10 still needs to supply the active restriction identity and approve the classification. These rulings affect Slice B.
- **Implementation decisions still due.** The [P6 charge confirmation](P11_P6_CHARGE_CONFIRMATION_REQUEST.md), cash source G-1, P6/accountant write-off disposition, P10 policy, and the remaining [Slice A gates](P11_SLICE_A_GATE_EVIDENCE.md) retain their own approval paths.
