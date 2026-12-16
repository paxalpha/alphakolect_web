# P13 implementation plan — frontend

**Status: revision 10, draft for independent review (2026-12-16).** PR #17 tracks the plan. The [P13 completion and port register](P13_PORT_LEDGER.md) tracks module status, legacy dispositions, exact-head evidence and outstanding acceptance. P13 is open and combined acceptance is outstanding.

## Platform scope update (revision 10, 2026-12-16)

The independent reviewer accepted the tenant administration and audit scope in #49 and the staff lifecycle scope in #50. The user authorized the [platform permission catalogue and editor](P13_PLATFORM_PERMISSION_EDITOR_DIRECTIVE.md) for draft #51. The register records the separately reviewed heads and exact checks. Remaining platform work includes ownership transfer after approval of a tenant-role lookup, account-security acceptance and combined validation. P11 Slice A remains gated, all drafts remain unmerged, and real-money execution remains disabled.

## Modular implementation and validation (revision 9, 2026-12-15)

PR #17 is the plan, decision and completion register. The frontend work is reviewed in small draft PRs. Ledger #34 remains stacked on #33 and agents #38 remains stacked on #37. The [current branch and PR inventory](P13_PORT_LEDGER.md#repository-reconciliation-snapshot-2026-12-15) records source heads, target tips, merge bases and evidence.

The `integration/full-app-payments-disabled` branch is a validation candidate based on current `main`. Assemble the existing P13 branches in dependency order and record individual reconciliation commits. Include the merchant settings slice #42. The draft validation PR and original source PRs remain unmerged. CI, browser E2E and Operations on the assembled head verify the available workflows together. Contract-gated screens, owner previews, combined acceptance and P14/P15 closure remain tracked. Keep payment execution disabled. The release scope in revision 8 and the recorded owner decisions continue to govern.

## Release scope and audience decisions (revision 8)

The release target is the full AlphaKolect application with real-money execution disabled. The savings demo remains a synthetic regression journey. Completion requires accepted merchant and platform workflows, approved treatment of any deferred scope, integrated validation in P14, and operational readiness in P15.

- **Merchant and platform.** Include the public site, authentication, settings, business and staff administration, audit, customers, accounting, savings administration and operational history. Exercise internal accounting and cash workflows with synthetic records during acceptance. Use server-calculated balances and aggregates.
- **P9.** Include contract-approved read-only reconciliation and exception views for synthetic evidence. Defer real payment collection, wallet provisioning, live exception resolution and payouts. Keep the payment provider disabled and settlement reconciliation off in release acceptance. The isolated synthetic settlement suite may opt in to test the worker. Provider evidence, custody, settled-share controls and payout accounting remain P9 gates.
- **P10.** Include contract-approved pricing, plan and subscription status, invoice history, and server-enforced grace/suspension behaviour. Payment execution remains outside this release. P10 owns the states, transitions and entitlement rules.
- **P11.** Include contract-approved applications, products, decisions, schedules, repayment and maturity views. Real disbursement, repayment collection, investment funding and redemption execution are deferred. Synthetic workflows require the reviewed P11 accounting and custody contracts.
- **P12.** Include contract-approved verification, limits, support, documents, FAQ, announcements and notifications under P12 privacy and access rules.
- **Collection recording.** OD-2 continues to govern the merchant workspace. Merchant staff review and approve agent-recorded cash through the remittance flow. The repository already has a separate `/agent` browser desk for the synthetic journey, and PR #41 extends it as requested using bearer-only agent operations. Agent credentials and business selection remain separate from merchant cookies and permissions. The owner must confirm whether this desk is a supported mobile-web release audience or serves only synthetic acceptance while an external app owns production recording. PWA support is a separate scope decision. The customer mobile application remains an external API consumer.
- **Existing owner decisions.** The Charges page is excluded under OD-1. Phone-width merchant and tablet-width platform support, the legacy-look owner preview, and the exclusion of export/print/copy controls remain acceptance requirements under OD-3 through OD-5.

Revision 7 below preserves the original plan, pins and pre-implementation findings. Read its first-slice statements, CI/provider assumptions and audience restrictions in that historical context. Use revision 8 for release scope, the collection audience decision status and the evidence requirements in §§8–9 and 16 for closure. Implementation dependencies must be reviewed, available on the intended integration base and pinned before a gated screen is accepted.

| | |
|---|---|
| Branch / PR | `feat/p13-frontend` / PR #17 (draft) |
| Base | `main` at `031e4db` (merge of PR #11, P9 TransactPay build) |
| Head when this plan was started | `61cf7fd` (docs and gitleaks fingerprints only; the head moves with every plan commit; read the PR for the current one) |
| Scope (RESTRUCTURING_MAP P13) | Frontend ported per §2 of the map, `middleware.ts` guards, generated hooks |
| Exit (RESTRUCTURING_MAP P13) | Playwright: login per audience, collection → remittance → approval, withdrawal, suspension redirect (see §9 for how each is read against the real endpoints) |
| Inputs | `docs/architecture/lanes/P13_LANE.md`; `RESTRUCTURING_MAP.md` §1, §2, §7; `TARGET_ARCHITECTURE.md` §3 (sessions), §17 (contracts), ADR-3, ADR-14 to ADR-16; `packages/contracts` (spec, generated client, consumer typecheck); `legacy/current-system` frontend; `.github/workflows/ci.yml`; `docs/business/BUSINESS_RULES.md` |

How to read this document: §0 is what was verified on the day. §1 to §12 are the plan. §13 lists problems noticed in the existing documents and code. §14 separates what is **established**, what is **assumed** and what is **asked**. Every statement about another lane's API is pinned to a commit (§10).

## 0. Verified facts (read on 2026-11-28)

- **CI on the PR head `61cf7fd`** (GitHub Actions run 46095575057, `gh pr view 17`): `Format, lint, typecheck, test, build` SUCCESS; `API contract (breaking-change check)` SUCCESS; `Secret scan (gitleaks)` SUCCESS. The head carries no code, so this says only that the lane's documents and fingerprint file did not break the gates. The result of each later head is read the same way before it is reported (§8.6).
- **No frontend exists in the new workspace.** `pnpm-workspace.yaml` is `apps/*` and `packages/*`; `apps/` holds only `api`; `apps/web` does not exist. `.nvmrc` is Node 24; pnpm 11.20.0; ESLint 9 and Prettier 3 at the root; `docs/` and `legacy/` are excluded from Prettier.
- **The contract at this branch** (`packages/contracts/openapi/v1.json`, OpenAPI 3.1, title "AlphaKolect API", version `v1`): **109 operations**: 21 public (health, 12 web-audience authentication operations, 3 agent and 4 customer sign-in operations, 1 provider webhook), 3 authenticated session operations, 19 platform, 58 merchant, 5 agent (bearer), 3 customer (bearer). Security schemes: `cookieSession`, `csrfToken`, `bearer`. The web audiences (platform and merchant) are cookie-only (ADR-14 D7), so **92 operations are candidates for the web**; agents and customers are mobile (§1).
- **The contract package ships** `createApiClient()` (openapi-fetch over the generated `paths`), the generated `src/generated/v1.ts` (git-ignored, produced by `client:generate`), zod schemas, the endpoint registry, `AUTH_COOKIES` (`__Secure-ak_at`, `__Secure-ak_rt`, `__Secure-ak_csrf`), `CSRF_HEADER` (`X-CSRF-Token`) and `AUTH_ERROR_CODES`. `exports` resolve to `src/` under the `@alphakolect/source` condition and to `dist/` otherwise; `pnpm build` ends with an independent typecheck consumer (`packages/contracts/consumer`).
- **Conventions in the contract:** ids are UUIDv7; money is `{ amountMinor: "150000", currency: "NGN" }` (kobo as a decimal string, never a number); errors are `{ error: { code, message, details?, requestId } }`; lists are cursor pages `{ items, nextCursor }`; money-moving POSTs need an `Idempotency-Key` header.
- **API pieces the web needs already exist:** `WEB_ORIGINS` (CORS allow-list), `WEB_APP_URL`, `COOKIE_DOMAIN` in `apps/api/.env.example`; an `EmailSender` port with an SMTP adapter (Mailpit locally) and an in-memory adapter for tests (`apps/api/src/platform/email.ts`).
- **The legacy frontend** (`legacy/current-system`, Next 15.4, React 19.1, Tailwind 3.4 with a v4 PostCSS plugin also listed, TanStack Query 5, React Hook Form 7, zod 4, recharts 3, SweetAlert2, framer-motion): 67 `page.tsx` files; about 42,800 lines of TSX in `src/` and `components/`; one 2,375-line `services/api.tsx` holding every call (119 `fetch`/`axios` uses); `context/index.tsx` is empty; **no `middleware.ts`**; tokens and user data in `localStorage` (22 files; keys such as `adminToken`, `collaboratorToken`, `user`, `email`); API base `NEXT_PUBLIC_API_URL` with a `http://localhost:5000` fallback repeated in five files; 117 files under `public/`.
- **Other lanes at the moment of reading, 2026-11-28 (historical: superseded by §20 and the pin register)** (branch tips): `feat/p9-paystack` [pin register] and `feat/p10-billing-paystack` [pin register] change the contract in exactly one way against `main`: the operation `POST /v1/webhooks/transactpay` (`receiveTransactPayEvent`) becomes `POST /v1/webhooks/paystack` (`receivePaystackEvent`). `feat/p11-loans-investments` [pin register] and `feat/p12-platform-services` [pin register] carry a lane document and no contract change. `main` carries **no** billing, loans, investments, notifications, documents, KYC or support operation.

## 1. Scope

**In P13**

1. `apps/web`: one Next.js application (App Router, TypeScript) with three route groups: marketing, merchant dashboard (owner and staff), platform console. It joins the pnpm workspace and the CI gates.
2. The design system and shell ported from the legacy UI (§3, §4), consolidated to one Tailwind configuration and one global stylesheet.
3. The API layer: typed hooks over the generated client, the session layer, CSRF handling, error handling, the route guards (`middleware.ts` and server-side checks) (§5, §7).
4. Journeys, built **module by module, only when that module's endpoints are in `main` and approved** (§6). A screen is never built against an assumed API.
5. The contract-consumer discipline for the web: the web typechecks against the generated spec in CI; an operation allow-list and deny-list keep forbidden operations out of the bundle (§5.4).
6. Tests that run in GitHub Actions: unit and component tests, accessibility checks, and Playwright end-to-end tests against the real API and a disposable PostgreSQL (§8).

**Not in P13**

- **Mobile apps.** Agents (bearer sign-in, `/v1/agent/*`) and customers (bearer, `/v1/customer/*`) are mobile audiences (ADR-14 D7). The web never calls those operations. The marketing "agents" and "customers" pages are marketing copy and stay (map §2.1).
- **Any API, database, ledger or authorization change.** If a screen needs an endpoint that is missing, that is a request to the owning lane (§6.3, §13), not a workaround in the frontend.
- **Any screen that exposes a switch P9 keeps off:** customer Live wallets (`payments.customer_live_wallets`, OPEN-12), the Platform Live wallet creation operation (`createPlatformWallet`), and payouts. These stay off the web until their gate is lifted in P9 and the lead says so (§6.2, §7.7).
- **Billing, loans, investments, KYC, notifications, documents and support screens before their endpoints are settled** (§6.1).
- **Production deployment, DNS, hosting, cutover** (P15) and the parity checklist and UAT (P14). P13 supplies the evidence P14 needs (§9, §12).
- **No real money, no production action, no secret.** CI uses the fake provider and test-only values.

## 2. Inventory of the existing UI to port

The legacy UI is the most valuable carried-over asset (map §2): screens are ported **as UI**; every data call is re-wired to generated hooks; tenant ids and permission logic leave the client. The source stays in `legacy/current-system/` untouched; files are **copied** into `apps/web` when their module starts, never moved (map §0, ADR-13).

### 2.1 What exists, by area (67 pages)

| Area | Legacy source | Target in `apps/web` | Readiness (§6) |
|---|---|---|---|
| Marketing and shared | `src/app/{page,pricing,financial,agents,customers,contact,help,help/[id]}`, `components/{Header,Headerwrapper,Footer,menus/menu,FaqAccordion,data/helpdata}`, `public/**` (117 files) | `src/app/(marketing)/…`, `src/components/marketing/` | Static pages: ready. `pricing` reads tiers from the API (BR-10.2): waits for P10 |
| Auth screens | `(auth)/{login,signup,verify-otp,forgot-password,change-password}`, `(auth)/collaborator/*`, `admin/page.tsx`, `admin/{forgot,reset}-password` | `(auth)/merchant/*`, `(auth)/staff/*` (merchant staff), `(auth)/platform/*` | Ready (P3, P4 closed) |
| Merchant shell | `dashboard/layout`, `components/dashboard/{Header,Sidebar,Footer,cards,charts,sidebarmenuitems}` | `(merchant)/layout` and shell components | Ready (sidebar from `Session.permissions`) |
| Merchant: tenancy | `branchManagement`, `staffManagement`, `components/EditStaffModal`, `settings` | `(merchant)/branches`, `/team`, `/roles`, `/settings` | Ready (P4, P5) |
| Merchant: agents | `agents`, `view-agent`, `view-agent/[id]` | `(merchant)/agents` | Ready as membership management; "last activity" (BR-10.6a) to be verified against the member schema |
| Merchant: customers | `customer`, `dashboard/customer/[id]` | `(merchant)/customers`, `/customers/[id]` | Ready (P7) for the customer and savings parts; Live wallet part gated (P9) |
| Merchant: savings | `package/**`, `collection/**`, `components/{Single,Bulk}CollectionForm` | `(merchant)/packages`, `/collections`, `/remittances`, customer withdrawal | Ready for packages, enrolment, collections list/cancel, remittances, withdrawals (P8); **merchant-side recording is not ported: owner decision OD-2, agents record and the web approves; G1 withdrawn** |
| Merchant: ledger and accounting | `accounting/**` | `(merchant)/accounting/*` | Ready (P6) |
| Merchant: dashboard home | `dashboard/page.tsx` | `(merchant)/` | **No aggregate endpoint** (§6.3, G2): waits |
| Merchant: wallet | `wallet` | `(merchant)/wallet` | Endpoints in `main`; P9 open; gated (§6.2) |
| Merchant: subscription | `subscription` | `(merchant)/subscription` | Waits for P10 |
| Merchant: loans, investments | `loan/**`, `investment/**`, `src/components/Investment*Form` | `(merchant)/loans`, `/investments` | Waits for P11 |
| Merchant: charges | `charges` | none | **Not ported: owner decision OD-1 (30 November 2026), package fees cover it** |
| Platform shell | `admin/layout`, `admin/dashboard/layout`, `components/admin/*`, `admin/utilis/sidebarmenuitems`, `admin/global2.css` | `(platform)/layout` | Ready |
| Platform: merchants, staff, audit | `merchants/**`, `staffs`, `auditlogs`, `components/tables/{merchants,Staff,auditslogs}` | `(platform)/merchants`, `/staff`, `/audit` | Ready (P4, P5) |
| Platform: payments views | `transactions`, `components/tables/transactions` | `(platform)/payments` | Endpoints in `main` (findings, unmatched, wallets); P9 open; gated |
| Platform: billing | `billings`, `components/tables/billings/**` | `(platform)/billing` | Waits for P10 |
| Platform: verifications, wallet parameters, support, settings | `verifications`, `wallet-parameters`, `support`, `settings`, `components/tables/{verifications,wallet,supports,settings}` | `(platform)/…` | Verifications, parameters, support wait for P12; own-profile and MFA settings are ready (P3) |
| Design system | `globals.css`, `global.css`, `tailwind.config.js`, `postcss.config.{js,mjs}`, `components.json`, `src/components/ui/select.tsx`, `src/lib/utils.ts`, `components/LoadingButton` | `apps/web` design system | Ready |

### 2.2 What does **not** carry over

| Legacy thing | Why it goes | Replacement |
|---|---|---|
| `services/api.tsx` (2,375 lines, 119 calls), `admin/utilis/adminApi.ts`, per-component `fetch` | Untyped; every screen builds its own URLs and headers; hard-coded `localhost:5000` fallback | Generated client and hooks (§5) |
| Tokens and user objects in `localStorage` (`adminToken`, `collaboratorToken`, `user`, `email`, …) | Readable by any script on the page | HttpOnly cookies set by the API (D7); the page keeps no token |
| Client-side tenant and role logic, ids sent as parameters | The server derives tenant, actor and permissions from the session (principle 2, ADR-6) | `Session` from `GET /v1/auth/session`; permissions as UI hints only |
| Direct wallet-transaction posting, JS summing of full histories, platform "reset merchant password" | Map §2.3, §2.4 | Reads from the API; reset-link flow |
| Nested `<html>` in the admin layout, two `postcss.config.*`, `global.css` and `global2.css` duplicates, SweetAlert2 as the dialog system | Map §2.4 | One provider tree, one stylesheet, accessible modal and toast primitives in the design system |
| `…/collection/(pages)/remittance/test.tsx`, `src_dashboard_charges_page.tsx`, `local_edit/**`, `live_*.js` snapshots | Stale copies (inventory §F) | Not ported |
| Pages that call non-existent endpoints (e.g. `accounting/page.tsx`; the investments page calling the applications API) | Map §2.3 | Rebuilt against the real operations |

### 2.3 How a screen is ported (the unit of work)

For each legacy page: (1) copy the markup and styles into the target route; (2) delete every data call, local token, role check and tenant id; (3) bind the screen to the generated hooks for the operations in §6; (4) add loading, empty, error (envelope codes) and permission-denied states; (5) add the component tests and, where it is a journey, the Playwright path; (6) record in a parity table (`docs/architecture/P13_PORT_LEDGER.md`, created with the first port) the legacy file, the target route, the operations used and the changes made. The ledger is what P14 reads for the parity checklist.

## 3. Architecture

### 3.1 Shape

One package, `apps/web`, in the existing workspace (`apps/*`). It depends on `@alphakolect/contracts` (types and the typed client) and on nothing else in the workspace: no import of `apps/api`, `packages/db` or any server code (a lint rule enforces it, as the contracts package already does for itself).

```text
apps/web/
  src/app/
    (marketing)/…          static, public, no session
    (auth)/{merchant,staff,platform}/…   sign-in, verification, reset, setup, invitation, MFA
    (merchant)/…           dashboard, behind the merchant guard
    (platform)/…           console, behind the platform guard
  src/api/                 the only place that talks to the API: client, hooks, error mapping, CSRF, refresh
  src/session/             session provider, permission helpers, audience guards
  src/components/          design system (ui/), shell, tables, forms, feedback
  src/modules/<module>/    per-module screens, hooks bindings, copy, tests (tenancy, ledger, customers, savings, …)
  src/middleware.ts        coarse route guard (§5.5)
  e2e/                     Playwright
```

- **Rendering.** Marketing pages are static or server-rendered. Authenticated screens are client-rendered with TanStack Query (cookies are the credential and refresh is a browser call, §5.3); the server renders only the guard (the layout asks the API who the caller is) and the page shell. No authenticated data is cached across users on the server: every server fetch is `no-store`, with the caller's cookies forwarded.
- **State.** Server state lives in TanStack Query. No global store for it. Local UI state is local. The page persists nothing sensitive: no token, no user object, no permission list, no money figure in `localStorage` or `sessionStorage`. Per-viewer conveniences (theme, table density) may be stored, in a single wrapper with try/catch.
- **Money and ids.** Money is a decimal string of kobo in transit and in state; **money is presentation-only in the web** (cross-phase decision D-09): one formatter turns an API kobo string into text with `BigInt`, never `Number`. The web has **no arithmetic helper**: it does not add, multiply, round or convert amounts, and it never sends an amount the API trusts for posting without the API validating and calculating it. Fees, balances, totals and cycle figures are the API's, shown as returned. Ids are opaque strings.
- **Forms.** React Hook Form with the contract's zod request schemas as resolvers, so client validation cannot drift from the API's; the server's `VALIDATION_ERROR` details are mapped back onto fields.
- **Idempotency.** Every money-moving mutation generates one `Idempotency-Key` per submission intent (kept for retries of that same intent, discarded on success or on a changed form).
- **Environment.** `API_ORIGIN` (server-side, required, validated with zod at boot, no localhost fallback in code) and `NEXT_PUBLIC_*` only for non-secret values the browser truly needs. The build fails if a required value is missing in production mode.

### 3.2 Choices and why

| Choice | Recommended | Alternatives | Reason |
|---|---|---|---|
| Framework | Next.js App Router, Node 24 (as `.nvmrc`), React 19 | Vite SPA | Map §2 and ADR keep Next; route groups, layouts and middleware map one-to-one to the legacy structure and the audiences; marketing pages need server rendering |
| API hooks | `openapi-react-query` over the existing `createApiClient()` (openapi-fetch) | A second generator (orval, hey-api) | The contracts package already generates types and the fetch client; this adds typed `useQuery`/`useMutation` with no second spec pipeline. The hooks are generated from types, not hand-typed |
| Styling | Tailwind CSS v4 with design tokens in CSS variables | Stay on v3.4 | Legacy lists v3.4 and the v4 PostCSS plugin at once (a mismatch); v4 gives one config; a port is the cheapest moment to settle it |
| Components | Radix primitives (the legacy already uses `@radix-ui/react-select`) with CVA/`tailwind-merge`, shadcn-style, owned in `components/ui` | A full component library | Matches `components.json` and the legacy look; owned code, no new runtime dependency tree |
| Tables | TanStack Table with cursor pagination from the API | Hand-made tables | Server-driven cursors; the legacy tables are hand-made and fetch everything |
| Charts | recharts (legacy) | — | Kept; fed by API aggregates only |
| Dialogs, toasts | Radix Dialog and a small toast; remove SweetAlert2 | Keep SweetAlert2 | Accessibility, theming, testability |
| Unit and component tests | Vitest, Testing Library, jsdom, `vitest-axe` | Jest | Vitest is already the workspace's runner |
| End-to-end | Playwright (Chromium) | Cypress | The map names Playwright |
| Package versions | Exact pins, chosen at the start of P13.1 from what is current then, recorded in the PR | — | The workspace pins exactly (Prisma was pinned because `latest` pointed at a release candidate) |

### 3.3 Dependency rules (enforced by lint, not by good intentions)

1. Only `src/api/**` may import `openapi-fetch` or call `fetch`. Elsewhere `fetch`, `XMLHttpRequest`, `axios` and `localStorage`/`sessionStorage` (outside the one preferences wrapper) are lint errors.
2. No `dangerouslySetInnerHTML` (lint error) and no `eval`/`new Function`.
3. Modules import the design system and `src/api`/`src/session`, never each other's internals; shared pieces go to `components/` or `src/lib/`.
4. No import from `legacy/`. Porting copies the file (§2.3).
5. No reference to a `process.env` value outside `src/env.ts`.
6. No export, print, download or clipboard feature (owner decision OD-5): lint forbids `window.print`, `URL.createObjectURL`, `navigator.clipboard`, `<a download>` and Blob construction in `src/`, with a test that proves each fires.

## 4. Design system and routing

### 4.1 Design system

- **Tokens first.** Colours, type scale, spacing, radius, shadow and motion are CSS variables in one `globals.css`, light and dark. They are extracted from the legacy stylesheets (`globals.css`, `global.css`, `admin/global2.css`, `tailwind.config.js`) by reading the values actually used, not by redrawing the interface. The look the owner knows is the baseline; any visual change is listed in the port ledger and shown to the owner before it ships (owner decision OD-4).
- **One kit, two shells.** The kit (`components/ui`): button (loading state replaces `LoadingButton`), input, select (ported from `src/components/ui/select.tsx`), checkbox, switch, textarea, phone input (the legacy `react-phone-input-2` use is replaced or wrapped), money input (decimal string, kobo-safe), date input, modal, drawer, toast, tabs, table with cursor pagination, badge/status chip, empty state, error state, skeleton, confirm dialog with reason field (for deactivations and reversals that require a reason). Two shells: merchant and platform, visually related, differently labelled; the legacy merchant and admin layouts become these.
- **States are part of the component.** Every data component has loading, empty, error (by envelope code) and forbidden variants, so a screen cannot ship with only the happy path.
- **Accessibility floor.** Keyboard operable, visible focus, labelled controls, error text associated with fields, colour contrast AA, reduced-motion respected, dialogs trap focus. Checked by axe in component tests and in Playwright (§8).
- **Copy.** Plain-language messages from the API's refusal catalog (`P5_OWNER_REFUSAL_MESSAGES.md`) are shown as returned; the client maps `error.code` to a title and an action, never parses `message`. Provider names do not appear in UI copy ("bank transfer into your Live wallet", not a provider's name), so the Paystack change touches no screen.
- **Responsive.** The legacy dashboard is desktop-first. Target: merchant dashboard works from 360 px (agents and owners use phones), platform console from 768 px. Marketing is fully responsive.

### 4.2 Route structure

Route groups follow the audiences (ADR-14 D7: web = platform and merchant). Names below are the target; the legacy path each replaces is in §2.1.

| Group | Routes | Guard |
|---|---|---|
| `(marketing)` | `/`, `/pricing`\*, `/financial`, `/agents`, `/customers`, `/contact`, `/help`, `/help/[id]` | none; \* pricing waits for P10 |
| `(auth)/merchant` | `/merchant/signup`, `/merchant/verify-email`, `/merchant/login`, `/merchant/login/select` (membership choice, T4), `/merchant/forgot-password`, `/merchant/reset-password`, `/merchant/change-password` | none; redirect away if already signed in |
| `(auth)/staff` | `/staff/accept-invitation`, `/staff/setup-password` (account setup link), staff sign in reuses `/merchant/login` | as above |
| `(auth)/platform` | `/platform/login`, `/platform/mfa`, `/platform/mfa/enrol`, `/platform/setup-password`, `/platform/forgot-password`, `/platform/reset-password` | as above; MFA states from `LoginResponse.status` |
| `(merchant)` | `/dashboard`\*\*, `/customers`, `/customers/[id]`, `/packages`, `/collections`, `/remittances`, `/accounting/{accounts,journal,statements,reports}`, `/branches`, `/team` (members and invitations), `/roles`, `/agents`, `/audit`, `/settings`, `/wallet`\*, `/subscription`\*, `/loans`\*, `/investments`\* | merchant session; each route also needs its permission (hint only) |
| `(platform)` | `/platform`, `/platform/merchants`, `/platform/merchants/[id]`, `/platform/staff`, `/platform/audit`, `/platform/payments`\*, `/platform/billing`\*, `/platform/verifications`\*, `/platform/wallet-parameters`\*, `/platform/support`\*, `/platform/settings` | platform session |

\* built only when the module's gate is open (§6); \*\* waits for an aggregate endpoint (§6.3, G2). A gated route **does not exist** in the build until its gate opens: it is not shipped behind a flag, so a missing API can never be reached by URL.

Rules for routes:

- The URL carries no tenant: no `merchantId` in any merchant path. Platform routes that address a merchant use the id the API lists; the API decides whether the caller may see it (404 otherwise).
- Deep links survive sign-in: a `next` parameter holds a same-origin path only (validated against an allow-list pattern; anything else is dropped), never a full URL.
- 401, 403 (`WRONG_AUDIENCE`, `FORBIDDEN`), 404 and 5xx have their own pages and are the same for a missing resource and a foreign one (A8: no existence leak).
- `error.tsx` and `not-found.tsx` per group; every page has a `<title>`; no page sets a request id the server did not return.

## 5. Generated API hooks and middleware

### 5.1 Layers

```text
openapi/v1.json  ──(openapi-typescript, existing client:generate)──►  generated paths/types
   @alphakolect/contracts/client  createApiClient()      (existing, openapi-fetch)
   apps/web/src/api/client.ts     one configured instance: base URL, credentials, middleware (below)
   apps/web/src/api/hooks.ts      openapi-react-query: typed useQuery / useMutation / useInfiniteQuery per operation
   apps/web/src/modules/*         screens call hooks only
```

Nothing is hand-typed on the wire: a path, a method, a body, a query or a response that the spec does not have is a compile error. When the spec changes (CI regenerates and checks it), the web's typecheck fails exactly where a screen depends on what changed. **Contract changes reach the web through the generated types, not through a message from another lane.**

### 5.2 Client middleware (openapi-fetch middleware, one file each, each unit-tested)

| Middleware | Does | Does not |
|---|---|---|
| `credentials` | `credentials: 'include'` for every call; the base URL comes from `env.ts` | send an `Authorization` header (web is cookie-only, D7) |
| `csrf` | For POST, PUT, PATCH and DELETE reads the `__Secure-ak_csrf` cookie and sets `X-CSRF-Token` (names from `AUTH_COOKIES`, `CSRF_HEADER`) | touch GET; send the header to any other origin |
| `idempotency` | Mutations declared as money-moving in the contract get an `Idempotency-Key` supplied by the caller's intent object | invent a new key on a retry of the same intent |
| `requestId` | Reads `x-request-id` from every response and attaches it to the error object for display ("quote this reference to support") | generate request ids |
| `errors` | Parses the `{ error: { code, message, details?, requestId } }` envelope into one `ApiError` class; unknown shapes become `UNKNOWN` with the status | match on `message` text |
| `refresh` | See §5.3 | retry anything that is not safe to repeat (see below) |

### 5.3 Session refresh (cookie web audiences)

- Access token lives 15 minutes; refresh is a rotating, path-scoped HttpOnly cookie sent only to `POST /v1/auth/refresh` (D5, D7). The browser cannot read either.
- On `401 UNAUTHENTICATED` from any call except the auth operations themselves, the `refresh` middleware runs **one** refresh at a time (single-flight; concurrent calls wait on it), then repeats the original request **once**. Safe to repeat: every GET, and any mutation carrying an idempotency key (the server dedupes). A mutation without a key is **not** repeated; the user sees "your session expired, sign in again and retry".
- If refresh itself fails (`INVALID_OR_EXPIRED_TOKEN`: expired, reused or revoked), the session is cleared (query cache emptied, session provider reset) and the user is sent to their audience's sign-in with the `next` path. Reuse detection revokes the family server-side; the client does nothing clever.
- Idle and absolute timeouts are the server's (platform idle 1 h / absolute 12 h; merchant idle 24 h / absolute 14 d). The client shows no timers of its own; it only reacts to the 401.
- Logout calls `POST /v1/auth/logout`, then empties the query cache and navigates to sign-in, whether or not the call succeeded.
- Server-side rendering never refreshes (a render cannot set cookies). A server guard that finds an expired access token redirects to a small route handler (`/session/refresh?next=…`) that performs the refresh and forwards the `Set-Cookie` headers. This is the one place the web handles cookies on the server and it is covered by an end-to-end test. **To be confirmed in the P13.2 spike (question Q4).**

### 5.4 Operation manifest: the allow-list and the deny-list

The 109 operations are not all the web's. `src/api/operations.ts` is a checked-in manifest of every operation the web uses: `operationId`, audience, module, and the **gate** that must be open. Hooks are produced only from the manifest. Three tests keep it honest:

1. **Parity:** every manifest entry exists in the spec with the same method and path; every operation the web calls exists in the manifest; a spec change that removes or retypes an entry fails the typecheck.
2. **Deny-list:** the manifest can never contain `createPlatformWallet`, `receive*Event` (webhooks), any `/v1/agent/*` or `/v1/customer/*` operation, or any operation of a closed gate. The test also scans the production bundle for the denied paths (`/v1/platform/wallet`, `/v1/webhooks/`, `/v1/agent/`, `/v1/customer/`) and fails if any appears. This is what "never expose a switch P9 keeps off" means in code.
3. **Gate:** a module's gate opens by a commit that records the upstream SHA it was built against in `docs/architecture/P13_PORT_LEDGER.md` (§10), after the owning lane's approval; the manifest test refuses an entry whose gate has no recorded SHA.

### 5.5 `middleware.ts` (the map's "guards")

The Next.js middleware is a **coarse, fast** guard and never the authority:

- For `(merchant)` and `(platform)` paths it checks that the access or refresh cookie is present. Absent: redirect to the audience's sign-in with a validated `next`. Present: continue. It cannot verify a token (the server is the authority: sessions, membership and merchant status are re-read on every request, ADR-15 T5) and does not try to.
- For `(auth)` paths with a session cookie it does **not** redirect on cookie presence alone (a stale cookie would loop); the sign-in page asks the API.
- It sets the security headers (§7.4) on every response and a per-request CSP nonce.
- **The real checks** are (1) the group layout's server call to `GET /v1/auth/session`, which returns the audience and the effective permissions; a wrong audience renders the `WRONG_AUDIENCE` page, an unauthenticated caller is redirected; (2) every API call, which the server authorizes; (3) UI hints: a control the permissions do not grant is hidden or disabled, but the server's 403 still renders correctly (A2: permissions are resolved from the database on each request, never cached or carried in tokens; the client's copy is a hint refreshed with the session query).
- **Suspension (BR-10.4)** is a server fact. The middleware does not decide it. How the web learns of it is a P10 contract question (§6.3, G4); until it is answered, no suspension code is written.

## 6. Which journeys can be built now, and which must wait

Rule (lane document): a screen is never built against an assumed API. "Ready" means the operations are in `packages/contracts/openapi/v1.json` on this branch (and so in `main` at `031e4db`) **and** the owning phase is closed. "Gated" means the operations exist but the owning phase is not settled. "Waits" means the operation does not exist. Operation ids are exactly those in the spec; a column marked "verify" is read from the schema when the module starts, because this plan did not diff request bodies.

### 6.1 By phase (P9 to P12 as asked; earlier phases below, because P13 sits on them)

| Phase | State on the day | Web journeys | Operations (spec ids) | Status |
|---|---|---|---|---|
| **P3** identity (closed) | Contract complete | Merchant signup → email verification → sign in; resend; forgot/reset password; account setup link; change password; sign out; platform sign in with TOTP (enrol, confirm, verify) | `signup`, `verifyEmail`, `resendVerification`, `login`, `refreshSession`, `forgotPassword`, `resetPassword`, `completeAccountSetup`, `verifyMfa`, `beginTotpEnrollment`, `confirmTotpEnrollment`, `getSession`, `changePassword`, `logout` | **Ready** |
| **P4** tenancy (closed) | Contract complete | Membership choice at sign in; invitation acceptance; merchant profile; branches; members and invitations; deactivate/reactivate; assign role/branch; platform: merchants list, deactivate/reactivate, transfer ownership, members | `listLoginMemberships`, `selectLoginMembership`, `acceptInvitation`, `getCurrentMembership`, `getMerchantProfile`, `updateMerchantProfile`, `listBranches`, `createBranch`, `getBranch`, `updateBranch`, `listMembers`, `getMember`, `assignMember`, `deactivateMember`, `reactivateMember`, `listInvitations`, `createInvitation`, `revokeInvitation`, `listPlatformMerchants`, `deactivateMerchant`, `reactivateMerchant`, `transferOwnership`, `listPlatformMerchantMembers` | **Ready** (no branch delete exists: the delete button is not ported) |
| **P5** authorization, audit (closed) | Contract complete | Role designer for the owner; permission catalog; platform staff management; merchant and platform activity record | `listRoles`, `createRole`, `getRole`, `updateRole`, `listPermissionCatalog`, `setRolePermissions`, `listMerchantAuditEvents`, `listPlatformStaff`, `createPlatformStaff`, `deactivatePlatformStaff`, `reactivatePlatformStaff`, `setPlatformStaffPermissions`, `listPlatformAuditEvents` | **Ready** |
| **P6** ledger (closed) | Contract complete | Chart of accounts, journals (post, reverse; no delete), statements, trial balance, balance sheet, P&L | `listLedgerAccounts`, `createLedgerAccount`, `updateLedgerAccount`, `getAccountStatement`, `getJournalEntry`, `postJournalEntry`, `reverseJournalEntry`, `getTrialBalance`, `getBalanceSheet`, `getProfitAndLoss` | **Ready** |
| **P7** customers (closed) | Contract complete | Customer list, create, edit, deactivate/reactivate, assign agent, assignment history, app invitation, anonymisation | `listCustomers`, `createCustomer`, `getCustomer`, `updateCustomer`, `deactivateCustomer`, `reactivateCustomer`, `assignCustomerAgent`, `listCustomerAssignments`, `inviteCustomerToApp`, `anonymiseCustomer` | **Ready** |
| **P8** savings (closed) | Contract complete except G1 | Packages with the single fee rule; enrolment; customer savings (Collection and Target balances) and movements; collections list and cancel (with reason); **remittance approval** (create a remittance from recorded collections); withdrawals; target transfers; target goal | `listSavingsPackages`, `createSavingsPackage`, `updateSavingsPackage`, `enrolCustomer`, `getCustomerSavings`, `listSavingsMovements`, `listCollections`, `cancelCollection`, `listRemittances`, `createRemittance`, `createWithdrawal`, `createTargetTransfer`, `setTargetGoal` | **Ready**, except merchant-side recording (G1) and withdrawal "to loan" (needs P11) |
| **P9** payments (**open**: PR #13 Paystack draft; the reviewer's full re-review pending; code-scope approval at rev 7 was for the TransactPay adapter) | Operations in `main`; two schemas differ on `feat/p9-paystack` [pin register] (`PlatformWalletRequested`, `ReconciliationFinding`; `/v1/platform/payments/findings` path differs) | Merchant Live wallet view (account number, balance, money to classify), receipts, classification; platform: wallets, unmatched money, reconciliation findings and their resolution | `getMerchantWallet`, `listWalletReceipts`, `classifyWalletReceipt`, `listPlatformWallets`, `listPlatformUnmatched`, `listPlatformFindings`, `resolveUnmatchedTransaction`, `resolveReconciliationFinding` | **Gated.** Built after P9 is closed on the Paystack contract, pinned to the closing SHA. **Never on the web, even then:** `createPlatformWallet`, customer Live wallets, payouts (no operation exists), `receive*Event` |
| **P10** billing (plan only; `feat/p10-billing`, `feat/p10-billing-paystack`) | **No billing operation exists** | Subscription page and amount owed; suspension landing and redirect (BR-10.4); platform tier editor with effective dates (BR-10.2); public pricing from tiers; invoices | none | **Waits.** Needs P10's contract approved and merged. The map's exit item "suspension redirect" cannot be tested before that |
| **P11** loans, investments (`feat/p11-loans-investments`: lane document only) | **No loan or investment operation exists** | Loan applications, loans, repayments; investments and transactions; withdrawal to loan | none | **Waits** |
| **P12** notifications, documents, KYC, support (`feat/p12-platform-services`: lane document only) | **No such operation exists** | Verifications queue, wallet tiers and limits, support tickets, FAQ and announcements, document upload and signed links, notification preferences | none | **Waits**. (Email sending needs no screen: web e2e reads mail from Mailpit.) |

### 6.2 What is never built, whatever the phase

| Never | Why |
|---|---|
| A control to create a customer Live wallet, or any customer-wallet screen | `payments.customer_live_wallets` is off by default and refused in production (OPEN-12) |
| A control to request the Platform Live wallet (`createPlatformWallet`) | A P9 switch; a super-admin, once-only action outside the web until the lead says otherwise |
| Anything that pays out or sends money | No payout operation exists in the contract; none will be assumed |
| A screen for `/v1/webhooks/*`, `/v1/agent/*`, `/v1/customer/*` | Server-to-server and mobile |
| Client arithmetic of balances from histories | Balances come from the API (ledger projections); the client only formats |

### 6.3 Missing endpoints this plan needs (requests to owning lanes, not workarounds)

| Id | Need | Owner | Effect if it never comes |
|---|---|---|---|
| G1 | ~~A merchant-side collection recording operation~~ **Withdrawn: owner decision OD-2 (30 November 2026): agents record on the phone, the web only approves** | none | The forms are not ported; no request is made to P8 |
| G2 | Aggregate dashboard figures for merchant and platform home pages (map §2.3: "Stats from API aggregates, no JS summing") | P6/P8, platform reporting | Home pages show navigation and the reports that exist (trial balance, P&L); no summary cards |
| G3 | Public pricing tiers (BR-10.2) | P10 | `/pricing` stays out of the build |
| G4 | How the web learns a merchant is suspended (BR-10.4) and the amount owed | P10 | No suspension screen or redirect |
| G5 | Verify on module start: "last activity" for agents (BR-10.6a) and activate/deactivate (exists: `deactivateMember`) | P4/P10 | Column omitted until present |

## 7. Authentication, session handling and security

The authority is the API. The web holds no credential it can read, makes no authorization decision the server does not repeat, and shows the server's refusals faithfully.

### 7.1 Sign-in flows (what the screens do)

| Flow | Screens and calls |
|---|---|
| Merchant signup | `signup` (identity, merchant, owner membership); "check your email" page; `verifyEmail` from the link's token; `resendVerification` (generic response). No token or code is ever displayed from a response |
| Merchant and staff sign in | `login` (JSON only); on `MEMBERSHIP_SELECTION_REQUIRED` the page calls `listLoginMemberships` and shows `MembershipChoice` (business name, kind), then `selectLoginMembership`; **no merchant session exists before the choice** (T4). Switching business is a new sign-in (T3), not a client switch |
| Platform sign in | `login` returns `mfa_required` (go to TOTP) or `mfa_enrollment_required` (a session limited to enrolment: `beginTotpEnrollment`, show the secret/QR once, `confirmTotpEnrollment`, recovery codes shown once); `verifyMfa` |
| Invitation (staff, platform staff) | `acceptInvitation` and `completeAccountSetup` pages reached from the emailed single-use link; the token is read from the URL fragment or query, posted, and removed from the address bar before anything else renders |
| Reset | `forgotPassword` (always the same message), `resetPassword` (single use, revokes all sessions) |
| Change password | `changePassword`; the server revokes sessions, so the page signs the user out and says so |
| Sign out | `logout` |

Login CSRF is handled by the API (JSON-only login, ADR-14 login-CSRF rule). The web never posts a login form natively.

### 7.2 Session handling

1. **Credentials are HttpOnly cookies set by the API** (`__Secure-ak_at`, `__Secure-ak_rt`; the CSRF cookie `__Secure-ak_csrf` is the only one script can read, by design). The web stores nothing.
2. The session query (`getSession`) is the single source for audience, membership, merchant and effective permissions. It is refetched on window focus and after any 403, so a role change or deactivation shows within one request (A2, T5). It is not persisted.
3. Refresh and logout as §5.3. Audience mixing is refused: a merchant cookie on a platform page yields `WRONG_AUDIENCE`, rendered as a plain "this area is for another account type" page with a way to sign out.
4. No session cookie value, token or `Set-Cookie` header is ever logged, placed in an error report, or sent to analytics.

### 7.3 CSRF and cross-origin

- Cookie-authenticated state-changing requests carry `X-CSRF-Token` equal to the CSRF cookie (double submit, §5.2). `CSRF_FAILED` is shown as "reload the page and try again" and triggers one session refetch; it is never retried silently.
- Cookies are `SameSite=Lax`, `Secure`, `__Secure-` prefixed. The web and the API must be **same-site** (shared registrable domain in production, `.alphakolect.com`). Locally the browser talks to the API through a Next.js rewrite on the web's own origin, so cookies are host-only and no CORS is involved; in production the infrastructure decides between a same-origin reverse proxy and an `api.` sub-domain (the API already has `WEB_ORIGINS` and `COOKIE_DOMAIN`). This is a P15 decision the web code is indifferent to, and question Q4 asks the lead to confirm which is intended.

### 7.4 Browser hardening

- **CSP** per request with a nonce: `default-src 'self'`; `script-src 'self' 'nonce-…'` (no `unsafe-inline`, no `unsafe-eval` in production); `connect-src` the API origin only; `frame-ancestors 'none'`; `base-uri 'none'`; `form-action 'self'`. Third-party scripts (analytics, chat) are not part of P13; adding one is a decision (question Q9).
- Headers: `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` (and `no-referrer` on pages that carry a token in the URL), `Permissions-Policy` denying camera/microphone/geolocation, `Cross-Origin-Opener-Policy: same-origin`.
- Token pages (verify, reset, setup, invitation) set `Cache-Control: no-store` and `Referrer-Policy: no-referrer`, and strip the token from the URL on load.
- No `dangerouslySetInnerHTML`; user-supplied text is rendered as text (customer names, business names, ledger narratives, audit details). Help articles are static content in the repo.
- Downloads and uploads: none in P13 until P12 (documents, signed URLs). Reports are shown on screen; CSV, PDF and print export are **not in the first release** (owner decision OD-5, 30 November 2026).
- Dependencies: exact pins, `pnpm install --frozen-lockfile`, the existing allow-list for install scripts; a dependency audit step is part of the web job (§8).

### 7.5 What the web refuses to do by design

| Principle | In the web |
|---|---|
| No request chooses its tenant, actor or permissions (principle 2) | No tenant id in URLs or bodies, except ids of resources the API itself listed; the UI never sends a role to prove authority |
| 404 for another business's resource (A8) | One neutral "not found" page; no hint whether it exists |
| Permissions are hints | Hidden/disabled controls never replace a server check; every mutation handles 403 `FORBIDDEN` |
| Money is exact | `BigInt` kobo strings only; no `Number` in money paths; a lint rule forbids `parseFloat`, `Number(` and arithmetic operators on money values in the web |
| Immutable ledger | No delete or edit of journal entries or balances in the UI; reversal only, with a reason |
| One idempotency key per intent | Double-click and retry produce one posting |
| No secret in the repository | Only test values in CI; gitleaks stays a required job |

### 7.6 Privacy

Customer personal data appears only where the API returned it for the caller's permission. It is never put in a URL, a query string, an analytics event, a client-side log or an error report. Anonymised customers are rendered as the API returns them. Table exports, copy-to-clipboard of personal data and "print" views are **out of the first release** (owner decision OD-5, 30 November 2026): no control for them is built.

### 7.7 Gated switches

The deny-list test (§5.4), the absence of any route for a gated module, and the bundle scan are the three controls. A reviewer can check that no file under `apps/web/src` mentions `createPlatformWallet`, a customer-wallet operation or a payout.

## 8. Testing strategy (everything runs in GitHub Actions on PR #17)

Only quick, minor checks (a formatter run, a single typecheck) happen on a developer machine, in Docker. Nothing counts as passed until the result for the exact head is read from GitHub (§8.6).

### 8.1 Layers

| Layer | Tool | What it proves | Where it runs |
|---|---|---|---|
| Static | Prettier, ESLint (typescript-eslint, `eslint-config-next`, `jsx-a11y`, the §3.3 restricted-syntax rules), `tsc --noEmit` | Style, the dependency rules, no stray `fetch`/`localStorage`/`dangerouslySetInnerHTML`, types | existing `checks` job (the root scripts already run recursively; `apps/web` provides `lint`, `typecheck`, `test`, `build`) |
| Contract | `openapi:check` (existing), web typecheck against generated types, manifest parity and deny-list tests (§5.4) | The spec is current, the web uses only operations that exist, and never a forbidden one | `checks` job |
| Build | `next build` with non-secret build values given by the job (§22.3, N19); bundle scan for denied paths; build fails on missing env | The artifact is what ships; no debug path leaks into it | `checks` job (`pnpm build` is recursive) |
| Unit | Vitest | The money formatter (kobo string to text; no arithmetic exists to test), CSRF/idempotency/requestId/error/refresh middleware (single-flight; repeat only when safe; session cleared on failed refresh), `next` validation, permission helpers, env parsing | `checks` job |
| Component | Vitest, Testing Library, `vitest-axe`, fetch mocks typed from the spec's `paths` | Each screen's loading, empty, error, forbidden and success states; form validation from the zod request schemas; axe has zero violations; forms map `VALIDATION_ERROR` onto fields | `checks` job |
| End-to-end | Playwright (Chromium), `@axe-core/playwright` | Journeys against the **real API**, a disposable PostgreSQL and Mailpit, with the fake payment provider | new workflow `web-e2e` (§8.3) |
| Security | Playwright and unit | See §8.4 | both |
| Dependency | `pnpm audit --prod` (informational at first, then blocking on high), lockfile frozen | Known-vulnerable packages | `checks` job |

Mocks are typed from the generated `paths`, so a spec change that matters breaks the mock at compile time. Component tests never invent a response shape.

### 8.2 The map's exit criteria, read against the real endpoints

| Exit item (map §7.2) | End-to-end reading | Ready when |
|---|---|---|
| Login per audience | Merchant owner (signup, verify via Mailpit, sign in); merchant staff (invitation, setup, sign in; and a person with two memberships choosing one); platform super admin (bootstrap CLI, setup link, password, TOTP enrolment, sign in with a code computed in the test from the enrolment secret); wrong-audience page; refused sign-ins; sign out. **Agent and customer sign-in are mobile and are not web audiences** | P13.2 |
| Collection → remittance → approval | Setup (API calls in the test, not UI): an agent signs in with the bearer endpoint and records a collection for an assigned customer. UI: the merchant sees it as recorded, creates the remittance (this **is** the approval, `createRemittance`), sees the fee posting and the customer's balances; a cancelled collection is not approvable; a second tab approving the same collection is refused | P13.5 |
| Withdrawal | Merchant records a withdrawal for a customer from the Collection or Target wallet with an idempotency key; the balance and the movement list agree; double submit gives one movement; insufficient funds shows the server's message. (Withdrawal to loan waits for P11) | P13.5 |
| Suspension redirect | Needs the P10 contract (G4). **Cannot be written or claimed before then.** | P13.7 |

### 8.3 The end-to-end job

- **Separate workflow file `.github/workflows/web-e2e.yml`**, not an edit of `ci.yml`: `feat/p9-paystack`, `feat/p10-billing-paystack` and `feat/p15-infrastructure` all modify `ci.yml`, and three lanes editing one file guarantees merge conflicts. The new file triggers on pull requests like `ci.yml` and carries the same pinned actions and `permissions: contents: read`.
- Services: PostgreSQL 16 (as `ci.yml`), Mailpit (`axllent/mailpit`, pinned by digest) as the SMTP sink for the API's existing SMTP adapter; the API and the web are started from their production builds; Playwright waits on `/v1/health` and the web's root.
- **No new API behaviour is needed**: the verification, reset and setup links are read from Mailpit's HTTP API. All credentials are CI-only values defined in the workflow file; none is a real secret.
- Test data is created through the application: signup, the bootstrap CLI for the first super admin, invitations, and the public agent sign-in for setup. The tests never write to the database directly and never use the `FakeProvider` outside what the API wires itself.
- **Browsers (owner decision OD-3: current Chrome, Edge, Safari and Firefox).** Playwright runs the core journeys (every audience's sign-in, one path per module, the hostile security rows) on **Chromium, Firefox and WebKit**; Edge is Chromium and is covered by the Chromium project, with one channel run of the sign-in path on `msedge`. `__Secure-` cookies are accepted on `http://localhost` by Chromium, but WebKit treats them differently, so the end-to-end job serves the web and API over HTTPS with a certificate generated inside the job (CI-only, never stored), proven by a spike in P13.2 before the auth screens depend on it. If the spike fails, that is a finding and a question to the lead, not a reason to drop WebKit. Viewports: 360 px for the merchant dashboard and 768 px for the platform console are asserted in component and end-to-end layout tests (no horizontal scroll, controls reachable).
- Artifacts: Playwright traces, screenshots and the HTML report are uploaded on failure only. Traces must contain no real data; the data is synthetic.
- Runs are serial per spec file with unique data per test (a run id in emails and business names) so retries do not collide.

### 8.4 Security tests (named, each failing if the control is removed)

1. After every sign-in flow, `localStorage`, `sessionStorage` and `document.cookie` contain no access or refresh token (the refresh and access cookies are HttpOnly and absent from `document.cookie`).
2. Every state-changing request carries `X-CSRF-Token`; a request with it removed is refused by the API with `CSRF_FAILED` and the UI shows the reload message.
3. Response headers on a sample of routes: CSP with a nonce and no `unsafe-eval`, `frame-ancestors 'none'`, `nosniff`, HSTS (production build), `no-store` on token pages.
4. The `next` parameter: `//evil.example`, `https://evil.example`, `javascript:` and encoded variants all land on the default page.
5. Token pages strip the token from the address bar and set no-referrer.
6. A merchant user cannot see a platform page; a platform user cannot see a merchant page (`WRONG_AUDIENCE` page); a foreign resource id renders the neutral not-found page.
7. The built bundle contains none of the denied operation paths (§5.4), and the manifest has no entry for a closed gate.
8. A permission removed server-side (role change by the owner in a second context) takes effect on the next request in the first context: the control disappears after the session refetch and a forced call shows 403 handling.
9. A secret scan (gitleaks, existing) covers every commit of the lane.

### 8.5 Accessibility and quality gates

- Zero axe violations (serious and critical) on every page covered by a component or Playwright test; the list of covered pages is in the port ledger and every ported page must appear in it.
- A bundle-size report is published per build as an artifact; a regression budget is proposed at the end of P13.1 when a baseline exists (no number is asserted now).
- Visual regression is **not** in scope (Q8 covers visual sign-off by the owner instead).

### 8.6 Reading CI honestly

After every push: `gh pr view 17 --json headRefOid,statusCheckRollup`; the report quotes the head SHA, each check's name, conclusion and run id. A check that is queued, in progress, cancelled or skipped is reported as exactly that. A commit that is documentation only is not reported as evidence for code. The concurrency group in `ci.yml` cancels an older run when a newer commit lands: a "cancelled" run is not a pass.

## 9. Acceptance criteria

All must be shown by a CI run on the exact head, read and quoted. "Per module" criteria apply to each module when its gate opens.

### 9.1 Foundation (P13.1)

| # | Criterion |
|---|---|
| F1 | `apps/web` is in the workspace; `pnpm install --frozen-lockfile`, `format:check`, `lint`, `typecheck`, `test`, `build` pass in the existing `checks` job; the contracts consumer typecheck still passes |
| F2 | The build fails without the required environment values and has no `localhost` fallback anywhere in `src/` |
| F3 | The lint rules of §3.3 exist and a test file proves each rule fires |
| F4 | One global stylesheet, one Tailwind configuration, one provider tree, no nested `<html>`; design tokens documented in the port ledger |
| F5 | The marketing pages that need no API are ported and pass axe; `/pricing` is absent |
| F6 | The security headers and CSP of §7.4 are present and tested |
| F7 | The `web-e2e` workflow runs a smoke test against the real API's `/v1/health` through the web's rewrite |

### 9.2 API layer and auth (P13.2)

| # | Criterion |
|---|---|
| A1 | Hooks are generated from the spec for exactly the manifest's operations; parity and deny-list tests pass; removing a spec operation the web uses fails typecheck |
| A2 | Middleware unit tests: CSRF header added on mutations only, never to other origins; refresh single-flight; no repeat of a mutation without an idempotency key; session cleared when refresh fails; error envelope parsed, unknown shapes safe |
| A3 | Playwright: sign-in works for the merchant owner, a merchant staff member (including choosing between two memberships) and a platform super admin with TOTP; wrong-audience, wrong-password, unverified email and rate-limited states render the server's message; sign-out ends the session |
| A4 | Security tests 1 to 6 of §8.4 pass |
| A5 | No token, code or secret is visible in any response the page renders, in storage, or in the URL after load |

### 9.3 Per module (P13.3 onwards)

| # | Criterion |
|---|---|
| M1 | Every legacy page of the module is either ported (a ledger row: legacy file → route → operations → changes) or listed as not ported with the reason |
| M2 | Every ported screen has loading, empty, error, forbidden and success tests, and passes axe |
| M3 | No operation outside the manifest is called; every manifest entry for the module has a screen or a recorded reason |
| M4 | Money screens: values are the API's strings formatted by the presentation-only formatter; no `Number` and no arithmetic on money; idempotent submission proven by a double-submit test |
| M5 | Every permission-bound control is tested hidden/disabled without the permission **and** the server's 403 renders correctly when the control is forced |
| M6 | The module's journey is covered by a Playwright test where §8.2 names one |
| M9 | **Owner preview (OD-4).** Before a module is reported complete, the owner is shown it: Playwright screenshots of every ported screen at phone and desktop widths, produced by the CI run on the exact head and attached as an artifact of that run, together with the list of every deliberate difference from the legacy screen. The owner's answer is recorded in the port ledger. Nothing is shown from a deployed environment (none is authorised) |
| M7 | The upstream SHA the module was built against is recorded (§10) and still the one on `main` or the owning lane's approved tip when the module is reported complete |
| M8 | The hostile rows of §16 that apply to the module (input, session and guard, duplicate submission, money display, contract drift, privacy, abuse) have named tests that passed; a failure is a finding, not a weakened test |

### 9.4 Phase exit (P13)

1. The map's four exit items (§8.2) pass in CI, the suspension item after P10.
2. Every gated module is either built and accepted, or recorded as **deferred, not done**, with its blocker.
3. The port ledger is complete: all 67 legacy pages accounted for.
4. No file under `apps/web/src` mentions a denied operation; the bundle scan passes.
5. A security self-review against §7 and the OWASP ASVS L2 areas that concern a web client (session management, access control, CSP, input and output handling, error handling) is written and attached for P14.
6. **Hostile validation (§16).** Every scenario row of §16.2 to §16.8 that applies to a built module has a test named with its ID (for example `hostile.B4.forced-call-refused`) that passed in CI, and the port ledger lists, per row, the Actions run id and the head SHA it passed on. Rows whose module is not built are listed as "not yet testable" with the gate. A failed hostile test is recorded as a finding and fixed; it is never weakened, skipped or retried until green. All data is synthetic and nothing runs against production.
7. The independent reviewer's verdict and the project lead's closure are recorded in this document (§12).

## 10. Dependencies and pinned commits

**Superseded in revision 5 by §20:** other lanes' pins are in `docs/architecture/CROSS_PHASE_PIN_REGISTER.md`; a mark "[pin register]" below points there, and nothing below is a pin.


Rule: a screen is built against a **commit**, not against a branch name. Each pin below is the SHA read on 2026-11-28; the pin is re-read and recorded in the port ledger when the module starts, and again when it is reported complete.

| Dependency | What P13 needs | Pin (read 2026-11-28) | State |
|---|---|---|---|
| `main` | The base: contracts for P3 to P9 (TransactPay webhook), the API, the CI jobs | `031e4db` (merge of PR #11) | The base of PR #17 |
| `packages/contracts` | The spec, the generated client, the consumer typecheck; breaking-change check against the base | this branch, same files as `main` at `031e4db` | Ready |
| P3 to P8 | Auth, tenancy, authorization, ledger, customers, savings operations | closed phases, contained in `031e4db` | Ready. The closure dates are those in the map and the lead's notes; this plan did not re-verify them |
| P9 payments (Paystack) | Wallet and payments operations in their final shape; the webhook rename is invisible to the web | `feat/p9-paystack` [pin register] (PR #13, draft). Schemas that differ from `main`: `PlatformWalletRequested`, `ReconciliationFinding`; path `/v1/platform/payments/findings` | **Open.** The web's payments module waits until P9 is closed and is built against the closing SHA, not this one |
| P10 billing | Contract for tiers, invoices, suspension | `feat/p10-billing-paystack` [pin register]: no new operation | **No contract yet** |
| P11 loans and investments | Contract | `feat/p11-loans-investments` [pin register]: lane document only | **No contract yet** |
| P12 platform services | Contract | `feat/p12-platform-services` [pin register]: lane document only | **No contract yet** |
| P14 validation | Consumes P13's ledger and tests for the parity checklist | `feat/p14-validation` (lane document at read time) | Downstream |
| P15 infrastructure | Hosting, same-site topology, TLS, proxy, CSP origin values, the web's runtime | `feat/p15-infrastructure` | Question Q4 depends on it |
| Mailpit image, Playwright, Next, React, Tailwind, `openapi-react-query`, Radix, TanStack | New third-party pins | none yet | Chosen and pinned exactly at P13.1, with the date and the reason in the PR (the workspace's rule) |

Cross-lane requests (to be sent to the owning session only after the plan is approved, each as a short written note in the shared folder): G1 to P8 and the lead; G2 to P6/P8; G3 and G4 to P10; confirmation to P9 that the schemas in the table are intended for the Paystack close; confirmation to P15 of the web/API topology.

**Shared interfaces are reviewed before integration** (lane rule 5): the only interface P13 shares is the contract. P13 changes none of it. Any change to the spec P13 needs goes through the owning lane, and the CI breaking-change check stays the guard.

## 11. Sequence

Order is dependency order. P13.1 to P13.5 need nothing another lane has not already delivered and can proceed one after another as soon as implementation is authorised. P13.6 to P13.9 start only when their gate opens, in whatever order the gates open. Each sub-phase is a run of small commits on `feat/p13-frontend` (one change each: a component, a page, a test, a workflow, a rule), pushed to PR #17 with CI read after each push.

| Sub-phase | Contents | Gate | Reviewer checkpoint |
|---|---|---|---|
| **P13.0** | This plan; reviewer's verdict; written authorisation to implement | Reviewer and lead | Plan review (now) |
| **P13.1 Foundation** | Pin versions; `apps/web` skeleton; env validation; lint rules; Tailwind v4 and tokens from legacy styles; design-system kit; shells; marketing pages without API; headers and CSP; `web-e2e` workflow with the health smoke; port ledger created | none | Foundation gate with P13.2 |
| **P13.2 API layer and auth** | Client, middleware, hooks from the manifest, session provider, route guards, error pages; auth screens for the three web audiences; e2e login per audience; security tests 1 to 6 | none (P3, P4 closed) | Foundation and auth gate: **the first code review** |
| **P13.3 Tenancy and authorization** | Merchant shell with permission-driven navigation; profile, branches, team, invitations, roles and permission designer, agents, audit; platform shell, merchants, staff, audit | none (P4, P5 closed) | Module gate |
| **P13.4 Ledger and customers** | Chart of accounts, journals (post, reverse), statements, trial balance, balance sheet, P&L; customers and agent assignment; anonymisation | none (P6, P7 closed) | Module gate |
| **P13.5 Savings** | Packages and the single fee rule, enrolment, customer savings view, collections list and cancel, remittance approval, withdrawals, target transfers and goal; e2e collection → remittance → approval and withdrawal | none, except G1 | Module gate: the first money-moving screens, reviewed with the idempotency tests |
| **P13.6 Payments views** | Merchant Live wallet, receipts and classification; platform wallets, unmatched money, findings and resolutions | P9 closed on the Paystack contract; pinned SHA recorded | Module gate |
| **P13.7 Billing and suspension** | Subscription landing, suspension redirect, platform tier editor, public pricing, invoices; e2e suspension redirect | P10 contract approved and merged (G3, G4) | Module gate |
| **P13.8 Loans and investments** | Applications, loans, repayments, investments, transactions; withdrawal to loan | P11 contract approved and merged | Module gate |
| **P13.9 Platform services** | Verifications, wallet tiers and limits, support, FAQ and announcements, documents | P12 contracts approved and merged | Module gate |
| **P13.10 Hardening and closure** | Accessibility sweep, security self-review, ledger completion, evidence for P14, closure record | all above | Closure review (§12) |

Parallelism: P13.3 and P13.4 touch different modules and could be built by two sessions if the lead wishes, as long as they never edit the same files and the design-system kit is already merged into the branch (P13.1). The default is one session in sequence, to keep one reader for every review.

Order inside a module: types and hooks first (from the manifest), then the read screens, then the mutating screens, then the Playwright path. Read-only before mutating, so a defect in a screen never moves money.

## 12. Closure

P13 is closed in this order, and this lane signs off nothing of its own:

1. **Technical completion.** The §9.4 items hold on the final head, with CI read on that exact SHA: all three existing checks plus `web-e2e`, quoted by run id. Every module is built and accepted, or recorded "deferred, not done" with its blocker.
2. **Evidence pack** for the reviewer, in `docs/architecture/evidence/`: the port ledger, the operation manifest, the CI run ids, the security self-review, the accessibility results, and a list of every deviation from this plan with the reason.
3. **The independent reviewer** gives a verdict on the final head. The lane never approves its own work (standing rule); the reviewer's approval is recorded here with date and head.
4. **The project lead** records closure. Every module was shown to the owner before it went out (OD-4, M9), and any visual change was listed and approved (§4.1).
5. **Technical completion is not release.** A phase can be technically complete while its release stays blocked by an external approval; the record says which. For P13 the blockers outside this lane are: P9's live-money gates (provider contract confirmations, OPEN-12 for customer Live wallets), P10's go-live decisions, and P15's hosting. None of them is a reason to hold P13's technical closure, and none is bypassed by it: with those gates shut, the corresponding screens are not shipped.
6. **Interim closure of the ready modules** (P13.1 to P13.5) is allowed only if the lead decides to split the phase (Q1); otherwise P13 stays open until P13.6 to P13.9 are built, so the map's "complete user journeys" is not claimed early.

Nothing in P13 merges to `main` without the owner's merge: the lane never merges and never pushes anywhere except `feat/p13-frontend`.

Status log (filled in as the phase moves): _plan revision 1 drafted 2026-11-28; no verdict yet._

## 13. Problems noticed (contradictions, gaps, stale assumptions, cross-lane dependencies)

Found while reading; none was waiting to be told. Each has an owner and what happens if it is not resolved.

| # | Finding | Evidence | Consequence and handling |
|---|---|---|---|
| N1 | **Remittance "approve / reject / partial" (map §2.3, OPEN-4) does not match the contract.** There is no approve, reject or partial operation. Approval **is** `createRemittance` (the remittance object holds `approvedByMembershipId` and "an agent's cash, approved for the collections it covers"); rejection is `cancelCollection` (before approval, with a reason, P8 Q6) | `savings.ts` Remittance schema; operations list | The screens follow the contract: select recorded collections → approve as a remittance; cancel the ones not accepted. The map wording is updated in the port ledger, not in the code. The exit item "collection → remittance → approval" is read as in §8.2 |
| N2 | **Merchant-side collection recording had no endpoint** (G1). Map §2.3 kept `SingleCollectionForm` and `BulkCollectionForm` "for staff with permission" | operations list: only `POST /v1/agent/collections` (bearer) | **Closed by owner decision OD-2 (30 November 2026):** not ported; the web approves what agents recorded. The map wording is superseded by the owner |
| N3 | **No aggregate endpoint for dashboards** (G2) although the map says "stats from API aggregates, no JS summing of full histories" | operations list | Home pages carry no summary cards until one exists; the legacy JS summing is forbidden |
| N4 | **Suspension (BR-10.4, exit item) depends on a P10 contract that does not exist** (G4); the map's exit list was written before any billing design | no billing operation in the spec | Item stays open; no suspension code before the contract |
| N5 | **`createPlatformWallet` is in the contract on `main`** although the Platform Live wallet is a P9 switch the lead keeps off the web | `payments.ts`; lane document | Hooks are produced from a manifest, not from the whole spec; the deny-list test and bundle scan (§5.4) make the control structural |
| N6 | **Payments schemas are not stable between `main` and `feat/p9-paystack`** (two schemas and one path differ), contrary to the first reading that only the webhook changes | schema diff on 2026-11-28 | Payments screens are gated on P9's closing SHA; nothing is generated for them before |
| N7 | **The map says "login per audience", but only platform and merchant are web audiences**; agents and customers use bearer endpoints for mobile (ADR-14 D7) | TARGET_ARCHITECTURE §3.2 D7; contract | Per-audience e2e covers platform, merchant owner and merchant staff; mobile sign-in is exercised only as test setup |
| N8 | **`Session` (login response) has no permissions; `CurrentSession` (`getSession`) and `CurrentMembership` do.** Easy to read the wrong schema for "sidebar from server-provided permissions" | spec schemas | The permission hints come from `getSession` only |
| N9 | **CI has no Playwright job and `ci.yml` is being edited by three other lanes** (`feat/p9-paystack`, `feat/p10-billing-paystack`, `feat/p15-infrastructure`) | branch diffs | `web-e2e` is its own workflow file (§8.3); the existing `checks` job covers web lint, typecheck, test and build through the recursive root scripts |
| N10 | **Legacy styling is internally inconsistent**: Tailwind 3.4 and `@tailwindcss/postcss` 4 are both declared; two `postcss.config.*`; `global.css` vs `globals.css` vs `admin/global2.css` | legacy `package.json`, file list | Settled once, at P13.1 (assumption A2) |
| N11 | **Hosting topology is undefined**: cookies are specified for `.alphakolect.com` but no document says where the web and the API are served | TARGET_ARCHITECTURE §3.2; `.env.example` | Same-site is required by the cookie policy; the web is written to be indifferent (rewrite or sub-domain). Q4 |
| N12 | **Server-side rendering cannot refresh an expired access cookie** | Next.js behaviour; D5 lifetimes (15 min) | The refresh route handler of §5.3, proven by an end-to-end test; confirmed in a P13.2 spike before the auth screens are built on it |
| N13 | **Legacy "charges" overlaps package fee rules** and the map itself says to re-scope before porting | map §2.3 | **Closed by owner decision OD-1 (30 November 2026):** not ported |
| N14 | **`/pricing` must read tiers from the API (BR-10.2)** but no public tiers operation exists | spec | Page absent until P10 (G3) |
| N15 | **The lane document gives the opening date as 29 November 2026; the first commit of the lane is dated 28 November 2026 (02:49 +0100)**; today is 28 November 2026 | `git log`, lane document | A date typo in a lane document; harmless, recorded so the reviewer is not surprised |
| N16 | **The reviewer's P9 approval was for the TransactPay adapter**, and P9 revision 8 switches the provider; the P9 full re-review is pending | P9 plan header on `feat/p9-paystack` | Every payment-related assumption here is pinned (§10) and conditional |
| N17 | **Legacy had no `middleware.ts` and kept tokens in `localStorage`** (22 files): the guards in the map are new work, not a port | legacy tree | Treated as new design (§5.5, §7) with its own tests |
| N18 | **A 2,375-line `api.tsx` and per-page `fetch` in the legacy** hide which endpoints the old UI really used; some are known to be non-existent | map §2.3 | The port ledger lists, per legacy page, the operations now used, which feeds P14's parity checklist |
| N19 | **The plan promised a web build "with a production env fixture" in the existing checks job (§8.1) while also keeping P13 out of `ci.yml` (§8.3).** The two do not fit: that job sets no web value, so a build that refuses to start without them (F2) would fail there | `ci.yml` on `main`: job env holds database values only. The edits of P9, P10 and P15 to `ci.yml` seen on 2026-12-04 are in the contract job, not at the build step | Proposed: one `env:` block on the `pnpm build` step, non-secret values, reviewed as a shared-file change (E7). The rejected alternative is a committed default file, which is the fallback F2 forbids. If not accepted, another way is needed before S1 |
| N20 | **The pin register is behind the branches** (generated 30 November), and P15's dependency table cites P13 at an early plan head | register file on `feat/p9-paystack`; P15 plan at `563c879` | §20.3 holds this lane's dated reading; the parent regenerates the register; P15 refreshes its own row |

## 14. Established decisions, assumptions, and questions

### 14.1 Established (already decided; this plan follows them)

| Id | Decision | Source |
|---|---|---|
| E1 | Rebuild the backend, **port the frontend screens**; the legacy app is a reference, copied from, never edited or built | ADR-2, ADR-13, map §0 |
| E2 | TypeScript end to end; zod; shared contracts used by web and mobile | ADR-3 |
| E3 | `apps/web` was deliberately deferred to P13; P2 proved the contract through an independent typecheck consumer and a real round-trip | map P2 amendment (2026-10-03) |
| E4 | Screens are ported as UI; every data call goes to generated hooks; tenant ids and permission logic leave the client | map §2 |
| E5 | Web audiences are platform and merchant (owner and staff), **cookie-only**; agents and customers are bearer-only mobile | ADR-14 D7 |
| E6 | httpOnly, Secure, SameSite=Lax cookies; CSRF double-submit with `X-CSRF-Token`; 15-minute access, rotating refresh; platform idle 1 h / absolute 12 h; merchant idle 24 h / absolute 14 d; MFA mandatory for platform | TARGET_ARCHITECTURE §3.2, ADR-14 D5, D7, D8 |
| E7 | No request chooses its tenant, actor or permissions; effective permissions resolved server-side on every request; 404 for another business's resource; 403 for a known resource without permission | principle 2, ADR-6, A2, A8 |
| E8 | Membership choice is a separate step; no merchant session before it; changing business is a new session | ADR-15 T3, T4 |
| E9 | P13 exit: Playwright login per audience, collection → remittance → approval, withdrawal, suspension redirect | map §7.2 |
| E10 | Lane rules: own branch and PR; plan first; all tests in GitHub Actions; smallest real commits; shared interfaces reviewed before integration; technical completion is not release | `P13_LANE.md` |
| E11 | No screen against an unsettled API; nothing that exposes a switch P9 keeps off (wallet creation, payouts) | `P13_LANE.md`, parent brief |
| E12 | Money: kobo as decimal string, NGN only; cursor pagination; `Idempotency-Key` on money-moving POSTs; error envelope with `requestId` | contract conventions |
| E13 | The lane never merges, never signs off its own work, never takes a production or real-money action | standing rules |

### 14.2 Assumptions (made here; the reviewer may overturn them)

| Id | Assumption | If wrong |
|---|---|---|
| A1 | Next.js App Router on Node 24 and React 19 is acceptable for `apps/web` (the legacy already uses Next 15 and React 19) | A Vite SPA changes §3.1 and §5.5 (no middleware) |
| A2 | Tailwind v4 with tokens as CSS variables | Stay on v3.4: a small change to the first commit of P13.1 |
| A3 | `openapi-react-query` provides the "generated hooks" (types generated, hooks typed from them) | An orval/hey-api generator would add a second pipeline; the manifest and tests are unchanged |
| A4 | Same-site topology (reverse proxy or `api.` sub-domain) is delivered by P15; locally a Next rewrite is used | Cross-site cookies would break D7; the API's CORS and cookie settings would need a decision |
| A5 | Playwright reads email from Mailpit through the API's existing SMTP adapter; no API change is needed | A test-only mailbox endpoint would be an API change and needs P3's owner |
| A6 | ~~Chromium alone is enough for the exit criteria~~ **Withdrawn: owner decision OD-3 requires Chrome, Edge, Safari and Firefox** | End-to-end on Chromium, Firefox and WebKit for the core journeys; the `__Secure-` cookie question on WebKit is proven by a spike in P13.2 (§8.3) |
| A7 | The operations and schemas on this branch equal `main` at `031e4db` for P3 to P8 | The CI breaking-change check would already have flagged a difference |
| A8 | Closed phases P3 to P8 are contained in `031e4db` as the map and the lead's notes say; this lane did not re-verify closure dates | A module's gate would be re-opened |
| A9 | Legacy screen visuals are the baseline and only deliberate, listed changes are made | **Confirmed by owner decision OD-4 (30 November 2026)** |
| A10 | UI copy is English only (Nigerian English); no i18n framework in P13 | Adding i18n later touches every string |
| A11 | Merchant dashboard must work from 360 px; platform console from 768 px | **Confirmed by owner decision OD-3 (30 November 2026)**: the business dashboard works well on a phone, the admin console on a tablet or larger |

### 14.3 Questions and decisions

**Decisions the standing instruction lets this lane take (recommended option recorded; the reviewer may overrule):**

| Id | Question | Recorded choice |
|---|---|---|
| Q1 | Close P13 when the ready modules are done, or only when every module is? | Only when every module is (§12.6); the lead may split the phase |
| Q2 | One pull request for the lane or one per sub-phase? | One (PR #17), as the lane rules say, with reviewer checkpoints per module (§11) so the PR does not arrive as a single review |
| Q4 | Same-origin proxy or `api.` sub-domain; and is the refresh route handler of §5.3 acceptable? | Same-origin proxy is the web's default and development setup; the sub-domain stays possible. Refresh handler to be proven in a P13.2 spike, with P15 told |
| Q6 | Tailwind v4, `openapi-react-query`, Radix-based owned components, TanStack Table, Vitest and Playwright | As §3.2 |
| Q9 | Third-party scripts (analytics, chat widgets) | None in P13; CSP stays strict |
| Q11 | Cross-browser end-to-end | **Changed by owner decision OD-3 (30 November 2026):** current Chrome, Edge, Safari and Firefox are supported, so end-to-end runs on Chromium, Firefox and WebKit (§8.3) |

**Questions only the owner can answer: answered on 30 November 2026** in `docs/business/P13_OWNER_FRONTEND.md` (committed exactly as the owner left it). The decisions, one by one, with whether each mark sits on a suggested option, are in the decision log, §21. The form numbers its questions Q1 to Q6; this plan calls the five that were answered **OD-1 to OD-5** so they are not confused with the lead-level Q-numbers above. **Still open: form Q6 (anything else for the first screens), which the owner left blank.** It is not inferred from the owner's general note (§21).

**For other lanes** (sent only after approval of this plan): G1 (P8 and the lead), G2 (P6 and P8), G3 and G4 (P10), schema confirmation (P9), topology (P15).

### 14.4 What the reviewer is asked to decide

1. Does this plan's scope, gating rule and sequence match the intent of the lane (§1, §6, §11)?
2. Is the operation manifest with a deny-list an acceptable control for "never expose a switch P9 keeps off" (§5.4)?
3. Is a separate `web-e2e` workflow acceptable (§8.3), given three lanes edit `ci.yml`?
4. Are the assumptions in §14.2 acceptable, in particular A1 to A5?
5. May implementation begin with P13.1 and P13.2 once authorised in writing, with the checkpoint structure of §11?

## 15. Cross-phase architecture review: dependency classes, contracts, artefacts, shared services, deployment

**Superseded in revision 5 by §20:** other lanes' pins are in `docs/architecture/CROSS_PHASE_PIN_REGISTER.md`; a mark "[pin register]" below points there, and nothing below is a pin.


Added at the reviewer's request (via the parent, 2026-11-28). A pin (§10) records which version this plan relies on; it does **not** put that code on this branch. `feat/p13-frontend` branches from `main` (`031e4db`) and has no P9-Paystack, P10, P11 or P12 commit. This section does not change the branch structure.

### 15.1 Every dependency, classified

(a) planning-only: this plan reads it, the code does not need it. (b) implementation-required: the web's code needs its contracts, types or endpoints.

| Dependency | Class | What exactly is needed, from which SHA | Already on this branch? | Integration strategy |
|---|---|---|---|---|
| P2 contracts package | (b) | `packages/contracts` (spec, generated client, `AUTH_COOKIES`, `CSRF_HEADER`, error codes, permission identifiers) at `031e4db` | Yes | None |
| P3 identity, P4 tenancy, P5 authorization and audit, P6 ledger, P7 customers, P8 savings | (b) | Their operations in `openapi/v1.json` at `031e4db`; the API at `031e4db` as the e2e target (bootstrap CLI, SMTP adapter, public agent sign-in for test setup) | Yes | None. The CI breaking-change check against the base guards them |
| P9 payments (Paystack) | (b) for P13.6 only; (a) for P13.1 to P13.5 | The operations `getMerchantWallet`, `listWalletReceipts`, `classifyWalletReceipt`, `listPlatformWallets`, `listPlatformUnmatched`, `listPlatformFindings`, `resolveUnmatchedTransaction`, `resolveReconciliationFinding` **in their final Paystack shape**: `packages/contracts/openapi/v1.json` and `src` at P9's closing SHA (reading: [pin register]; `PlatformWalletRequested`, `ReconciliationFinding` and `/v1/platform/payments/findings` differ from `main`). Also the API with the Paystack adapter and the FakeProvider as the e2e target | No (only the TransactPay-era shape is on `main`) | **Wait for P9 to be merged to `main`, then merge `main` into this branch.** No cherry-pick, no copy of P9 files, no import from the P9 branch. P13.6 does not start before. Until then the web has no payments code |
| P10 billing | (a) now; (b) for P13.7 | Billing, tier, invoice and suspension operations (G3, G4) in the spec on `main` after P10's contract is approved. Nothing exists at [pin register]. The API for the e2e suspension path | No | Same: after P10's merge to `main`, merge `main` here |
| P11 loans, investments | (a) now; (b) for P13.8 | Loan and investment operations (none exist at [pin register]) | No | Same |
| P12 platform services | (a) now; (b) for P13.9 | KYC, support, document, notification operations (none at [pin register]) | No | Same |
| Gap G1 (P8), gap G2 (P6/P8) | (b) only if the lead wants those screens | A merchant-side recording operation; aggregate dashboard figures | No | A request to the owning lane; if added to `main`, merged here the same way; otherwise the screens are not built |
| P14 validation | (a) | Consumes this lane's port ledger and tests | n/a | The ledger is the hand-off |
| P15 infrastructure | (a) for code; input to §15.5 | Web/API same-site topology, TLS, proxy | n/a | A written confirmation, not code |
| `ci.yml` changes on P9/P10/P15 branches | (a) | None; the web does not need them | n/a | `web-e2e` is a separate workflow file to avoid conflicts |

**Merge-order consequence for the parent:** P13.1 to P13.5 touch `apps/web`, one new workflow file and docs, plus `pnpm-lock.yaml` and possibly the root `package.json`; they depend on nothing outside `main`. P13.6 to P13.9 are added only after the corresponding phase is on `main`. If P13 stays one long branch, the same rule holds: merge `main` in; never pull from another lane's branch.

### 15.2 Contracts consumed, per phase, and how stable they are

| Phase | Operations consumed | Stability today | Why |
|---|---|---|---|
| P3 | 14 | Stable | Closed; guarded by the breaking-change job |
| P4 | 23 | Stable | Closed |
| P5 | 13 | Stable | Closed |
| P6 | 10 | Stable | Closed |
| P7 | 10 | Stable | Closed |
| P8 | 13 (plus 3 mobile agent operations as e2e setup only) | Stable, with gaps G1, G2 | Closed |
| P9 | 8 (never `createPlatformWallet`, webhooks, customer wallets, payouts) | **Unstable** | Open; two schemas and one path already differ on the Paystack branch; re-review pending |
| P10, P11, P12 | 0 today | **No contract** | Nothing to consume |

Counts are the operation ids listed in §6.1 and were counted by hand from that list; the P13.1 manifest test replaces the hand count. Request and response bodies were not diffed beyond the P9 schemas; each module re-reads its schemas at its start.

### 15.3 Generated artefacts this lane owns

| Artefact | Owned by P13? | Notes |
|---|---|---|
| `openapi/v1.json`, `src/generated/v1.ts`, the typed client | **No** (P2 and the owning lanes) | P13 only consumes; it never edits the spec |
| Typed hooks | Yes, but **not as committed files** | Produced at compile time by `openapi-react-query` from the generated types; nothing to go stale |
| `src/api/operations.ts` (operation manifest) | Yes, hand-maintained, checked by tests | The one list of what the web may call |
| `docs/architecture/P13_PORT_LEDGER.md` | Yes | Legacy page, route, operations, changes |
| Playwright reports and traces, bundle-size report | Yes, CI artefacts only | Not committed |
| Next.js build output | Yes, not committed | What P15 packages |

### 15.4 Shared services this lane could duplicate (and the rule against it)

| Concern | Lives in | P13 rule |
|---|---|---|
| Cookie names, CSRF header name, auth error codes | `@alphakolect/contracts` | Import; never retype the strings |
| Permission identifiers and the catalog | `@alphakolect/contracts` (mirror of the database catalog) and `listPermissionCatalog` at runtime | Import the identifiers; render the catalog from the API; no second list |
| Request and response shapes, zod request schemas | `@alphakolect/contracts` | Reuse as form resolvers; no web-local copies |
| Error envelope parsing | Shape in contracts | One `ApiError` in `src/api` |
| Money arithmetic and formatting | **One canonical backend implementation** (integer minor units for NGN; rounding and validation centralised). P14 inventories where it lives and its owner (D-09); until then P6's ADR-11 | **No second helper in the web.** The web only formats a kobo string for display and never computes an amount. The earlier duplication risk is closed by this rule |
| Authorization decisions | The API and the database | The web only hides controls |
| Session, refresh, revocation | The API | The web only reacts to 401 and 403 |
| Email delivery | The API `EmailSender` port | The web sends no email; e2e reads Mailpit |
| Pagination and idempotency | Contract conventions | One cursor hook and one idempotency helper in `src/api` |
| Refusal wording | `docs/business/P5_OWNER_REFUSAL_MESSAGES.md`, returned by the API | Show what the API returns; no second catalog |
| Provider names | The API and P9 | Not in UI copy |

### 15.5 Deployment assumptions

1. The web runs as a **Node 24 server** (server rendering, middleware, per-request CSP nonce); not a static export. P15 packages and runs it.
2. The browser reaches the API **same-site**: preferably a reverse proxy on the web's own origin (`/v1/*`), or an `api.` sub-domain under the same registrable domain with `COOKIE_DOMAIN` and `WEB_ORIGINS` set. Cross-site is unsupported (D7).
3. TLS everywhere in production; `__Secure-` cookies require it; HSTS set by the web.
4. Runtime configuration: `API_ORIGIN` (server-side, required) and a few public values; **no secret in the web**. No database, queue, worker or provider credential, and no network path to them.
5. A health route for the platform's checks; the CSP `connect-src` equals the API origin; P15 supplies it.
6. No dependency on any switch P9 keeps off: the web is correct whether `payments.customer_live_wallets` is on or off, because it has no screen for it.
7. The e2e target is the API at the same commit as the web, built in CI with disposable PostgreSQL and Mailpit; no shared or persistent environment.
8. No third-party runtime (analytics, chat, CDN fonts) is assumed; fonts are self-hosted.

## 16. Hostile validation

Added at the reviewer's request (via the parent, 2026-11-28). Principle: **the frontend hides, the API decides.** Nothing the browser does is a control; the web's controls are the ones that stop *its own* mistakes from becoming harm (double submits, wrong amounts shown, leaked tokens, injected script, calling what it must not call) and the tests that prove the API's refusals are shown faithfully. Where the real control lives in the API, the row says so, names the phase that owns it, and the web's test proves it from the user's side.

### 16.1 Reading the tables

- **Owner** is the phase that owns the *control*; the web's own controls are P13. A row owned by another phase is a dependency (§16.9).
- **Test** layers: **U** unit, **C** component (Vitest, Testing Library, axe), **K** contract-consumer (typecheck against the generated spec, manifest and bundle tests), **E** Playwright end to end against the real API, PostgreSQL and Mailpit. All run in GitHub Actions on PR #17; Docker locally only for a minor check.
- **Evidence** is, for every row, the same kind of thing: the Actions run id and the head SHA on which the named test passed, recorded in the port ledger when the module is reported complete (none exists yet: there is no code). The upstream control each row relies on is pinned to `031e4db` (P3 to P8) or, for payments, to the P9 closing SHA recorded at P13.6 ([pin register] is only a reading). A test that fails is a **finding**, recorded and fixed; it is never weakened, skipped or retried until green.
- **Sev / Lik** are impact and likelihood (High, Medium, Low) with the reason. Likelihood assumes a motivated outsider or a careless insider; severity is judged by money, other tenants' data, or account takeover.
- Data is synthetic. Nothing runs against production, a real provider, or real money.

### 16.2 A. Input hostility (client validation is never the control)

| ID | Asset | Threat actor | Entry point | Preconditions | Adversarial scenario | Expected control (owner) | Failure behaviour | Test | Evidence | Sev / Lik (reason) |
|---|---|---|---|---|---|---|---|---|---|---|
| A1 | Data integrity of every mutation | Authenticated user or script with the user's cookies | Any form; direct HTTP replay | Valid session | Bypass the form's zod check; post an oversized, wrongly typed, negative, or extra-field body | API validates every body from the same contract schemas (P2, P4 to P8); web validates the same schemas only for usability (P13) | API returns `VALIDATION_ERROR` with details; the web maps them to fields and never shows "saved" | C: server error maps to the field; E: crafted request through the page's own client is refused and the UI shows it | Run id and head SHA of `forms-validation` specs | Med / High: the form check is trivially bypassed, the API is the control |
| A2 | Another business's data | Merchant user | Resource ids in URLs and bodies | Knows or guesses a foreign UUID | Open `/customers/<foreign id>`; submit a foreign `branchId` or `roleId` | API returns 404 for a foreign resource (ADR-6, A8; P4/P5); web has no tenant field to forge and renders one neutral not-found page (P13) | Neutral not-found; no hint whether it exists | E: two businesses; every detail route with the other's id renders the same page as a random id | Run id, head SHA | High / Med: tenant isolation is the core promise; ids are unguessable (UUIDv7) but leak through shared links |
| A3 | Reflected content | Attacker who crafts a link | Query parameters (`next`, error codes, filters) | Victim clicks | `next=//evil.example`, `javascript:`, encoded variants; a filter value with markup | `next` accepted only as a same-origin path pattern; query values rendered as text (P13) | Falls back to the default page; markup shown inert | U: `next` validator table; E: the same cases through sign-in | Run id, head SHA | Med / Med: open redirect enables phishing after a real sign-in |
| A4 | Token links (verify, reset, setup, invitation) | Attacker with a stale or foreign token | The link's token | Token leaked, reused or expired | Replay a used token; edit the token; open a token page with a bad value | API: single use, expiry, one answer for every failure (D12, P3); web shows the same generic page for every failure and never echoes the token (P13) | Generic "link not valid" page | E: reuse, expiry, tampered token; assert identical page text | Run id, head SHA | High / Med: account takeover if a reset token works twice |

### 16.3 B. Identity, session, tenant isolation, guards versus enforcement

| ID | Asset | Threat actor | Entry point | Preconditions | Adversarial scenario | Expected control (owner) | Failure behaviour | Test | Evidence | Sev / Lik (reason) |
|---|---|---|---|---|---|---|---|---|---|---|
| B1 | Session credentials | XSS payload or malicious extension; shared computer | Browser storage | A user signs in | Read tokens from `localStorage`, `sessionStorage`, `document.cookie` | Credentials are HttpOnly cookies set by the API (D7, P3); the web stores none and a lint rule forbids storage use (P13) | Nothing readable | E: after every sign-in flow, storages and `document.cookie` hold no access or refresh token; U: lint rule fires | Run id, head SHA | High / Med: the legacy kept tokens in `localStorage` in 22 files |
| B2 | Another audience's area | Merchant user or platform user | Typing the other audience's URL | Valid session of the wrong audience | Merchant opens `/platform/merchants`; platform opens `/dashboard` | API returns `WRONG_AUDIENCE` (A8, P5); group layout renders the wrong-audience page (P13) | Plain page with sign-out; no data | E: both directions | Run id, head SHA | High / Med |
| B3 | Route guard bypass | Anonymous visitor | Direct URL, forged cookie, missing cookie | None | Forge a cookie value to pass `middleware.ts`; call a data URL directly | The middleware is coarse only; the server layout calls `getSession` and every API call re-validates (ADR-15 T5, P3/P4); the web never trusts cookie presence (P13) | A forged cookie passes the middleware, then the layout redirects, and the API returns 401 | E: set a junk cookie and open each protected group; expect redirect and no data; K: no data route reachable without the API | Run id, head SHA | High / Med: guard bypass would be harmless only because the API decides, so this test proves that |
| B4 | Permission-gated actions | Staff member lacking a permission | Forced request to a hidden control | Role without the permission | Re-enable a hidden button in devtools; replay the request | API returns 403 `FORBIDDEN` from the database permission check (A2, P5); web hides the control and renders the refusal if forced (P13) | The refusal text from the API; no optimistic success | C: control absent without permission; E: owner removes the permission, the staff member's next forced call shows 403 and the control disappears after refetch | Run id, head SHA | High / High: the most common real-world bypass |
| B5 | Stale authority after a change | Deactivated member; demoted role | An open tab | Owner deactivates or changes a role while a tab is open | Keep using the open tab | Server re-reads membership and merchant status on every request (T5, P4/P5); web refetches the session on focus and after any 403/401 (P13) | 401 leads to sign-in; 403 leads to the refusal | E: deactivate a member in context 2; context 1's next action is refused and lands on sign-in | Run id, head SHA | High / Med |
| B6 | Session fixation or CSRF at sign-in | Cross-site attacker | Login and mutating requests | Victim signed in | Cross-site form post of a state change | `SameSite=Lax`, double-submit `X-CSRF-Token` (D7, P3); JSON-only login (P3); web sends the header on every mutation and never to another origin (P13) | `CSRF_FAILED`; web shows "reload and try again", no silent retry | U: header present on mutations only; E: request without the header is refused and surfaced | Run id, head SHA | High / Low (Lax cookies, preflight) |
| B7 | Membership choice | Attacker with valid credentials for two businesses | Selection step | Two memberships | Skip the selection, guess a `selectionId`, reuse an old one | API: no session before the choice, opaque single-use bound selection (T4, P4); web never picks for the user and never caches the choice (P13) | Selection fails with the generic error | E: reuse, tamper, cross-identity id | Run id, head SHA | High / Low |
| B8 | Platform console | Attacker holding a platform password only | Platform sign-in | No TOTP | Skip the MFA or enrolment step | API: MFA mandatory, enrolment-limited session until confirmed (D8, P3); web follows the `status` and cannot navigate to console routes from an enrolment-only session (P13) | Console routes redirect to MFA | E: after password only, every console route is refused; the enrolment session cannot read data | Run id, head SHA | High / Low |

### 16.4 C. Duplicate submissions, double clicks, retries, stale state

| ID | Asset | Threat actor | Entry point | Preconditions | Adversarial scenario | Expected control (owner) | Failure behaviour | Test | Evidence | Sev / Lik (reason) |
|---|---|---|---|---|---|---|---|---|---|---|
| C1 | A customer's balance (withdrawal) | Impatient user; flaky network | Withdrawal form | Money-moving POST | Double click; click, lose network, click again | One `Idempotency-Key` per intent, reused for the retry of the same intent; button disabled while pending (P13); the API dedupes on the key and locks the balance (P8) | One movement; the second response is the first | C: double submit sends one request; U: key reuse and renewal; E: replay and double click give one movement | Run id, head SHA | High / High: the classic duplicate-money bug |
| C2 | Remittance approval | Two staff at once | Create-remittance | Same recorded collection selected in two tabs | Both approve | API: a collection belongs to at most one remittance; locks in order (TA-13, P8); web shows the refusal and refetches (P13) | Second approver sees the refusal and the new state; no double credit | E: two contexts approve the same collection | Run id, head SHA | High / Med |
| C3 | Journal postings | Careless or hostile accountant | Post and reverse | Permission | Double post; reverse an entry already reversed | API: idempotent posting; a reversal nets once (P6); web requires a reason and disables while pending (P13) | One entry; clear refusal on the second reversal | E: double click post; reverse twice | Run id, head SHA | High / Med |
| C4 | Session refresh | Burst of requests at expiry | Many calls at the 15-minute mark | Access token expired | Ten parallel calls each trigger a refresh and trip refresh-reuse revocation | Single-flight refresh (P13); rotation and reuse detection (D5, P3) | One refresh; the others wait; on failure the session is cleared | U: ten concurrent 401s cause one refresh; E: expiry mid-form | Run id, head SHA | Med / High: otherwise the user is signed out for no reason |
| C5 | Non-idempotent mutation retry | Network error | Any mutation without a key | The call fails with 401 after refresh | The client repeats a creation twice | Only requests that are safe, or carry a key, are repeated (P13) | "Session expired, sign in and retry"; no silent repeat | U: no repeat without a key | Run id, head SHA | Med / Med |
| C6 | Stale lists and balances | Two users | Open pages | Another user changes data | Act on a cancelled collection or an old balance | API refuses the invalid transition (P8); web refetches after every mutation and on focus, never edits cached balances optimistically (P13) | Refusal shown, list refreshed | E: collection cancelled in context 2; approval in context 1 refused | Run id, head SHA | Med / High |

### 16.5 D. Financial display integrity

| ID | Asset | Threat actor | Entry point | Preconditions | Adversarial scenario | Expected control (owner) | Failure behaviour | Test | Evidence | Sev / Lik (reason) |
|---|---|---|---|---|---|---|---|---|---|---|
| D1 | Every amount on screen | Bug, not attacker | Formatting | Amounts are kobo decimal strings | A JS `Number` rounds a large amount, or the page computes a fee or total itself | Presentation-only formatter on `BigInt` strings; no arithmetic in the web; lint forbids `Number(`, `parseFloat` and arithmetic on money (P13); the API calculates and validates every amount (D-09, P6/P8) | Never rounds or computes silently | U: formatter property tests (15+ digit values, zero, negative, round trip of the string); lint test that arithmetic on a money value fails; C: totals come from responses | Run id, head SHA | High / Med: users act on what they see |
| D2 | Amount entry | User or script | Money input | Typing | Paste `1e3`, `1,5`, `0.001`, `-5`, a huge value | Input parses only digits and at most two decimals to kobo, rejects the rest; the API revalidates (P13, P8) | Field error; nothing sent | U and C: input table; E: refused body shown | Run id, head SHA | Med / High |
| D3 | Balance versus settled state | Confused user | Customer view, wallet receipts | Collections recorded but not yet approved (BR-5.6) | Show recorded cash as a saved balance | The API's balances (ledger projections) are shown; "recorded, awaiting approval" is labelled and never added to a balance (P8, P6; labels P13) | Pending amounts shown separately | E: record via the agent API, check the customer balance is unchanged until approval | Run id, head SHA | High / Med: showing unsettled money as saved misleads customers and the owner |
| D4 | Currency | Bug | Any amount | Contract currency is NGN only | Display with the wrong symbol, or accept a non-NGN value | Currency taken from the field, formatted `NGN` only; an unexpected currency is a visible error, not a guess (P13) | Error state, not a wrong figure | U: unexpected currency throws and renders the error | Run id, head SHA | Med / Low |
| D5 | Totals and reports | Bug | Dashboards, statements | Long histories | Client sums pages and shows a partial total as the total | No client-side summing of histories; totals only from report operations (P6); pages show "page total" labelled as such (P13) | Total absent until an operation exists | C: tests that totals come from the report response; code review of G2 | Run id, head SHA | Med / Med |
| D6 | The business's understanding of its money | Bug or ambiguity | Wallet, receipt and billing screens | P10 outcomes exist (proposed) | `awaiting_settlement` shown as a suspension or as insufficient; a restriction shown as pending; `unknown` shown as sufficient | Separate states with separate copy; `unknown` renders as unavailable; the semantics are P10's (P13, P10) | No shared render path; the wrong state cannot appear | C: one render test per state; E after P13.7: one path per state | Run id, head SHA | High / Med: a business told it is suspended for a settlement delay, or told it is fine when it is not |
| D7 | Confirmed, pending and settled amounts; gross, fee, net | Bug | Wallet, receipt, statement screens | The API supplies the figures separately | The page derives a fee as gross minus net, merges amounts into one balance, labels confirmed money available, renders an absent fee as zero | Display-only; no arithmetic (lint); absent shows "not stated", stated zero shows zero (P13); the API supplies and calculates (P9, P10; D-09, X-16) | Field omitted, never guessed | U and C: absent versus zero for each amount; lint test | Run id, head SHA | High / Med: users act on what they see (the web side of the fee defect, §14.1) |

### 16.6 E. Contract drift and unexpected responses

| ID | Asset | Threat actor | Entry point | Preconditions | Adversarial scenario | Expected control (owner) | Failure behaviour | Test | Evidence | Sev / Lik (reason) |
|---|---|---|---|---|---|---|---|---|---|---|
| E1 | Web correctness | Another lane | Spec change | Spec and web diverge | A field is removed, retyped or an operation is renamed | `openapi:check` and the breaking-change job (P2); the web typechecks against the generated types, so drift is a compile error (P13) | CI fails on the PR that causes it | K: typecheck; manifest parity test | Run id, head SHA | High / High: five lanes change the contract |
| E2 | Runtime safety | A server bug or a proxy error | Responses | None | The API returns an unexpected shape, an HTML error page, or a 502 | Envelope parsing with an `UNKNOWN` fallback; no crash and no blank page (P13) | Error state with the request id when present | U: malformed, empty, HTML and truncated bodies; C: each screen's error state | Run id, head SHA | Med / Med |
| E3 | Unknown enum values | A newer API | Status fields | New value added later | A status the web does not know | Unknown status renders as a neutral label and disables actions on it (P13) | Neutral label | C: unknown status | Run id, head SHA | Low / Med |
| E4 | The web against the real API | Drift missed by types | Whole stack | Running API | A response differs from the schema | The API's own conformance tests (P2); the web's e2e run against the real API at the same commit (P13) | The e2e job fails | E: the whole suite; a conformance check on each journey's responses against the spec | Run id, head SHA | Med / Low |
| E5 | Provider rename (Paystack) | Release | P9 merge | `main` changes the payments shape | The web ships against the TransactPay-era schema | Payments code is built only against P9's closing SHA (P13, §15.1) | Not applicable: nothing is shipped before | K: manifest refuses an entry for a closed gate | Run id, head SHA | Med / Med |

### 16.7 G. Privacy

| ID | Asset | Threat actor | Entry point | Preconditions | Adversarial scenario | Expected control (owner) | Failure behaviour | Test | Evidence | Sev / Lik (reason) |
|---|---|---|---|---|---|---|---|---|---|---|
| G1 | Tokens in URLs and history | Shoulder-surfer; referrer logs; browser history | Token pages | Link opened | Token remains in the address bar and leaks in `Referer` | Token removed from the URL on load; `Referrer-Policy: no-referrer`; `no-store` (P13) | No token in history after load | E: URL after load has no token; response headers asserted | Run id, head SHA | High / Med |
| G2 | Personal data in URLs and logs | Anyone reading logs, analytics, referrers | Routing, console, error reports | Customer data on screen | Customer names or phone numbers in a query string or console message | No personal data in URLs (ids only); no analytics; no client logging of API bodies; errors show codes and the request id only (P13) | None sent anywhere | E: collect URLs and console messages during journeys, assert no email, phone or name pattern; lint forbids `console.*` in `src` | Run id, head SHA | High / Med |
| G3 | Personal data in storage and caches | Next user of a shared computer | Browser caches, back button | Sign-out | Back button shows a previous user's page | Query cache cleared on sign-out; authenticated responses `no-store`; no persistence of query data (P13) | Sign-in page | E: sign out, go back, assert no data | Run id, head SHA | Med / Med |
| G4 | Error messages | Attacker probing for accounts | Sign-in, reset | None | Learn whether an email has an account | Generic messages for every failure (D12, P3); web shows exactly the API's message and adds no hint (P13) | Same text for known and unknown | E: unknown and known account produce identical visible text and timing class | Run id, head SHA | Med / High |
| G5 | Anonymised customers | Staff | Customer pages | A customer was anonymised (BR-11.3) | Old personal data appears in a cached or cloned view | The web renders only what the API returns after anonymisation; no local copies (P13, P7) | Anonymised values | E: anonymise, reload every view | Run id, head SHA | Med / Low |
| G6 | Secrets in the repository and bundle | Anyone with the repo or the site | Source, build | None | A key or fallback URL in client code | No secret in the web by design; gitleaks on every commit (existing job); env validation; bundle scan for `localhost` and denied paths (P13) | The build fails | K: bundle scan; the existing secret scan | Run id, head SHA | High / Low |
| G7 | Customers' personal data leaving the system | Insider with legitimate access | Export, print and copy features | None exist (owner decision OD-5) | A member copies a customer list through a CSV, print or clipboard control | No such control is built; lint forbids the browser APIs that would implement one (§3.3 rule 6) (P13) | Nothing to click | U: lint tests; E: scan every ported page for download, print and copy controls | Run id, head SHA | Med / Med: personal data outside the system is out of the owner's control |

### 16.8 H. Abuse: gaps between frontend, API and worker; hidden controls; XSS; CSRF; clickjacking

| ID | Asset | Threat actor | Entry point | Preconditions | Adversarial scenario | Expected control (owner) | Failure behaviour | Test | Evidence | Sev / Lik (reason) |
|---|---|---|---|---|---|---|---|---|---|---|
| H1 | Every logged-in user | Attacker who stores script in a name, note or narrative | Names, narratives, audit details, help text | A field that is later displayed | Store `<img onerror>` in a customer or business name | All user text rendered as text; no `dangerouslySetInnerHTML` (lint error); strict nonce CSP without `unsafe-inline` (P13); API stores raw text | Shown inert | E: seed hostile strings through the API in every text field; assert no script runs and no dialog; U: lint rule | Run id, head SHA | High / Med: the one XSS would defeat HttpOnly through forged requests |
| H2 | The sign-in page and money buttons | Attacker with a hostile site | Embedding in a frame | None | Frame the dashboard and trick a click | `frame-ancestors 'none'` and `X-Frame-Options` equivalent (P13) | Browser refuses the frame | E: headers on sampled pages | Run id, head SHA | Med / Med |
| H3 | Script loading | Supply-chain or injection | CSP | None | An injected external script | CSP `script-src 'self' 'nonce-…'`, `connect-src` the API only; no third-party scripts (P13) | Blocked, reported | E: inject a script tag in a test page and expect a CSP violation | Run id, head SHA | High / Low |
| H4 | The API's gated switches | Developer error | Hooks and routes | A control for a gated switch exists | A button calls `createPlatformWallet`, a customer-wallet or payout operation | The manifest has no entry; deny-list test; bundle scan; gated routes do not exist (P13); the API keeps the switches off (P9) | Build fails | K: deny-list, manifest and bundle tests; E: the routes return not-found | Run id, head SHA | High / Low: this is the lane's own hard rule |
| H5 | Hidden controls | Insider | Devtools | Role limits | Enable a hidden control and use it | The API enforces (B4); the web asserts nothing about permissions beyond display (P13) | 403 shown | E (B4) | Run id, head SHA | High / High |
| H6 | Rate-limited endpoints | Credential stuffer | Sign-in, reset, resend | None | Hammer sign-in from the page | API rate limits (P3); the web shows `RATE_LIMITED` without retry loops or auto-resubmit (P13) | Cool-down message | C: no automatic retry on 429; E: the limit message appears | Run id, head SHA | Med / High |
| H7 | Gap between web, API and worker | Anyone | Asynchronous results | Provider events are processed by a worker | The web shows "paid" because a call returned 200, before the worker settles | The web shows server state only: a wallet receipt or order is shown in the state the API reports (pending, classified), never inferred from a client action (P13; states from P9) | Pending shown as pending | E (after P13.6): receipt states follow the API | Run id, head SHA | High / Med: unsettled money shown as settled |
| H8 | Platform console actions | A compromised platform staff account | Deactivate, transfer ownership | Staff session | Mass or mistaken destructive action | API permission and audit (P5); web confirms with the merchant's name and a reason, and sends nothing without it (P13) | Cancel path | C: confirmation required; E: audit event appears in the activity record | Run id, head SHA | High / Low |
| H9 | Open redirects and `postMessage` | Phisher | Links | None | Craft links through sign-in | Covered by A3; the web uses no `postMessage` and no `window.open` with user input (P13) | none | U/E (A3) | Run id, head SHA | Med / Low |

### 16.9 What P13 depends on from other phases for these scenarios

| Need | From | State at `031e4db` |
|---|---|---|
| 404 for foreign resources, 403 for missing permission, `WRONG_AUDIENCE` | P4, P5 | Present, with isolation and authorization matrices |
| `CSRF_FAILED`, rotation, reuse detection, generic errors, MFA gating | P3 | Present |
| Idempotent withdrawals, remittance locking, no double credit | P8 | Present |
| Idempotent posting and net-zero reversal | P6 | Present |
| Anonymisation | P7 | Present |
| Rate limits | P3 | Present |
| Pending versus settled states for receipts and orders | P9 | Not yet settled; H7 waits for P13.6 |
| Suspension behaviour | P10 | No contract; no test can be written |
| Aggregates for dashboards (D5) | P6/P8 | Missing (G2) |
| Test mailbox | None needed: Mailpit and the API's SMTP adapter | Present |

### 16.10 Controls and tests P13 owns (summary)

Controls: no storage of credentials; CSRF header on every mutation; single-flight refresh and safe-retry rules; one idempotency key per intent; presentation-only money formatting on `BigInt` strings (no arithmetic); strict CSP, framing and referrer headers; text-only rendering; query cache cleared on sign-out; `next` validation; operation manifest, deny-list, bundle scan and gate rule; neutral not-found and wrong-audience pages; no logging of data; no analytics; no third-party scripts.

Tests, all in CI on the PR: lint rules with tests that prove each fires (U); money formatter, middleware and `next` validator tests (U); every screen's loading, empty, error, forbidden and unknown-status states and axe (C); typecheck against the generated spec, manifest parity, deny-list and bundle scan (K); a hostile-journey Playwright suite named per ID above (E). Each test is named with its row ID (for example `hostile.B4.forced-call-refused`) so the evidence is traceable.

## 17. Contract change, backend states, and what a screen may claim

Added in revision 2 at the reviewer's direction (cross-phase decisions register, `CROSS_PHASE_DECISIONS.md` on `feat/p9-paystack` at [pin register], D-05 and D-09 and the P13 work order). Rule behind all of it: **a screen reports what the API says; it is never the source of truth for a balance, a status or a ledger credit.**

### 17.1 What the web does when the contract it was built against changes

| When | What can happen | What the web does | Control and test |
|---|---|---|---|
| **Before merge** (the spec changes on a PR) | A field is removed or retyped; an operation is renamed or removed | The web does not compile; the PR that caused it fails CI. Breaking changes against the base also fail the existing `api-contract` job, so published operations change additively | K: typecheck against the generated types; manifest parity test (§5.4) |
| **At build** | The web is built from a commit whose spec differs from the API it will meet | The web and the API are built from the **same commit** in CI, and the e2e run uses that pair; the release process (P15) is asked to deploy the API first and the web second (expand then contract) | E: the whole suite against the real API; P15 told (§15.5) |
| **During a rollout** (API newer or older than the web for minutes) | An operation is gone, a new required field exists, a response has a new field | Additive fields are ignored. A new required request field is refused by the API with `VALIDATION_ERROR`; the screen shows "this page is out of date, reload" and keeps the user's input. A removed operation (404 or 405 on a path the manifest lists) renders the **unavailable** state, never a crash | C: each screen's unavailable and out-of-date states; U: the mapping from status to state |
| **A browser tab with an old bundle** after a deploy | Old JavaScript calls a changed API | The server returns Next's build id with each page; on a mismatch the app shows a non-blocking "a new version is available, reload" and does not send mutations from a stale build once it knows (it reloads first) | E: simulate a build id change; assert reload prompt, no mutation sent |
| **At runtime** (a response does not match its schema) | A missing required field, a wrong type, an unknown enum value, an HTML error page | Money-bearing and status-bearing responses are parsed with the contract's zod response schema at the hook boundary; on failure the screen shows the error state with the request id and **never renders a partial amount**. An unknown enum value renders a neutral label and disables actions that depend on it. An unparseable body is an `UNKNOWN` error, not a blank page | U and C: malformed, truncated, HTML, unknown-status bodies for each money screen (hostile rows E2, E3) |
| **When the contract carries a new gate** (P9 to P12 publish) | A new module becomes possible | Nothing is generated or shown until the manifest gains the entry, its gate records the reviewed SHA, and the owning lane has merged to `main` (§15.1) | K: gate test |

The web never ships a copy of the spec, never caches a contract at runtime, and never negotiates a version: the prefix `/v1` is the version. If a breaking change is ever needed it arrives as a new prefix with its own plan; P13 then runs both until the old one is retired.

### 17.2 How UI states map to backend states

Five generic UI states exist for any asynchronous or restricted thing the web shows: **pending, failed, suspended, unavailable, completed**. The mapping is by the API's status field or error code, never by message text. Status names below are those in the contract today; every module re-reads its own schema at its start and records the exact enum values in the port ledger. Where a module's states do not exist yet, the row says so.

| UI state | Means for the user | Backend signal (source) | Screen behaviour | Never |
|---|---|---|---|---|
| **pending** | The system has the request and has not finished or approved it | A resource in a non-final status (for example a collection `recorded`, awaiting approval, BR-5.6; a wallet receipt "to classify"; a payment order not yet confirmed, from P9 once published); a mutation in flight | Show the item with a "pending" label and its own list or badge; show amounts as "awaiting approval" and **never add them to a balance**; poll or refetch on focus, never optimistically move it to completed | Treat a `200` from a request as completion of work the API says is pending; compute a pending total from a list |
| **completed** | The system finished and the record is final | A final status the API returns (`approved`, a posted ledger entry, a confirmed order) | Show the API's figures; offer only the follow-up actions the API's state allows | Show completed because the user clicked, or because a timer ran |
| **failed** | The attempt did not happen, or happened and was refused or reversed | A final failure status or a refusal error (4xx envelope code; `cancelled` collections; a failed or reversed payment from P9) | Say what failed using the API's message and the request id; keep the user's input; offer the safe next step (retry only where the contract says it is safe, reuse the same idempotency key for the same intent) | Retry money-moving calls silently; invent a reason |
| **suspended** | The business may not do this now because of its subscription state (BR-10.4) | **Not published yet**: P10 owns the semantics and the classification table (D-05); P4 owns the status | Nothing is built (§17.5). Until the signal exists the web has no suspended state and infers none | Decide suspension from the absence of data, from a cookie, or from a screen's own timer |
| **unavailable** | The thing cannot be reached or served right now | Network failure or timeout, 502, 503, 504; an operation that is gone (404, 405 on a manifest path); the P9 fail-closed answer when a policy or provider is unavailable (D-04) | A calm "not available right now, try again shortly" with the request id when present; the page stays usable for what does load; no data is invented or shown from old state as current | Show stale figures as current; fall back to client calculation |

Further rules for the mapping:

- A list that mixes states (collections, receipts, findings) shows each item in its own state and **groups pending separately from completed**, so the page total of "completed" is never inflated by pending.
- A mutation has three client phases: *submitting*, *accepted* (the API returned the resulting entity), *refused*. The success message is written only after *accepted* and is worded from the returned entity ("Remittance created", with its id), not from the form.
- After every mutation the affected queries are refetched; no cached balance is edited by the client.
- States are tested by name: `states.<module>.pending|completed|failed|unavailable` in component tests, and one end-to-end path per module for pending to completed (for savings: record via the agent API, see "pending", approve, see "completed", balance changes only then).

### 17.3 A screen is never the source of truth for a ledger credit

1. **No screen computes, previews or posts an amount that becomes a credit.** Fees, cycle figures, balances, totals, reversals and settlement are calculated and validated by the API (D-09). The amount a user types in a withdrawal or a journal line is *an intent*; the API validates it, applies the rules and returns the result, which the screen shows.
2. **No fee or balance preview is built in the browser.** If the owner wants a preview ("you will pay a fee of ..."), that needs an API preview operation; none exists, so none is shown (this is a request to P8 if wanted, not a workaround).
3. **No optimistic balance.** The web waits for the returned entity and refetches the balance and movements.
4. **A credit is shown only from a ledger-backed field** the API returns (a savings summary, a statement, a wallet balance). A screen never infers a credit from a notification, a redirect, a toast, a webhook-like callback, or the user's own action. For payments (P9), a receipt is shown in the state the API reports, and **a payment notification is not proof of availability** (D-08): the web labels money by the API's state and does not call it available until the API says so.
5. **Request amounts are strings from a validated input** (digits, at most two decimals converted to a kobo string by the input component); the web does no arithmetic on them.
6. **Retries reuse the same idempotency key for the same intent** and never create a second posting; the API is the guard (P8, P6); the web's job is to not make it easy.
7. These rules are enforced by tests: lint (no arithmetic on money), component (no balance change before the refetch), end to end (hostile rows C1 to C3, D3, H7).

### 17.4 Authorization failure and business-state restrictions

Two different refusals look alike to a user and are handled differently.

| Case | Signal (verify exact codes in each module's schema) | What the web does |
|---|---|---|
| No session, or the session expired or was revoked | 401, `UNAUTHENTICATED`, `INVALID_OR_EXPIRED_TOKEN` on refresh | Refresh once (§5.3), else sign-in with a validated `next` |
| Wrong audience | 403 `WRONG_AUDIENCE` | The wrong-audience page with a sign-out; no data |
| Known resource of the caller's business, missing permission | 403 `FORBIDDEN` | Show the API's refusal message in place; the control remains hidden or disabled; the session is refetched, since the role may have changed |
| Another business's or a nonexistent resource | 404 | One neutral not-found page (no existence leak) |
| CSRF failure | 403 `CSRF_FAILED` | "Reload and try again"; one session refetch; no silent retry |
| **Business-state refusal**: the action is valid for the user but not for the thing's current state | 409 and 422 envelopes with the contract's own codes, for example `INSUFFICIENT_BALANCE` (422, withdrawals and target transfers), `UNBALANCED_ENTRY` and `NOT_REVERSIBLE` (ledger), `ALREADY_CLASSIFIED` and `ALREADY_EXISTS` (payments), `ALREADY_LINKED` and `NO_EMAIL` (customers), `INVALID_ASSIGNMENT` (members); each module lists its codes from the merged schema and P8 refusals carry owner-approved wording | Show the API's message; **keep the form and its input**; refetch the thing so the screen shows its real state; offer the next valid step; never present it as a permissions problem |
| Idempotency conflicts | `IDEMPOTENCY_IN_PROGRESS` (the first attempt is still running) and `IDEMPOTENCY_KEY_REUSED` (the key was used with another request) | In progress: wait and refetch, **do not resubmit with a new key**. Reused: a client defect or a changed intent; discard the key, show "this changed, review and submit again", never repost silently |
| Platform-level restrictions: merchant `deactivated` (T6), membership deactivated | 401 or the module's business code on the next request | Sign-out with a plain explanation from the API's message |
| Suspension (BR-10.4) | Proposed by P10, **unapproved** | §17.5 and rule R-2: nothing is built or mapped |
| Rate limited | 429, `RATE_LIMITED` | Cool-down message; no automatic resubmit |

Unknown codes render a generic message with the request id and the HTTP status class; the web never maps an unknown code to a more permissive state. The distinction between "you may not" and "this cannot be done now" is carried by the code, not by the wording, and tested for each module (hostile rows B4, B5, C6).

### 17.5 Consumption of suspension behaviour (classified once P10 publishes the table)

Decision D-05: P10 owns the semantics and publishes a classification by operation category; P11, P12 and P13 then classify their own operations against it, and **until then no lane adds the `x-while-suspended` extension**. P13 defines no API operation, so it adds the extension nowhere. What P13 classifies is its **consumption**.

| Item | Class | State |
|---|---|---|
| The suspension semantics (business-wide or subscription-wide; requests, jobs or both; default when absent; what remains readable; effect on queued work; immediate or at the next boundary) | (b) implementation-required, **unresolved** | P10 has not published it; nothing exists on any branch the web consumes |
| The signal the web reads (an error code on refused operations and/or a status field in the session or merchant profile), plus the amount owed (G4) | (b), **unresolved** | Needs P10's contract on `main` |
| The web's own table "operation category → what a suspended business sees" (sign-in and sign-out, change password, reads, ledger writes, savings writes, team administration, payments, billing payment, platform console) | Template only | Filled when P10 publishes; each row records the P10 table's SHA |
| Screens: the subscription landing page, the redirect, the banner | Not built | Gated (P13.7); the map's exit item "suspension redirect" stays open |

Until then the web: shows no suspended state, writes no suspension code, treats any unexpected 403 as an ordinary refusal (§17.4), and adds nothing to any manifest entry about suspension. When P10 publishes, the web follows the table exactly: an operation classified "allowed while suspended" is not hidden by the web, and one classified restricted is shown as restricted from the API's refusal, not from a client flag. A missing classification fails closed: the web shows the operation as unavailable and the lane raises it with P10. The middleware never decides suspension (§5.5).

### 17.6 States the UI must not collapse, and amounts it only displays

Added in revision 5 (reviewer's third verdict, `CROSS_PHASE_DECISIONS.md` §14.3, X-08 to X-10, §14.1, §14.2). All of it is **proposed by P9 and P10 and unapproved**; nothing is built on it (R-2, §20.2). It fixes how the web will treat it when it is merged.

**Different states, different screens.** These look alike to a developer and mean different things to a business owner; the web never maps one to another.

| State | What it means (source, proposed) | What the user sees | Never |
|---|---|---|---|
| **Billing restriction** (suspension) | P10's restriction outcome for an operation, per the approved classification table (S11, R-2). The authority is the tenancy status (P4) | The restriction page or message the table dictates, with the amount owed (G4) and the next step | Shown for `awaiting_settlement`, `unknown` or a provider outage |
| **`awaiting_settlement`** | Money is confirmed in the ledger but not yet settled; P10 waits and **never suspends** for it | The **pending** state of §17.2, with an age if the API supplies one | Called a suspension, an unpaid invoice, or "insufficient" |
| **`insufficient`** | The business's settled money does not cover the charge | The billing message from the approved table (a restriction path) | Shown while settlement is merely pending |
| **`unknown`** | The settled-share question could not be answered; P10 fails closed and never treats it as sufficient | The **unavailable** state of §17.2 | Shown as sufficient, paid, or suspended |
| **Restricted operation** (the restriction outcome of a single operation, S5 money movements rechecked in their own transaction) | The API refuses this operation for this business now | The refusal text for that operation; the rest of the page stays usable per the table | Shown as an authorization failure (403 `FORBIDDEN`) or hidden by a client flag |

**Different amounts, supplied and only displayed.** The API (P9, P10) supplies **confirmed** money (in the ledger), **pending-settlement** money, and **settled** money, and a gross, a fee and a net where the books record them (§14.2 proposes `gross_minor` and `fee_minor` beside the net; a reporting-lag amount, T, is the platform's). They are different quantities, and:

1. The web shows each as its own labelled value, **exactly as the API returned it**, in its own place. It never sums them, subtracts them, merges them into one "balance", or derives one from another (a fee as gross minus net; a settled figure as confirmed minus pending).
2. It never labels confirmed or pending money "available". Only the figure the API names as available or settled carries that word.
3. **The web never calculates a fee, a settled share, a charge, a VAT amount, or an amount owed.** Those are the API's; the amount owed on a restriction page is the API's number.
4. **Absent is not zero.** A field the API does not return is shown as "not stated" or omitted; it is never rendered as `₦0.00`. A fee the API states as zero is shown as zero. This is the web's side of the fee defect ruled critical in §14.1: the web must not repair an ambiguity by guessing.
5. **None of these fields exists in the contract today** (checked in `packages/contracts/openapi/v1.json` on `main`), so nothing is built; the module reads the merged schema first and shows exactly the fields it has.

Tests when the module starts: one render test per state above showing distinct copy and no shared component path (C); absent versus zero field tests for every amount (U, C); lint forbids arithmetic on money values (§3.3); an end-to-end path per state once P13.6 and P13.7 can run (E). Hostile rows D6 and D7 in §16.5.

## 18. Cross-phase decisions applied, and pins

**Superseded in revision 5 by §20:** other lanes' pins are in `docs/architecture/CROSS_PHASE_PIN_REGISTER.md`; a mark "[pin register]" below points there, and nothing below is a pin.


Source: `docs/architecture/CROSS_PHASE_DECISIONS.md` on `feat/p9-paystack` at [pin register] (read with `git show`; it is not on this branch). Status of every decision there: adopted as recommended, subject to the reviewer's confirmation and the lead's right to overturn. This plan follows them without reading them as an authorisation of anything.

| Decision | Effect on P13 | Where in this plan |
|---|---|---|
| D-01 worker concurrency, D-02 worker identities, D-07 role matrix, D-10 outbox replay | None for the web: it has no worker, role or queue | §15.5 (no secret, no database path) |
| D-03 billing notifications | None; the web sends no notification. It will show billing events P10 exposes by API only | §6.1 |
| D-04 P9 owns the credit path; policy enforcement in the backend, fail closed when a policy is unavailable | The web never enforces limits and never computes a credit; the "unavailable" state covers a fail-closed refusal | §17.2, §17.3 |
| D-05 suspension extension | P13 adds none; it classifies its consumption after P10 publishes | §17.5 |
| D-06 chart of accounts | None for code; the accounting screens show the chart the API returns | §6.1 |
| D-08 settlement-aware reconciliation, account 1100 | The web does not show money as available because a notification arrived; it shows the API's state | §17.2, §17.3 |
| **D-09 money primitives** | **Presentation-only money in the web; no second arithmetic helper; the API validates and calculates every posted amount; P14 inventories the canonical implementation** | §3.1, §7.5, §15.4, §16.5, §17.3 |
| D-11 integration branch | A parent-owned temporary branch; P13 is not rebased onto it and does not change its own structure | §15.1 |

**Dependency pins (rule: a pin is a reviewed, intentional baseline, recorded with upstream phase, SHA, what is relied on, planning-only or implementation-required, what would invalidate it, and how this lane is told).** In revision 2 this lane makes **no new pin**:

- The only pin the code can rely on is `main` `031e4db`, which is the branch's own base.
- Every other SHA in §10 and §15 ([pin register], [pin register], [pin register], [pin register], [pin register]) is a **reading** taken on 2026-11-28, not a baseline. The reviewer has not been shown that I know of that those are the heads they judged, and some are already stale (the register notes P10's head is [pin register]). They are not used to build anything.
- This lane re-pins only to a head the reviewer has seen, in a commit that says so, after the owning lane has revised its plan and the parent confirms the head. Until then P13.6 to P13.9 stay unbuilt and unscheduled.

| Upstream | Relied on | Class | Pin status | Invalidated by | How P13 is told |
|---|---|---|---|---|---|
| `main` `031e4db` | Contracts and API for P3 to P8 | (b) | **Baseline** (branch base) | Any breaking change on `main` | The CI breaking-change job on this PR |
| P9 | The eight payments operations in their final shape; pending, completed, failed and unavailable states of receipts and orders | (b) for P13.6 | **Unresolved** (no reviewed head) | The Paystack re-review; the P9 dependency contract (`available` / `planned` / `unresolved`) the register asks P9 to publish | The parent, with the P9 contract's SHA |
| P10 | Billing operations, suspension table, amount owed (G3, G4) | (b) for P13.7 | **Unresolved** (no contract) | The D-05 table | The parent |
| P11, P12 | Their operations | (b) for P13.8 and P13.9 | **Unresolved** (no contract) | Their contracts | The parent |
| Money primitives | The canonical backend implementation (not used by the web) | none | Not applicable to P13 | P14's inventory | n/a |

Status log: revision 2 (2026-11-28): money presentation-only (D-09); stale-contract behaviour, UI-state mapping, "screen is never the source of truth", authorisation and business-state refusals, suspension-consumption classification (§17); decisions and pins (§18). Nothing else changed; no code.


## 19. Pins (superseded) and two rules

**Superseded by §20.** The table that stood here named the versions of an earlier update. It is removed; the pins of every other lane are in `docs/architecture/CROSS_PHASE_PIN_REGISTER.md` (see §20), and §20 records only what P13 relies on. The rules below stand.

### 19.1 Two rules the reviewer stated

1. **R-1. The web never exposes a customer Live-wallet or payout capability while P9 keeps it gated.** That covers customer Live wallets (`not-authorized`, item 12), payouts and any order that sends money out (`not-authorized`, item 13) and wallet creation, including AlphaKolect's Platform Live wallet (`not-authorized`, item 11). Nothing in `apps/web` calls, links to, labels or hides such a capability behind a flag: there is no hook, no route, no button, no copy. The controls are those of §5.4 (manifest without those operations, deny-list test, bundle scan) and the absence of a route (§4.2). While wallet creation is off the merchant wallet screen renders only the API's "being set up" state (the **pending** state of §17.2); it offers no way to request a wallet. The rule lifts only when P9 changes the status in its dependency contract **and** the lead says so in writing; this plan is then revised before a screen is built.
2. **R-2. Suspension screens follow P10's restriction contract only after it is approved.** Until the reviewer approves `SUSPENSION_SEMANTICS.md` (and the classification table it defines) and P10's contract is on `main`: no suspended state, no redirect, no banner, no mapping of 402 or 403 to "suspended", no use of the error codes P10 proposes, and no classification of any operation. After approval the web follows the table exactly (§17.5), recording the approved path and its last-change commit here.

Status log, revision 3 (2026-11-30): the pins re-made by path and last-change commit (§19); the two rules recorded (§19.1); no other section changed except the supersession notes in §10, §15 and §18; no code.


## 20. What P13 relies on, and where its pins live

Revision 5 (2026-11-30), after the reviewer's third verdict (`CROSS_PHASE_DECISIONS.md` §14). **Revision 5 removed other lanes' commit SHAs from this section; revision 7 adds a dated reading of them in §20.3, because the register has not been regenerated since 30 November.** The earlier tables (§10, §15, §18, §19 and the first §20) named the versions of the previous updates and are replaced. **The register of pins is `docs/architecture/CROSS_PHASE_PIN_REGISTER.md`**, generated by the parent from `git log -1 --format=%H -- <path>` on each lane's remote branch (read on 2026-11-30 on `origin/feat/p9-paystack`; last change of the register file `3050c00f7cd989e69d0cfe8164329e6722394143`). P13 cites the register, does not copy it, and records here only what it relies on. A SHA in this plan that is not in the register, or differs from it, is historical (§0's lane readings are from 2026-11-28). The register is regenerated before every reviewer update; this section is re-read against it each time, and this plan is revised when a path it relies on changes.

**Is the register in the P13 branch?** **No.** `docs/architecture/CROSS_PHASE_PIN_REGISTER.md` exists on `feat/p9-paystack` only. Neither it nor any file listed below is copied into `feat/p13-frontend`; the only code and contract P13 stands on is its own base, `main`. The integration strategy of §15.1 (merge `main` after the owner merges a lane) stands.

### 20.1 What P13 relies on

*Planning-only*: this plan reads it; no P13 code depends on it. *Implementation-required*: P13 code needs its contract, types or endpoints, and the module does not start until the owning lane's reviewed contract is merged to `main`.

| Relied on (path; the pin is the register's row for it) | Class | What P13 takes from it | What would invalidate it | Present in this branch? |
|---|---|---|---|---|
| `packages/contracts/openapi/v1.json` on `main` (P3 to P8) | **Implementation-required**, in use for the first slice | The 92 candidate web operations, of which the manifest of §5.4 uses 91. This is the only contract P13 builds against today. Last change on `main`: `d9a4ba52f6728319adb6573314de1b3e277eacd8`; `main` tip at reading `031e4db138c6955d16a17b27998c5dc54a26eb10` | Any change to that file on `main`; the breaking-change job (oasdiff against the base) flags removals and retypes | **Yes** (same file) |
| `packages/contracts/openapi/v1.json` on `feat/p9-paystack` (payments operations, Paystack shape) | **Implementation-required** for payments and receipts only | Wallet, receipt, finding and resolution operations. **Not pinned**: a lane's contract file is pinned only when the lane has merged to `main` | P9's closing contract; P9's settlement and fee corrections | No |
| `docs/architecture/P9_DEPENDENCY_CONTRACT.md` (register row, P9) | Planning-only | Items 11 to 13 (`not-authorized`), item 15 (HTTP operations `available-with-constraints`), the statuses of the gated switches | A change of any item's status | No |
| `docs/architecture/P9_MONEY_FLOW_MATRIX.md`, `P9_HOSTILE_VALIDATION.md` (register rows, P9) | Planning-only | The money states and the hostile rows the web's display rules must agree with | A change to the settled-share or fee model (see §20.2) | No |
| `docs/architecture/P10_IMPLEMENTATION_PLAN_REV9.md`, `SUSPENSION_SEMANTICS.md`, `P10_RESTRICTION_COMPATIBILITY.md`, `BILLING_EVENT_REGISTRY.md` (register rows, P10) | Planning-only now; **implementation-required** for billing and suspension screens | The restriction contract (proposed, unapproved: S11), the outcomes `ok`, `awaiting_settlement`, `insufficient`, `unknown` and the restriction outcome, the amount owed (G4) | Approval, rejection or change of S11, the classification table, the restriction signature, the proposed error codes | No |
| `packages/contracts/openapi/v1.json` on `feat/p10-billing-paystack` | **Implementation-required** for billing and suspension only | Billing operations: **none exist yet** | P10's contract on `main` | No |
| `docs/architecture/P11_IMPLEMENTATION_PLAN.md` (register row, P11) | Planning-only now; implementation-required for loans, repayments, investments | Their screens' operations: **no P11 operation exists** (its contract file equals `main`'s at reading) | P11's contract on `main`; maturity-function decisions | No |
| `docs/architecture/P12_IMPLEMENTATION_PLAN.md` (register row, P12) | Planning-only now; implementation-required for support, documents, KYC | **No P12 operation exists** (its contract file equals `main`'s at reading) | P12's contract on `main`; the outbox and scheduler contracts | No |
| `docs/validation/P14_VALIDATION_PLAN.md`, `PROBLEMS_LOG.md`, `HOSTILE_VALIDATION_STRATEGY.md`, `DEPENDENCY_PINS_BY_PATH.md` (register rows, P14) | Planning-only | P14 reads this lane's port ledger and hostile tests; the web consumes nothing | P14's evidence format | No |
| `docs/architecture/P15_IMPLEMENTATION_PLAN.md`, `P15_ROLE_RUNTIME_MATRIX.md` (register rows, P15) | Planning-only for code; an input to §15.5 and §7.3 | Same-site topology, TLS, the web's runtime; written confirmation before any release | P15's topology decision | No |
| `docs/architecture/CROSS_PHASE_DECISIONS.md` (register row, P9) | Planning-only | D-01 to D-11 and the verdicts of 30 November (§§11 to 14) | New decisions | No |

Register items that touch P13, carried here and in §17: **X-16** (P6 owns shared arithmetic and rounding; P2 keeps the wire format; **P13 stays presentation-only**); **X-08 to X-10** and §14.3 (settled share, `awaiting_settlement`, the reporting-lag item T, no drawing on unsettled money); **X-11 and S11** (the restriction contract; rule R-2); **§14.1 and §14.2** (the fee defect and the gross, fee and net record: §17.6 below); **X-20** (path-level pins: this section).

### 20.2 First slice, and what waits

**The first slice P13 can build after plan approval and written authorisation** is P13.1, P13.2 and then P13.3 to P13.5, in the order of §11, each independently testable in CI:

1. **Application shell** (P13.1): workspace package, tooling, design system, route groups, security headers, marketing pages that need no API, the CI wiring, the `web-e2e` workflow with a health smoke.
2. **Authentication** (P13.2): sign-up, email verification, sign-in with membership choice, invitation and account-setup pages, password reset and change, platform MFA, session handling and guards. **This is the first slice that ships a journey**: login per audience in Playwright.
3. **Established APIs** (P13.3 to P13.5): operations already in `main` for closed phases: tenancy and authorization, ledger and accounting, customers, savings (packages, collections, remittance approval, withdrawals), platform merchants, staff and audit.

**What waits for reviewed and merged API contracts** (each starts only when the owning lane's contract is on `main`, §15.1):

| Waits | Until |
|---|---|
| Payments and receipts (merchant wallet, receipts, platform wallets, unmatched money, findings and resolutions) | P9 reviewed and merged, with its settlement and fee corrections settled |
| Billing and suspension (subscription, invoices, tiers, pricing, the suspension landing and redirect) | P10's contract merged **and** S11 and the classification table approved (R-2) |
| Loans and repayments; investments | P11's contract merged |
| Support; documents; KYC (verifications, limits, wallet parameters); notifications | P12's contract merged |
| Merchant-side collection recording (G1), dashboard aggregates (G2), public pricing (G3), the suspension signal and amount owed (G4) | The owning lane adds the operation to `main` |

**What the owner's answers change in the first slice (30 November 2026, §21.1):** the slice has **no Charges page and no collection-recording forms** (OD-1, OD-2); every screen is built to the legacy look and shown to the owner before the module is reported complete (OD-4, M9); the dashboard is built to work on a phone and the console on a tablet (OD-3) and is tested on Chromium, Firefox and WebKit; **no export, print or copy-of-customer-data control** is built (OD-5). Form Q6 is still open and nothing is assumed for it. The "provenance is not compatibility approval" rule of the register applies to every pin here: a last-change commit shows where a file came from, not that its content fits; the reviewer reads the contract.

**Always, regardless of any wait:** no speculative endpoints (the web calls only operations in `main`'s `openapi/v1.json` that are in the manifest, never a path from a plan or proposal, never a mock or feature flag standing in for an unmerged operation); **no client-side money logic** (the web formats API strings; it does no arithmetic, rounding, fee or share computation, conversion, preview or total); **no UI for anything P9 keeps gated** (R-1); **no suspension behaviour** before R-2 is satisfied.

Status log, revision 5 (2026-11-30): §20 replaced: no other lane's SHAs, references to the register, only what P13 relies on, invalidation, presence in this branch; first slice and the waiting list. §17.6 added; the reviewer's order on states and amounts applied. Fixes found by re-reading the whole plan are listed in the revision commits. Nothing else changed; no code.

### 20.3 Pins re-read on 4 December 2026

The register file on `feat/p9-paystack` was **not regenerated** after 30 November (its own last change there is `274db8959f9d820aaf04b6ea4861220ed2d7d614`; the head it lists for P9 is `f698c27`, and several documents have changed since). The parent's order of 4 December is to refresh the pins with the register **and** `git log -1 --format=%H -- <path>` on each lane's remote branch. The table below is that reading, taken on 2026-12-04. It records provenance only: **a last-change commit is not a compatibility approval**, and nothing here is copied into this branch. "Re-review" names who must look again if the path changes, as the register requires of the relying lane's table.

Branch heads at the reading: `main` `031e4db`; P9 `7e10da9` (documents only after Option B `ff472ea`); P10 `01e7bf7`; P11 `cb2294b`; P12 `6158b8a`; P14 `63cdbec`; P15 `a67825f`. The lanes pushed while revision 7 was being written; the table is the second reading. Between the two readings only documents changed and every `packages/contracts` tree stayed as it was. In the lines matched as web-relevant, nothing changes this plan: P10 renames billing job entry points and keeps API routes out of its first slices; P10's form J1 is still blank; P14 records that the first test for P-34 did not reproduce it.

| Path (branch) | Class | Last change now | Register row (30 November) | What invalidates the pin | Re-review |
|---|---|---|---|---|---|
| `packages/contracts/openapi/v1.json` (`main`) | implementation-required, first slice | `d9a4ba52f6728319adb6573314de1b3e277eacd8` | none (base) | any change on `main` | P13 re-runs the manifest parity and typecheck; the reviewer if an operation the web uses changed |
| `packages/contracts/openapi/v1.json` (P9) | implementation-required, payments only; not pinned for code | `5c53edb6b3216621b601ec08d09fd71c74f5c55e` | none | P9's closing contract | P13 before P13.6 |
| `P9_DEPENDENCY_CONTRACT.md` (P9) | planning-only | `becd9c44de762e4e1ecca7c3d342611ff2f8ff98` | `d03d83ec`, **moved** (adds §23) | a status change of items 11 to 13 or 15 | P13 |
| `P9_MONEY_FLOW_MATRIX.md` (P9) | planning-only | `2f760d9fd4188c9ffbc9103c043cd95dd0054507` | same | the settled-share or fee model | P13 |
| `P9_HOSTILE_VALIDATION.md` (P9) | planning-only | `7e10da9e9273bc820e9915fba42478c22ce915de` | `f6542026`, **moved** (rows and an F-11 note added) | new rows on what a screen may show | P13 |
| `CROSS_PHASE_DECISIONS.md` (P9) | planning-only | `5eabaa46bd1247e12aeeacdcef1b51d8d790ccc9` | `eef2a24e`, **moved** (fifth verdict, §19) | a new decision | P13 |
| `CROSS_PHASE_HEAD_UPDATE_6.md` (P9) | planning-only (CI evidence) | `598c93b7d41d446b88d44dc139b051f292739107` | not listed | a later update | none |
| `P10_IMPLEMENTATION_PLAN_REV9.md` (P10) | planning-only | `01e7bf75fa8ab585600bb3f13acb49a76ecd446b` | `2ec391ed`, **moved** | the billing operations, errors or admission rule | P13 before P13.7 |
| `SUSPENSION_SEMANTICS.md` (P10) | planning-only now (R-2) | `d07bd54bba57949d323601c651508c1fe9dee035` | `4767e30c`, **moved** | S11, the categories, the owner's answer to P10 form J1 | P13 before P13.7; the reviewer |
| `P10_RESTRICTION_COMPATIBILITY.md` (P10) | planning-only | `697096fcd90e78b7791be45a241f61bb6f262c72` | same | the restriction signature | P13 before P13.7 |
| `BILLING_EVENT_REGISTRY.md` (P10) | planning-only | `2aa2e7b1e4fde55dd2d02e2bda74098bb30b8c3f` | same | a renamed event or state a screen would show | P13 before P13.7 |
| `P11_IMPLEMENTATION_PLAN.md` (P11) | planning-only | `cb2294b31daa0746319b8226f5e138ef1d4e620d` | `39935668`, **moved** (revision 16) | P11's operations | P13 before P13.8 |
| `P12_IMPLEMENTATION_PLAN.md` (P12) | planning-only | `6158b8ac0dda3e98838a4bc608ec90ad5aa99d55` | `77f91f15`, **moved** | P12's operations | P13 before P13.9 |
| `P14_VALIDATION_PLAN.md`, `PROBLEMS_LOG.md` (P14) | planning-only | `38cd7c1fff841a75b2b73047b8cd8c7b17dad7cb`, `d8975c83502067682e75d43d44f2f153dcc0b781` | `ab9f86ac`, `5c47856a`, **moved** | the evidence format; the intermittent-failure entries (P-25, P-34) | P13 |
| `HOSTILE_VALIDATION_STRATEGY.md`, `DEPENDENCY_PINS_BY_PATH.md` (P14) | planning-only | `ec87fcac3c09b43fe7f1df5aff2c285e61067c84`, `bdac79257aa57aacd989130bdc6dcf564bd90c21` | same | the evidence format | P13 |
| `P15_IMPLEMENTATION_PLAN.md`, `P15_ROLE_RUNTIME_MATRIX.md` (P15) | planning-only; input to the `web` image target | `85e502de744668ceb81b3d0bce6799c8667813f1`, `2aa8a170411b294218964ad8128674860f185c7c` | `883b87ba`, `fefae180`, **moved** | the topology, proxy or web target | P13 and P15 before any release |

**What the moved documents change for the web** (read as diffs, matched on web-relevant lines; not a full re-read of every other lane):

- **P9 §23** classifies its operations for P10's suspension table. For the web: the business wallet read is S2 (allowed while restricted); the receipts list is S3, marked open (refused unless the owner counts receipts as wallet details); platform operations are unaffected. It says itself that nothing enforces this. No screen follows from it before R-2.
- **P10:** the semantics keep only the suspension notice in force for notices and support (S11a); S11b is refused until the owner answers P10's form J1, which is blank on P10's head. The plan proposes a 402 refusal carrying the amount owed (the subject of G4). It is a proposal: no such operation or code is on `main`, and the web uses none.
- **P11** now lists a platform-staff read of balance-finding detail as a database function. No HTTP operation exists for it, so no screen.
- **P12, P14:** no operation the web could call. P14 records two intermittent API test failures with unconfirmed cause (§22.3 says how this lane reports one).
- **P15:** the web is a `web` image target that P13 supplies the build and start commands for (now an exit item of §22.1). P15's own table still cites P13 at the first plan head; that is P15's to refresh.

### 20.4 Does P9 Option B change a contract the web consumes? **No**

Checked on 2026-12-04, after `git fetch`:

| Check | Result |
|---|---|
| Tree of `packages/contracts` at `7a80448` (before Option B), at `ff472ea` (Option B) and at the P9 head `598c93b` | The same object, `11aa296c234b46aeed5bf0ce72236d5f77b3ed12`, at all three, and still at the P9 head `7e10da9` |
| `git diff --stat 7a80448 ff472ea -- packages/contracts` | Empty |
| `git log 7a80448..origin/feat/p9-paystack -- packages/contracts apps/api/src/modules/payments/routes.ts` | Empty |
| Last change of `openapi/v1.json` on the P9 branch | `5c53edb6b3216621b601ec08d09fd71c74f5c55e`, older than Option B |
| What Option B did change | Files under `apps/api` and `packages/db` only (provider fee handling, worker tasks, tests, one migration, the Prisma schema) |

So Option B adds **no gross or fee field to any response**, renames nothing and removes nothing the web could call. The web therefore shows no gross or provider fee (§17.6 stands) and the first slice is untouched. One thing to watch, not a contract change: Option B's new event findings are stored in the findings table whose existing response shape already allows the scope `event` with a null wallet and merchant; the platform findings screen (P13.6) must render such a row, with a component test.

The older difference between `main` and the P9 contract (the webhook rename, `PlatformWalletRequested`, `ReconciliationFinding`, the platform findings path) is unchanged and still concerns P13.6 only. P10's and P15's branches carry the same `packages/contracts` tree as P9; P11's, P12's and P14's carry `main`'s.

## 21. Decision log

Dates are the dates of the decision. "On a suggested option" is read from the form as committed (`ecbcf23`): the mark is the owner's words "I choose this" next to an option; this plan does not infer a mark that is not there.

### 21.1 Owner decisions, 30 November 2026 (`docs/business/P13_OWNER_FRONTEND.md`, answered by the person named on its first line, dated 30 November 2026)

| Id | Form question | The owner's mark | On a suggested option? | Decision | Effect on this plan |
|---|---|---|---|---|---|
| OD-1 | Q1 The old "Charges" page | "I choose this" next to "Leave it out: package fees cover it" | **Yes** | The Charges page is not ported; package fees cover it | §2.1 charges row: not ported; N13 closed |
| OD-2 | Q2 Recording a collection from the web | "I choose this" next to "Agents record on the phone; the website only approves" (the owner typed a doubled hyphen before the words; the mark is still on that option) | **Yes** | The web does not record collections; agents record on the phone and the web approves | `SingleCollectionForm` and `BulkCollectionForm` are not ported; **G1 is withdrawn** (no request to P8); N2 closed |
| OD-3 | Q3 Phones and browsers | "I choose this" next to "The business dashboard must work well on a phone... the AlphaKolect admin console on a tablet or larger. Current Chrome, Edge, Safari and Firefox" | **Yes** | The dashboard works well on a phone, the console on a tablet or larger; current Chrome, Edge, Safari and Firefox are supported | A11 confirmed; A6 withdrawn: end-to-end on Chromium, Firefox and WebKit (§8.3); phone and tablet viewports in tests |
| OD-4 | Q4 Should the screens look the same | "I choose this" next to "Keep today's look. Only fix what is broken or inconsistent. Show you each part before it goes out" | **Yes** | Keep today's look; fix only what is broken or inconsistent; **show the owner each part before it goes out** | A9 confirmed; an **owner preview** step is added to every module (§11, M9) |
| OD-5 | Q5 Exports, printing, copying customer data | "I choose this" next to "Not in the first release: reports are read on screen" | **Yes** | No CSV, PDF, print or copy-of-personal-data features in the first release | §7.6 and §3.3 rule 6: no such control is built; hostile row G7 |
| (open) | Q6 Anything else on the first screens | **No mark; the field is blank** | Not applicable (free text, no suggestion) | **Unanswered.** Nothing is recorded for it | None. It stays on the open list |

**The owner's note.** At the foot of the form the owner wrote "I go with all suggestions and reccomendations" (spelling as written). Every question that has a suggestion carries its own mark on the suggested option, so the note agrees with them and changes none. **It is not read as an answer to Q6**, which has no suggestion and is blank: if Q6 matters the owner is asked again. No mark sits on a non-suggested option, and no question with options is unmarked.

**Q6 stays open (4 December 2026).** The exact sentence to ask the owner, for the parent or the lead to put to them, unchanged:

> "You left question 6 of the screens form (P13) blank: is there anything the old website or dashboards did that you must keep, or anything on them that was always a problem? Please describe it, or reply 'Nothing'."

No answer, including silence, is read as "Nothing". It does not block the first slice: an answer that adds or keeps a behaviour is recorded here, dated, in the owner's words, and the plan is revised before the screen it touches is built or, if the screen is already built, before its module is reported complete. The owner preview (M9) is a second chance to raise the same thing, not a substitute for asking.

(The earlier P8 form was signed "Mayowa Edward Fadahunsi"; this one is signed "Mayow Edward Fadahunsi". The words are left exactly as written; the spelling is recorded only so that a reader who compares forms is not surprised.)

### 21.2 Decisions taken by this lane under the standing instruction (recommended option; the reviewer may overrule)

| Date | Id | Decision |
|---|---|---|
| 2026-11-28 | Q1 | P13 closes only when every module is built, unless the lead splits the phase |
| 2026-11-28 | Q2 | One pull request (PR #17) with reviewer checkpoints per module |
| 2026-11-28 | Q4 | Same-origin proxy is the default; the refresh route handler is proven by a spike in P13.2 |
| 2026-11-28 | Q6 | Tailwind v4, `openapi-react-query`, Radix-based owned components, TanStack Table, Vitest, Playwright |
| 2026-11-28 | Q9 | No third-party scripts in P13 |
| 2026-11-30 | Q11 | Superseded by OD-3 (cross-browser end-to-end) |
| 2026-11-28 | D-09 | Money is presentation-only in the web |
| 2026-11-30 | R-1, R-2 | The web never exposes a gated Live-wallet or payout capability; suspension screens follow P10 only once approved |

## 22. First implementation slice: shell, authentication, established APIs

Written so that work can start on the day the plan is approved and implementation is authorised in writing. Nothing below is started.

### 22.1 The steps, in order

| Step | Builds | Operations | Done when |
|---|---|---|---|
| **S1 Shell** (P13.1) | In small commits, in this order: exact version pins with date and reason; the `apps/web` workspace package and its four scripts (`lint`, `typecheck`, `test`, `build`); `env.ts` with refusal on missing values; the lint rules of §3.3, each with a test that fires it; the port ledger file; Tailwind and the legacy tokens; the owned component kit, one component per commit; the route groups and shells; error and not-found pages; headers and CSP; the marketing pages that need no API; the `web-e2e` workflow with the `/v1/health` smoke; the written build and start commands for P15's `web` target | `/v1/health` only | F1 to F7 on the exact head, and the build and start commands written down for P15 |
| **S2 Authentication** (P13.2) | First the two spikes (HTTPS cookies in WebKit; the refresh route handler); then the API client and middleware, one file and its tests per commit; the operation manifest, deny-list and bundle scan **before the first screen**; session provider and guards; the sign-in flows of §7.1 per audience; the Playwright login paths | The authentication and session operations of `main`'s contract, listed in the manifest | A1 to A5 and security tests 1 to 6; **stop for the first code review** |
| **S3 Established APIs** (P13.3, then P13.4, then P13.5) | Tenancy and authorization; ledger and customers; savings. Inside each: manifest entries, read screens, mutating screens, Playwright path | Operations on `main` for closed phases P4 to P8 only | M1 to M9 per module, each with its own reviewer gate; the double-submit tests before P13.5's gate |

S3 does not start before the S2 review has returned. Payments, billing, suspension, loans, investments, support, documents, KYC and notifications are outside the slice (§20.2).

### 22.2 Entry conditions

| # | Condition | State on 4 December 2026 |
|---|---|---|
| E1 | The independent reviewer approves this plan, naming the head | **Not met** |
| E2 | Written authorisation to implement | **Not met** |
| E3 | The contract the slice builds against is `main`'s, and this branch carries the same file | Met: `git diff origin/main -- packages apps .github` is empty; contract last change `d9a4ba5` |
| E4 | If `main` has moved by the start: merge `main` into this branch first (no rebase), re-run the contract reading and record the new base | Not needed today: `main` is `031e4db` |
| E5 | CI green on the starting head, read and quoted | Met for `df8a3fa`; re-read on the head that starts |
| E6 | Third-party versions chosen and pinned exactly in the first commits, with date and reason; lockfile committed | At S1 start |
| E7 | The reviewer accepts the one small change to the shared `ci.yml` of §22.3, or names another way | **Not met** (new, N19) |
| E8 | The checkpoint structure of §11 is accepted (question 5 of §14.4) | With E1 |

Not entry conditions: any merge of P9 to P15; form Q6; P15's topology decision (same-origin proxy is the working default, §14.3 Q4); anything from Paystack. If P9 merges to `main` first, E4 applies and the slice is otherwise unchanged, because payments operations are not in its manifest.

### 22.3 CI plan for the slice

Everything is read from GitHub on the exact head of PR #17. Locally only quick checks run, in Docker.

| Where | What runs | From |
|---|---|---|
| `ci.yml`, job "Format, lint, typecheck, test, build" | Unchanged steps, which are recursive: format check, lint (with the web rules), `openapi:check`, typecheck, unit and component tests (the web's included), concurrency suites, build (`next build` and the bundle scan as part of the web's `build` script) | S1 |
| The same job, **one change** | The web's build needs its non-secret build values. Proposed: an `env:` block on the existing `pnpm build` step, nothing else (N19). No default is committed to the app, so F2 still holds: the build without them fails | S1 |
| `ci.yml`, "API contract (breaking-change check)" and "Secret scan (gitleaks)" | Unchanged. P13 changes no contract file | always |
| New `web-e2e.yml`, job "Web end to end" | Pinned actions as `ci.yml`, `permissions: contents: read`, a concurrency group of its own, a time limit. PostgreSQL 16 and Mailpit (pinned by digest) as services; the repository's own role bootstrap and `migrate:deploy`; a certificate generated in the job; the API and the web started from their production builds; the first super admin by `admin:bootstrap`; CI-only values, no secret from the repository settings | S1 smoke; journeys from S2 |
| The same, browsers | S1: Chromium smoke. S2 on: Chromium, Firefox and WebKit, plus the `msedge` sign-in run; 360 px and 768 px layout assertions | S1, S2 |
| Artifacts | Failure traces and report; from S3 the owner-preview screenshots (M9) and the bundle-size report. Synthetic data only | S1, S3 |
| Optional later | `pnpm audit --prod`, informational until the lead makes it blocking | S1 |

**Evidence per step:** head SHA, both workflows' run ids, each job's conclusion, and the criteria and hostile row IDs (§9, §16) whose named tests passed. A job that is queued, running, cancelled or skipped is reported as that. **No re-run to obtain green.** If an unrelated intermittent failure appears (P14's P-25 or P-34), the run is reported as failed with its id and the failing test, recorded for its owner, and the head is not claimed green; the next real commit produces its own run.

Status log, revision 7 (2026-12-04): pins re-read (§20.3); Option B checked against the contracts (§20.4); Q6 sentence (§21.1); first slice, entry conditions and CI plan (§22); N19 and N20 (§13). Documents only; no code.
