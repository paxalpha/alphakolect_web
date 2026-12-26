import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createTestApp } from '../support/app.js';
import { withIssuing } from '../support/billing.js';
import { expectError, tenancyFixtures } from '../support/tenancy.js';

// Billing by hand (P10 slice 1) through the API: the platform team starts a subscription and issues its invoice, the
// business reads them, and the wrong role and another business are refused. The rules themselves are tested against the
// database (packages/db/test/billing.test.ts); the permission of every actor is in authorization-matrix.test.ts.

const { app, auth } = await createTestApp();
const fx = tenancyFixtures(app, auth);
const { owner } = fx;

type Business = Awaited<ReturnType<typeof fx.business>>;
// Agents are a mobile audience: they present a bearer token, never the web cookie.
const asAgent = (token: string, path: string) =>
  request(app).get(path).set('Authorization', `Bearer ${token}`);
const DAY = 86_400_000;

/** A business whose trial has ended: it signed up and confirmed its email 100 days ago. */
async function pastTrial(name: string): Promise<Business> {
  const b = await fx.business(name);
  const then = new Date(Date.now() - 100 * DAY);
  await owner.query(`UPDATE tenancy.merchants SET created_at = $2 WHERE id = $1`, [b.merchantId, then]);
  await owner.query(`UPDATE identity.identities SET email_verified_at = $2 WHERE id = $1`, [
    b.owner.identityId,
    then,
  ]);
  return b;
}

/** A business with one issued invoice of NGN 5,000. */
async function invoiced(name: string) {
  const admin = await fx.platformAdmin();
  const b = await pastTrial(name);
  await withIssuing(owner, async () => {
    await fx
      .call(admin.token, 'post', '/v1/platform/billing/subscriptions', { merchantId: b.merchantId })
      .expect(201);
    await fx.call(admin.token, 'post', '/v1/platform/billing/invoices/issue').expect(200);
  });
  const invoices = await fx.call(b.owner.token, 'get', '/v1/merchant/subscription/invoices').expect(200);
  return { ...b, admin, invoiceId: invoices.body.items[0].invoiceId as string };
}

describe('the journey: enrolled, invoiced, read by the business', () => {
  it('shows the business its own invoice and amount owed, and nothing of another business', async () => {
    const admin = await fx.platformAdmin();
    const mine = await pastTrial('Billing Mine');
    const other = await pastTrial('Billing Other');

    const none = await fx.call(mine.owner.token, 'get', '/v1/merchant/subscription').expect(200);
    expect(none.body).toEqual({ subscription: null });

    await withIssuing(owner, async () => {
      for (const b of [mine, other])
        await fx
          .call(admin.token, 'post', '/v1/platform/billing/subscriptions', { merchantId: b.merchantId })
          .expect(201);
      await fx.call(admin.token, 'post', '/v1/platform/billing/invoices/issue').expect(200);
    });

    const sub = await fx.call(mine.owner.token, 'get', '/v1/merchant/subscription').expect(200);
    expect(sub.body.subscription).toMatchObject({
      status: 'active',
      owed: { amountMinor: '500000', currency: 'NGN' },
    });
    const invoices = await fx.call(mine.owner.token, 'get', '/v1/merchant/subscription/invoices').expect(200);
    expect(invoices.body.items).toHaveLength(1);
    const theirs = await fx.call(other.owner.token, 'get', '/v1/merchant/subscription/invoices').expect(200);
    expect(theirs.body.items).toHaveLength(1);
    expect(invoices.body.items[0].invoiceId).not.toBe(theirs.body.items[0].invoiceId);

    const listed = await fx.call(admin.token, 'get', '/v1/platform/billing/invoices?limit=100').expect(200);
    const ids = (listed.body.items as { invoiceId: string }[]).map((i) => i.invoiceId);
    expect(ids).toContain(invoices.body.items[0].invoiceId);
  });

  it('a repeated start is refused and changes nothing', async () => {
    const admin = await fx.platformAdmin();
    const b = await fx.business('Billing Twice');
    const start = () =>
      fx.call(admin.token, 'post', '/v1/platform/billing/subscriptions', { merchantId: b.merchantId });
    await start().expect(201);
    expectError(await start(), 409, 'ALREADY_EXISTS');
  });
});

describe('the wrong role is refused', () => {
  it('staff without the permission, and a business owner on a platform route', async () => {
    const b = await fx.business('Billing Roles');
    const staff = await fx.member(b, 'staff');
    const { token } = await fx.token(staff.identityId, 'merchant', staff.membershipId);
    expectError(await fx.call(token, 'get', '/v1/merchant/subscription'), 403, 'FORBIDDEN');
    expectError(await fx.call(token, 'get', '/v1/merchant/subscription/invoices'), 403, 'FORBIDDEN');
    expectError(
      await fx.call(b.owner.token, 'post', '/v1/platform/billing/invoices/issue'),
      403,
      'WRONG_AUDIENCE',
    );
  });

  it('platform support without the grant cannot enrol, price or read', async () => {
    const b = await fx.business('Billing Support');
    const support = await fx.platformAdmin('support');
    expectError(
      await fx.call(support.token, 'post', '/v1/platform/billing/subscriptions', {
        merchantId: b.merchantId,
      }),
      403,
      'FORBIDDEN',
    );
    expectError(await fx.call(support.token, 'get', '/v1/platform/billing/invoices'), 403, 'FORBIDDEN');
    expectError(await fx.call(support.token, 'get', '/v1/platform/billing/subscriptions'), 403, 'FORBIDDEN');
    expectError(await fx.call(support.token, 'get', '/v1/platform/billing/unbilled'), 403, 'FORBIDDEN');
  });
});

describe('a payment made outside the app', () => {
  const claim = (invoiceId: string, reference: string) => ({
    invoiceId,
    amountMinor: '500000',
    method: 'bank_transfer',
    reference,
  });
  const submit = (token: string, body: object, key: string) =>
    fx.call(token, 'post', '/v1/merchant/subscription/payments', body).set('Idempotency-Key', key);
  const statusOfInvoice = async (token: string) =>
    (await fx.call(token, 'get', '/v1/merchant/subscription/invoices').expect(200)).body.items[0]
      .status as string;

  it('is reported by the business, then confirmed by the team, and only then pays the invoice', async () => {
    const b = await invoiced('Billing Pays');
    const body = claim(b.invoiceId, `REF-${b.merchantId}`);
    const key = `key-${b.merchantId}`;
    const first = await submit(b.owner.token, body, key).expect(201);
    const again = await submit(b.owner.token, body, key).expect(201);
    expect(again.body.paymentId).toBe(first.body.paymentId);
    expectError(
      await submit(b.owner.token, { ...body, reference: 'OTHER' }, key),
      409,
      'IDEMPOTENCY_KEY_REUSED',
    );
    expectError(await submit(b.owner.token, body, `${key}-2`), 409, 'ALREADY_EXISTS');
    expect(await statusOfInvoice(b.owner.token)).toBe('issued');

    const confirm = `/v1/platform/billing/payments/${first.body.paymentId}/confirm`;
    expectError(await fx.call(b.owner.token, 'post', confirm), 403, 'WRONG_AUDIENCE');
    const support = await fx.platformAdmin('support');
    expectError(await fx.call(support.token, 'post', confirm), 403, 'FORBIDDEN');
    await fx.call(b.admin.token, 'post', confirm).expect(204);
    await fx.call(b.admin.token, 'post', confirm).expect(204);
    expect(await statusOfInvoice(b.owner.token)).toBe('paid');

    const mine = await fx.call(b.owner.token, 'get', '/v1/merchant/subscription/payments').expect(200);
    expect(mine.body.items).toEqual([
      expect.objectContaining({ paymentId: first.body.paymentId, status: 'confirmed' }),
    ]);
  });

  it('refuses a wrong amount and another business’s invoice', async () => {
    const mine = await invoiced('Billing Amount');
    const other = await fx.business('Billing Stranger');
    const body = claim(mine.invoiceId, `REF-${mine.merchantId}`);
    expectError(
      await submit(mine.owner.token, { ...body, amountMinor: '499999' }, `short-${mine.merchantId}`),
      400,
      'VALIDATION_ERROR',
    );
    expectError(await submit(other.owner.token, body, `theirs-${mine.merchantId}`), 404, 'NOT_FOUND');
  });

  it('recorded by the team needs a second person, and a rejection a reason', async () => {
    const b = await invoiced('Billing Recorded');
    const recorded = await fx
      .call(
        b.admin.token,
        'post',
        '/v1/platform/billing/payments',
        claim(b.invoiceId, `CASH-${b.merchantId}`),
      )
      .set('Idempotency-Key', `record-${b.merchantId}`)
      .expect(201);
    const path = `/v1/platform/billing/payments/${recorded.body.paymentId}`;
    expectError(await fx.call(b.admin.token, 'post', `${path}/confirm`), 403, 'FORBIDDEN');
    const second = await fx.platformAdmin();
    expectError(await fx.call(second.token, 'post', `${path}/reject`, {}), 400, 'VALIDATION_ERROR');
    await fx.call(second.token, 'post', `${path}/reject`, { reason: 'Not received' }).expect(204);
    expectError(await fx.call(second.token, 'post', `${path}/confirm`), 409, 'INVALID_LIFECYCLE_TRANSITION');
    expect(await statusOfInvoice(b.owner.token)).toBe('issued');
    const listed = await fx.call(second.token, 'get', '/v1/platform/billing/payments?limit=100').expect(200);
    expect(listed.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ paymentId: recorded.body.paymentId, status: 'rejected' }),
      ]),
    );
  });
  it('shows the last day to pay once the notice has reached an owner, and the team whether it has', async () => {
    const b = await invoiced('Billing Last Day');
    const invoiceOf = async (token: string, path: string) =>
      (
        (await fx.call(token, 'get', `${path}?limit=100`).expect(200)).body.items as {
          invoiceId: string;
        }[]
      ).find((i) => i.invoiceId === b.invoiceId);
    const mine = () => invoiceOf(b.owner.token, '/v1/merchant/subscription/invoices');
    const teams = () => invoiceOf(b.admin.token, '/v1/platform/billing/invoices');
    expect(await mine()).toMatchObject({ lastPayOn: null });
    expect(await teams()).toMatchObject({ lastPayOn: null, ownerNotice: 'waiting' });
    // as the sweep keeps it once the relay has delivered: the database tests stage that path
    await owner.query(
      `INSERT INTO billing.notice_deliveries (merchant_id, invoice_id, outcome, shown_at)
       VALUES ($1, $2, 'shown', now())`,
      [b.merchantId, b.invoiceId],
    );
    const { rows } = await owner.query(`SELECT (util.wat_date() + 7)::text AS day`);
    expect(await mine()).toMatchObject({ lastPayOn: rows[0].day });
    expect(await teams()).toMatchObject({ lastPayOn: rows[0].day, ownerNotice: 'shown' });
  });

  it('is cancelled when issued by mistake: asked for by one person, confirmed by another', async () => {
    const b = await invoiced('Billing Cancels');
    const other = await invoiced('Billing Cancels Not');
    const second = await fx.platformAdmin();
    const support = await fx.platformAdmin('support');
    const path = `/v1/platform/billing/invoices/${b.invoiceId}/cancellations`;
    const ask = (token: string, body: object = { reason: 'Issued twice' }) =>
      fx.call(token, 'post', path, body);

    expectError(await ask(b.owner.token), 403, 'WRONG_AUDIENCE');
    expectError(await ask(support.token), 403, 'FORBIDDEN');
    expectError(await ask(b.admin.token, { reason: ' ' }), 400, 'VALIDATION_ERROR');
    const asked = await ask(b.admin.token).expect(201);
    expect((await ask(b.admin.token).expect(201)).body).toEqual(asked.body);
    expectError(await ask(second.token), 409, 'ALREADY_EXISTS');

    const listed = await fx.call(second.token, 'get', '/v1/platform/billing/cancellations').expect(200);
    const id = asked.body.cancellationId as string;
    expect(
      (listed.body.items as { cancellationId: string }[]).find((c) => c.cancellationId === id),
    ).toMatchObject({
      invoiceId: b.invoiceId,
      merchantId: b.merchantId,
      reason: 'Issued twice',
      status: 'requested',
      invoiceStatus: 'issued',
      requestedByYou: false,
      amount: { amountMinor: '500000', currency: 'NGN' },
    });
    expectError(await fx.call(support.token, 'get', '/v1/platform/billing/cancellations'), 403, 'FORBIDDEN');

    const decide = (token: string, action: 'confirm' | 'decline') =>
      fx.call(token, 'post', `/v1/platform/billing/cancellations/${id}/${action}`);
    expectError(await decide(b.owner.token, 'confirm'), 403, 'WRONG_AUDIENCE');
    expectError(await decide(support.token, 'confirm'), 403, 'FORBIDDEN');
    expectError(await decide(b.admin.token, 'confirm'), 403, 'FORBIDDEN');
    await decide(second.token, 'confirm').expect(204);
    await decide(second.token, 'confirm').expect(204);
    expectError(await decide(second.token, 'decline'), 409, 'INVALID_LIFECYCLE_TRANSITION');

    expect(await statusOfInvoice(b.owner.token)).toBe('void');
    expect(await statusOfInvoice(other.owner.token)).toBe('issued');
    const sub = await fx.call(b.owner.token, 'get', '/v1/merchant/subscription').expect(200);
    expect(sub.body.subscription).toMatchObject({ owed: { amountMinor: '0', currency: 'NGN' } });
    expectError(await ask(b.admin.token), 409, 'INVALID_LIFECYCLE_TRANSITION');
  });
});

describe('an invoice notice that failed', () => {
  it('is listed for the team, sent again once, and refused to anyone else', async () => {
    const b = await invoiced('Billing Notice Failed');
    // as the sweep leaves a notice the relay gave up on: the database tests stage that path
    await owner.query(
      `INSERT INTO billing.queued_notices (merchant_id, kind, subject_id) VALUES ($1, 'invoice_issued', $2)`,
      [b.merchantId, b.invoiceId],
    );
    await owner.query(
      `INSERT INTO billing.notice_deliveries (merchant_id, invoice_id, outcome) VALUES ($1, $2, 'failed')`,
      [b.merchantId, b.invoiceId],
    );
    const list = '/v1/platform/billing/notice-problems';
    const resend = `/v1/platform/billing/invoices/${b.invoiceId}/notice-resends`;
    const mine = async () =>
      (
        (await fx.call(b.admin.token, 'get', `${list}?limit=100`).expect(200)).body.items as {
          invoiceId: string;
        }[]
      ).find((i) => i.invoiceId === b.invoiceId);
    expect(await mine()).toMatchObject({
      merchantId: b.merchantId,
      problem: 'failed',
      attempts: 1,
      hasOwner: true,
    });

    const support = await fx.platformAdmin('support');
    expectError(await fx.call(support.token, 'get', list), 403, 'FORBIDDEN');
    expectError(await fx.call(support.token, 'post', resend), 403, 'FORBIDDEN');
    expectError(await fx.call(b.owner.token, 'post', resend), 403, 'WRONG_AUDIENCE');

    await fx.call(b.admin.token, 'post', resend).expect(204);
    expect(await mine()).toBeUndefined();
    expectError(await fx.call(b.admin.token, 'post', resend), 409, 'INVALID_LIFECYCLE_TRANSITION');
  });
});

describe('a dead invoice notice', () => {
  it('is not put back from the background work screen, which says where to send it again', async () => {
    const b = await invoiced('Billing Notice Dead');
    // as the relay leaves one it gave up on
    const {
      rows: [dead],
    } = await owner.query(
      `INSERT INTO jobs.outbox_events (event_name, schema_version, merchant_id, subject_ref, sequence, dedupe_key,
                                       occurred_on, payload, state, attempts, error_code, terminal_at, created_epoch)
       VALUES ('billing.invoice.issued', 1, $1::uuid, 'billing-dead:' || $1::text, 1, 'billing-dead:' || $1::text,
               '2026-12-24', '{}', 'dead', 6, 'render_failed', now(), 1)
       RETURNING id`,
      [b.merchantId],
    );
    try {
      const res = await fx.call(b.admin.token, 'post', `/v1/platform/jobs/dead-events/${dead.id}/requeue`, {
        reason: 'The rule is fixed',
      });
      expectError(res, 409, 'INVALID_LIFECYCLE_TRANSITION');
      expect(res.body.error.message).toBe('This is an invoice notice: send it again from the Billing screen');
    } finally {
      // the database is shared with other suites: leave no event behind
      await owner.query(`DELETE FROM jobs.outbox_events WHERE id = $1`, [dead.id]);
    }
  });
});

describe('an invoice to print', () => {
  it('has a number, and a receipt once paid, for its own business only', async () => {
    const b = await invoiced('Billing Printed');
    const other = await invoiced('Billing Printed Other');
    const colleague = await fx.member(b, 'staff');
    const path = `/v1/merchant/subscription/invoices/${b.invoiceId}`;
    const before = (await fx.call(b.owner.token, 'get', path).expect(200)).body;
    expect(before).toMatchObject({
      number: expect.any(Number),
      businessName: 'Billing Printed',
      amount: { amountMinor: '500000', currency: 'NGN' },
      status: 'issued',
      receipt: null,
    });
    const claimed = await fx
      .call(b.owner.token, 'post', '/v1/merchant/subscription/payments', {
        invoiceId: b.invoiceId,
        amountMinor: '500000',
        method: 'bank_transfer',
        reference: `PRINT-${b.merchantId.slice(-12)}`,
      })
      .set('Idempotency-Key', `print-${b.merchantId}`)
      .expect(201);
    await fx
      .call(b.admin.token, 'post', `/v1/platform/billing/payments/${claimed.body.paymentId}/confirm`)
      .expect(204);
    expect((await fx.call(b.owner.token, 'get', path).expect(200)).body.receipt).toMatchObject({
      method: 'bank_transfer',
      // kept in capitals, as every payment reference is
      reference: `PRINT-${b.merchantId.slice(-12)}`.toUpperCase(),
    });
    expectError(await fx.call(other.owner.token, 'get', path), 404, 'NOT_FOUND');
    expectError(await fx.call(colleague.token, 'get', path), 403, 'FORBIDDEN');
    expectError(await fx.call(b.admin.token, 'get', path), 403, 'WRONG_AUDIENCE');
  });
});

describe('what a business will be charged', () => {
  const path = '/v1/merchant/subscription/price-outlook';

  it('is shown to whoever may see the subscription, and to no one else', async () => {
    const b = await invoiced('Billing Outlook');
    const colleague = await fx.member(b, 'staff');
    const body = (await fx.call(b.owner.token, 'get', path).expect(200)).body;
    expect(body.nextCharge).toMatchObject({
      agents: 0,
      expected: { amountMinor: '500000', currency: 'NGN' },
    });
    expect(body.prices.length).toBeGreaterThanOrEqual(4);
    expectError(await fx.call(colleague.token, 'get', path), 403, 'FORBIDDEN');
    expectError(await fx.call(b.admin.token, 'get', path), 403, 'WRONG_AUDIENCE');
    const none = await fx.business('Billing Outlook None');
    expect((await fx.call(none.owner.token, 'get', path).expect(200)).body.nextCharge).toBeNull();
  });
});

describe('the automatic issuing switch', () => {
  const path = '/v1/platform/billing/automatic-issuing';

  it('is off until the team that issues switches it, and no one else may', async () => {
    const admin = await fx.platformAdmin();
    const support = await fx.platformAdmin('support');
    const b = await fx.business('Billing Switch');
    const state = async () => (await fx.call(admin.token, 'get', path).expect(200)).body;
    expect(await state()).toEqual({ enabled: false });
    expectError(await fx.call(support.token, 'put', path, { enabled: true }), 403, 'FORBIDDEN');
    expectError(await fx.call(b.owner.token, 'put', path, { enabled: true }), 403, 'WRONG_AUDIENCE');
    expectError(await fx.call(admin.token, 'put', path, {}), 400, 'VALIDATION_ERROR');
    // the database is shared: it is switched off again at once
    await fx.call(admin.token, 'put', path, { enabled: true }).expect(204);
    try {
      expect(await state()).toEqual({ enabled: true });
    } finally {
      await fx.call(admin.token, 'put', path, { enabled: false }).expect(204);
    }
  });
});

describe('where businesses pay', () => {
  const MINE = '/v1/merchant/subscription/payment-account';
  const TEAM = '/v1/platform/billing/payment-account';
  const PROPOSE = `${TEAM}/proposals`;
  const account = {
    accountName: 'Synthetic AlphaKolect',
    bankName: 'Synthetic Bank',
    accountNumber: '0123456789',
    instructions: 'Quote your business name.',
  };

  it('is proposed by one, confirmed by another, hidden by either', async () => {
    const first = await fx.platformAdmin();
    const second = await fx.platformAdmin();
    const b = await fx.business('Billing Pay To');
    const mine = async () => (await fx.call(b.owner.token, 'get', MINE).expect(200)).body;
    const next = { ...account, accountNumber: String(Date.now()).slice(-10) };
    const made = await fx.call(first.token, 'post', PROPOSE, next).expect(201);
    expect((await mine()).account?.accountNumber).not.toBe(next.accountNumber);
    const confirm = `${PROPOSE}/${made.body.changeId}/confirm`;
    expectError(await fx.call(first.token, 'post', confirm), 403, 'FORBIDDEN');
    const waiting = (await fx.call(second.token, 'get', TEAM).expect(200)).body.proposal;
    expect(waiting).toMatchObject({ changeId: made.body.changeId, account: next, proposedByYou: false });
    await fx.call(second.token, 'post', confirm).expect(204);
    expect(await mine()).toEqual({ account: next, updating: false });
    expectError(await fx.call(second.token, 'post', confirm), 409, 'INVALID_LIFECYCLE_TRANSITION');
    expectError(await fx.call(first.token, 'post', PROPOSE, next), 409, 'INVALID_LIFECYCLE_TRANSITION');
    await fx.call(first.token, 'post', `${TEAM}/hide`).expect(204);
    expect(await mine()).toEqual({ account: null, updating: true });
  });

  it('refuses the wrong role, the wrong side and a number that is not an account’s', async () => {
    const admin = await fx.platformAdmin();
    const support = await fx.platformAdmin('support');
    const b = await fx.business('Billing Pay To Refused');
    const colleague = await fx.member(b, 'staff');
    expectError(await fx.call(colleague.token, 'get', MINE), 403, 'FORBIDDEN');
    expectError(await fx.call(support.token, 'post', PROPOSE, account), 403, 'FORBIDDEN');
    expectError(await fx.call(support.token, 'post', `${TEAM}/hide`), 403, 'FORBIDDEN');
    expectError(await fx.call(b.owner.token, 'post', PROPOSE, account), 403, 'WRONG_AUDIENCE');
    expectError(
      await fx.call(admin.token, 'post', PROPOSE, { ...account, accountNumber: '12345' }),
      400,
      'VALIDATION_ERROR',
    );
  });
});

describe('a business restricted for an overdue invoice (BR-10.4)', () => {
  it('reads and reports a payment, is refused everything else, and is restored by the confirmation', async () => {
    const admin = await fx.platformAdmin();
    const b = await pastTrial('Billing Restricted');
    const agent = await fx.member(b, 'agent');
    await withIssuing(owner, async () => {
      await fx
        .call(admin.token, 'post', '/v1/platform/billing/subscriptions', { merchantId: b.merchantId })
        .expect(201);
      await fx.call(admin.token, 'post', '/v1/platform/billing/invoices/issue').expect(200);
    });
    // As the scheduler leaves a business whose invoice is overdue; the rule itself is tested in packages/db.
    await owner.query(`UPDATE billing.subscriptions SET status = 'suspended' WHERE merchant_id = $1`, [
      b.merchantId,
    ]);

    const me = await fx.call(b.owner.token, 'get', '/v1/merchant/membership').expect(200);
    expect(me.body.restricted).toBe(true);
    expect(me.body.permissions).toContain('merchant.customers.read');
    expect(me.body.permissions).not.toContain('merchant.branches.manage');

    await fx.call(b.owner.token, 'get', '/v1/merchant/branches').expect(200);
    expectError(
      await fx.call(b.owner.token, 'post', '/v1/merchant/branches', { name: 'Second' }),
      402,
      'SUBSCRIPTION_SUSPENDED',
    );
    expectError(await asAgent(agent.token, '/v1/agent/membership'), 403, 'MERCHANT_SUSPENDED');
    expectError(await asAgent(agent.token, '/v1/agent/customers'), 403, 'MERCHANT_SUSPENDED');

    const invoices = await fx.call(b.owner.token, 'get', '/v1/merchant/subscription/invoices').expect(200);
    const claimed = await fx
      .call(b.owner.token, 'post', '/v1/merchant/subscription/payments', {
        invoiceId: invoices.body.items[0].invoiceId,
        amountMinor: invoices.body.items[0].amount.amountMinor,
        method: 'bank_transfer',
        reference: `BANK-${b.merchantId.slice(-12)}`,
      })
      .set('Idempotency-Key', `restricted-${b.merchantId}`)
      .expect(201);
    // Reporting restores nothing.
    expect((await fx.call(b.owner.token, 'get', '/v1/merchant/membership')).body.restricted).toBe(true);

    await fx
      .call(admin.token, 'post', `/v1/platform/billing/payments/${claimed.body.paymentId}/confirm`)
      .expect(204);
    expect((await fx.call(b.owner.token, 'get', '/v1/merchant/membership')).body.restricted).toBe(false);
    await fx.call(b.owner.token, 'post', '/v1/merchant/branches', { name: 'Second' }).expect(201);
    await asAgent(agent.token, '/v1/agent/membership').expect(200);
  });
});
