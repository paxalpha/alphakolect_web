# Paystack written clarification: status on 4 December 2026

**State: awaiting Paystack's substantive answer. Nothing below is a Paystack answer or approval.** Read from the owner-side mailbox at the project lead's request; no message was sent, changed or deleted by the parent. Names, addresses and account identifiers are left out of this file.

| Date | What happened |
|---|---|
| 28 November | The formal clarification request (eight numbered topics) was sent to Paystack support (the text is `P9_PAYSTACK_REQUIREMENTS_SENT.md`). A second copy of the same subject was sent in the same minute, in its own thread; no reply is on that second thread |
| 30 November | Paystack support replied asking only for the business ID. **No question was answered** |
| 4 December | The business ID was supplied with a shortened restatement of the eight questions, asking for written answers and escalation where needed |
| Since | No further reply seen at the time of reading |

**Condition 3 stays unmet**, and with it custody, identity collection, wallet creation and live deposits.

## When the answer arrives, check it against the ORIGINAL questions

The 4 December restatement is shorter and words several topics differently from the 28 November request. An answer to the restatement alone may leave these original points open:

| Original topic (28 November) | In the 4 December restatement |
|---|---|
| Whose BVN is required for a business or cooperative (director, owner, signatory); must names match the BVN; is there a business-entity validation route; required API fields | asks whether BVN and individual details are mandatory and whether business names can be used; **whose BVN, name matching, the business-entity route and the API fields are not asked** |
| The B2B2C naming feature: can it be enabled; format, length, truncation; Wema and Paystack-Titan | asks about naming and format in general; **the B2B2C feature is not named** |
| Can the fee be passed to the person transferring; illustrative settlement breakdown | asks how fees are calculated and deducted; **passing the fee to the payer and the worked breakdown are not asked** |
| Is the one-ledger, many-groups structure permitted | asks about segregation or pooling and custody; **whether the structure is permitted is not asked in those words** |
| Inbound Transfer Approval (Paystack-Titan only): can it be enabled; API accept and reject; rejected funds | asks about approval and rejection in general |
| The 1,000 dedicated-account assignment limit and how to raise it | **replaced by a question on transaction amount limits** |

These matter to the build: fee passing and incidence decide what the books record (the fee-correction plan does not freeze an equality for that reason), and the BVN question decides whether any identity is collected at all.

**Not yet asked at all:** whether two dedicated accounts under one integration can transfer between each other (draft, unsent: `P9_PAYSTACK_FOLLOWUP_VA_TRANSFER.md`).

## Draft follow-up (NOT SENT; the owner decides whether and when)

> Thank you. So that our design matches your requirements, could you also confirm in writing: (a) for a registered business or cooperative as the account customer, whose BVN is required, whether submitted names must match it, whether a business-entity validation route exists, and the exact API fields; (b) whether the B2B2C account-naming feature can be enabled for us, with its format and length limits for both providers; (c) whether the transaction fee can be borne by the person transferring, with a worked example showing gross amount, fee, VAT and the amount settled; (d) whether holding many independent savings groups' money behind one merchant balance, recorded in our ledger, is permitted for our category; (e) the limit on the number of dedicated accounts and how it is raised.

**Suggestion:** wait for their reply to the 4 December message first, then send only the points it leaves open.
