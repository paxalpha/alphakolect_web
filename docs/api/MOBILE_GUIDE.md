# AlphaKolect API: guide for the agent and customer apps

For the developer of the two phone apps. The full contract is [`packages/contracts/openapi/v1.json`](../../packages/contracts/openapi/v1.json) (OpenAPI); this guide is the part the apps need and what the contract alone does not say.

Every request and answer below is checked against the contract on each change. All names, numbers and tokens are made up.

**No server is running this API yet.** You will be given the base URL when one is. All paths begin `/v1`; `GET /v1/health` answers without signing in.

## 0. The basics

- JSON in, JSON out. Send `Content-Type: application/json` with a body. Bodies are limited to 100 KB.
- Signed-in calls send `Authorization: Bearer <accessToken>`. The apps use no cookies and no CSRF header. Never send a token in a URL.
- Money is a string of whole kobo (`"150000"` is ₦1,500.00), never a number. The currency is always `NGN`.
- Ids are UUIDs. Times are UTC, ISO 8601. Dates are `YYYY-MM-DD`.
- A list answers `items` and `nextCursor`. Send `cursor=<nextCursor>` for the next page, until it is `null`. `limit` is 1 to 100 (default 50). A cursor belongs to one list and its filters. Lists are **oldest first**.
- Every answer carries an `x-request-id` header. Record it with any failure you report.

## 1. The agent app

An agent is added by the business, which emails them a link. They choose a password on the web page the link opens, and then sign in to the app. An agent records cash from their own customers only; the business approves it later.

### 1.1 Sign in

```http
POST /v1/auth/agent/login
Content-Type: application/json

{ "email": "agent@example.com", "password": "correct horse battery staple" }
```

```http
HTTP/1.1 200

{
  "status": "authenticated",
  "accessToken": "eyJ.example.access",
  "refreshToken": "example-refresh-token",
  "refreshTokenExpiresAt": "2027-01-25T09:00:00.000Z",
  "session": {
    "identityId": "01900000-0000-7000-8000-000000000001",
    "audience": "agent",
    "membershipId": "01900000-0000-7000-8000-000000000002",
    "merchantId": "01900000-0000-7000-8000-000000000003",
    "scope": "full"
  }
}
```

A wrong password, an unknown email, a switched-off agent and "not an agent" all answer the same:

```http
HTTP/1.1 401

{ "error": { "code": "INVALID_CREDENTIALS", "message": "The email or password is incorrect", "requestId": "3f1c0b7e-1d0a-4b52-9d43-0c8d6b1b2a10" } }
```

### 1.2 Choose a business

A person who is an agent of several businesses gets no session yet, but a choice. It is valid for 5 minutes and **once**: any failure means signing in again.

```http
HTTP/1.1 200

{
  "status": "membership_selection_required",
  "selectionToken": "example-selection-token",
  "memberships": [
    { "selectionId": "01900000-0000-7000-8000-000000000002", "merchantName": "Adaeze Thrift" },
    { "selectionId": "01900000-0000-7000-8000-000000000004", "merchantName": "Bola Savings" }
  ]
}
```

```http
POST /v1/auth/agent/login/select
Content-Type: application/json

{ "selectionToken": "example-selection-token", "selectionId": "01900000-0000-7000-8000-000000000002" }
```

```http
HTTP/1.1 200

{
  "accessToken": "eyJ.example.access",
  "refreshToken": "example-refresh-token",
  "refreshTokenExpiresAt": "2027-01-25T09:00:00.000Z",
  "session": {
    "identityId": "01900000-0000-7000-8000-000000000001",
    "audience": "agent",
    "membershipId": "01900000-0000-7000-8000-000000000002",
    "merchantId": "01900000-0000-7000-8000-000000000003",
    "scope": "full"
  }
}
```

To change business, sign out and sign in again.

### 1.3 Who is signed in

```http
GET /v1/agent/membership
Authorization: Bearer eyJ.example.access
```

```http
HTTP/1.1 200

{
  "membershipId": "01900000-0000-7000-8000-000000000002",
  "kind": "agent",
  "roleId": null,
  "branchId": null,
  "merchant": { "merchantId": "01900000-0000-7000-8000-000000000003", "name": "Adaeze Thrift", "status": "active" },
  "permissions": []
}
```

`GET /v1/auth/session` answers for any signed-in app:

```http
GET /v1/auth/session
Authorization: Bearer eyJ.example.access
```

```http
HTTP/1.1 200

{
  "identityId": "01900000-0000-7000-8000-000000000001",
  "audience": "agent",
  "membershipId": "01900000-0000-7000-8000-000000000002",
  "merchantId": "01900000-0000-7000-8000-000000000003",
  "scope": "full",
  "permissions": []
}
```

### 1.4 Stay signed in

| | Lifetime |
|---|---|
| Access token | 15 minutes |
| Refresh token, unused | 30 days |
| The whole session, however used | 90 days, then sign in again |

When a call answers `401 UNAUTHENTICATED`, refresh once and repeat the call.

```http
POST /v1/auth/agent/refresh
Content-Type: application/json

{ "refreshToken": "example-refresh-token" }
```

```http
HTTP/1.1 200

{
  "accessToken": "eyJ.example.access2",
  "refreshToken": "example-refresh-token-2",
  "refreshTokenExpiresAt": "2027-01-25T09:15:00.000Z",
  "session": {
    "identityId": "01900000-0000-7000-8000-000000000001",
    "audience": "agent",
    "membershipId": "01900000-0000-7000-8000-000000000002",
    "merchantId": "01900000-0000-7000-8000-000000000003",
    "scope": "full"
  }
}
```

**A refresh token works once. Using a spent one ends the session**, on the assumption that someone copied it. So:

- refresh from one place only, never two calls at once;
- write the new refresh token to the device's secure storage before using anything it gave you;
- if the answer is lost (the connection dropped), you may try the same token once more, but expect it to end the session if the server had received the first call. The agent then signs in again. Keep every unsent collection: its key still works after a new sign-in (1.7).

```http
HTTP/1.1 401

{ "error": { "code": "INVALID_OR_EXPIRED_TOKEN", "message": "Your session has ended. Please sign in again.", "requestId": "3f1c0b7e-1d0a-4b52-9d43-0c8d6b1b2a11" } }
```

A business switching an agent off takes effect on the next call.

### 1.5 Sign out

With a valid access token (refresh first if it has expired). Then delete both tokens.

```http
POST /v1/auth/logout
Authorization: Bearer eyJ.example.access
```

```http
HTTP/1.1 204
```

A forgotten password: the app asks, the emailed link opens a web page, and the agent signs in again with the new password. The answer is the same for every email.

```http
POST /v1/auth/password/forgot
Content-Type: application/json

{ "email": "agent@example.com" }
```

```http
HTTP/1.1 202

{ "status": "password_email_sent" }
```

A change while signed in ends **every** session of the account, this one included. A new password has 12 to 128 characters; very common ones are refused (`422 WEAK_PASSWORD`).

```http
POST /v1/auth/password/change
Authorization: Bearer eyJ.example.access
Content-Type: application/json

{ "currentPassword": "correct horse battery staple", "newPassword": "a longer new passphrase" }
```

```http
HTTP/1.1 204
```

### 1.6 Find a customer

The agent sees only the customers assigned to them. `search` matches name, nickname or phone digits. Numbers are stored as `+234…`, so **drop a leading 0 before searching** by phone (`8031234567`, not `08031234567`).

```http
GET /v1/agent/customers?search=8031234567&limit=20
Authorization: Bearer eyJ.example.access
```

```http
HTTP/1.1 200

{
  "items": [
    {
      "customerId": "01900000-0000-7000-8000-000000000010",
      "branchId": "01900000-0000-7000-8000-000000000020",
      "fullName": "Ngozi Example",
      "phone": "+2348031234567",
      "email": null,
      "address": null,
      "nickname": "Mama Ngozi",
      "status": "active",
      "createdAt": "2026-12-01T08:30:00.000Z"
    }
  ],
  "nextCursor": null
}
```

An agent may add a customer, who is then theirs. `branchId` is required, and **the API has no way yet for an agent to list branches** (section 4): use the `branchId` of the agent's other customers.

```http
POST /v1/agent/customers
Authorization: Bearer eyJ.example.access
Content-Type: application/json

{ "branchId": "01900000-0000-7000-8000-000000000020", "fullName": "Emeka Example", "phone": "0803 765 4321" }
```

```http
HTTP/1.1 201

{
  "customerId": "01900000-0000-7000-8000-000000000011",
  "branchId": "01900000-0000-7000-8000-000000000020",
  "fullName": "Emeka Example",
  "phone": "+2348037654321",
  "email": null,
  "address": null,
  "nickname": null,
  "status": "active",
  "createdAt": "2026-12-26T09:00:00.000Z"
}
```

This call takes no key. If its answer is lost, sending it again cannot make a second customer: the phone number is unique in the business, so a repeat answers below. Search for the number to find the one already made.

```http
HTTP/1.1 409

{ "error": { "code": "PHONE_TAKEN", "message": "Another customer of the business has this phone number", "requestId": "3f1c0b7e-1d0a-4b52-9d43-0c8d6b1b2a12" } }
```

A new customer cannot be collected from until the business puts them on a savings package.

### 1.7 Record a collection

Send an `Idempotency-Key` of your own: 8 to 200 printable characters with no spaces (a random UUID is good). **One key for one collection, made and saved on the device before the first send.**

```http
POST /v1/agent/collections
Authorization: Bearer eyJ.example.access
Content-Type: application/json
Idempotency-Key: example-collection-0001

{ "customerId": "01900000-0000-7000-8000-000000000010", "amountMinor": "100000" }
```

```http
HTTP/1.1 201

{
  "collectionId": "01900000-0000-7000-8000-000000000030",
  "customerId": "01900000-0000-7000-8000-000000000010",
  "packageId": "01900000-0000-7000-8000-000000000040",
  "amount": { "amountMinor": "100000", "currency": "NGN" },
  "days": 1,
  "collectedOn": "2026-12-26",
  "status": "recorded",
  "createdAt": "2026-12-26T09:05:00.000Z",
  "approvedAt": null,
  "cancelledAt": null
}
```

On a fixed package the amount must be the daily amount or a multiple of it (up to 31 days); `days` says how many. On a flexible package it must be at least the minimum, and `days` is `null`. **The API does not yet tell an agent a customer's package or amount** (section 4).

**When you do not know the outcome** (no answer, a timeout, a `500` or a gateway error): the collection may or may not be recorded. Send **the same key with the same customer and amount** again, waiting longer between tries, until you get an answer. It can only be recorded once:

- recorded the first time: you get `201` with that collection as it is **now** (it may already be `approved` or `cancelled`);
- not recorded: it is recorded now.

The key is kept with the collection, so this works hours later, after a new sign-in, and if the customer has since moved to another agent. Never make a new key for a collection you have already sent. Show it as "sending" until you have an answer, and never as recorded.

**When the server refuses** (`400`, `404`, `409`, `422`), nothing was recorded: show the reason and do not repeat the same request.

```http
HTTP/1.1 422

{ "error": { "code": "INVALID_AMOUNT", "message": "The amount is not the package’s amount or a multiple of it, or is below its minimum", "requestId": "3f1c0b7e-1d0a-4b52-9d43-0c8d6b1b2a13" } }
```

```http
HTTP/1.1 422

{ "error": { "code": "NOT_ENROLLED", "message": "The customer is not on a package", "requestId": "3f1c0b7e-1d0a-4b52-9d43-0c8d6b1b2a14" } }
```

```http
HTTP/1.1 404

{ "error": { "code": "NOT_FOUND", "message": "Customer not found", "requestId": "3f1c0b7e-1d0a-4b52-9d43-0c8d6b1b2a15" } }
```

```http
HTTP/1.1 409

{ "error": { "code": "IDEMPOTENCY_KEY_REUSED", "message": "This Idempotency-Key was used with another request", "requestId": "3f1c0b7e-1d0a-4b52-9d43-0c8d6b1b2a16" } }
```

`IDEMPOTENCY_KEY_REUSED` is a fault in the app: the key belongs to an earlier collection with another customer or amount. `INVALID_LIFECYCLE_TRANSITION` means the customer is no longer active.

A collection is dated by the server when it arrives, not when the cash was taken.

### 1.8 Cancelling

**An agent cannot cancel a collection.** Staff of the business cancel one recorded by mistake, before they approve it; it then shows as `cancelled`. The reason is not shown to the agent. Ask the agent to confirm the customer and amount before the first send.

### 1.9 Cash and hand-ins

The agent hands the cash to the business, which approves the collections it covers. The app reads the outcome: `recorded` is cash still to hand in or not yet approved, `approved` is covered by a hand-in, `cancelled` was withdrawn. There is no list of the hand-ins themselves yet (section 4).

```http
GET /v1/agent/collections?status=recorded
Authorization: Bearer eyJ.example.access
```

```http
HTTP/1.1 200

{
  "items": [
    {
      "collectionId": "01900000-0000-7000-8000-000000000030",
      "customerId": "01900000-0000-7000-8000-000000000010",
      "packageId": "01900000-0000-7000-8000-000000000040",
      "amount": { "amountMinor": "100000", "currency": "NGN" },
      "days": 1,
      "collectedOn": "2026-12-26",
      "status": "recorded",
      "createdAt": "2026-12-26T09:05:00.000Z",
      "approvedAt": null,
      "cancelledAt": null
    }
  ],
  "nextCursor": null
}
```

## 2. The customer app

A customer signs in after accepting their business's invitation. **Invitations are not in use yet**: the link in the email has no page or app to open it. Build the screens below; they can be tried once invitations are switched on.

### 2.1 Accept an invitation

The invitation email carries a link to `/customer/accept#token=…` on the web address of AlphaKolect. Your app has to open it and read the token after the `#`. A new person chooses their password here; someone who already has an AlphaKolect account gives its password. Then sign in.

```http
POST /v1/auth/customer/invitation/accept
Content-Type: application/json

{ "token": "example-invitation-token", "email": "customer@example.com", "password": "a longer new passphrase" }
```

```http
HTTP/1.1 204
```

```http
HTTP/1.1 400

{ "error": { "code": "INVALID_INVITATION", "message": "This link cannot be used. Check the link, your email and your password, or ask the business for a new link.", "requestId": "3f1c0b7e-1d0a-4b52-9d43-0c8d6b1b2a17" } }
```

### 2.2 Sign in

As for agents (1.1 to 1.5), on the customer paths. `POST /v1/auth/logout`, the session and the password calls are the same.

```http
POST /v1/auth/customer/login
Content-Type: application/json

{ "email": "customer@example.com", "password": "a longer new passphrase" }
```

```http
HTTP/1.1 200

{
  "status": "authenticated",
  "accessToken": "eyJ.example.access",
  "refreshToken": "example-refresh-token",
  "refreshTokenExpiresAt": "2027-01-25T09:00:00.000Z",
  "session": {
    "identityId": "01900000-0000-7000-8000-000000000005",
    "audience": "customer",
    "membershipId": "01900000-0000-7000-8000-000000000010",
    "merchantId": "01900000-0000-7000-8000-000000000003",
    "scope": "full"
  }
}
```

A customer of several businesses chooses one, as agents do:

```http
POST /v1/auth/customer/login/select
Content-Type: application/json

{ "selectionToken": "example-selection-token", "selectionId": "01900000-0000-7000-8000-000000000010" }
```

```http
HTTP/1.1 200

{
  "accessToken": "eyJ.example.access",
  "refreshToken": "example-refresh-token",
  "refreshTokenExpiresAt": "2027-01-25T09:00:00.000Z",
  "session": {
    "identityId": "01900000-0000-7000-8000-000000000005",
    "audience": "customer",
    "membershipId": "01900000-0000-7000-8000-000000000010",
    "merchantId": "01900000-0000-7000-8000-000000000003",
    "scope": "full"
  }
}
```

```http
POST /v1/auth/customer/refresh
Content-Type: application/json

{ "refreshToken": "example-refresh-token" }
```

```http
HTTP/1.1 200

{
  "accessToken": "eyJ.example.access2",
  "refreshToken": "example-refresh-token-2",
  "refreshTokenExpiresAt": "2027-01-25T09:15:00.000Z",
  "session": {
    "identityId": "01900000-0000-7000-8000-000000000005",
    "audience": "customer",
    "membershipId": "01900000-0000-7000-8000-000000000010",
    "merchantId": "01900000-0000-7000-8000-000000000003",
    "scope": "full"
  }
}
```

### 2.3 Read their savings

```http
GET /v1/customer/me
Authorization: Bearer eyJ.example.access
```

```http
HTTP/1.1 200

{
  "customerId": "01900000-0000-7000-8000-000000000010",
  "merchant": { "merchantId": "01900000-0000-7000-8000-000000000003", "name": "Adaeze Thrift" },
  "branchId": "01900000-0000-7000-8000-000000000020",
  "fullName": "Ngozi Example",
  "phone": "+2348031234567",
  "email": "customer@example.com",
  "address": null,
  "nickname": "Mama Ngozi"
}
```

`savings` is what the business has approved. `awaitingConfirmation` is cash the agent recorded that is not in the savings yet; show it apart.

```http
GET /v1/customer/savings
Authorization: Bearer eyJ.example.access
```

```http
HTTP/1.1 200

{
  "customerId": "01900000-0000-7000-8000-000000000010",
  "packageId": "01900000-0000-7000-8000-000000000040",
  "nextPackageId": null,
  "enrolledAt": "2026-12-01T08:45:00.000Z",
  "cycle": { "number": 1, "startsOn": "2026-12-01", "endsOn": "2026-12-31" },
  "savings": { "amountMinor": "2400000", "currency": "NGN" },
  "targetSavings": { "amountMinor": "0", "currency": "NGN" },
  "awaitingConfirmation": { "amountMinor": "100000", "currency": "NGN" },
  "goal": null
}
```

```http
GET /v1/customer/savings/collections?limit=50
Authorization: Bearer eyJ.example.access
```

```http
HTTP/1.1 200

{
  "items": [
    {
      "collectionId": "01900000-0000-7000-8000-000000000030",
      "amount": { "amountMinor": "100000", "currency": "NGN" },
      "days": 1,
      "collectedOn": "2026-12-26",
      "status": "recorded",
      "fee": null,
      "createdAt": "2026-12-26T09:05:00.000Z",
      "approvedAt": null,
      "cancelledAt": null
    }
  ],
  "nextCursor": null
}
```

## 3. Errors, limits, versions, changes

### 3.1 Errors

Every failure is `{ "error": { "code", "message", "details"?, "requestId" } }`. **Act on `code`**; `message` is for people and may change.

```http
POST /v1/agent/collections
Authorization: Bearer eyJ.example.access
Content-Type: application/json
Idempotency-Key: example-collection-0002

{ "customerId": "01900000-0000-7000-8000-000000000010", "amountMinor": "100000" }
```

```http
HTTP/1.1 401

{ "error": { "code": "UNAUTHENTICATED", "message": "Authentication required", "requestId": "3f1c0b7e-1d0a-4b52-9d43-0c8d6b1b2a18" } }
```

A `400 VALIDATION_ERROR` names each field in `details.issues` as `{ "path", "message" }`. Unknown query parameters are refused.

| Code | HTTP | What the app does |
|---|---|---|
| `VALIDATION_ERROR`, `INVALID_JSON`, `PAYLOAD_TOO_LARGE` | 400, 413 | A fault in the app. Do not repeat |
| `INVALID_CURSOR` | 400 | Read the list again from the start |
| `INVALID_INVITATION` | 400 | Check the link, email and password; else ask the business for a new link |
| `UNAUTHENTICATED` | 401 | Refresh once, then repeat; else sign in |
| `INVALID_OR_EXPIRED_TOKEN` | 401 | Sign in again |
| `INVALID_CREDENTIALS` | 401 | Let the person try again |
| `EMAIL_VERIFICATION_REQUIRED` | 403 | The person opens the link emailed to them |
| `WRONG_AUDIENCE` | 403 | A fault in the app: an agent token on a customer path, or the reverse |
| `NOT_FOUND` | 404 | Not there, or not this person's |
| `PHONE_TAKEN` | 409 | Find the existing customer |
| `IDEMPOTENCY_KEY_REUSED` | 409 | A fault in the app (1.7) |
| `INVALID_LIFECYCLE_TRANSITION` | 409 | The customer is no longer active |
| `INVALID_BRANCH`, `NOT_ENROLLED`, `INVALID_AMOUNT` | 422 | Show the reason |
| `WEAK_PASSWORD` | 422 | Ask for a longer or less common password |
| `RATE_LIMITED` | 429 | Wait as long as told |
| `INTERNAL_ERROR` | 500 | Try again later; for a collection, with the same key (1.7) |

### 3.2 Rate limits

Sign-in and password calls are limited per network address and per email (or per business choice). Phones on a mobile network often share an address. A `429` carries `Retry-After` and `details.retryAfterSeconds`: wait that long, and never loop.

| Limit | Window | Per address | Per email, account or choice |
|---|---|---|---|
| `login` | 15 min | 30 | 10 |
| `membership_selection` | 15 min | 60 | 10 |
| `refresh` | 15 min | 120 | – |
| `password_forgot` | 60 min | 10 | 3 |
| `password_change` | 15 min | 20 | 10 |
| `customer_app_accept` | 15 min | 30 | 10 |

### 3.3 Versions and changes

- The version is in the path (`/v1`). Within it the server may **add**: endpoints, optional request fields, fields in answers, error codes. So ignore fields you do not know, and treat an unknown code by its HTTP status.
- Removing or changing something in a way that would break a client fails the project's build. An exception needs written approval, recorded with its reason in `packages/contracts/openapi/oasdiff-ignore.txt`.
- A change to anything this guide covers cannot be merged without a new row below, saying what changed. **Read this table to see what is new.** Nothing is sent to you: ask to be told when the file changes.

| Contract | Date | What changed |
|---|---|---|
| `48a1cd8ab068` | 2026-12-26 | First version of this guide |

## 4. Not available yet

- **Loans and investments**: the business's web app has some of this; the phone apps have nothing.
- **Payments** of any kind, including paying into savings from a phone. Cash only.
- **Offline work**: there is no syncing. The app may hold collections until it has a connection and send each with its own key (1.7); it cannot look up customers or check amounts offline, and each is dated when it arrives.
- **Customer invitations** (section 2). Opening the email link in your app also needs the web address to publish your app’s identifiers (Apple and Android app links). Send us those identifiers.
- **Notices and push messages** in the apps.
- **For agents**: the list of branches; a customer's package and daily amount; the list of hand-ins; why a collection was cancelled.
- **For customers**: withdrawals and moves into target savings; the name of their package; why a collection was cancelled.
