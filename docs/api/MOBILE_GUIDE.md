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
