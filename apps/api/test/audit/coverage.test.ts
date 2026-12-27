import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { AUTH_COOKIES, CSRF_HEADER, TotpEnrollment } from '@alphakolect/contracts';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { MFA_CHALLENGE_COOKIE, SELECTION_CHALLENGE_COOKIE } from '../../src/modules/identity/cookies.js';
import { hashPassword } from '../../src/modules/identity/passwords.js';
import { newOpaqueToken } from '../../src/modules/identity/tokens.js';
import { totpCode, totpStep } from '../../src/modules/identity/totp.js';
import { createTestApp, TEST_WEB_APP_URL, TEST_WEB_ORIGIN } from '../support/app.js';
import { AUDIT_CATALOG } from '../../src/modules/audit/catalog.js';
import { auditRows, FORMER_TRANSITIONAL_PAIRS, failAuditInsert, markerRequestId } from '../support/audit.js';
import { ledgerBodies, ledgerResources } from '../support/ledger.js';
import { customerOf, uniquePhone } from '../support/customers.js';
import { loanResources, switchOn } from '../support/loans.js';
import { investmentResources } from '../support/investments.js';
import { savingsResources } from '../support/savings.js';
import { paymentResources } from '../support/payments.js';
import { withIssuing } from '../support/billing.js';
import { completeSecondStep } from '../support/second-factor.js';
import { TEST_PASSWORD, tenancyFixtures, uniqueEmail } from '../support/tenancy.js';

// The coverage guard's per-pair tests (P5.3a; P5 plan §8.1): for every atomic pair the API writes, one real request
// stores exactly one row of that pair — with its actor identity, audience and membership, its business, its target and
// the request's id — and the change it describes commits with it; and with that pair's insert made to fail, the request
// fails and the change is absent. Each test is tagged "[coverage <identifier>/<outcome>]"; the coverage guard
// (guards.test.ts) requires such a pair of tests for every atomic pair. Agent sign-in, selection and refresh write the
// same identifiers as the web flows and run once per audience.

const { app, auth, email } = await createTestApp();
const fx = tenancyFixtures(app, auth);
const { owner } = fx;

const NEW_PASSWORD = 'another long enough passphrase';
const clientIp = () => `10.${randomBytes(3).join('.')}`;

type Row = Record<string, unknown>;
type Run = { res: request.Response; expected: Row; changed: () => Promise<boolean> };
type Case = { pair: string; audience?: string; status: number; run: (rid: string) => Promise<Run> };

/** A request carrying the marker request id, from a fresh client address (rate limits are per address). */
const marked = (req: request.Test, rid: string) =>
  req.set('X-Request-ID', rid).set('X-Forwarded-For', clientIp());
const post = (path: string) => request(app).post(path).set('X-Forwarded-For', clientIp());

function cookiesOf(res: request.Response): Map<string, string> {
  const header = (res.headers['set-cookie'] as unknown as string[] | undefined) ?? [];
  return new Map(header.map((c) => c.split(';')[0]!.split('=') as [string, string]));
}
type Jar = { access: string; refresh: string; csrf: string };
const jarOf = (res: request.Response): Jar => {
  const c = cookiesOf(res);
  return {
    access: c.get(AUTH_COOKIES.access)!,
    refresh: c.get(AUTH_COOKIES.refresh)!,
    csrf: c.get(AUTH_COOKIES.csrf)!,
  };
};
/** A cookie-authenticated state change, as the web app makes it. */
const webPost = (jar: Jar, path: string) =>
  request(app)
    .post(path)
    .set(
      'Cookie',
      `${AUTH_COOKIES.access}=${jar.access}; ${AUTH_COOKIES.refresh}=${jar.refresh}; ${AUTH_COOKIES.csrf}=${jar.csrf}`,
    )
    .set('Origin', TEST_WEB_ORIGIN)
    .set(CSRF_HEADER, jar.csrf);

const one = async (sql: string, params: unknown[]) => (await owner.query(sql, params)).rows[0];
/** A customer made by the real command, so with the wallet accounts an opening balance posts to. */
const walletCustomer = async (sessionId: string, branchId: string) =>
  (
    await one(`SELECT id FROM customers.create_customer($1, $2, 'Saver', $3, NULL, NULL, NULL, NULL)`, [
      sessionId,
      branchId,
      uniquePhone(),
    ])
  ).id as string;
const count = async (sql: string, params: unknown[]) => Number((await one(sql, params))?.n ?? 0);
const SUPPORT_TICKET = { category: 'other', subject: 'Coverage ticket', message: 'A question' };
async function supportTicket() {
  const b = await fx.business();
  const res = await fx
    .call(b.owner.token, 'post', '/v1/merchant/support/tickets', SUPPORT_TICKET)
    .set('Idempotency-Key', `cov-${randomBytes(8).toString('hex')}`);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { b, id: res.body.id as string };
}
const messagesOf = (ticketId: string) =>
  count(`SELECT count(*)::int AS n FROM support.messages WHERE ticket_id = $1`, [ticketId]);
const sessionsOf = (identityId: string) =>
  count(`SELECT count(*)::int AS n FROM identity.sessions WHERE identity_id = $1`, [identityId]);
const passwordOf = async (identityId: string) =>
  (await one(`SELECT password_hash FROM identity.identities WHERE id = $1`, [identityId])).password_hash as
    string | null;

/** Start a business's subscription, so a case can act on it. */
const billingSubscription = (token: string, merchantId: string) =>
  fx.call(token, 'post', '/v1/platform/billing/subscriptions', { merchantId }).expect(201);

/** A business with one issued invoice, and the administrator who issued it. */
async function invoicedBusiness() {
  const admin = await fx.platformAdmin();
  const b = await fx.business();
  await withIssuing(owner, async () => {
    await billingSubscription(admin.token, b.merchantId);
    await owner.query(
      `UPDATE billing.subscriptions SET next_invoice_on = util.wat_date() WHERE merchant_id = $1`,
      [b.merchantId],
    );
    await fx.call(admin.token, 'post', '/v1/platform/billing/invoices/issue').expect(200);
  });
  const { id } = await one(`SELECT id FROM billing.invoices WHERE merchant_id = $1`, [b.merchantId]);
  return { ...b, admin, invoiceId: id as string };
}
const claimOf = (b: { invoiceId: string }) => ({
  invoiceId: b.invoiceId,
  amountMinor: '500000',
  method: 'bank_transfer',
  reference: `REF-${b.invoiceId}`,
});
const paymentIs = async (invoiceId: string, status: string) =>
  (await count(`SELECT count(*)::int AS n FROM billing.payments WHERE invoice_id = $1 AND status = $2`, [
    invoiceId,
    status,
  ])) === 1;

const cancellationIs = async (invoiceId: string, status: string) =>
  (await count(
    `SELECT count(*)::int AS n FROM billing.invoice_cancellations WHERE invoice_id = $1 AND status = $2`,
    [invoiceId, status],
  )) === 1;

/** A person with a password and no membership. */
async function person(tag: string) {
  const address = uniqueEmail(tag);
  const row = await one(
    `INSERT INTO identity.identities (email, email_verified_at, password_hash) VALUES ($1, now(), $2) RETURNING id`,
    [address, await hashPassword(TEST_PASSWORD)],
  );
  return { email: address, identityId: row.id as string };
}
/** A membership of an existing person in a business. */
async function joins(identityId: string, merchantId: string, kind: 'staff' | 'agent', roleId: string | null) {
  return (
    await one(
      `INSERT INTO tenancy.merchant_memberships (merchant_id, identity_id, kind, role_id) VALUES ($1, $2, $3, $4) RETURNING id`,
      [merchantId, identityId, kind, kind === 'staff' ? roleId : null],
    )
  ).id as string;
}
/** A platform super admin with a password; with `totp`, a confirmed (dummy) second factor. */
async function platformPerson({ totp }: { totp: boolean }) {
  const p = await person('admin');
  const pm = await one(
    `INSERT INTO identity.platform_memberships (identity_id, role) VALUES ($1, 'super_admin') RETURNING id`,
    [p.identityId],
  );
  if (totp) {
    await owner.query(
      `INSERT INTO identity.totp_credentials (identity_id, secret_ciphertext, secret_key_id, confirmed_at) VALUES ($1, '\\x00', 'k1', now())`,
      [p.identityId],
    );
  }
  return { ...p, membershipId: pm.id as string };
}
/** Platform sign-in without a second factor yet: the enrolment-only session. */
async function enrolling() {
  const admin = await platformPerson({ totp: false });
  const res = await post('/v1/auth/login').send({
    email: admin.email,
    password: TEST_PASSWORD,
    audience: 'platform',
  });
  expect(res.body.status).toBe('mfa_enrollment_required');
  return { ...admin, jar: jarOf(res) };
}
function base32Decode(text: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of text) bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  return Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
}
/** A web sign-in of a business owner: the password step, then the second factor (MERCHANT_MFA). */
async function ownerSignedIn() {
  const b = await fx.business();
  const first = await post('/v1/auth/login').send({
    email: b.owner.email,
    password: TEST_PASSWORD,
    audience: 'merchant',
  });
  expect(first.status).toBe(200);
  expect(first.body).toEqual({ status: 'mfa_required' });
  const res = await completeSecondStep(app, b.owner.identityId, first);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { b, jar: jarOf(res) };
}
/** An agent's bearer sign-in. */
async function agentSignedIn() {
  const b = await fx.business();
  const agent = await fx.member(b, 'agent');
  const res = await post('/v1/auth/agent/login').send({ email: agent.email, password: TEST_PASSWORD });
  expect(res.status).toBe(200);
  return { b, agent, refreshToken: res.body.refreshToken as string };
}
/** A person who is staff (or an agent) of two businesses: signing in needs a choice. */
async function twoBusinesses(kind: 'staff' | 'agent') {
  const [a, b] = [await fx.business(), await fx.business()];
  const p = await person(kind);
  return {
    p,
    a,
    inA: await joins(p.identityId, a.merchantId, kind, a.roleId),
    inB: await joins(p.identityId, b.merchantId, kind, b.roleId),
  };
}
const ownerActor = (b: Awaited<ReturnType<typeof fx.business>>) => ({
  merchant_id: b.merchantId,
  actor_identity_id: b.owner.identityId,
  actor_audience: 'merchant',
  actor_membership_id: b.owner.membershipId,
});
/** The month `ago` months before this one in Lagos, YYYY-MM. */
const lagosMonth = (ago: number) => {
  const now = new Date(Date.now() + 3_600_000);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - ago, 1)).toISOString().slice(0, 7);
};
const closedMonthOf = async (ledgerId: string) =>
  (
    await one(`SELECT to_char(closed_through, 'YYYY-MM') AS month FROM ledger.ledgers WHERE id = $1`, [
      ledgerId,
    ])
  ).month as string;
/** A business's last month, with an entry in it, closed. */
const closedMonth = async (b: Awaited<ReturnType<typeof fx.business>>) => {
  const l = await ledgerResources(owner, b.merchantId);
  const month = lagosMonth(1);
  await asOwner(b, 'post', '/v1/merchant/ledger/entries', markerRequestId('cov-setup'), {
    ...ledgerBodies.postJournalEntry(l),
    effectiveDate: `${month}-01`,
  }).set('Idempotency-Key', `cov-${randomBytes(8).toString('hex')}`);
  await asOwner(b, 'post', '/v1/merchant/ledger/period-closes', markerRequestId('cov-setup'), { month });
  return month;
};
/**
 * A business with an approved application (and, asked for, its loan waiting for the money), and cash in its books to
 * hand over.
 */
const loanWaiting = async (opened: boolean) => {
  const b = await fx.business();
  const l = await loanResources(owner, b.merchantId, b.branchId, b.owner.sessionId);
  await owner.query(`DELETE FROM tenancy.confirmation_requests WHERE id = $1`, [l.reversalId]);
  const applicationId = (await one(`SELECT application_id FROM loans.loans WHERE id = $1`, [l.loanId]))
    .application_id as string;
  // The fixture's loan makes way: the case opens (or uses) one of its own.
  // Every fixture loan of the applicant: the cases find theirs by the customer.
  await owner.query(`DELETE FROM loans.repayments WHERE customer_id = $1`, [l.applicantId]);
  await owner.query(`DELETE FROM loans.loans WHERE customer_id = $1`, [l.applicantId]);
  const ledger = await ledgerResources(owner, b.merchantId);
  await asOwner(b, 'post', '/v1/merchant/ledger/entries', markerRequestId('cov-setup'), {
    ...ledgerBodies.postJournalEntry(ledger),
    lines: [
      { accountId: await cashAccount(b.merchantId), side: 'debit', amountMinor: '1000000' },
      { accountId: ledger.capitalId, side: 'credit', amountMinor: '1000000' },
    ],
  }).set('Idempotency-Key', `cov-${randomBytes(8).toString('hex')}`);
  const loanId = opened
    ? ((
        await asOwner(
          b,
          'post',
          `/v1/merchant/loan-applications/${applicationId}/loan`,
          markerRequestId('cov-setup'),
        ).set('Idempotency-Key', `cov-${randomBytes(8).toString('hex')}`)
      ).body.loanId as string)
    : '';
  return { b, l, applicationId, loanId };
};
const cashAccount = async (merchantId: string) =>
  (
    await one(
      `SELECT id FROM ledger.accounts WHERE merchant_id = $1 AND code = '1200' AND subject_id IS NULL`,
      [merchantId],
    )
  ).id as string;
const asOwner = (
  b: Awaited<ReturnType<typeof fx.business>>,
  method: 'post' | 'patch' | 'put',
  path: string,
  rid: string,
  body?: object,
) => fx.call(b.owner.token, method, path, body).set('X-Request-ID', rid);

const CASES: Case[] = [
  // ── identity flows, pattern B (§8.4) ─────────────────────────────────────────────────────────
  {
    pair: 'auth.signup/success',
    status: 202,
    run: async (rid) => {
      const address = uniqueEmail('signup');
      const res = await marked(request(app).post('/v1/auth/signup'), rid).send({
        email: address,
        password: TEST_PASSWORD,
        businessName: 'Coverage Ltd',
      });
      const created = await one(
        `SELECT i.id, m.merchant_id FROM identity.identities i JOIN tenancy.merchant_memberships m ON m.identity_id = i.id WHERE i.email = $1`,
        [address],
      );
      return {
        res,
        expected: created
          ? {
              merchant_id: created.merchant_id,
              actor_identity_id: created.id,
              actor_audience: 'merchant',
              target_type: 'merchant',
              target_id: created.merchant_id,
            }
          : {},
        changed: async () =>
          (await count(`SELECT count(*)::int AS n FROM identity.identities WHERE email = $1`, [address])) > 0,
      };
    },
  },
  {
    pair: 'auth.email_verify/success',
    status: 204,
    run: async (rid) => {
      const signup = await auth.identity.signupMerchantOwner(
        uniqueEmail('verify'),
        await hashPassword(TEST_PASSWORD),
        'Verify Ltd',
      );
      const token = newOpaqueToken();
      await auth.identity.issueOneTimeToken(
        signup.identity_id!,
        'email_verification',
        token.hash,
        3600,
        null,
      );
      const res = await marked(request(app).post('/v1/auth/email/verify'), rid).send({ token: token.raw });
      return {
        res,
        expected: { actor_identity_id: signup.identity_id },
        changed: async () =>
          Boolean(
            (
              await one(`SELECT email_verified_at FROM identity.identities WHERE id = $1`, [
                signup.identity_id,
              ])
            ).email_verified_at,
          ),
      };
    },
  },
  {
    // Staff without an administrative permission need no second factor: the password step opens a full session.
    pair: 'auth.login/success',
    audience: 'merchant',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      // Made here, not by the fixture (which gives every member a second factor): a member who has none and needs none.
      const staff = await person('staff');
      const membershipId = await joins(staff.identityId, b.merchantId, 'staff', b.roleId);
      const before = await sessionsOf(staff.identityId);
      const res = await marked(request(app).post('/v1/auth/login'), rid).send({
        email: staff.email,
        password: TEST_PASSWORD,
        audience: 'merchant',
      });
      return {
        res,
        expected: {
          merchant_id: b.merchantId,
          actor_identity_id: staff.identityId,
          actor_audience: 'merchant',
          actor_membership_id: membershipId,
        },
        changed: async () => (await sessionsOf(staff.identityId)) > before,
      };
    },
  },
  {
    // An owner has a second factor (the fixtures enrol it): the password step opens a challenge and no session.
    pair: 'auth.login/success',
    audience: 'merchant (MFA challenge)',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const challenges = () =>
        count(`SELECT count(*)::int AS n FROM identity.mfa_challenges WHERE identity_id = $1`, [
          b.owner.identityId,
        ]);
      const before = await challenges();
      const res = await marked(request(app).post('/v1/auth/login'), rid).send({
        email: b.owner.email,
        password: TEST_PASSWORD,
        audience: 'merchant',
      });
      return {
        res,
        expected: {
          merchant_id: null,
          actor_identity_id: b.owner.identityId,
          actor_audience: 'merchant',
          actor_membership_id: b.owner.membershipId,
        },
        changed: async () => (await challenges()) > before,
      };
    },
  },
  {
    pair: 'auth.login/success',
    audience: 'agent',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const agent = await fx.member(b, 'agent');
      const before = await sessionsOf(agent.identityId);
      const res = await marked(request(app).post('/v1/auth/agent/login'), rid).send({
        email: agent.email,
        password: TEST_PASSWORD,
      });
      return {
        res,
        expected: {
          merchant_id: b.merchantId,
          actor_identity_id: agent.identityId,
          actor_audience: 'agent',
          actor_membership_id: agent.membershipId,
        },
        changed: async () => (await sessionsOf(agent.identityId)) > before,
      };
    },
  },
  {
    pair: 'auth.login/success',
    audience: 'platform (MFA challenge)',
    status: 200,
    run: async (rid) => {
      const admin = await platformPerson({ totp: true });
      const challenges = () =>
        count(`SELECT count(*)::int AS n FROM identity.mfa_challenges WHERE identity_id = $1`, [
          admin.identityId,
        ]);
      const before = await challenges();
      const res = await marked(request(app).post('/v1/auth/login'), rid).send({
        email: admin.email,
        password: TEST_PASSWORD,
        audience: 'platform',
      });
      return {
        res,
        expected: {
          merchant_id: null,
          actor_identity_id: admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: admin.membershipId,
        },
        changed: async () => (await challenges()) > before,
      };
    },
  },
  {
    pair: 'auth.login/success',
    audience: 'merchant (a choice of businesses)',
    status: 409,
    run: async (rid) => {
      const { p } = await twoBusinesses('staff');
      const challenges = () =>
        count(
          `SELECT count(*)::int AS n FROM identity.membership_selection_challenges WHERE identity_id = $1`,
          [p.identityId],
        );
      const before = await challenges();
      const res = await marked(request(app).post('/v1/auth/login'), rid).send({
        email: p.email,
        password: TEST_PASSWORD,
        audience: 'merchant',
      });
      return {
        res,
        expected: {
          merchant_id: null,
          actor_identity_id: p.identityId,
          actor_audience: 'merchant',
          actor_membership_id: null,
        },
        changed: async () => (await challenges()) > before,
      };
    },
  },
  {
    pair: 'auth.login_select/success',
    audience: 'merchant',
    status: 200,
    run: async (rid) => {
      const { p, a, inA } = await twoBusinesses('staff');
      const login = await post('/v1/auth/login').send({
        email: p.email,
        password: TEST_PASSWORD,
        audience: 'merchant',
      });
      const challenge = cookiesOf(login).get(SELECTION_CHALLENGE_COOKIE)!;
      const before = await sessionsOf(p.identityId);
      const res = await marked(request(app).post('/v1/auth/login/select'), rid)
        .set('Cookie', `${SELECTION_CHALLENGE_COOKIE}=${challenge}`)
        .send({ selectionId: inA });
      return {
        res,
        expected: {
          merchant_id: a.merchantId,
          actor_identity_id: p.identityId,
          actor_audience: 'merchant',
          actor_membership_id: inA,
        },
        changed: async () => (await sessionsOf(p.identityId)) > before,
      };
    },
  },
  {
    pair: 'auth.login_select/success',
    audience: 'agent',
    status: 200,
    run: async (rid) => {
      const { p, a, inA } = await twoBusinesses('agent');
      const login = await post('/v1/auth/agent/login').send({ email: p.email, password: TEST_PASSWORD });
      const before = await sessionsOf(p.identityId);
      const res = await marked(request(app).post('/v1/auth/agent/login/select'), rid).send({
        selectionToken: login.body.selectionToken,
        selectionId: inA,
      });
      return {
        res,
        expected: {
          merchant_id: a.merchantId,
          actor_identity_id: p.identityId,
          actor_audience: 'agent',
          actor_membership_id: inA,
        },
        changed: async () => (await sessionsOf(p.identityId)) > before,
      };
    },
  },
  {
    pair: 'auth.refresh/success',
    audience: 'merchant (web)',
    status: 200,
    run: async (rid) => {
      const { b, jar } = await ownerSignedIn();
      const tokens = () =>
        count(
          `SELECT count(*)::int AS n FROM identity.refresh_tokens r JOIN identity.sessions s ON s.id = r.session_id WHERE s.identity_id = $1`,
          [b.owner.identityId],
        );
      const before = await tokens();
      const res = await marked(webPost(jar, '/v1/auth/refresh'), rid).send();
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'session' },
        changed: async () => (await tokens()) > before,
      };
    },
  },
  {
    pair: 'auth.refresh/success',
    audience: 'agent',
    status: 200,
    run: async (rid) => {
      const { b, agent, refreshToken } = await agentSignedIn();
      const tokens = () =>
        count(
          `SELECT count(*)::int AS n FROM identity.refresh_tokens r JOIN identity.sessions s ON s.id = r.session_id WHERE s.identity_id = $1`,
          [agent.identityId],
        );
      const before = await tokens();
      const res = await marked(request(app).post('/v1/auth/agent/refresh'), rid).send({ refreshToken });
      return {
        res,
        expected: {
          merchant_id: b.merchantId,
          actor_identity_id: agent.identityId,
          actor_audience: 'agent',
          actor_membership_id: agent.membershipId,
          target_type: 'session',
        },
        changed: async () => (await tokens()) > before,
      };
    },
  },
  {
    pair: 'auth.refresh_token_reuse/denied',
    status: 401,
    run: async (rid) => {
      const { b, jar } = await ownerSignedIn();
      const rotated = await webPost(jar, '/v1/auth/refresh').set('X-Forwarded-For', clientIp()).send();
      expect(rotated.status).toBe(200);
      const session = await one(
        `SELECT id FROM identity.sessions WHERE identity_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [b.owner.identityId],
      );
      const res = await marked(webPost(jar, '/v1/auth/refresh'), rid).send(); // the spent token again
      return {
        res,
        expected: { actor_identity_id: b.owner.identityId, target_type: 'session', target_id: session.id },
        changed: async () =>
          Boolean(
            (await one(`SELECT revoked_at FROM identity.sessions WHERE id = $1`, [session.id])).revoked_at,
          ),
      };
    },
  },
  {
    pair: 'auth.logout/success',
    status: 204,
    run: async (rid) => {
      const { b, jar } = await ownerSignedIn();
      const session = await one(
        `SELECT id FROM identity.sessions WHERE identity_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [b.owner.identityId],
      );
      const res = await marked(webPost(jar, '/v1/auth/logout'), rid).send();
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'session', target_id: session.id },
        changed: async () =>
          Boolean(
            (await one(`SELECT revoked_at FROM identity.sessions WHERE id = $1`, [session.id])).revoked_at,
          ),
      };
    },
  },
  {
    pair: 'auth.password_change/success',
    status: 204,
    run: async (rid) => {
      const b = await fx.business();
      const staff = await fx.member(b, 'staff');
      const before = await passwordOf(staff.identityId);
      const res = await fx
        .call(staff.token, 'post', '/v1/auth/password/change', {
          currentPassword: TEST_PASSWORD,
          newPassword: NEW_PASSWORD,
        })
        .set('X-Request-ID', rid);
      return {
        res,
        expected: {
          merchant_id: b.merchantId,
          actor_identity_id: staff.identityId,
          actor_audience: 'merchant',
          actor_membership_id: staff.membershipId,
        },
        changed: async () => (await passwordOf(staff.identityId)) !== before,
      };
    },
  },
  {
    pair: 'auth.password_reset/success',
    status: 204,
    run: async (rid) => {
      const p = await person('reset');
      const token = newOpaqueToken();
      await auth.identity.issueOneTimeToken(p.identityId, 'password_reset', token.hash, 1800, null);
      const before = await passwordOf(p.identityId);
      const res = await marked(request(app).post('/v1/auth/password/reset'), rid).send({
        token: token.raw,
        password: NEW_PASSWORD,
      });
      return {
        res,
        expected: { actor_identity_id: p.identityId },
        changed: async () => (await passwordOf(p.identityId)) !== before,
      };
    },
  },
  {
    pair: 'auth.account_setup/success',
    status: 204,
    run: async (rid) => {
      const row = await one(`INSERT INTO identity.identities (email) VALUES ($1) RETURNING id`, [
        uniqueEmail('setup'),
      ]);
      const token = newOpaqueToken();
      await auth.identity.issueOneTimeToken(row.id, 'account_setup', token.hash, 86400, null);
      const res = await marked(request(app).post('/v1/auth/password/setup'), rid).send({
        token: token.raw,
        password: NEW_PASSWORD,
      });
      return {
        res,
        expected: { actor_identity_id: row.id },
        changed: async () => (await passwordOf(row.id)) !== null,
      };
    },
  },
  {
    pair: 'auth.mfa_enrollment_started/success',
    status: 200,
    run: async (rid) => {
      const admin = await enrolling();
      const res = await marked(webPost(admin.jar, '/v1/auth/mfa/totp/enrollment'), rid).send();
      return {
        res,
        expected: {
          actor_identity_id: admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: admin.membershipId,
        },
        changed: async () =>
          (await count(`SELECT count(*)::int AS n FROM identity.totp_credentials WHERE identity_id = $1`, [
            admin.identityId,
          ])) > 0,
      };
    },
  },
  {
    pair: 'auth.mfa_enrollment_confirmed/success',
    status: 200,
    run: async (rid) => {
      const admin = await enrolling();
      const begin = await webPost(admin.jar, '/v1/auth/mfa/totp/enrollment')
        .set('X-Forwarded-For', clientIp())
        .send();
      const secret = base32Decode(TotpEnrollment.parse(begin.body).secret);
      const res = await marked(webPost(admin.jar, '/v1/auth/mfa/totp/confirm'), rid).send({
        code: totpCode(secret, totpStep()),
      });
      return {
        res,
        expected: {
          actor_identity_id: admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: admin.membershipId,
        },
        changed: async () =>
          Boolean(
            (
              await one(`SELECT confirmed_at FROM identity.totp_credentials WHERE identity_id = $1`, [
                admin.identityId,
              ])
            ).confirmed_at,
          ),
      };
    },
  },
  {
    pair: 'auth.mfa_verify/success',
    status: 200,
    run: async (rid) => {
      const admin = await enrolling();
      const begin = await webPost(admin.jar, '/v1/auth/mfa/totp/enrollment')
        .set('X-Forwarded-For', clientIp())
        .send();
      const secret = base32Decode(TotpEnrollment.parse(begin.body).secret);
      const confirm = await webPost(admin.jar, '/v1/auth/mfa/totp/confirm')
        .set('X-Forwarded-For', clientIp())
        .send({ code: totpCode(secret, totpStep()) });
      expect(confirm.status).toBe(200);
      const login = await post('/v1/auth/login').send({
        email: admin.email,
        password: TEST_PASSWORD,
        audience: 'platform',
      });
      const challenge = cookiesOf(login).get(MFA_CHALLENGE_COOKIE)!;
      const before = await sessionsOf(admin.identityId);
      const res = await marked(request(app).post('/v1/auth/mfa/verify'), rid)
        .set('Cookie', `${MFA_CHALLENGE_COOKIE}=${challenge}`)
        .send({ code: totpCode(secret, totpStep() + 1) });
      return {
        res,
        expected: {
          actor_identity_id: admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: admin.membershipId,
        },
        changed: async () => (await sessionsOf(admin.identityId)) > before,
      };
    },
  },
  // ── pattern A, written by admission (P5.5 step 5); the setup path: nested-writers.test.ts ──────────
  {
    pair: 'auth.invitation_accepted/success',
    status: 204,
    run: async (rid) => {
      const b = await fx.business();
      const p = await person('invitee');
      const issued = await fx.call(b.owner.token, 'post', '/v1/merchant/invitations', {
        email: p.email,
        kind: 'agent',
      });
      expect(issued.status).toBe(201);
      const message = () => email.to(p.email).filter((m) => m.template === 'invitation_accept');
      await vi.waitFor(() => expect(message().length).toBeGreaterThanOrEqual(1));
      const token = new RegExp(`^${TEST_WEB_APP_URL}/accept-invitation#token=([A-Za-z0-9_-]{43})$`, 'm').exec(
        message().at(-1)!.text,
      )![1]!;
      const res = await marked(request(app).post('/v1/auth/invitations/accept'), rid).send({
        token,
        email: p.email,
        password: TEST_PASSWORD,
      });
      const membership = () =>
        one(`SELECT id FROM tenancy.merchant_memberships WHERE identity_id = $1 AND merchant_id = $2`, [
          p.identityId,
          b.merchantId,
        ]);
      const joined = await membership();
      return {
        res,
        expected: {
          merchant_id: b.merchantId,
          actor_identity_id: p.identityId,
          actor_membership_id: joined?.id ?? null,
          target_type: 'invitation',
          target_id: issued.body.invitationId,
        },
        changed: async () => Boolean(await membership()),
      };
    },
  },
  {
    pair: 'merchant.profile_updated/success',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const res = await asOwner(b, 'patch', '/v1/merchant/profile', rid, { name: 'Renamed Coverage Ltd' });
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'merchant', target_id: b.merchantId },
        changed: async () =>
          (await one(`SELECT name FROM tenancy.merchants WHERE id = $1`, [b.merchantId])).name ===
          'Renamed Coverage Ltd',
      };
    },
  },
  {
    pair: 'support.ticket_opened/success',
    status: 201,
    run: async (rid) => {
      const b = await fx.business();
      const res = await marked(
        fx
          .call(b.owner.token, 'post', '/v1/merchant/support/tickets', SUPPORT_TICKET)
          .set('Idempotency-Key', `cov-${randomBytes(8).toString('hex')}`),
        rid,
      );
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'support_ticket', target_id: res.body.id },
        changed: async () =>
          (await count(`SELECT count(*)::int AS n FROM support.tickets WHERE merchant_id = $1`, [
            b.merchantId,
          ])) === 1,
      };
    },
  },
  {
    pair: 'support.message_added/success',
    status: 204,
    run: async (rid) => {
      const { b, id } = await supportTicket();
      const path = `/v1/merchant/support/tickets/${id}/messages`;
      const res = await marked(
        fx
          .call(b.owner.token, 'post', path, { message: 'More' })
          .set('Idempotency-Key', `cov-${randomBytes(8).toString('hex')}`),
        rid,
      );
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'support_ticket', target_id: id },
        changed: async () => (await messagesOf(id)) === 2,
      };
    },
  },
  ...(['message_added', 'ticket_status_changed'] as const).map((what): Case => ({
    pair: `platform.support_${what}/success`,
    status: 204,
    run: async (rid) => {
      const { b, id } = await supportTicket();
      const admin = await fx.platformAdmin();
      const res = await marked(
        what === 'message_added'
          ? fx
              .call(admin.token, 'post', `/v1/platform/support/tickets/${id}/messages`, {
                message: 'Looking',
              })
              .set('Idempotency-Key', `cov-${randomBytes(8).toString('hex')}`)
          : fx.call(admin.token, 'post', `/v1/platform/support/tickets/${id}/status`, { status: 'resolved' }),
        rid,
      );
      return {
        res,
        expected: {
          merchant_id: b.merchantId,
          actor_identity_id: admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: admin.membershipId,
          target_type: 'support_ticket',
          target_id: id,
        },
        changed: async () =>
          what === 'message_added'
            ? (await messagesOf(id)) === 2
            : (await one(`SELECT state FROM support.tickets WHERE id = $1`, [id])).state === 'resolved',
      };
    },
  })),
  ...(['held', 'released'] as const).map((what): Case => ({
    pair: `platform.support_ticket_${what}/success`,
    status: 204,
    run: async (rid) => {
      const { id } = await supportTicket();
      const admin = await fx.platformAdmin();
      const hold = (held: boolean) =>
        fx.call(admin.token, 'post', `/v1/platform/support/tickets/${id}/hold`, {
          held,
          reason: 'A dispute',
        });
      if (what === 'released') expect((await hold(true)).status).toBe(204);
      const res = await marked(hold(what === 'held'), rid);
      return {
        res,
        expected: {
          // no business: its own activity record does not show that it is held
          merchant_id: null,
          actor_identity_id: admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: admin.membershipId,
          target_type: 'support_ticket',
          target_id: id,
        },
        changed: async () =>
          (await one(`SELECT held_at IS NOT NULL AS held FROM support.tickets WHERE id = $1`, [id])).held ===
          (what === 'held'),
      };
    },
  })),
  ...(['announcement_published', 'announcement_updated', 'faq_set'] as const).map((what): Case => ({
    pair: `platform.${what}/success`,
    status: what === 'announcement_updated' ? 204 : 201,
    run: async (rid) => {
      const admin = await fx.platformAdmin();
      const title = `Coverage ${randomBytes(6).toString('hex')}`;
      const publish = () =>
        fx
          .call(admin.token, 'post', '/v1/platform/support/announcements', { title, body: 'Words' })
          .set('Idempotency-Key', `cov-${randomBytes(8).toString('hex')}`);
      const made = what === 'announcement_updated' ? (await publish()).body.id : undefined;
      const res = await marked(
        what === 'announcement_published'
          ? publish()
          : what === 'announcement_updated'
            ? fx.call(admin.token, 'put', `/v1/platform/support/announcements/${made}`, {
                title: `${title} changed`,
                body: 'Words',
                expiresAt: null,
              })
            : fx
                .call(admin.token, 'post', '/v1/platform/support/faqs', {
                  question: title,
                  answer: 'Yes.',
                  position: 1,
                  published: true,
                })
                .set('Idempotency-Key', `cov-${randomBytes(8).toString('hex')}`),
        rid,
      );
      return {
        res,
        expected: {
          merchant_id: null,
          actor_identity_id: admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: admin.membershipId,
          target_type: what === 'faq_set' ? 'faq' : 'announcement',
          target_id: made ?? res.body.id,
        },
        changed: async () =>
          (await count(
            what === 'faq_set'
              ? `SELECT count(*)::int AS n FROM support.faqs WHERE question = $1`
              : `SELECT count(*)::int AS n FROM support.announcements WHERE title = $1`,
            [what === 'announcement_updated' ? `${title} changed` : title],
          )) === 1,
      };
    },
  })),
  ...(['branch', 'role'] as const).flatMap((item): Case[] => {
    const table = item === 'branch' ? 'branches' : 'roles';
    const idOf = (b: Awaited<ReturnType<typeof fx.business>>) => (item === 'branch' ? b.branchId : b.roleId);
    return [
      {
        pair: `merchant.${item}_created/success`,
        status: 201,
        run: async (rid) => {
          const b = await fx.business();
          const name = `New ${item} ${randomBytes(3).toString('hex')}`;
          const res = await asOwner(b, 'post', `/v1/merchant/${table}`, rid, { name });
          return {
            res,
            expected: { ...ownerActor(b), target_type: item, target_id: res.body[`${item}Id`] ?? null },
            changed: async () =>
              (await count(
                `SELECT count(*)::int AS n FROM tenancy.${table} WHERE merchant_id = $1 AND name = $2`,
                [b.merchantId, name],
              )) > 0,
          };
        },
      },
      {
        pair: `merchant.${item}_updated/success`,
        status: 200,
        run: async (rid) => {
          const b = await fx.business();
          const name = `Renamed ${item} ${randomBytes(3).toString('hex')}`;
          const res = await asOwner(b, 'patch', `/v1/merchant/${table}/${idOf(b)}`, rid, { name });
          return {
            res,
            expected: { ...ownerActor(b), target_type: item, target_id: idOf(b) },
            changed: async () =>
              (await one(`SELECT name FROM tenancy.${table} WHERE id = $1`, [idOf(b)])).name === name,
          };
        },
      },
    ];
  }),
  {
    pair: 'merchant.role_permissions_set/success',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const res = await asOwner(b, 'put', `/v1/merchant/roles/${b.roleId}/permissions`, rid, {
        permissions: ['merchant.branches.read'],
      });
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'role', target_id: b.roleId },
        changed: async () =>
          (await count(`SELECT count(*)::int AS n FROM tenancy.role_permissions WHERE role_id = $1`, [
            b.roleId,
          ])) === 1,
      };
    },
  },
  {
    pair: 'merchant.member_assigned/success',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const staff = await fx.member(b, 'staff');
      const role = await one(
        `INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, 'Supervisor') RETURNING id`,
        [b.merchantId],
      );
      const res = await asOwner(b, 'post', `/v1/merchant/members/${staff.membershipId}/assignment`, rid, {
        roleId: role.id,
        branchId: null,
      });
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'membership', target_id: staff.membershipId },
        changed: async () =>
          (await one(`SELECT role_id FROM tenancy.merchant_memberships WHERE id = $1`, [staff.membershipId]))
            .role_id === role.id,
      };
    },
  },
  ...(['deactivate', 'reactivate'] as const).map((action): Case => ({
    pair: `merchant.member_${action}d/success`,
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const staff = await fx.member(b, 'staff');
      if (action === 'reactivate') {
        await owner.query(
          `UPDATE tenancy.merchant_memberships SET status = 'deactivated', deactivated_at = now() WHERE id = $1`,
          [staff.membershipId],
        );
      }
      const res = await asOwner(b, 'post', `/v1/merchant/members/${staff.membershipId}/${action}`, rid);
      const want = action === 'deactivate' ? 'deactivated' : 'active';
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'membership', target_id: staff.membershipId },
        changed: async () =>
          (await one(`SELECT status FROM tenancy.merchant_memberships WHERE id = $1`, [staff.membershipId]))
            .status === want,
      };
    },
  })),
  {
    pair: 'merchant.invitation_issued/success',
    status: 201,
    run: async (rid) => {
      const b = await fx.business();
      const address = uniqueEmail('invited');
      const res = await asOwner(b, 'post', '/v1/merchant/invitations', rid, {
        email: address,
        kind: 'agent',
      });
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'invitation', target_id: res.body.invitationId ?? null },
        changed: async () =>
          (await count(
            `SELECT count(*)::int AS n FROM tenancy.invitations WHERE merchant_id = $1 AND email = $2`,
            [b.merchantId, address],
          )) > 0,
      };
    },
  },
  {
    pair: 'merchant.invitation_revoked/success',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const issued = await fx.call(b.owner.token, 'post', '/v1/merchant/invitations', {
        email: uniqueEmail('revoked'),
        kind: 'agent',
      });
      const id = issued.body.invitationId as string;
      const res = await asOwner(b, 'post', `/v1/merchant/invitations/${id}/revoke`, rid);
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'invitation', target_id: id },
        changed: async () =>
          Boolean((await one(`SELECT revoked_at FROM tenancy.invitations WHERE id = $1`, [id])).revoked_at),
      };
    },
  },
  ...(['deactivate', 'reactivate'] as const).map((action): Case => ({
    pair: `platform.merchant_${action}d/success`,
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const admin = await fx.platformAdmin();
      if (action === 'reactivate') {
        await owner.query(
          `UPDATE tenancy.merchants SET status = 'deactivated', deactivated_at = now(), deactivation_reason = 'coverage' WHERE id = $1`,
          [b.merchantId],
        );
      }
      const res = await fx
        .call(
          admin.token,
          'post',
          `/v1/platform/merchants/${b.merchantId}/${action}`,
          action === 'deactivate' ? { reason: 'coverage' } : undefined,
        )
        .set('X-Request-ID', rid);
      const want = action === 'deactivate' ? 'deactivated' : 'active';
      return {
        res,
        expected: {
          merchant_id: b.merchantId,
          actor_identity_id: admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: admin.membershipId,
          target_type: 'merchant',
          target_id: b.merchantId,
        },
        changed: async () =>
          (await one(`SELECT status FROM tenancy.merchants WHERE id = $1`, [b.merchantId])).status === want,
      };
    },
  })),
  {
    pair: 'platform.ownership_transferred/success',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const staff = await fx.member(b, 'staff');
      const admin = await fx.platformAdmin();
      const res = await fx
        .call(admin.token, 'post', `/v1/platform/merchants/${b.merchantId}/transfer-ownership`, {
          newOwnerMembershipId: staff.membershipId,
          formerOwnerRoleId: b.roleId,
          deactivateFormerOwner: false,
        })
        .set('X-Request-ID', rid);
      return {
        res,
        expected: {
          merchant_id: b.merchantId,
          actor_identity_id: admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: admin.membershipId,
          target_type: 'merchant',
          target_id: b.merchantId,
        },
        changed: async () =>
          (await one(`SELECT kind FROM tenancy.merchant_memberships WHERE id = $1`, [staff.membershipId]))
            .kind === 'owner',
      };
    },
  },
  // P5.7: the platform team (#30, #31, #32, #37) — the super admin's changes, each recorded by its function
  {
    pair: 'platform.staff_created/success',
    status: 201,
    run: async (rid) => {
      const admin = await fx.platformAdmin();
      const staffEmail = uniqueEmail('cov-staff');
      const res = await fx
        .call(admin.token, 'post', '/v1/platform/staff', { email: staffEmail, role: 'support' })
        .set('X-Request-ID', rid);
      return {
        res,
        expected: {
          merchant_id: null,
          actor_identity_id: admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: admin.membershipId,
          target_type: 'platform_membership',
          target_id: res.body.platformMembershipId,
        },
        changed: async () =>
          (await count(`SELECT count(*)::int AS n FROM identity.identities WHERE email = $1`, [
            staffEmail,
          ])) === 1,
      };
    },
  },
  ...(['deactivate', 'reactivate'] as const).map((action): Case => ({
    pair: `platform.staff_${action}d/success`,
    status: 200,
    run: async (rid) => {
      const admin = await fx.platformAdmin();
      const member = await fx.platformAdmin('support');
      if (action === 'reactivate') {
        await owner.query(
          `UPDATE identity.platform_memberships SET status = 'deactivated', deactivated_at = now() WHERE id = $1`,
          [member.membershipId],
        );
      }
      const res = await fx
        .call(admin.token, 'post', `/v1/platform/staff/${member.membershipId}/${action}`)
        .set('X-Request-ID', rid);
      const want = action === 'deactivate' ? 'deactivated' : 'active';
      return {
        res,
        expected: {
          merchant_id: null,
          actor_identity_id: admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: admin.membershipId,
          target_type: 'platform_membership',
          target_id: member.membershipId,
        },
        changed: async () =>
          (await one(`SELECT status FROM identity.platform_memberships WHERE id = $1`, [member.membershipId]))
            .status === want,
      };
    },
  })),
  ...(['platform.grants_set/success', 'platform.grants_edited/success'] as const).map((pair): Case => ({
    pair,
    status: 200,
    run: async (rid) => {
      const admin = await fx.platformAdmin();
      const member = await fx.platformAdmin('support');
      const res = await fx
        .call(
          admin.token,
          'put',
          `/v1/platform/staff/${member.membershipId}/permissions${pair === 'platform.grants_edited/success' ? '/editor' : ''}`,
          {
            permissions: ['platform.merchants.read'],
            ...(pair === 'platform.grants_edited/success' ? { expectedPermissions: [] } : {}),
          },
        )
        .set('X-Request-ID', rid);
      return {
        res,
        expected: {
          merchant_id: null,
          actor_identity_id: admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: admin.membershipId,
          target_type: 'platform_membership',
          target_id: member.membershipId,
        },
        changed: async () =>
          (await count(
            `SELECT count(*)::int AS n FROM identity.platform_membership_grants WHERE platform_membership_id = $1`,
            [member.membershipId],
          )) === 1,
      };
    },
  })),
  // P6: the ledger's commands (pattern A: ledger.create_account, post_manual_entry, reverse_entry)
  {
    pair: 'ledger.account_created/success',
    status: 201,
    run: async (rid) => {
      const b = await fx.business();
      const code = `9${String(randomBytes(3).readUIntBE(0, 3) % 100000).padStart(5, '0')}`;
      const res = await asOwner(b, 'post', '/v1/merchant/ledger/accounts', rid, {
        code,
        name: 'Coverage account',
        type: 'expense',
      });
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'ledger_account', target_id: res.body.accountId ?? null },
        changed: async () =>
          (await count(
            `SELECT count(*)::int AS n FROM ledger.accounts WHERE merchant_id = $1 AND code = $2`,
            [b.merchantId, code],
          )) === 1,
      };
    },
  },
  {
    pair: 'ledger.account_updated/success',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const code = `9${String(randomBytes(3).readUIntBE(0, 3) % 100000).padStart(5, '0')}`;
      const created = await asOwner(b, 'post', '/v1/merchant/ledger/accounts', markerRequestId('cov-setup'), {
        code,
        name: 'Coverage account',
        type: 'expense',
      });
      const accountId = created.body.accountId as string;
      const res = await asOwner(b, 'patch', `/v1/merchant/ledger/accounts/${accountId}`, rid, {
        name: 'Renamed coverage account',
      });
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'ledger_account', target_id: accountId },
        changed: async () =>
          (await one(`SELECT name FROM ledger.accounts WHERE id = $1`, [accountId])).name ===
          'Renamed coverage account',
      };
    },
  },
  {
    pair: 'ledger.period_closed/success',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const l = await ledgerResources(owner, b.merchantId);
      const month = lagosMonth(1);
      // An entry dated last month makes it the month to close.
      await asOwner(b, 'post', '/v1/merchant/ledger/entries', markerRequestId('cov-setup'), {
        ...ledgerBodies.postJournalEntry(l),
        effectiveDate: `${month}-01`,
      }).set('Idempotency-Key', `cov-${randomBytes(8).toString('hex')}`);
      const res = await asOwner(b, 'post', '/v1/merchant/ledger/period-closes', rid, { month });
      const ledgerId = (await one(`SELECT id FROM ledger.ledgers WHERE merchant_id = $1`, [b.merchantId]))
        .id as string;
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'ledger', target_id: ledgerId },
        changed: async () =>
          (await one(`SELECT closed_through FROM ledger.ledgers WHERE id = $1`, [ledgerId]))
            .closed_through !== null,
      };
    },
  },
  ...(
    [
      'confirmation.requested',
      'confirmation.withdrawn',
      'confirmation.confirmed',
      'ledger.period_reopened',
    ] as const
  ).map((action): Case => ({
    pair: `${action}/success`,
    status: action === 'confirmation.requested' ? 201 : 200,
    run: async (rid) => {
      const b = await fx.business();
      const month = await closedMonth(b);
      const ask = (r: string) =>
        asOwner(b, 'post', '/v1/merchant/ledger/period-reopen-requests', r, {
          month,
          reason: 'A receipt was missed',
        }).set('Idempotency-Key', `cov-${randomBytes(8).toString('hex')}`);
      const asked =
        action === 'confirmation.requested' ? null : (await ask(markerRequestId('cov-setup'))).body;
      const path = `/v1/merchant/ledger/period-reopen-requests/${asked?.confirmationId}`;
      // With nobody else in the business, the owner confirms alone.
      const res =
        action === 'confirmation.requested'
          ? await ask(rid)
          : action === 'confirmation.withdrawn'
            ? await asOwner(b, 'post', `${path}/withdrawal`, rid)
            : await asOwner(b, 'post', `${path}/confirmation`, rid).set(
                'Idempotency-Key',
                `cov-${randomBytes(8).toString('hex')}`,
              );
      const ledgerId = (await one(`SELECT id FROM ledger.ledgers WHERE merchant_id = $1`, [b.merchantId]))
        .id as string;
      const requestId = (asked ?? res.body).confirmationId ?? null;
      return {
        res,
        expected: {
          ...ownerActor(b),
          ...(action === 'ledger.period_reopened'
            ? { target_type: 'ledger', target_id: ledgerId }
            : { target_type: 'confirmation_request', target_id: requestId }),
        },
        changed: async () => {
          const row = await one(
            // The ledger fixture leaves a request of its own about another month.
            `SELECT (SELECT status FROM tenancy.confirmation_requests
                      WHERE merchant_id = $1 AND subject_id = $3) AS status,
                      (SELECT closed_through IS NOT NULL FROM ledger.ledgers WHERE id = $2) AS still_closed`,
            [b.merchantId, ledgerId, month],
          );
          if (action === 'confirmation.requested') return row.status === 'waiting';
          if (action === 'confirmation.withdrawn') return row.status === 'withdrawn';
          // A month before the books' first: reopening it moves closed_through back a month, never to none.
          return row.status === 'confirmed' && (await closedMonthOf(ledgerId)) !== month;
        },
      };
    },
  })),
  ...(['posted', 'reversed'] as const).map((step): Case => ({
    pair: step === 'posted' ? 'ledger.manual_entry_posted/success' : 'ledger.entry_reversed/success',
    status: 201,
    run: async (rid) => {
      const b = await fx.business();
      const l = await ledgerResources(owner, b.merchantId);
      const entry = (r: string) =>
        asOwner(b, 'post', '/v1/merchant/ledger/entries', r, ledgerBodies.postJournalEntry(l)).set(
          'Idempotency-Key',
          `cov-${randomBytes(8).toString('hex')}`,
        );
      const manual = step === 'reversed' ? (await entry(markerRequestId('cov-setup'))).body.entryId : null;
      const res =
        step === 'posted'
          ? await entry(rid)
          : await asOwner(b, 'post', `/v1/merchant/ledger/entries/${manual}/reversal`, rid, {}).set(
              'Idempotency-Key',
              `cov-${randomBytes(8).toString('hex')}`,
            );
      return {
        res,
        expected: {
          ...ownerActor(b),
          target_type: 'ledger_entry',
          target_id: step === 'posted' ? (res.body.entryId ?? null) : manual,
        },
        changed: async () =>
          step === 'posted'
            ? (await count(
                `SELECT count(*)::int AS n FROM ledger.journal_entries WHERE merchant_id = $1 AND entry_type = 'manual'`,
                [b.merchantId],
              )) === 1
            : (await count(
                `SELECT count(*)::int AS n FROM ledger.journal_entries WHERE reverses_entry_id = $1`,
                [manual],
              )) === 1,
      };
    },
  })),
  // P7: the customers' commands (pattern A: each its own customers.* function)
  {
    pair: 'customer.created/success',
    status: 201,
    run: async (rid) => {
      const b = await fx.business();
      const phone = uniquePhone();
      const res = await asOwner(b, 'post', '/v1/merchant/customers', rid, {
        branchId: b.branchId,
        fullName: 'Coverage customer',
        phone,
      });
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'customer', target_id: res.body.customerId ?? null },
        changed: async () =>
          (await count(
            `SELECT count(*)::int AS n FROM customers.customers WHERE merchant_id = $1 AND phone = $2`,
            [b.merchantId, phone],
          )) === 1,
      };
    },
  },
  {
    pair: 'customer.updated/success',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const customerId = await customerOf(owner, b.merchantId, b.branchId);
      const res = await asOwner(b, 'patch', `/v1/merchant/customers/${customerId}`, rid, {
        nickname: 'Covered',
      });
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'customer', target_id: customerId },
        changed: async () =>
          (await one(`SELECT nickname FROM customers.customers WHERE id = $1`, [customerId])).nickname ===
          'Covered',
      };
    },
  },
  ...(['deactivated', 'reactivated'] as const).map((step): Case => ({
    pair: `customer.${step}/success`,
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const customerId = await customerOf(owner, b.merchantId, b.branchId);
      if (step === 'reactivated')
        await owner.query(
          `UPDATE customers.customers SET status = 'deactivated', deactivated_at = now() WHERE id = $1`,
          [customerId],
        );
      const action = step === 'deactivated' ? 'deactivate' : 'reactivate';
      const res = await asOwner(b, 'post', `/v1/merchant/customers/${customerId}/${action}`, rid);
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'customer', target_id: customerId },
        changed: async () =>
          (await one(`SELECT status FROM customers.customers WHERE id = $1`, [customerId])).status ===
          (step === 'deactivated' ? 'deactivated' : 'active'),
      };
    },
  })),
  {
    pair: 'customer.agent_assigned/success',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const agent = await fx.member(b, 'agent');
      const customerId = await customerOf(owner, b.merchantId, b.branchId);
      const res = await asOwner(b, 'put', `/v1/merchant/customers/${customerId}/agent`, rid, {
        agentMembershipId: agent.membershipId,
      });
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'customer', target_id: customerId },
        changed: async () =>
          (await count(
            `SELECT count(*)::int AS n FROM customers.assignments WHERE customer_id = $1 AND ended_at IS NULL`,
            [customerId],
          )) === 1,
      };
    },
  },
  {
    pair: 'customer.app_invited/success',
    status: 202,
    run: async (rid) => {
      const b = await fx.business();
      const customerId = await customerOf(owner, b.merchantId, b.branchId);
      await owner.query(`UPDATE customers.customers SET email = $2 WHERE id = $1`, [
        customerId,
        uniqueEmail('cov-saver'),
      ]);
      const res = await asOwner(b, 'post', `/v1/merchant/customers/${customerId}/app-invitation`, rid);
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'customer', target_id: customerId },
        changed: async () =>
          (await count(`SELECT count(*)::int AS n FROM customers.app_invitations WHERE customer_id = $1`, [
            customerId,
          ])) === 1,
      };
    },
  },
  {
    pair: 'customer.app_access_accepted/success',
    status: 204,
    run: async (rid) => {
      const b = await fx.business();
      const customerId = await customerOf(owner, b.merchantId, b.branchId);
      const address = uniqueEmail('cov-accept');
      await owner.query(`UPDATE customers.customers SET email = $2 WHERE id = $1`, [customerId, address]);
      const token = newOpaqueToken();
      const issued = await owner.query(
        `SELECT outcome FROM customers.issue_app_invitation($1, $2, $3, 3600, NULL, NULL, NULL)`,
        [b.owner.sessionId, customerId, token.hash],
      );
      expect(issued.rows[0].outcome).toBe('ok');
      const identityId = (await one(`SELECT id FROM identity.identities WHERE email = $1`, [address])).id;
      const res = await marked(request(app).post('/v1/auth/customer/invitation/accept'), rid).send({
        token: token.raw,
        email: address,
        password: NEW_PASSWORD,
      });
      return {
        res,
        expected: {
          merchant_id: b.merchantId,
          actor_identity_id: identityId,
          actor_audience: null,
          actor_membership_id: null,
          target_type: 'customer',
          target_id: customerId,
        },
        changed: async () =>
          (await one(`SELECT identity_id FROM customers.customers WHERE id = $1`, [customerId]))
            .identity_id === identityId,
      };
    },
  },
  {
    pair: 'customer.anonymised/success',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const customerId = await customerOf(owner, b.merchantId, b.branchId);
      const res = await asOwner(b, 'post', `/v1/merchant/customers/${customerId}/anonymisation`, rid);
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'customer', target_id: customerId },
        changed: async () =>
          (await one(`SELECT status FROM customers.customers WHERE id = $1`, [customerId])).status ===
          'anonymised',
      };
    },
  },
  // ── payments (P9): pattern A ─────────────────────────────────────────────────────────────────
  {
    pair: 'payments.receipt_classified/success',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const p = await paymentResources(owner, b.merchantId);
      const res = await asOwner(
        b,
        'post',
        `/v1/merchant/wallet/receipts/${p.openReceiptId}/classification`,
        rid,
        {
          accountId: p.capitalId,
        },
      );
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'payments_receipt', target_id: p.openReceiptId },
        changed: async () =>
          (await one(`SELECT classified_at FROM payments.receipts WHERE id = $1`, [p.openReceiptId]))
            .classified_at !== null,
      };
    },
  },
  {
    pair: 'payments.unmatched_resolved/success',
    audience: 'platform',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const admin = await fx.platformAdmin();
      const p = await paymentResources(owner, b.merchantId);
      const res = await fx
        .call(admin.token, 'post', `/v1/platform/payments/unmatched/${p.transactionId}/resolution`, {
          resolution: 'dismissed',
          note: 'Coverage',
        })
        .set('X-Request-ID', rid);
      return {
        res,
        expected: {
          merchant_id: null,
          actor_identity_id: admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: admin.membershipId,
          target_type: 'provider_transaction',
          target_id: p.transactionId,
        },
        changed: async () =>
          (await one(`SELECT matched FROM payments.provider_transactions WHERE id = $1`, [p.transactionId]))
            .matched === 'resolved',
      };
    },
  },
  {
    pair: 'payments.finding_resolved/success',
    audience: 'platform',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const admin = await fx.platformAdmin();
      const p = await paymentResources(owner, b.merchantId);
      const res = await fx
        .call(admin.token, 'post', `/v1/platform/payments/findings/${p.findingId}/resolution`, {
          note: 'Coverage',
        })
        .set('X-Request-ID', rid);
      return {
        res,
        expected: {
          merchant_id: null,
          actor_identity_id: admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: admin.membershipId,
          target_type: 'reconciliation_finding',
          target_id: p.findingId,
        },
        changed: async () =>
          (await one(`SELECT status FROM payments.reconciliation_findings WHERE id = $1`, [p.findingId]))
            .status === 'resolved',
      };
    },
  },
  // ── billing (P10): pattern A, each command's definer function ────────────────────────────────
  {
    pair: 'billing.price_set/success',
    audience: 'platform',
    status: 201,
    run: async (rid) => {
      const admin = await fx.platformAdmin();
      // A date no other case uses: one price for a band and a date.
      const { d } = await one(`SELECT (util.wat_date() + 40 + floor(random() * 30000)::int)::text AS d`, []);
      const res = await fx
        .call(admin.token, 'post', '/v1/platform/billing/plans', {
          minAgents: 1,
          maxAgents: 3,
          priceMinor: '600000',
          effectiveFrom: d,
        })
        .set('X-Request-ID', rid);
      const planId = (res.body as { planId?: string }).planId;
      return {
        res,
        expected: {
          merchant_id: null,
          actor_identity_id: admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: admin.membershipId,
          target_type: 'billing_plan',
          ...(planId ? { target_id: planId } : {}),
        },
        changed: async () =>
          (await count(`SELECT count(*)::int AS n FROM billing.plans WHERE effective_from = $1`, [d])) === 1,
      };
    },
  },
  {
    pair: 'billing.subscription_started/success',
    audience: 'platform',
    status: 201,
    run: async (rid) => {
      const b = await fx.business();
      const admin = await fx.platformAdmin();
      const res = await fx
        .call(admin.token, 'post', '/v1/platform/billing/subscriptions', { merchantId: b.merchantId })
        .set('X-Request-ID', rid);
      const subscriptionId = (res.body as { subscriptionId?: string }).subscriptionId;
      return {
        res,
        expected: {
          merchant_id: b.merchantId,
          actor_identity_id: admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: admin.membershipId,
          target_type: 'billing_subscription',
          ...(subscriptionId ? { target_id: subscriptionId } : {}),
        },
        changed: async () =>
          (await count(`SELECT count(*)::int AS n FROM billing.subscriptions WHERE merchant_id = $1`, [
            b.merchantId,
          ])) === 1,
      };
    },
  },
  {
    pair: 'billing.custom_price_set/success',
    audience: 'platform',
    status: 204,
    run: async (rid) => {
      const b = await fx.business();
      const admin = await fx.platformAdmin();
      await billingSubscription(admin.token, b.merchantId);
      const res = await fx
        .call(admin.token, 'put', `/v1/platform/billing/subscriptions/${b.merchantId}/custom-price`, {
          priceMinor: '9000000',
        })
        .set('X-Request-ID', rid);
      const { id } = await one(`SELECT id FROM billing.subscriptions WHERE merchant_id = $1`, [b.merchantId]);
      return {
        res,
        expected: {
          merchant_id: b.merchantId,
          actor_identity_id: admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: admin.membershipId,
          target_type: 'billing_subscription',
          target_id: id,
        },
        changed: async () =>
          (await count(
            `SELECT count(*)::int AS n FROM billing.custom_prices WHERE subscription_id = $1 AND price_minor = 9000000`,
            [id],
          )) === 1,
      };
    },
  },
  {
    pair: 'billing.invoice_issued/success',
    audience: 'platform',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const admin = await fx.platformAdmin();
      // Whatever else is due is issued first, so the marked request issues this business's invoice alone.
      const res = await withIssuing(owner, async () => {
        await fx.call(admin.token, 'post', '/v1/platform/billing/invoices/issue').expect(200);
        await billingSubscription(admin.token, b.merchantId);
        await owner.query(
          `UPDATE billing.subscriptions SET next_invoice_on = util.wat_date() WHERE merchant_id = $1`,
          [b.merchantId],
        );
        return await fx
          .call(admin.token, 'post', '/v1/platform/billing/invoices/issue')
          .set('X-Request-ID', rid);
      });
      const invoice = await one(`SELECT id FROM billing.invoices WHERE merchant_id = $1`, [b.merchantId]);
      return {
        res,
        expected: {
          merchant_id: b.merchantId,
          actor_identity_id: admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: admin.membershipId,
          target_type: 'billing_invoice',
          ...(invoice ? { target_id: invoice.id } : {}),
        },
        changed: async () =>
          (await count(`SELECT count(*)::int AS n FROM billing.invoices WHERE merchant_id = $1`, [
            b.merchantId,
          ])) === 1,
      };
    },
  },
  {
    pair: 'billing.payment_submitted/success',
    status: 201,
    run: async (rid) => {
      const b = await invoicedBusiness();
      const res = await asOwner(b, 'post', '/v1/merchant/subscription/payments', rid, claimOf(b)).set(
        'Idempotency-Key',
        rid,
      );
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'billing_payment', target_id: res.body.paymentId ?? null },
        changed: () => paymentIs(b.invoiceId, 'pending'),
      };
    },
  },
  ...(['confirmed', 'rejected'] as const).map((decision) => ({
    pair: `billing.payment_${decision}/success` as const,
    status: 204,
    run: async (rid: string) => {
      const b = await invoicedBusiness();
      const claimed = await asOwner(
        b,
        'post',
        '/v1/merchant/subscription/payments',
        `${rid}-claim`,
        claimOf(b),
      )
        .set('Idempotency-Key', `${rid}-claim`)
        .expect(201);
      const paymentId = claimed.body.paymentId as string;
      const action = decision === 'confirmed' ? 'confirm' : 'reject';
      const request = fx
        .call(b.admin.token, 'post', `/v1/platform/billing/payments/${paymentId}/${action}`)
        .set('X-Request-ID', rid);
      const res = await (decision === 'rejected' ? request.send({ reason: 'Not received' }) : request);
      return {
        res,
        expected: {
          merchant_id: b.merchantId,
          actor_identity_id: b.admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: b.admin.membershipId,
          target_type: 'billing_payment',
          target_id: paymentId,
        },
        changed: () => paymentIs(b.invoiceId, decision),
      };
    },
  })),
  {
    pair: 'billing.notice_resent/success',
    status: 204,
    run: async (rid) => {
      const b = await invoicedBusiness();
      await owner.query(
        `INSERT INTO billing.queued_notices (merchant_id, kind, subject_id) VALUES ($1, 'invoice_issued', $2)`,
        [b.merchantId, b.invoiceId],
      );
      await owner.query(
        `INSERT INTO billing.notice_deliveries (merchant_id, invoice_id, outcome) VALUES ($1, $2, 'failed')`,
        [b.merchantId, b.invoiceId],
      );
      const res = await fx
        .call(b.admin.token, 'post', `/v1/platform/billing/invoices/${b.invoiceId}/notice-resends`)
        .set('X-Request-ID', rid);
      return {
        res,
        expected: {
          merchant_id: b.merchantId,
          actor_identity_id: b.admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: b.admin.membershipId,
          target_type: 'billing_invoice',
          target_id: b.invoiceId,
        },
        changed: async () =>
          (await count(`SELECT count(*)::int AS n FROM billing.notice_resends WHERE invoice_id = $1`, [
            b.invoiceId,
          ])) === 1,
      };
    },
  },
  {
    pair: 'billing.cancellation_requested/success',
    status: 201,
    run: async (rid) => {
      const b = await invoicedBusiness();
      const res = await fx
        .call(b.admin.token, 'post', `/v1/platform/billing/invoices/${b.invoiceId}/cancellations`, {
          reason: 'Issued twice',
        })
        .set('X-Request-ID', rid);
      return {
        res,
        expected: {
          merchant_id: b.merchantId,
          actor_identity_id: b.admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: b.admin.membershipId,
          target_type: 'billing_invoice',
          target_id: b.invoiceId,
        },
        changed: () => cancellationIs(b.invoiceId, 'requested'),
      };
    },
  },
  ...(['confirmed', 'declined'] as const).map((decision) => ({
    pair:
      decision === 'confirmed'
        ? ('billing.invoice_cancelled/success' as const)
        : ('billing.cancellation_declined/success' as const),
    status: 204,
    run: async (rid: string) => {
      const b = await invoicedBusiness();
      const second = await fx.platformAdmin();
      const asked = await fx
        .call(b.admin.token, 'post', `/v1/platform/billing/invoices/${b.invoiceId}/cancellations`, {
          reason: 'Issued twice',
        })
        .expect(201);
      const action = decision === 'confirmed' ? 'confirm' : 'decline';
      const res = await fx
        .call(
          second.token,
          'post',
          `/v1/platform/billing/cancellations/${asked.body.cancellationId}/${action}`,
        )
        .set('X-Request-ID', rid);
      return {
        res,
        expected: {
          merchant_id: b.merchantId,
          actor_identity_id: second.identityId,
          actor_audience: 'platform',
          actor_membership_id: second.membershipId,
          target_type: 'billing_invoice',
          target_id: b.invoiceId,
        },
        changed: () => cancellationIs(b.invoiceId, decision),
      };
    },
  })),
  {
    pair: 'billing.restored/success',
    status: 204,
    run: async (rid) => {
      const b = await invoicedBusiness();
      const claimed = await asOwner(
        b,
        'post',
        '/v1/merchant/subscription/payments',
        `${rid}-claim`,
        claimOf(b),
      )
        .set('Idempotency-Key', `${rid}-claim`)
        .expect(201);
      // Restricted, as the scheduler leaves a business whose invoice is overdue.
      await owner.query(`UPDATE billing.subscriptions SET status = 'suspended' WHERE merchant_id = $1`, [
        b.merchantId,
      ]);
      const res = await fx
        .call(b.admin.token, 'post', `/v1/platform/billing/payments/${claimed.body.paymentId}/confirm`)
        .set('X-Request-ID', rid);
      return {
        res,
        expected: {
          merchant_id: b.merchantId,
          actor_identity_id: b.admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: b.admin.membershipId,
          target_type: 'billing_invoice',
          target_id: b.invoiceId,
        },
        changed: async () =>
          (await one(`SELECT status FROM billing.subscriptions WHERE merchant_id = $1`, [b.merchantId]))
            .status === 'active',
      };
    },
  },
  {
    pair: 'platform.dead_event_requeued/success',
    status: 204,
    run: async (rid: string) => {
      const b = await invoicedBusiness();
      // a dead event of this business, as the relay would have left it
      const { id } = await one(
        `INSERT INTO jobs.outbox_events (event_name, schema_version, merchant_id, subject_ref, sequence, dedupe_key,
                                         occurred_on, payload, state, attempts, error_code, terminal_at, created_epoch)
         SELECT name, schema_version, $1::uuid, 'coverage-subject', 1, 'coverage-' || $2::text, '2026-12-23', '{}',
                'dead', 6, 'render_failed', now(), 1
           FROM jobs.event_types WHERE scope = 'tenant' ORDER BY name LIMIT 1
         RETURNING id`,
        [b.merchantId, rid],
      );
      await owner.query(`SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state))`);
      const res = await fx
        .call(b.admin.token, 'post', `/v1/platform/jobs/dead-events/${id}/requeue`)
        .set('X-Request-ID', rid)
        .send({ reason: 'The rule is fixed' });
      return {
        res,
        expected: {
          merchant_id: b.merchantId,
          actor_identity_id: b.admin.identityId,
          actor_audience: 'platform',
          actor_membership_id: b.admin.membershipId,
          target_type: 'outbox_event',
          target_id: id,
        },
        changed: async () => {
          const done =
            (await count(
              `SELECT count(*)::int AS n FROM jobs.outbox_events WHERE id = $1 AND state = 'pending'`,
              [id],
            )) === 1;
          // the database is shared with other suites: leave no event behind
          await owner.query(`DELETE FROM jobs.outbox_events WHERE id = $1`, [id]);
          return done;
        },
      };
    },
  },
  // ── loans (P11): pattern A, each command's definer function ──────────────────────────────────
  // A default, its correction, a write-off and its reversal: the owner is the only one who may, so acts alone.
  ...(
    [
      'loans.loan_defaulted',
      'loans.default_corrected',
      'loans.loan_written_off',
      'loans.write_off_reversed',
    ] as const
  ).map((identifier): Case => ({
    pair: `${identifier}/success`,
    status: 200,
    run: async (rid) => {
      const { b, loanId } = await loanWaiting(true);
      const send = (path: string, id: string, body?: object) =>
        asOwner(b, 'post', path, id, body).set('Idempotency-Key', `cov-${randomBytes(8).toString('hex')}`);
      const setUp = (path: string, body?: object) => send(path, markerRequestId('cov-setup'), body);
      const reason = { reason: 'Nothing paid for months' };
      const loan = `/v1/merchant/loans/${loanId}`;
      const mark = { reasonCode: 'missed_repayments', ...reason };
      await setUp(`${loan}/disbursement`);
      let res;
      if (identifier === 'loans.loan_defaulted') {
        res = await send(`${loan}/default`, rid, mark);
      } else if (identifier === 'loans.default_corrected') {
        await setUp(`${loan}/default`, mark);
        res = await send(`${loan}/default-correction`, rid, {
          reasonCode: 'marked_in_error',
          reason: 'Marked on the wrong loan',
        });
      } else {
        const asked = await setUp(`${loan}/write-off-requests`, reason);
        const confirmation = `/v1/merchant/loan-write-off-requests/${asked.body.confirmationId}/confirmation`;
        if (identifier === 'loans.loan_written_off') {
          res = await send(confirmation, rid);
        } else {
          await setUp(confirmation);
          const back = await setUp(`${loan}/write-off-reversal-requests`, {
            reason: 'They are paying again',
          });
          res = await send(
            `/v1/merchant/loan-write-off-reversal-requests/${back.body.confirmationId}/confirmation`,
            rid,
          );
        }
      }
      const after = {
        'loans.loan_defaulted': 'defaulted',
        'loans.default_corrected': 'active',
        'loans.loan_written_off': 'written_off',
        'loans.write_off_reversed': 'active',
      }[identifier];
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'loan', target_id: loanId },
        changed: async () =>
          (await one(`SELECT status FROM loans.loans WHERE id = $1`, [loanId])).status === after,
      };
    },
  })),
  ...(['recorded', 'reversed'] as const).map((step): Case => ({
    pair: `loans.repayment_${step}/success`,
    status: step === 'recorded' ? 201 : 200,
    run: async (rid) => {
      const { b, loanId } = await loanWaiting(true);
      const send = (path: string, id: string, body?: object) =>
        asOwner(b, 'post', path, id, body).set('Idempotency-Key', `cov-${randomBytes(8).toString('hex')}`);
      const setUp = (path: string, body?: object) => send(path, markerRequestId('cov-setup'), body);
      await setUp(`/v1/merchant/loans/${loanId}/disbursement`);
      const repayment = { amountMinor: '1000', source: 'cash' };
      let res;
      if (step === 'recorded') {
        res = await send(`/v1/merchant/loans/${loanId}/repayments`, rid, repayment);
      } else {
        const made = await setUp(`/v1/merchant/loans/${loanId}/repayments`, repayment);
        const asked = await setUp(`/v1/merchant/loans/${loanId}/repayment-reversal-requests`, {
          repaymentId: made.body.repaymentId as string,
          reason: 'Recorded twice',
        });
        res = await send(
          `/v1/merchant/loan-repayment-reversal-requests/${asked.body.confirmationId}/confirmation`,
          rid,
        );
      }
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'loan', target_id: loanId },
        changed: async () =>
          (await one(`SELECT paid_minor::text AS paid FROM loans.loans WHERE id = $1`, [loanId])).paid ===
          (step === 'recorded' ? '1000' : '0'),
      };
    },
  })),
  ...(['opened', 'cancelled', 'disbursed'] as const).map((step): Case => ({
    pair: `loans.loan_${step}/success`,
    status: step === 'opened' ? 201 : 200,
    run: async (rid) => {
      const { b, l, applicationId, loanId } = await loanWaiting(step !== 'opened');
      const path = {
        opened: `/v1/merchant/loan-applications/${applicationId}/loan`,
        cancelled: `/v1/merchant/loans/${loanId}/cancellation`,
        disbursed: `/v1/merchant/loans/${loanId}/disbursement`,
      }[step];
      const res = await asOwner(
        b,
        'post',
        path,
        rid,
        step === 'cancelled' ? { reason: 'Entered twice' } : undefined,
      ).set('Idempotency-Key', `cov-${randomBytes(8).toString('hex')}`);
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'loan', target_id: res.body.loanId ?? null },
        changed: async () =>
          (
            await one(`SELECT status FROM loans.loans WHERE merchant_id = $1 AND customer_id = $2`, [
              b.merchantId,
              l.applicantId,
            ])
          )?.status ===
          { opened: 'awaiting_disbursement', cancelled: 'cancelled', disbursed: 'active' }[step],
      };
    },
  })),
  {
    pair: 'loans.disbursement_reversed/success',
    status: 200,
    run: async (rid) => {
      const { b, loanId } = await loanWaiting(true);
      const asSetUp = (path: string, body?: object) =>
        asOwner(b, 'post', path, markerRequestId('cov-setup'), body).set(
          'Idempotency-Key',
          `cov-${randomBytes(8).toString('hex')}`,
        );
      await asSetUp(`/v1/merchant/loans/${loanId}/disbursement`);
      const asked = await asSetUp(`/v1/merchant/loans/${loanId}/disbursement-reversal-requests`, {
        reason: 'The cash was never handed over',
      });
      // With nobody else in the business who may reverse, the owner confirms alone.
      const res = await asOwner(
        b,
        'post',
        `/v1/merchant/loan-reversal-requests/${asked.body.confirmationId}/confirmation`,
        rid,
      ).set('Idempotency-Key', `cov-${randomBytes(8).toString('hex')}`);
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'loan', target_id: loanId },
        changed: async () =>
          (await one(`SELECT status FROM loans.loans WHERE id = $1`, [loanId])).status === 'reversed',
      };
    },
  },
  {
    pair: 'loans.product_created/success',
    status: 201,
    run: async (rid) => {
      const b = await fx.business();
      await switchOn(owner, b.merchantId, 'loans');
      const name = `Cover ${randomBytes(3).toString('hex')}`;
      const res = await asOwner(b, 'post', '/v1/merchant/loan-products', rid, {
        name,
        interestRateBp: 1000,
        frequency: 'weekly',
        installments: 4,
        chargeMinor: '0',
        minPrincipalMinor: '1000',
        maxPrincipalMinor: '1000000',
      });
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'loan_product', target_id: res.body.productId ?? null },
        changed: async () =>
          (await count(`SELECT count(*) AS n FROM loans.products WHERE merchant_id = $1 AND name = $2`, [
            b.merchantId,
            name,
          ])) === 1,
      };
    },
  },
  {
    pair: 'loans.product_updated/success',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const l = await loanResources(owner, b.merchantId, b.branchId, b.owner.sessionId);
      const res = await asOwner(b, 'patch', `/v1/merchant/loan-products/${l.productId}`, rid, {
        name: 'Renamed loan',
      });
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'loan_product', target_id: l.productId },
        changed: async () =>
          (await one(`SELECT name FROM loans.products WHERE id = $1`, [l.productId])).name === 'Renamed loan',
      };
    },
  },
  {
    pair: 'loans.application_submitted/success',
    status: 201,
    run: async (rid) => {
      const b = await fx.business();
      const l = await loanResources(owner, b.merchantId, b.branchId, b.owner.sessionId);
      const customerId = await customerOf(owner, b.merchantId, b.branchId);
      const res = await asOwner(b, 'post', `/v1/merchant/customers/${customerId}/loan-applications`, rid, {
        productId: l.productId,
        principalMinor: '100000',
      }).set('Idempotency-Key', `cover-${randomBytes(8).toString('hex')}`);
      return {
        res,
        expected: {
          ...ownerActor(b),
          target_type: 'loan_application',
          target_id: res.body.applicationId ?? null,
        },
        changed: async () =>
          (await count(`SELECT count(*) AS n FROM loans.applications WHERE customer_id = $1`, [
            customerId,
          ])) === 1,
      };
    },
  },
  ...(
    [
      [
        'loans.application_approved/success',
        'decision',
        { decision: 'approved', reason: 'Known trader' },
        'approved',
      ],
      [
        'loans.application_rejected/success',
        'decision',
        { decision: 'rejected', reason: 'Too high' },
        'rejected',
      ],
      ['loans.application_cancelled/success', 'cancellation', { reason: 'Entered twice' }, 'cancelled'],
    ] as const
  ).map(([pair, action, body, status]) => ({
    pair,
    status: 200,
    run: async (rid: string) => {
      const b = await fx.business();
      const l = await loanResources(owner, b.merchantId, b.branchId, b.owner.sessionId);
      const res = await asOwner(
        b,
        'post',
        `/v1/merchant/loan-applications/${l.applicationId}/${action}`,
        rid,
        body,
      );
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'loan_application', target_id: l.applicationId },
        changed: async () =>
          (await one(`SELECT status FROM loans.applications WHERE id = $1`, [l.applicationId])).status ===
          status,
      };
    },
  })),
  // ── investments (P11): pattern A, each command's definer function ──────────────────────────────────
  {
    pair: 'investments.product_created/success',
    status: 201,
    run: async (rid) => {
      const b = await fx.business();
      await switchOn(owner, b.merchantId, 'investments');
      const name = `Cover ${randomBytes(3).toString('hex')}`;
      const res = await asOwner(b, 'post', '/v1/merchant/investment-products', rid, {
        name,
        rateBp: 1000,
        termDays: 90,
        minPrincipalMinor: '1000',
        maxPrincipalMinor: '1000000',
      });
      return {
        res,
        expected: {
          ...ownerActor(b),
          target_type: 'investment_product',
          target_id: res.body.productId ?? null,
        },
        changed: async () =>
          (await count(
            `SELECT count(*) AS n FROM investments.products WHERE merchant_id = $1 AND name = $2`,
            [b.merchantId, name],
          )) === 1,
      };
    },
  },
  {
    pair: 'investments.product_updated/success',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const l = await investmentResources(owner, b.merchantId, b.branchId, b.owner.sessionId);
      const res = await asOwner(b, 'patch', `/v1/merchant/investment-products/${l.productId}`, rid, {
        name: 'Renamed plan',
      });
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'investment_product', target_id: l.productId },
        changed: async () =>
          (await one(`SELECT name FROM investments.products WHERE id = $1`, [l.productId])).name ===
          'Renamed plan',
      };
    },
  },
  {
    pair: 'investments.application_submitted/success',
    status: 201,
    run: async (rid) => {
      const b = await fx.business();
      const l = await investmentResources(owner, b.merchantId, b.branchId, b.owner.sessionId);
      const customerId = await customerOf(owner, b.merchantId, b.branchId);
      const res = await asOwner(
        b,
        'post',
        `/v1/merchant/customers/${customerId}/investment-applications`,
        rid,
        {
          productId: l.productId,
          principalMinor: '100000',
        },
      ).set('Idempotency-Key', `cover-${randomBytes(8).toString('hex')}`);
      return {
        res,
        expected: {
          ...ownerActor(b),
          target_type: 'investment_application',
          target_id: res.body.applicationId ?? null,
        },
        changed: async () =>
          (await count(`SELECT count(*) AS n FROM investments.applications WHERE customer_id = $1`, [
            customerId,
          ])) === 1,
      };
    },
  },
  ...(
    [
      [
        'investments.application_approved/success',
        'decision',
        { decision: 'approved', reason: 'Known trader' },
        'approved',
      ],
      [
        'investments.application_rejected/success',
        'decision',
        { decision: 'rejected', reason: 'Too high' },
        'rejected',
      ],
      ['investments.application_cancelled/success', 'cancellation', { reason: 'Entered twice' }, 'cancelled'],
    ] as const
  ).map(([pair, action, body, status]) => ({
    pair,
    status: 200,
    run: async (rid: string) => {
      const b = await fx.business();
      const l = await investmentResources(owner, b.merchantId, b.branchId, b.owner.sessionId);
      const res = await asOwner(
        b,
        'post',
        `/v1/merchant/investment-applications/${l.applicationId}/${action}`,
        rid,
        body,
      );
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'investment_application', target_id: l.applicationId },
        changed: async () =>
          (await one(`SELECT status FROM investments.applications WHERE id = $1`, [l.applicationId]))
            .status === status,
      };
    },
  })),
  // ── savings (P8): pattern A, each command's definer function ─────────────────────────────────
  {
    pair: 'savings.package_created/success',
    status: 201,
    run: async (rid) => {
      const b = await fx.business();
      const name = `Cover ${randomBytes(3).toString('hex')}`;
      const res = await asOwner(b, 'post', '/v1/merchant/packages', rid, {
        name,
        kind: 'fixed',
        amountMinor: '100000',
        feeRule: 'first_contribution',
      });
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'savings_package', target_id: res.body.packageId ?? null },
        changed: async () =>
          (await count(`SELECT count(*) AS n FROM savings.packages WHERE merchant_id = $1 AND name = $2`, [
            b.merchantId,
            name,
          ])) === 1,
      };
    },
  },
  {
    pair: 'savings.package_updated/success',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const s = await savingsResources(owner, b.merchantId, b.branchId, b.owner.sessionId);
      const res = await asOwner(b, 'patch', `/v1/merchant/packages/${s.packageId}`, rid, { name: 'Renamed' });
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'savings_package', target_id: s.packageId },
        changed: async () =>
          (await one(`SELECT name FROM savings.packages WHERE id = $1`, [s.packageId])).name === 'Renamed',
      };
    },
  },
  {
    pair: 'savings.customer_enrolled/success',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const s = await savingsResources(owner, b.merchantId, b.branchId, b.owner.sessionId);
      const customerId = await customerOf(owner, b.merchantId, b.branchId);
      const res = await asOwner(b, 'put', `/v1/merchant/customers/${customerId}/enrolment`, rid, {
        packageId: s.packageId,
      });
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'customer', target_id: customerId },
        changed: async () =>
          (await count(`SELECT count(*) AS n FROM savings.enrolments WHERE customer_id = $1`, [
            customerId,
          ])) === 1,
      };
    },
  },
  {
    pair: 'savings.collection_recorded/success',
    audience: 'agent',
    status: 201,
    run: async (rid) => {
      const b = await fx.business();
      const agent = await fx.member(b, 'agent');
      const s = await savingsResources(owner, b.merchantId, b.branchId, b.owner.sessionId, agent);
      const res = await marked(request(app).post('/v1/agent/collections'), rid)
        .set('Authorization', `Bearer ${agent.token}`)
        .set('Idempotency-Key', `cover-${randomBytes(8).toString('hex')}`)
        .send({ customerId: s.customerId, amountMinor: '100000' });
      return {
        res,
        expected: {
          merchant_id: b.merchantId,
          actor_identity_id: agent.identityId,
          actor_audience: 'agent',
          actor_membership_id: agent.membershipId,
          target_type: 'savings_collection',
          target_id: res.body.collectionId ?? null,
        },
        changed: async () =>
          (await count(`SELECT count(*) AS n FROM savings.collections WHERE customer_id = $1`, [
            s.customerId,
          ])) === 3,
      };
    },
  },
  {
    pair: 'savings.collection_cancelled/success',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const s = await savingsResources(owner, b.merchantId, b.branchId, b.owner.sessionId);
      const res = await asOwner(b, 'post', `/v1/merchant/collections/${s.collectionId}/cancellation`, rid, {
        reason: 'Recorded twice',
      });
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'savings_collection', target_id: s.collectionId },
        changed: async () =>
          (await one(`SELECT status FROM savings.collections WHERE id = $1`, [s.collectionId])).status ===
          'cancelled',
      };
    },
  },
  {
    pair: 'savings.remittance_approved/success',
    status: 201,
    run: async (rid) => {
      const b = await fx.business();
      const s = await savingsResources(owner, b.merchantId, b.branchId, b.owner.sessionId);
      const res = await asOwner(b, 'post', '/v1/merchant/remittances', rid, {
        agentMembershipId: s.agentMembershipId,
        collectionIds: [s.remittedId],
        cashMinor: '100000',
      });
      return {
        res,
        expected: {
          ...ownerActor(b),
          target_type: 'savings_remittance',
          target_id: res.body.remittanceId ?? null,
        },
        changed: async () =>
          (await one(`SELECT status FROM savings.collections WHERE id = $1`, [s.remittedId])).status ===
          'approved',
      };
    },
  },
  {
    pair: 'savings.money_moved/success',
    status: 201,
    run: async (rid) => {
      const b = await fx.business();
      const s = await savingsResources(owner, b.merchantId, b.branchId, b.owner.sessionId);
      // Both approved: the first is the cycle's fee, the second the customer's savings.
      await owner.query(`SELECT * FROM savings.approve_remittance($1, $2, $3, 200000)`, [
        b.owner.sessionId,
        s.agentMembershipId,
        [s.collectionId, s.remittedId],
      ]);
      const res = await asOwner(b, 'post', `/v1/merchant/customers/${s.customerId}/withdrawals`, rid, {
        wallet: 'savings',
        amountMinor: '1000',
      }).set('Idempotency-Key', `cover-${randomBytes(8).toString('hex')}`);
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'customer', target_id: s.customerId },
        changed: async () =>
          (await count(`SELECT count(*) AS n FROM savings.movements WHERE customer_id = $1`, [
            s.customerId,
          ])) === 1,
      };
    },
  },
  {
    pair: 'savings.opening_balance_recorded/success',
    status: 201,
    run: async (rid) => {
      const b = await fx.business();
      const customerId = await walletCustomer(b.owner.sessionId, b.branchId);
      const res = await asOwner(b, 'post', `/v1/merchant/customers/${customerId}/opening-balances`, rid, {
        wallet: 'savings',
        amountMinor: '1000',
        reason: 'Passbook balance',
      }).set('Idempotency-Key', `cover-${randomBytes(8).toString('hex')}`);
      return {
        res,
        expected: {
          ...ownerActor(b),
          target_type: 'savings_opening_balance',
          target_id: res.body.openingBalanceId ?? null,
        },
        changed: async () =>
          (await count(`SELECT count(*) AS n FROM savings.opening_balances WHERE customer_id = $1`, [
            customerId,
          ])) === 1,
      };
    },
  },
  {
    pair: 'savings.opening_balance_reversed/success',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const customerId = await walletCustomer(b.owner.sessionId, b.branchId);
      const openingId = (
        await one(`SELECT id FROM savings.record_opening_balance($1, $2, 'savings', 1000, 'Passbook', $3)`, [
          b.owner.sessionId,
          customerId,
          `cover-${randomBytes(8).toString('hex')}`,
        ])
      ).id as string;
      const res = await asOwner(b, 'post', `/v1/merchant/opening-balances/${openingId}/reversal`, rid, {
        reason: 'Recorded by mistake',
      });
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'savings_opening_balance', target_id: openingId },
        changed: async () =>
          (
            await one(`SELECT reversed_at IS NOT NULL AS done FROM savings.opening_balances WHERE id = $1`, [
              openingId,
            ])
          ).done === true,
      };
    },
  },
  {
    pair: 'savings.target_goal_set/success',
    status: 200,
    run: async (rid) => {
      const b = await fx.business();
      const customerId = await customerOf(owner, b.merchantId, b.branchId);
      const res = await asOwner(b, 'put', `/v1/merchant/customers/${customerId}/target-goal`, rid, {
        goalAmountMinor: '500000',
        goalDate: null,
      });
      return {
        res,
        expected: { ...ownerActor(b), target_type: 'customer', target_id: customerId },
        changed: async () =>
          (await count(`SELECT count(*) AS n FROM savings.target_goals WHERE customer_id = $1`, [
            customerId,
          ])) === 1,
      };
    },
  },
];

/** The atomic pairs this file covers. */
const COVERED_PAIRS = [...new Set(CASES.map((c) => c.pair))];
/** Atomic pairs written in SQL outside any API route (operator functions): their tagged tests are in packages/db. */
const DATABASE_COVERED = [
  'platform.super_admin_bootstrapped/success',
  'platform.second_factor_reset/success', // the operator reset: second-factor-reset.test.ts (db)
  'customer.anonymisation_repeated/success', // the operator, after a restore: customers.test.ts (db)
  'platform.authorization_containment_set/success', // P5.5 step 6: containment.test.ts (db)
  'platform.product_access_set/success', // the product switches: product-access.test.ts (db)
  'platform.audit_purged/success',
  'platform.request_metadata_cleared/success',
  'platform.purge_report_delivered/success',
  'platform.purge_report_requested/success',
  'platform.purge_report_lost/success',
  'billing.restricted/success', // written by the scheduler's task, without a request: billing.test.ts (db)
  'platform.purge_report_copy_destroyed/success',
  'platform.purge_export_discarded/success',
  'platform.purge_report_confirmed/success',
  'platform.purge_report_handed_over/success',
  'platform.purge_report_request_cancelled/success',
  'platform.purge_report_handover_abandoned/success',
  'platform.purge_report_handover_failed/success',
  // P9: written by the worker's functions, without a request, or once per platform (payments.test.ts, db)
  'payments.wallet_provisioned/success',
  'payments.money_received/success',
  'payments.finding_recorded/success',
  'payments.platform_wallet_requested/success',
  // P12: written by the scheduled close of resolved tickets, without a request (support-retention.test.ts, db)
  'support.ticket_closed/success',
  // P6: written by the posting function for any posting, the session's or a domain's (ledger.test.ts, db)
  'ledger.capital_debited/success',
  'ledger.income_debited/success',
];

describe('the coverage guard: every atomic pair has its two tests', () => {
  it('R32 (4): every pair of the former transitional list has its co-commit and injected-rollback tests here', () => {
    expect(FORMER_TRANSITIONAL_PAIRS.filter((pair) => !COVERED_PAIRS.includes(pair))).toEqual([]);
  });

  it('this file covers every atomic pair the API writes, and packages/db the operator ones', () => {
    const atomic = AUDIT_CATALOG.filter((e) => e.class === 'atomic').map(
      (e) => `${e.identifier}/${e.outcome}`,
    );
    expect([...COVERED_PAIRS, ...DATABASE_COVERED].sort()).toEqual(atomic.sort());
  });

  it('the operator pairs are tagged in packages/db — the co-commit test and the injected-rollback test', () => {
    const dir = new URL('../../../../packages/db/test/', import.meta.url);
    const sources = readdirSync(dir)
      .filter((f) => f.endsWith('.test.ts'))
      .map((f) => readFileSync(new URL(f, dir), 'utf8'))
      .join('\n');
    for (const pair of DATABASE_COVERED) {
      expect(sources.split(`[coverage ${pair}]`).length - 1, pair).toBe(2);
    }
  });
});

describe.each(CASES)('$pair $audience', (c) => {
  const [action, outcome] = c.pair.split('/') as [string, string];

  it(`[coverage ${c.pair}] one row of the pair, with its actor, business, target and request id, commits with the change`, async () => {
    const rid = markerRequestId('cov');
    const { res, expected, changed } = await c.run(rid);
    expect(res.status, JSON.stringify(res.body)).toBe(c.status);
    const rows = (await auditRows(owner, rid)).filter((r) => r.action === action && r.outcome === outcome);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ...expected, request_id: rid });
    expect(await changed()).toBe(true);
  });

  it(`[coverage ${c.pair}] with that pair's insert failing, the request fails and the change is absent`, async () => {
    const rid = markerRequestId('cov-fail');
    const restore = await failAuditInsert(owner, action, outcome, rid);
    try {
      const { res, changed } = await c.run(rid);
      expect(res.status).toBe(500);
      expect(await changed()).toBe(false);
    } finally {
      await restore();
    }
    expect((await auditRows(owner, rid)).filter((r) => r.action === action && r.outcome === outcome)).toEqual(
      [],
    );
  });
});
