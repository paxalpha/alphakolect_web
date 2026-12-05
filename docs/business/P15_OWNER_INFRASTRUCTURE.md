# AlphaKolect: Where the system will run, and what happens to the old one

**For:** the owner of AlphaKolect
**Prepared:** 28 November 2026
**Why:** The last stage puts the new system on its own servers, keeps backups, watches it, and retires the old one. Almost all of
that is technical and needs nothing from you. The questions below are the ones only you can answer: money, where information may
be kept, who is called when something breaks, how long information is kept, and what happens to the old server. Each has our
suggestion. **Nothing is switched on, moved or deleted because of these questions:** they only shape the plan, and a separate
approval is asked before anything goes live.

As before, **"Not sure" is a fine answer**, and we will explain it in person. The full plan is
`docs/architecture/P15_IMPLEMENTATION_PLAN.md`; you do not need to read it to answer.

**Answered by:** _______________ **Date:** _______________

---

## Q1. What you will pay each month for the servers and the database

The system needs a place to run and a database that copies itself, so that if one fails another takes over and no more than 5
minutes of activity is lost (your earlier decision). A cheaper single database cannot do that. A rough monthly range, which we
will turn into a firm figure before anything is bought:

- ☐ **We will bring you two or three real prices for the setup that meets your recovery rule, and you decide then** *(Our suggestion: we do not know the prices yet, and you should see them before agreeing to a range.)*
- ☐ Up to a limit I set now: ______ per month
- ☐ A cheaper setup, even if recovery is slower than I decided before (we will explain what you would be giving up)
- ☐ Not sure

## Q2. Where the information may be kept

The database and its backups sit in a data centre in some country. Some laws or your own privacy promises may say it must stay in
Nigeria, or in a particular place.

- ☐ **No rule: wherever gives the best reliability and price** *(Our suggestion only if a lawyer or your privacy notice does not say otherwise.)*
- ☐ It must stay in Nigeria
- ☐ It must stay in: ______
- ☐ Not sure: ask a lawyer first

## Q3. What the privacy notice says about backups

When the monthly clean-up deletes an old activity entry, a copy can survive in the backups for up to 35 days (your decision).
The privacy notice should say so in plain words.

- ☐ **"Deleted from our live records at once, and from backups within 35 days."** *(Our suggestion.)*
- ☐ Other wording: ______
- ☐ Not sure

## Q4. Who is called when something breaks, and how

The system will raise an alarm if it stops, if payments are stuck, if the books and Paystack disagree, or if a backup fails. Names
and ways to reach them:

- First person: ______________ by: ☐ phone call ☐ SMS ☐ WhatsApp ☐ email
- Second person, if the first does not answer within 15 minutes: ______________ by: ☐ phone call ☐ SMS ☐ WhatsApp ☐ email
- ☐ **Both you and the project lead, as the first and second** *(Our suggestion.)*
- ☐ Not sure

## Q5. How long to keep what a payment provider sends us

When someone pays into a business's account, Paystack sends AlphaKolect a notification. It contains the payment details and
possibly details of the person who paid. After the payment is checked and recorded in the books, the notification's full text is
only needed if there is a dispute or an investigation. The books themselves are kept as your rules say; this question is only about
the notification's raw text.

- ☐ **Keep the full text for 90 days after the payment is dealt with, then wipe the text and keep only a short record that it arrived (its reference, when, and what was decided)** *(Our suggestion.)*
- ☐ Keep the full text for ______ days, then wipe it as above
- ☐ Keep the full text for as long as the books are kept
- ☐ Not sure

## Q6. The name for the practice copy

Before the real system opens, a practice copy (a "staging" site) is used to try each release and to let you check the system. It
needs its own web address, for example `staging.alphakolect.com`.

- ☐ **`staging.alphakolect.com`** *(Our suggestion.)*
- ☐ Another name: ______
- ☐ Not sure

## Q7. The other businesses' websites and email on the old server

The old server also runs other clients' websites and email, not only AlphaKolect. The new plan removes only AlphaKolect from it and
leaves everything else untouched, and never changes any record that belongs to them.

- ☐ **Leave the old server and the other clients exactly as they are; remove only AlphaKolect's parts, when you approve it** *(Our suggestion.)*
- ☐ The other clients will be moved or closed separately; I will say when
- ☐ Not sure: please list what is on the server first

## Q8. Which web address AlphaKolect's own email is sent from

Messages such as "confirm your email" and "reset your password" need DNS records added at your domain provider so they are not
treated as junk.

- ☐ **Send from an address on the AlphaKolect domain (for example `no-reply@alphakolect.com`) and add the records there; you, or someone you name, adds them at Namecheap when we give you the exact list** *(Our suggestion.)*
- ☐ Send from the company address on `paxalphaltd.com` instead: ______
- ☐ Not sure

## Q9. The final copy of the old system

Before the old system is switched off, we will keep one last encrypted copy of its database and files, so nothing is lost by
accident. That copy holds old test accounts and whatever else is in the old database.

- ☐ **Keep it for 12 months, locked, readable only by you, then destroy it** *(Our suggestion.)*
- ☐ Keep it for ______ months, readable by: ______
- ☐ Destroy it as soon as the new system is live
- ☐ Keep it permanently
- ☐ Not sure

---

*Nothing here approves putting the system live, moving the web address, closing the old system or paying a bill. Each of those has
its own approval later.*
