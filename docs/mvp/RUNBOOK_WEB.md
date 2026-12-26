# Running the web app on the one pilot machine

Written from the code; **not yet rehearsed on a pilot machine**. It adds to the pilot gates of `MVP_SPRINT.md` §6 and replaces none of them. Backups, disk encryption and recovery (G1, G2, G9) are not covered here.

## Addresses

| What | Value |
|---|---|
| Open the app at | `http://localhost:3000`, spelled exactly so |
| `WEB_ORIGINS` (API) | `http://localhost:3000` |
| `WEB_APP_URL` (API, links in emails) | `http://localhost:3000` |
| `HOST` (API) | `127.0.0.1` |
| `PAYMENT_PROVIDER` (API) | `disabled` |
| `API_ORIGIN` (web, **at build time**) | `http://127.0.0.1:4000` |

**Why `localhost`.** The session cookies are named `__Secure-` and marked `Secure`. Chrome and Edge accept them over plain HTTP only from the machine itself. The API also refuses changes from any origin that is not in `WEB_ORIGINS`: `http://127.0.0.1:3000` is a different origin and every change from it fails.

**A second device cannot use this set-up.** The web app listens on this machine only, and another device needs HTTPS through a reverse proxy on the same machine (next section).

## Behind a reverse proxy on the same machine

| Setting (web, at start) | Value |
|---|---|
| `WEB_TRUSTED_PROXIES` | `loopback` for a proxy that connects from this machine. Without it the proxy is recorded as every caller's address |
| `WEB_PORT` | the port the proxy forwards to; `3000` unless set |

The proxy must set or append `X-Forwarded-For` with the address it saw; the web server takes the last entry that is not itself a trusted proxy, so what a browser claims is not believed. `WEB_ORIGINS` and `WEB_APP_URL` (API) become the HTTPS address; `API_ORIGIN` stays. A bad value of either setting stops the web server at start. Tested in `test/client-address.test.ts`; **not tried behind a real proxy**.

## Starting

Build, then start the API and the web app (`pnpm --filter @alphakolect/api start`, `pnpm --filter @alphakolect/web start`). Start the web app only that way: `next start` would forward a browser's claimed address to the API.

## Before real records

- **Verify that port 4000 listens on loopback only.** Follow the listening-port check in [the operations runbook](OPERATIONS_RUNBOOK.md#3-reachable-only-on-this-machine-g3).
- **Use Chrome or Edge.** Only Chromium is tested.

## One address, one limit

On one machine every browser has the same address, so the API's limits per address are shared by everyone: for sign-in, 30 attempts in 15 minutes in all (10 for one email address). After "Too many attempts", wait 15 minutes.
