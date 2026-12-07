# AlphaKolect: how money moves between wallets, for you to confirm

> **7 December 2026: decided under the user's standing rule, with the suggested option of each question (D-1 to D-5, `docs/architecture/P9_IMPLEMENTATION_PLAN.md` §16.15). Not answered or signed by the owner; the answer lines below stay blank. No further answer is being asked for.**

**For:** the owner of AlphaKolect
**Prepared:** 30 November 2026
**Why:** The engineers and the reviewer have written down how money is supposed to move when a customer pays in, when a customer makes an Ajo contribution, and when a business pays its AlphaKolect subscription. Some of the old wording in the project's documents sounded as if money moves from one Paystack account to another. **It does not, and nobody has found a way for it to.** We need you to confirm that our description is the right one before anything is built on it. Nothing here moves real money: the system runs against Paystack's test mode only.

**Answered by:** _(not answered yet)_ **Date:** _(not answered yet)_

*Please tick one answer for each question. If you are not sure, tick "Not sure" and we will explain it in person. Nobody will fill in an answer for you.*

---

## The picture in plain words

- Paystack gives a person or a business a **bank account number** to pay into. Behind all those numbers there is **one balance** on AlphaKolect's Paystack account.
- AlphaKolect's own records (the books) say **how much of that one balance belongs to whom**: each customer, each business, and AlphaKolect itself.
- Money only really leaves Paystack when it is paid out to a bank account, and **payouts are switched off**.
- So "moving money" from a customer to an Ajo group, or from a business to AlphaKolect, is a **change in the records**. Nothing travels between Paystack accounts, and Paystack is not asked to do anything.

---

## Q1. A customer pays money in

The customer sends a bank transfer to **their own account number**. That is the only time Paystack is involved. Paystack may keep a **fee** from that transfer, and tells us the exact fee each time. We record what Paystack tells us, and we never guess the fee.

- ☐ **Yes: a customer adds money by sending a bank transfer to their own account number, and this is the only step that involves Paystack.** *(Our suggestion.)*
- ☐ No, I want it to work differently: ______________________
- ☐ Not sure

> Answer:

---

## Q2. A customer's Ajo contribution

When a customer contributes to an Ajo group, or pays a merchant, from the money already in their wallet, this is **only a change in AlphaKolect's records**. Paystack is not called and there is no Paystack fee.

- ☐ **Yes: it is a change in the records only, with no Paystack involvement and no Paystack fee.** *(Our suggestion.)*
- ☐ No, I want it to work differently: ______________________
- ☐ Not sure

> Answer:

---

## Q3. A business's subscription to AlphaKolect

When a business pays its subscription out of its wallet, this is also **only a change in the records**: the business's share goes down and AlphaKolect's share goes up. Paystack is not called and there is no Paystack fee.

- ☐ **Yes: it is a change in the records only.** *(Our suggestion.)*
- ☐ No, I want it to work differently: ______________________
- ☐ Not sure

> Answer:

---

## Q4. Nothing moves between Paystack accounts

We have **not found, and do not claim,** that Paystack can move money directly from one customer's account number to another account number, or that it would be free. We are asking Paystack. Until Paystack answers in writing, the system will not rely on it, and will use changes in the records instead.

- ☐ **Understood. Build without any transfer between Paystack accounts, and wait for Paystack's written answer before changing that.** *(Our suggestion.)*
- ☐ I want to speak to Paystack myself before any more is built.
- ☐ Not sure

> Answer:

---

## Q5. Who pays the fee when a customer pays money in

Today, when money arrives in a **business's** account, you decided the business bears Paystack's fee (your answer to Q2 in the earlier Paystack form). For a **customer** paying into their own account number the same fee would apply. We suggest the customer bears it: their wallet is credited what actually arrived, which is the amount sent less Paystack's fee, and AlphaKolect pays nothing.

- ☐ **The customer bears the fee: their wallet is credited the amount less Paystack's fee.** *(Our suggestion.)*
- ☐ AlphaKolect bears the fee: the customer's wallet is credited the full amount.
- ☐ Not sure

> Answer:

---

*What happens after you answer:* nothing is built from your answers by itself. The project lead and the independent reviewer read them, the documents are corrected to match, and Paystack's written reply is still needed on two points we cannot settle ourselves (customer accounts, and whether a fee applies).
