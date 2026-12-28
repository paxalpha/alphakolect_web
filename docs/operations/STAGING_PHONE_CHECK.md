# Checking staging on real phones

About 30 minutes. The automated walk uses a computer pretending to be a phone; this is the check it cannot do.

**Use invented names, numbers and money only.** Never type a real person's name, phone number or address.

## You need

- One Android phone (use Chrome) and one iPhone (use Safari). Do every line on both if you can. If only one person is
  testing, do all three roles on one phone, then all of them again on the other.
- The staging address, starting with `https://`.
- An authenticator app on the phone (for example Google Authenticator or Microsoft Authenticator).

**Set up beforehand, on a computer (not part of the 30 minutes).** The invitation emails only reach the staging test
inbox, so whoever installed staging does this: sign up an invented business, add a branch and a savings package, invite
a cashier (staff, in that branch, allowed to view customers and savings and to approve remittances) and an agent, and
set both passwords from the emails.

All phones on one Wi-Fi share a limit of about 10 sign-in tries a minute. If sign-in refuses you, wait a minute.

## How to mark a line

Tick the phone if you saw exactly what the line says. If not, do not tick: write the line number, the phone, what you
did and what you saw, and take a screenshot (invented data only, so it is safe to share).

## Every screen, all the time

While doing the lines below, stop and note it if you ever see: the page sliding sideways; text or buttons cut off or on
top of each other; a button too small to press; a blank page; or a warning that the connection is not secure.

## Owner (about 10 minutes)

| # | Do this | You must see | Android | iPhone |
|---|---|---|---|---|
| 1 | Open the staging address. | The page loads, with a padlock or no warning beside the address. | ☐ | ☐ |
| 2 | Sign in as the owner. If asked, set up the second factor with the authenticator app: copy the key, switch to the app, switch back. | You come back to the same step, not to the start. The code is accepted and the business name appears. | ☐ | ☐ |
| 3 | Open **Customers**, then **Add a customer**. Add an invented customer, assigned to the agent. On their page, put them on the savings package. | The keyboard does not hide the box you are typing in. The customer's page shows their name and the package. | ☐ | ☐ |
| 4 | Open **Customers** again and search for the new name. | That customer is listed. | ☐ | ☐ |
| 5 | Press **Sign out**, then the phone's back button (on iPhone, swipe back). | The sign-in page, and after going back still nothing of the business. | ☐ | ☐ |

## Agent (about 10 minutes)

The agent's page is the staging address followed by `/agent`.

| # | Do this | You must see | Android | iPhone |
|---|---|---|---|---|
| 6 | Sign in as the agent. | **Record a collection** and **Your collections**. | ☐ | ☐ |
| 7 | Type the customer's name under **Find a customer** and press **Find**. Choose them. Tap **Cash collected**. | The customer is found. A number keyboard with a decimal point opens. | ☐ | ☐ |
| 8 | Enter 1000, press **Review**, then press **Confirm and record** twice quickly. | A message that NGN 1,000.00 was recorded. It is listed **once**, as **Awaiting approval**. | ☐ | ☐ |
| 9 | Enter 500 for the same customer and press **Review**. Turn on airplane mode. Press **Confirm and record**. | A message that the outcome is still unknown. Nothing says it was recorded. | ☐ | ☐ |
| 10 | Turn airplane mode off, wait for the connection, press **Retry this entry**. Do not reload the page. | It says NGN 500.00 was recorded. It is listed **once**, not twice. | ☐ | ☐ |
| 11 | Lock the phone for one minute, then unlock it. | Either your page as you left it, or the sign-in form. No error and no blank page. | ☐ | ☐ |
| 12 | Reload the page. | The sign-in form. Nothing of the customers is shown. | ☐ | ☐ |

## Cashier (about 10 minutes)

| # | Do this | You must see | Android | iPhone |
|---|---|---|---|---|
| 13 | Sign in as the cashier at the staging address (set up the second factor if asked). Open **Remittances**. | The agent can be chosen, and the two collections are listed. No **Ledger** or **Set up** in the menu. | ☐ | ☐ |
| 14 | Press **Select all**. Enter the cash counted as 1500 and press **Review approval**. | A summary with the agent's name and NGN 1,500.00. Nothing is approved yet. | ☐ | ☐ |
| 15 | Turn on airplane mode, then press **Confirm and approve**. | A message that the approval outcome is unknown, with the two collections. | ☐ | ☐ |
| 16 | Turn airplane mode off and press **Check submitted hand-in**, then **Resubmit the same hand-in**. | It is approved. Past remittances shows **one** hand-in of NGN 1,500.00. | ☐ | ☐ |
| 17 | Press **Sign out**. Sign in as the owner and open the customer. | The customer's savings have gone up (by NGN 1,500.00, less any fee of the package). | ☐ | ☐ |

## Afterwards

Record: who tested, the date, each phone's model and software version, and every line not ticked. A line not ticked is
a fault to report, not something to try again until it passes.
