# First release: what each person can do, and what proves it

Written from `25033af3`. The first release is merchant administration, staff and permissions, branches, customers,
savings, collections, remittance, reports, subscription billing and support. Loans, investments and payments follow.

Tests are browser tests in `apps/web/e2e` unless said otherwise; they run Chromium only. "Missing" means no browser
test covers that step.

## Platform administrator

| Journey | Steps | Expected | One refusal | Browser test |
|---|---|---|---|---|
| Sign in | `/platform/login`, password, second factor (set up on first use) | The console, with only the sections the permissions allow | A merchant session opening a console page is refused | `platform-administration`: platform admins manage businesses… |
| Businesses | Businesses, view one, deactivate or reactivate with a reason | The state changes and is in the platform audit | Staff without the lifecycle permission are not offered it | same |
| Platform staff | Platform staff, add, set permissions, deactivate, reactivate | Access follows the permissions at once | Staff without `platform.staff.manage` cannot open the page | same |
| Audit | Platform audit, choose a window, open an event | Each change with who, when and why | Staff without the audit permission are refused | same |
| Subscriptions and invoices | Start a subscription on a business, Billing, issue invoices, confirm a reported payment | The invoice reads Paid and nothing is owed | A second subscription: "This already exists." | `platform-administration`: billing: a subscription is started… |
| Prices and refusing a payment | Billing: set a monthly price or a business's own price; reject a reported payment with a reason | The new price applies; the business sees the payment rejected | Staff without the price permission are not offered it | **Missing** |
| Support | Support, open a ticket, reply, mark it | The business gets a notice and reads the reply | The ticket's text is not put in the team's notices | `support-tickets`: a ticket is opened… |
| Announcements and questions | Support content, publish an announcement, add a question | Only the businesses it is for see it | Another business does not | `support-announcements`: an announcement reaches… |

## Merchant owner

| Journey | Steps | Expected | One refusal | Browser test |
|---|---|---|---|---|
| Open the business | Sign up, confirm the email, sign in, set up the second factor | The dashboard | A used confirmation link; sign-in before confirming | `onboarding`: a business signs up… |
| Get back in | Forgot password; a recovery code or the app's code at sign-in | A new password; signed in | A used reset link; a wrong code | `onboarding` (both first tests) |
| Set up | Set up: branch, savings package, role, invitation | Each appears in its list | A fee rate is not offered where the package has none | `onboarding`: a new business sets itself up… |
| Branches | Add, rename, archive, restore | The list follows | Another business's branch: not found | `refusals`: creates, renames, archives…; another business reaches none… |
| Savings packages | Add, rename, copy, archive, restore | Existing enrolments keep their terms | An archived package cannot be chosen | `savings-package-management`; `savings-first-contribution` |
| Staff | Invite, withdraw, assign role and branch, deactivate, reactivate | The person's access follows | A withdrawn or used invitation link | `staff-management` |
| Roles | Add, set permissions, rename, archive, restore | Holders get exactly those permissions | Staff with read only see no changing buttons | `role-management` |
| Agents | Agents, open one, see collections and hand-ins, deactivate | The agent's session ends at once | A person who is not an agent has no activity | `agent-management` |
| Business settings | Settings, rename | The new name everywhere | Without the update permission the form is absent and the API says no | `business-settings` |
| Reports | Ledger, reports: trial balance, balance sheet, profit and loss | Figures that agree with the approved hand-ins | Without ledger permission there is no Ledger or summary | `journey`; `refusals`: composes the ledger… |
| Audit activity | Audit activity, choose a window | Each money and access change | A non-owner is refused | `journey`; `sign-in`: a person with two businesses… |
| Subscription | Subscription, read the invoice, report a payment | Waiting for confirmation, then Paid | Another business sees none of it | `platform-administration`: billing… |
| Support and notices | Support, send a ticket, read the reply; Notifications | The answer and a notice | Without the support permission the page says so | `support-tickets`; `notifications` |

## Merchant staff

| Journey | Steps | Expected | One refusal | Browser test |
|---|---|---|---|---|
| Join | Email link, choose a password (or accept with the one they have), sign in | Only what the role allows | A used link | `onboarding`; `staff-management` |
| Two businesses | Sign in, choose one | That business only | No session before the choice | `sign-in`: a person with two businesses… |
| Customers | Add, find, edit, assign an agent, deactivate, reactivate | Record and history kept | Without the permission the action is absent | `journey`; `customer-management` |
| Remove personal details | Customer, Remove personal details | Details gone, money history kept | Refused while a balance is not zero | `customer-anonymisation` |
| Savings | Enrol, set a target, move, record a withdrawal | Balances change once | A withdrawal below the balance; an unknown outcome is retried, not repeated | `journey` |
| Cancel a collection | Collections, Cancel entry, reason | Cancelled, not counted | Approved collections have no cancel button | `collections-management` |

## Field agent

| Journey | Steps | Expected | One refusal | Browser test |
|---|---|---|---|---|
| Record a collection, on a phone | `/agent`, sign in, find the customer, amount, confirm | Recorded, awaiting approval | Recorded once if sent twice; a reload ends the session | `onboarding`; `refusals`: an agent records…; `collections-management` |
| Agent of two businesses | `/agent`, sign in, choose one | **Not possible**: the page says it cannot choose yet | | **Missing** |

## Approver

The owner, or staff with `merchant.remittances.approve`.

| Journey | Steps | Expected | One refusal | Browser test |
|---|---|---|---|---|
| Approve a hand-in | Remittances, choose collections, enter the cash, review, confirm | Balances, fees and ledger change once | Cash that does not match: nothing is approved | `journey`; `refusals`: after approval…; an approval pressed twice… |
| Check a past hand-in | Past remittances, Review approved hand-in | Cash, fees and the linked collections and journal | Without the permission approval is not offered | `journey`; `refusals`: a staff member is offered… |

## Customer

**Customers have no screen in this web app.** What exists:

- public pages explaining that their business keeps their records (`public-pages`);
- API sign-in and reading their own savings, made for a mobile app that does not exist yet;
- an API call by which a business can email an invitation to that app. No screen offers it, and the link it sends
  (`/customer/accept`) has no page here. **This is a dead end** if the call is used.

## On a phone

Several tests already run at phone width (agents, customers, settings, roles, packages, staff, platform pages and
public pages). No single test walks every merchant screen at phone width: **missing**.
