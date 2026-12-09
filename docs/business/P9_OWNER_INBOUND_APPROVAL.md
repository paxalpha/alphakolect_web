# AlphaKolect: refusing a transfer before it arrives, or only flagging it

> **7 December 2026: decided under the user's standing rule, with the suggested option of each question (D-12, `docs/architecture/P9_IMPLEMENTATION_PLAN.md` §16.15). Not answered or signed by the owner; the answer lines below stay blank. No further answer is being asked for.**

**For:** the owner of AlphaKolect. **Prepared:** 6 December 2026. **Status: NOT ANSWERED.** Nothing here is decided and nothing is switched on.
**Why:** Paystack told us on 6 December that, **on one of its two partner banks only (Paystack-Titan)**, it can ask our system before crediting a transfer to a customer's account number, and our system can answer "accept" or "reject". We could use that to turn away, for example, a transfer above a limit, one whose sender's name does not match, or one for a blocked customer. Until now you and the team decided the other way: **a transfer over a limit is never refused; it is flagged for a person to look at**, so no one's money is bounced by a rule.

*Please tick one answer. "Not sure" is fine.*

---

## Q1. Over a limit, or from a doubtful sender

- ☐ **Keep it as decided: flag it for a person, never refuse it.** *(Our suggestion.)* Money arrives, and a person decides what to do.
- ☐ Refuse some transfers before they arrive (we would then have to choose which, and a refused transfer goes back to the sender). This needs the partner bank Titan, a new connection from Paystack to us, and a rule for what happens if our system does not answer in time.
- ☐ Not sure

> Answer:

**Answered by:** ______________________ **Date:** ______________________
