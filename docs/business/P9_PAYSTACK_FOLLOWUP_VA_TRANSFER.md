# To Paystack: follow-up on transfers between dedicated accounts (DRAFT, NOT SENT)

**Status: DRAFT. NOT SENT. Not sent by anyone.** **Prepared:** 30 November 2026, for the owner. **To be sent only if Paystack's reply to the clarification email already sent on 28 November 2026 does not settle it.** That email (recorded in `P9_PAYSTACK_REQUIREMENTS_SENT.md`) asks eight questions on classification, business-customer identity, naming, notifications, fees and tax, settlement and custody, inbound-transfer approval and account limits. **It does not ask the question below.** If Paystack's reply answers it, this draft is withdrawn. Sending is the owner's decision, from the owner's side; no one sends it for the owner.

**Why it is asked.** Paystack's documentation, as read by the project, shows money leaving the balance only as a transfer to a bank account. Nothing found shows a transfer between two dedicated accounts, and **nobody claims one exists or that it is free.** The project's plan is to treat movements between a customer, an Ajo group, a merchant and AlphaKolect as records in its own books, with no call to Paystack. This asks Paystack whether a direct transfer exists, so the plan can say so truthfully.

**The text proposed (subject: "Follow-up: transfers between dedicated virtual accounts under one integration"):**

> We run one Paystack integration. Under it we assign dedicated virtual accounts to customers of businesses on our platform, and to the businesses themselves. Please answer in writing:
>
> 1. Can a **customer-assigned** dedicated account and a **merchant-assigned** dedicated account under the same integration transfer funds **directly between each other** through Paystack?
> 2. If so, **is it free**? Does the **receiving** account incur the standard dedicated-account fee? Is the movement recorded as a **new inflow** (a new `charge.success` or another event), and with what reference and fields?
> 3. If it is **not** possible, do you agree that a movement from a customer's funding to a merchant should be an **internal ledger allocation in our own books after the customer's funding**, with no further Paystack transaction or fee?
> 4. Does any such movement, direct or internal, change the settlement of the original deposit?

**What the answer changes in the project:** nothing is built on a direct transfer until Paystack answers in writing and the reviewer accepts it. If the answer is that none exists, the plan already stands (internal allocation). If one exists and is free, the plan is **not** changed automatically: the owner, the reviewer and the custody confirmation still decide whether to use it.
