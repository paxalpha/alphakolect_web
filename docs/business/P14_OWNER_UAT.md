# AlphaKolect: Testing the System Before It Goes Live

**For:** the owner of AlphaKolect
**Prepared:** 28 November 2026
**Why:** Before AlphaKolect can be used for real, we check it against the rules you signed, and you test it yourself and
sign that it behaves as you expect. Nothing here moves real money or touches the live system: it is all done on test data.
These eleven questions are the choices that are yours. Please tick one box for each. Where we made a suggestion, it is marked.
Nothing is built from your answers until you give them; until then we use the suggestion.

> **No answers are awaited (7 December 2026).** Under the standing rule the recommended options were taken and are recorded in
> `docs/validation/DECISIONS_TAKEN.md`. This form is kept as written; **it was not answered by the owner**.

**Answered by:** ______ **Date:** ______

---

## Q1. The old system's data

All the businesses, customers and money records in the old system are test data (your rule 1.1), and nothing needs to be
carried into the new system unless you ask (rule 1.2).

- ☐ **Confirmed: all of it is test data and none of it is carried over** *(Our suggestion.)*
- ☐ Some of it must be carried over (say which): ______
- ☐ Not sure

## Q2. The one business that used the old system for real-looking work

The old system's records show one business with 25 collections and 25 remittances (₦30,000 in all). We read it as test data.

- ☐ **It is test data; do not re-create it** *(Our suggestion.)*
- ☐ It is a real business; its records must be recreated (we will need to talk to you first)
- ☐ Not sure

## Q3. How money moves between wallets, now that the payment provider is Paystack

*(This is the same question as the wallet-flow confirmation form from the payments team, which you have received and which is still waiting for your answer, `P9_OWNER_WALLET_FLOW_CONFIRMATION.md`. Please answer it once, on whichever form you receive first; the other will be marked as answered. The exact sentences are listed in `docs/validation/BUSINESS_RULE_WALLET_WORDING.md`.)*

Your rules say money moves from a customer's Live wallet to the business's, and from the business's to AlphaKolect's (rules
5.4, 8.2, 10.3). Paystack does not move money between accounts. Inside AlphaKolect these are recorded as entries in the books
between the two wallets, and no transfer is made at the provider. The balances, the entries and the descriptions are what you
see.

- ☐ **I confirm: a move between wallets is an entry in AlphaKolect's books** *(Our suggestion.)*
- ☐ I need money to really move between provider accounts (this may not be possible with Paystack)
- ☐ Not sure

## Q4. Who tests, and who signs

- ☐ **I test myself and I sign** *(Our suggestion.)*
- ☐ A person I name tests, and I sign: name and role ______
- ☐ A person I name tests and signs on my behalf: name and role ______

## Q5. How big will it get?

We need rough numbers to test that the system is fast enough. A guess is fine.

- Businesses in the first year: ______
- Customers per business: ______
- Agents per business: ______
- Collections recorded per business per day: ______
- ☐ I do not know yet; test for a modest size and tell me what you find

## Q6. The agents' and customers' mobile apps

There is no mobile app in the project yet (decision OPEN-16). We can test the agent and customer journeys with a simple
test tool that behaves like the app, but that does not show you what a person would see on a phone.

- ☐ **Test with the simple tool now; test again on a real phone when an app exists** *(Our suggestion.)*
- ☐ I will supply an app or a developer for testing: ______
- ☐ Not sure

## Q7. Telling businesses about changes, and keeping promises (rules 12.2, 12.3)

Your rules say businesses are told in advance about new features and price changes, and any promise to a business is written
down and honoured. These are things you do, not things the system does by itself. We need to know how you will do them so we
can check that the system supports it.

- How will you tell businesses in advance? (for example, an announcement inside the app, an email, both): ______
- Where will promises to a business be written down?: ______
- ☐ I have not decided; show me options before the test

## Q8. Your rules as they stand today

Since you signed the rules, you answered more questions that change the wording in places. For example, on a fixed package the
first-contribution fee is one day's amount, not the whole first collection (rule 6.1, your answer of 25 October). We list
each such change in the test plan.

- ☐ **I confirm: the rules plus my later answers are the rules, and you may write the changes into the rules document** *(Our suggestion.)*
- ☐ I want to read the list first and then decide
- ☐ Not sure

## Q9. "Charges" (the old system's separate charges)

*(**Already answered** on the frontend form, `P13_OWNER_FRONTEND.md` Q1, on 30 November 2026: "Leave it out: package fees cover it". Please do not answer this question again unless you want to change that answer.)*

The old system had a separate "charges" feature that overlapped with package fees: 4 charges were created and none was ever
assigned to a customer. Your rule 9.1 says "charges and fees" are kept. The new system has package fees (rule 6). It has no
separate charges feature yet.

- ☐ **Package fees are enough; do not build a separate charges feature** *(Our suggestion.)*
- ☐ Build a separate charges feature (describe what it should do): ______
- ☐ Decide later

## Q10. Closing an accounting period

The old system had a way to close an accounting period so entries can no longer be added to it. It was never used. The new
system does not have it.

- ☐ **Not needed now** *(Our suggestion.)*
- ☐ I want periods to be closed (say how often): ______
- ☐ Not sure

## Q11. An outside security test before real money

Our own review looks at the system from the inside. A specialist company that has no part in building it can try to break in
from the outside, on a test copy and with your written permission, before any real money is involved. It costs money; the
price depends on the company, and we would bring you quotes before anything is agreed.

- ☐ **Yes: plan for one before real money, and bring me quotes** *(Our suggestion.)*
- ☐ No, our own review is enough
- ☐ Not sure

---

*Until you answer, the plan uses the suggestions above. Thank you; we'll record your answers with the date.*
