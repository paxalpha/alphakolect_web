# AlphaKolect API reference for the phone apps

Generated from [`mobile.v1.json`](mobile.v1.json) — do not edit by hand. Read [the guide](MOBILE_GUIDE.md) first.

Every operation can also answer with the standard error ([ErrorResponse](#errorresponse)).

## Agent app

### `POST /v1/auth/agent/login`

Agent sign-in (mobile): tokens in the body, or the businesses to choose from.

No sign-in needed.

Body: [AgentLoginRequest](#agentloginrequest)

| Status | Meaning | Body |
|---|---|---|
| 200 | Signed in, or a choice is needed | [AgentLoginResponse](#agentloginresponse) |
| 400 | VALIDATION_ERROR | [ErrorResponse](#errorresponse) |
| 401 | INVALID_CREDENTIALS — identical for every reason, including "not an agent" | [ErrorResponse](#errorresponse) |
| 403 | EMAIL_VERIFICATION_REQUIRED — only after correct credentials | [ErrorResponse](#errorresponse) |
| 429 | RATE_LIMITED | [ErrorResponse](#errorresponse) |

### `POST /v1/auth/agent/login/select`

Finish agent sign-in by choosing a business (the selection token is used up either way).

No sign-in needed.

Body: [AgentSelectRequest](#agentselectrequest)

| Status | Meaning | Body |
|---|---|---|
| 200 | Signed in | [AgentTokens](#agenttokens) |
| 400 | VALIDATION_ERROR | [ErrorResponse](#errorresponse) |
| 401 | INVALID_OR_EXPIRED_TOKEN — the same for every reason | [ErrorResponse](#errorresponse) |
| 429 | RATE_LIMITED | [ErrorResponse](#errorresponse) |

### `POST /v1/auth/agent/refresh`

Rotate an agent refresh token: new tokens; the old refresh token is spent (reuse ends the session).

No sign-in needed.

Body: [AgentRefreshRequest](#agentrefreshrequest)

| Status | Meaning | Body |
|---|---|---|
| 200 | New tokens | [AgentTokens](#agenttokens) |
| 400 | VALIDATION_ERROR | [ErrorResponse](#errorresponse) |
| 401 | INVALID_OR_EXPIRED_TOKEN — the same for every reason (also for a web refresh token) | [ErrorResponse](#errorresponse) |
| 429 | RATE_LIMITED | [ErrorResponse](#errorresponse) |

### `GET /v1/agent/membership`

The signed-in agent’s membership and business, as of this request.

Needs `Authorization: Bearer <accessToken>`.

| Status | Meaning | Body |
|---|---|---|
| 200 | The current membership | [CurrentMembership](#currentmembership) |

### `GET /v1/agent/customers`

The signed-in agent’s own customers.

Needs `Authorization: Bearer <accessToken>`.

| Parameter | In | Required | Type |
|---|---|---|---|
| `cursor` | query | no | string |
| `limit` | query | no | integer |
| `search` | query | no | string |

| Status | Meaning | Body |
|---|---|---|
| 200 | One page of the agent’s customers | [AgentCustomerList](#agentcustomerlist) |
| 400 | VALIDATION_ERROR; INVALID_CURSOR | [ErrorResponse](#errorresponse) |

### `POST /v1/agent/customers`

Add a customer in the field; the customer is the agent’s.

Needs `Authorization: Bearer <accessToken>`.

Body: [AgentCreateCustomerRequest](#agentcreatecustomerrequest)

| Status | Meaning | Body |
|---|---|---|
| 201 | The customer | [AgentCustomer](#agentcustomer) |
| 400 | VALIDATION_ERROR | [ErrorResponse](#errorresponse) |
| 409 | PHONE_TAKEN — another customer of the business has this phone number | [ErrorResponse](#errorresponse) |
| 422 | INVALID_BRANCH — not an active branch of the business | [ErrorResponse](#errorresponse) |

### `POST /v1/agent/collections`

Record a cash collection from one of the agent’s own customers (counted in their savings once the business approves it).

Needs `Authorization: Bearer <accessToken>`.

| Parameter | In | Required | Type |
|---|---|---|---|
| `idempotency-key` | header | yes | string |

Body: [RecordCollectionRequest](#recordcollectionrequest)

| Status | Meaning | Body |
|---|---|---|
| 201 | Recorded (or, for a retry, the first answer) | [AgentCollection](#agentcollection) |
| 400 | VALIDATION_ERROR | [ErrorResponse](#errorresponse) |
| 404 | NOT_FOUND — not one of the agent’s customers | [ErrorResponse](#errorresponse) |
| 409 | IDEMPOTENCY_KEY_REUSED — the key was used with another request; INVALID_LIFECYCLE_TRANSITION — the customer is not active | [ErrorResponse](#errorresponse) |
| 422 | NOT_ENROLLED — the customer has no package; INVALID_AMOUNT — not the package’s amount or a multiple of it (fixed), or below its minimum (flexible) | [ErrorResponse](#errorresponse) |

### `GET /v1/agent/collections`

The collections the signed-in agent recorded.

Needs `Authorization: Bearer <accessToken>`.

| Parameter | In | Required | Type |
|---|---|---|---|
| `cursor` | query | no | string |
| `limit` | query | no | integer |
| `status` | query | no | [CollectionStatus](#collectionstatus) |

| Status | Meaning | Body |
|---|---|---|
| 200 | One page, oldest first | [AgentCollectionList](#agentcollectionlist) |
| 400 | VALIDATION_ERROR; INVALID_CURSOR | [ErrorResponse](#errorresponse) |

### `GET /v1/agent/collections/totals`

What the signed-in agent collected today, and what of theirs still awaits approval.

Needs `Authorization: Bearer <accessToken>`.

| Status | Meaning | Body |
|---|---|---|
| 200 | The totals | [AgentCollectionTotals](#agentcollectiontotals) |

## Customer app

### `POST /v1/auth/customer/login`

Customer sign-in (mobile): tokens in the body, or the businesses to choose from.

No sign-in needed.

Body: [CustomerLoginRequest](#customerloginrequest)

| Status | Meaning | Body |
|---|---|---|
| 200 | Signed in, or a choice is needed | [CustomerLoginResponse](#customerloginresponse) |
| 400 | VALIDATION_ERROR | [ErrorResponse](#errorresponse) |
| 401 | INVALID_CREDENTIALS — identical for every reason, including "not a customer" | [ErrorResponse](#errorresponse) |
| 403 | EMAIL_VERIFICATION_REQUIRED — only after correct credentials | [ErrorResponse](#errorresponse) |
| 429 | RATE_LIMITED | [ErrorResponse](#errorresponse) |

### `POST /v1/auth/customer/login/select`

Finish customer sign-in by choosing a business (the selection token is used up either way).

No sign-in needed.

Body: [CustomerSelectRequest](#customerselectrequest)

| Status | Meaning | Body |
|---|---|---|
| 200 | Signed in | [CustomerTokens](#customertokens) |
| 400 | VALIDATION_ERROR | [ErrorResponse](#errorresponse) |
| 401 | INVALID_OR_EXPIRED_TOKEN — the same for every reason | [ErrorResponse](#errorresponse) |
| 429 | RATE_LIMITED | [ErrorResponse](#errorresponse) |

### `POST /v1/auth/customer/refresh`

Rotate a customer refresh token: new tokens; the old one is spent (reuse ends the session).

No sign-in needed.

Body: [CustomerRefreshRequest](#customerrefreshrequest)

| Status | Meaning | Body |
|---|---|---|
| 200 | New tokens | [CustomerTokens](#customertokens) |
| 400 | VALIDATION_ERROR | [ErrorResponse](#errorresponse) |
| 401 | INVALID_OR_EXPIRED_TOKEN — the same for every reason (also for another audience’s token) | [ErrorResponse](#errorresponse) |
| 429 | RATE_LIMITED | [ErrorResponse](#errorresponse) |

### `POST /v1/auth/customer/invitation/accept`

Accept a business’s app link: a new person sets their password; an existing account confirms with its own (then sign in).

No sign-in needed.

Body: [AcceptCustomerInvitationRequest](#acceptcustomerinvitationrequest)

| Status | Meaning | Body |
|---|---|---|
| 204 | Accepted: the customer can sign in from now on | – |
| 400 | INVALID_INVITATION — the same for every reason; or VALIDATION_ERROR | [ErrorResponse](#errorresponse) |
| 422 | WEAK_PASSWORD — a new password that is too short or too common | [ErrorResponse](#errorresponse) |
| 429 | RATE_LIMITED | [ErrorResponse](#errorresponse) |

### `GET /v1/customer/me`

The signed-in customer’s own record and business, as of this request.

Needs `Authorization: Bearer <accessToken>`.

| Status | Meaning | Body |
|---|---|---|
| 200 | The customer | [CustomerSelf](#customerself) |

### `GET /v1/customer/savings`

The signed-in customer’s savings, with what awaits the business’s confirmation.

Needs `Authorization: Bearer <accessToken>`.

| Status | Meaning | Body |
|---|---|---|
| 200 | The customer’s savings | [CustomerSavings](#customersavings) |

### `GET /v1/customer/savings/collections`

The signed-in customer’s collections, pending ones included.

Needs `Authorization: Bearer <accessToken>`.

| Parameter | In | Required | Type |
|---|---|---|---|
| `cursor` | query | no | string |
| `limit` | query | no | integer |

| Status | Meaning | Body |
|---|---|---|
| 200 | One page, oldest first | [CustomerCollectionList](#customercollectionlist) |
| 400 | VALIDATION_ERROR; INVALID_CURSOR | [ErrorResponse](#errorresponse) |

## Both apps

### `GET /v1/health`

Liveness check.

No sign-in needed.

| Status | Meaning | Body |
|---|---|---|
| 200 | The API process is up | [HealthResponse](#healthresponse) |

### `POST /v1/auth/logout`

End the current session.

Needs `Authorization: Bearer <accessToken>`.

| Status | Meaning | Body |
|---|---|---|
| 204 | Signed out | – |

### `GET /v1/auth/session`

The current session.

Needs `Authorization: Bearer <accessToken>`.

| Status | Meaning | Body |
|---|---|---|
| 200 | The current session | [CurrentSession](#currentsession) |

### `POST /v1/auth/password/forgot`

Email a password reset link (or, for an account that has never had a password, a setup link).

No sign-in needed.

Body: [ForgotPasswordRequest](#forgotpasswordrequest)

| Status | Meaning | Body |
|---|---|---|
| 202 | Accepted — identical for every email (D12) | [PasswordEmailPending](#passwordemailpending) |
| 400 | VALIDATION_ERROR | [ErrorResponse](#errorresponse) |
| 429 | RATE_LIMITED | [ErrorResponse](#errorresponse) |

### `POST /v1/auth/password/change`

Change the password; every session of the account ends, including this one.

Needs `Authorization: Bearer <accessToken>`.

Body: [ChangePasswordRequest](#changepasswordrequest)

| Status | Meaning | Body |
|---|---|---|
| 204 | Password changed; every session revoked and this browser signed out | – |
| 400 | VALIDATION_ERROR | [ErrorResponse](#errorresponse) |
| 401 | INVALID_CREDENTIALS — the current password is wrong | [ErrorResponse](#errorresponse) |
| 422 | WEAK_PASSWORD | [ErrorResponse](#errorresponse) |
| 429 | RATE_LIMITED | [ErrorResponse](#errorresponse) |

## Shapes

### AcceptCustomerInvitationRequest

| Field | Type | Always there | Notes |
|---|---|---|---|
| `token` | string | yes |  |
| `email` | [Email](#email) | yes |  |
| `password` | [NewPassword](#newpassword) | yes |  |

### AgentCollection

A collection the agent recorded

| Field | Type | Always there | Notes |
|---|---|---|---|
| `collectionId` | [Id](#id) | yes |  |
| `customerId` | [Id](#id) | yes |  |
| `packageId` | [Id](#id) | yes |  |
| `amount` | [Money](#money) | yes |  |
| `days` | integer or null | yes |  |
| `collectedOn` | [LedgerDate](#ledgerdate) | yes |  |
| `status` | [CollectionStatus](#collectionstatus) | yes |  |
| `createdAt` | [Timestamp](#timestamp) | yes |  |
| `approvedAt` | [Timestamp](#timestamp) or null | yes |  |
| `cancelledAt` | [Timestamp](#timestamp) or null | yes |  |
| `reversedAt` | [Timestamp](#timestamp) or null | no |  |

### AgentCollectionList

Oldest first

| Field | Type | Always there | Notes |
|---|---|---|---|
| `items` | list of [AgentCollection](#agentcollection) | yes |  |
| `nextCursor` | string or null | yes |  |

### AgentCollectionTotals

date is today in Lagos. today: collected that day, cancelled ones left out. waiting: awaiting approval, whatever its day.

| Field | Type | Always there | Notes |
|---|---|---|---|
| `date` | [LedgerDate](#ledgerdate) | yes |  |
| `today` | [CollectionTotal](#collectiontotal) | yes |  |
| `waiting` | [CollectionTotal](#collectiontotal) | yes |  |

### AgentCreateCustomerRequest

A customer an agent adds is the agent’s

| Field | Type | Always there | Notes |
|---|---|---|---|
| `branchId` | [Id](#id) | yes |  |
| `fullName` | string | yes |  |
| `phone` | string | yes | A phone number; 0XXXXXXXXXX is read as a Nigerian number (+234) |
| `email` | [Email](#email) | no |  |
| `address` | string | no |  |
| `nickname` | string | no |  |

### AgentCustomer

One of the agent’s own customers

| Field | Type | Always there | Notes |
|---|---|---|---|
| `customerId` | [Id](#id) | yes |  |
| `branchId` | [Id](#id) | yes |  |
| `fullName` | string | yes |  |
| `phone` | string or null | yes |  |
| `email` | string or null | yes |  |
| `address` | string or null | yes |  |
| `nickname` | string or null | yes |  |
| `status` | [CustomerStatus](#customerstatus) | yes |  |
| `createdAt` | [Timestamp](#timestamp) | yes |  |

### AgentCustomerList

The agent’s customers now, oldest first

| Field | Type | Always there | Notes |
|---|---|---|---|
| `items` | list of [AgentCustomer](#agentcustomer) | yes |  |
| `nextCursor` | string or null | yes |  |

### AgentLoginRequest

| Field | Type | Always there | Notes |
|---|---|---|---|
| `email` | [Email](#email) | yes |  |
| `password` | string | yes |  |

### AgentLoginResponse

{ accessToken: string, refreshToken: string, refreshTokenExpiresAt: string (date-time), session: [Session](#session), status: `"authenticated"` } or { status: `"membership_selection_required"`, selectionToken: string, memberships: list of [AgentMembershipChoice](#agentmembershipchoice) }

### AgentMembershipChoice

| Field | Type | Always there | Notes |
|---|---|---|---|
| `selectionId` | [Id](#id) | yes |  |
| `merchantName` | string | yes |  |

### AgentRefreshRequest

| Field | Type | Always there | Notes |
|---|---|---|---|
| `refreshToken` | string | yes |  |

### AgentSelectRequest

| Field | Type | Always there | Notes |
|---|---|---|---|
| `selectionToken` | string | yes |  |
| `selectionId` | [Id](#id) | yes |  |

### AgentTokens

A signed-in agent session

| Field | Type | Always there | Notes |
|---|---|---|---|
| `accessToken` | string | yes |  |
| `refreshToken` | string | yes |  |
| `refreshTokenExpiresAt` | string (date-time) | yes |  |
| `session` | [Session](#session) | yes |  |

### AmountMinor

Non-negative amount in minor units (kobo) as a decimal digit string

string

### ChangePasswordRequest

| Field | Type | Always there | Notes |
|---|---|---|---|
| `currentPassword` | string | yes |  |
| `newPassword` | [NewPassword](#newpassword) | yes |  |

### CollectionStatus

`recorded`, `approved`, `cancelled`

### CollectionTotal

| Field | Type | Always there | Notes |
|---|---|---|---|
| `amount` | [Money](#money) | yes |  |
| `count` | integer | yes |  |

### Currency

ISO 4217 currency code. Only NGN is accepted.

`"NGN"`

### CurrentMembership

The caller’s own membership and effective permissions, as of this request

| Field | Type | Always there | Notes |
|---|---|---|---|
| `membershipId` | [Id](#id) | yes |  |
| `kind` | [MembershipKind](#membershipkind) | yes |  |
| `roleId` | [Id](#id) or null | yes |  |
| `branchId` | [Id](#id) or null | yes |  |
| `merchant` | [MerchantProfile](#merchantprofile) | yes |  |
| `permissions` | list of string | yes |  |
| `restricted` | boolean | yes |  |

### CurrentSession

The signed-in session and its effective permissions, as of this request

| Field | Type | Always there | Notes |
|---|---|---|---|
| `identityId` | [Id](#id) | yes |  |
| `audience` | [SessionAudience](#sessionaudience) | yes |  |
| `membershipId` | [Id](#id) | yes |  |
| `merchantId` | [Id](#id) or null | yes |  |
| `scope` | `full`, `mfa_enrollment` | yes |  |
| `permissions` | list of string | yes |  |

### CustomerCollection

One of the customer’s collections; "recorded" is awaiting the business’s confirmation

| Field | Type | Always there | Notes |
|---|---|---|---|
| `collectionId` | [Id](#id) | yes |  |
| `amount` | [Money](#money) | yes |  |
| `days` | integer or null | yes |  |
| `collectedOn` | [LedgerDate](#ledgerdate) | yes |  |
| `status` | [CollectionStatus](#collectionstatus) | yes |  |
| `fee` | [Money](#money) or null | yes |  |
| `createdAt` | [Timestamp](#timestamp) | yes |  |
| `approvedAt` | [Timestamp](#timestamp) or null | yes |  |
| `cancelledAt` | [Timestamp](#timestamp) or null | yes |  |
| `reversedAt` | [Timestamp](#timestamp) or null | no |  |

### CustomerCollectionList

Oldest first

| Field | Type | Always there | Notes |
|---|---|---|---|
| `items` | list of [CustomerCollection](#customercollection) | yes |  |
| `nextCursor` | string or null | yes |  |

### CustomerLoginRequest

[AgentLoginRequest](#agentloginrequest)

### CustomerLoginResponse

[AgentLoginResponse](#agentloginresponse)

### CustomerRefreshRequest

[AgentRefreshRequest](#agentrefreshrequest)

### CustomerSavings

A customer’s savings at a glance

| Field | Type | Always there | Notes |
|---|---|---|---|
| `customerId` | [Id](#id) | yes |  |
| `packageId` | [Id](#id) or null | yes |  |
| `nextPackageId` | [Id](#id) or null | yes |  |
| `enrolledAt` | [Timestamp](#timestamp) or null | yes |  |
| `cycle` | { number: integer, startsOn: [LedgerDate](#ledgerdate), endsOn: [LedgerDate](#ledgerdate) } or null | yes |  |
| `savings` | [Money](#money) | yes |  |
| `targetSavings` | [Money](#money) | yes |  |
| `awaitingConfirmation` | [Money](#money) | yes |  |
| `goal` | { amount: [Money](#money) or null, date: [LedgerDate](#ledgerdate) or null } or null | yes |  |

### CustomerSelectRequest

[AgentSelectRequest](#agentselectrequest)

### CustomerSelf

The signed-in customer’s own record and business

| Field | Type | Always there | Notes |
|---|---|---|---|
| `customerId` | [Id](#id) | yes |  |
| `merchant` | { merchantId: [Id](#id), name: string } | yes |  |
| `branchId` | [Id](#id) | yes |  |
| `fullName` | string | yes |  |
| `phone` | string or null | yes |  |
| `email` | string or null | yes |  |
| `address` | string or null | yes |  |
| `nickname` | string or null | yes |  |

### CustomerStatus

`active`, `deactivated`, `anonymised`

### CustomerTokens

A signed-in customer session

[AgentTokens](#agenttokens)

### Email

string (email)

### ErrorCode

string

### ErrorResponse

Every error response uses this envelope

| Field | Type | Always there | Notes |
|---|---|---|---|
| `error` | { code: [ErrorCode](#errorcode), message: string, details: any, requestId: string } | yes |  |

### ForgotPasswordRequest

| Field | Type | Always there | Notes |
|---|---|---|---|
| `email` | [Email](#email) | yes |  |

### HealthResponse

| Field | Type | Always there | Notes |
|---|---|---|---|
| `status` | `"ok"` | yes |  |

### Id

UUIDv7 identifier

string (uuid)

### LedgerDate

A calendar date (YYYY-MM-DD)

string (date)

### MembershipKind

`owner`, `staff`, `agent`

### MerchantProfile

The business the session belongs to

| Field | Type | Always there | Notes |
|---|---|---|---|
| `merchantId` | [Id](#id) | yes |  |
| `name` | string | yes |  |
| `status` | [MerchantStatus](#merchantstatus) | yes |  |

### MerchantStatus

`pending_verification`, `active`, `deactivated`

### Money

An amount of money

| Field | Type | Always there | Notes |
|---|---|---|---|
| `amountMinor` | [AmountMinor](#amountminor) | yes |  |
| `currency` | [Currency](#currency) | yes |  |

### NewPassword

12-128 characters, no composition rules; very common passwords are refused (422 WEAK_PASSWORD, D10)

string

### PasswordEmailPending

If the email has an account, a link has been sent to it. Identical for every email.

| Field | Type | Always there | Notes |
|---|---|---|---|
| `status` | `"password_email_sent"` | yes |  |

### RecordCollectionRequest

| Field | Type | Always there | Notes |
|---|---|---|---|
| `customerId` | [Id](#id) | yes |  |
| `amountMinor` | [AmountMinor](#amountminor) | yes |  |

### Session

The signed-in session

| Field | Type | Always there | Notes |
|---|---|---|---|
| `identityId` | [Id](#id) | yes |  |
| `audience` | [SessionAudience](#sessionaudience) | yes |  |
| `membershipId` | [Id](#id) | yes |  |
| `merchantId` | [Id](#id) or null | yes |  |
| `scope` | `full`, `mfa_enrollment` | yes |  |

### SessionAudience

`platform`, `merchant`, `agent`, `customer`

### Timestamp

ISO 8601, UTC

string (date-time)
