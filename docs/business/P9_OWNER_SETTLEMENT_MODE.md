# AlphaKolect: where customers' money lands after Paystack collects it

> **7 December 2026: decided under the user's standing rule, with the suggested option of each question (D-10 and D-11, `docs/architecture/P9_IMPLEMENTATION_PLAN.md` §16.15). Not answered or signed by the owner; the answer lines below stay blank. No further answer is being asked for.**

**For:** the owner of AlphaKolect. **Prepared:** 6 December 2026. **Status: NOT ANSWERED.** Nothing here is decided, and no real deposit can be tested until it is.
**Why:** Paystack told us on 6 December that, **unless we ask otherwise, it moves all the money collected on our customers' account numbers, fees included, to our bank account the next working day.** Only if we ask for "manual payout" does the money stay in a Paystack balance, from which we can withdraw whenever we like. Everything the engineers have built assumes the second way (one Paystack balance). The first way would put the money in **AlphaKolect's own bank account**, which changes who holds it and what has to be checked.

*Please tick one answer for each question. "Not sure" is fine; we will explain in person. Nobody will fill in an answer for you.*

---

## Q1. Which way should the account work?

- ☐ **Ask Paystack for manual payout: money stays in the Paystack balance.** *(Our suggestion: it is what has been designed, and it keeps money out of our own bank account. It still needs a lawyer's and Paystack's written word on who holds it, as you decided on 19 November.)*
- ☐ Leave it as Paystack sets it: money goes to our bank account every day. *(This needs a different design for checking the money, and a lawyer's advice on holding customers' money.)*
- ☐ Not sure

> Answer:

---

## Q2. Until this is answered

- ☐ **No real deposit, even a test one, is made until the way is chosen and written down.** *(Our suggestion.)*
- ☐ Not sure

> Answer:

**Answered by:** ______________________ **Date:** ______________________
