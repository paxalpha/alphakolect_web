import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createTestApp } from '../support/app.js';
import { billingResources } from '../support/billing.js';
import { expectError, tenancyFixtures } from '../support/tenancy.js';

// What the people of a restricted business can still do (BR-10.4), a test for each line of the pull request's matrix.
// The business is suspended directly, as the scheduler leaves it; when that happens is the database's rule.

const { app, auth } = await createTestApp();
const fx = tenancyFixtures(app, auth);
const { owner, business, member, platformAdmin, call } = fx;

const TICKETS = '/v1/merchant/support/tickets';
const key = () => `restricted-${randomBytes(8).toString('hex')}`;
const question = { category: 'other', subject: 'We have paid', message: 'Please look.' };
const words = `Synthetic announcement ${randomBytes(4).toString('hex')}`;
const asked = `Synthetic restricted question ${randomBytes(4).toString('hex')}?`;

/** A restricted business, with a cashier whose role allows the reads, payment and support, and a colleague with none. */
async function restricted() {
  const b = await business('Restricted Matrix');
  const { invoiceId } = await billingResources(owner, b.merchantId);
  for (const permission of [
    'merchant.customers.read',
    'merchant.customers.manage',
    'merchant.subscription.read',
    'merchant.subscription.pay',
    'merchant.support.read',
    'merchant.support.create',
  ])
    await owner.query(
      `INSERT INTO tenancy.role_permissions (merchant_id, role_id, permission) VALUES ($1, $2, $3)`,
      [b.merchantId, b.roleId, permission],
    );
  const cashier = await member(b, 'staff');
  const {
    rows: [bare],
  } = await owner.query(`INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, 'None') RETURNING id`, [
    b.merchantId,
  ]);
  const colleague = await member({ merchantId: b.merchantId, roleId: bare.id }, 'staff');
  const agent = await member(b, 'agent');
  await owner.query(`UPDATE billing.subscriptions SET status = 'suspended' WHERE merchant_id = $1`, [
    b.merchantId,
  ]);
  return { ...b, invoiceId, cashier, colleague, agent };
}

type Restricted = Awaited<ReturnType<typeof restricted>>;
const payment = (b: Restricted) => ({
  invoiceId: b.invoiceId,
  amountMinor: '500000',
  method: 'bank_transfer',
  reference: `BANK-${b.merchantId.slice(-12)}`,
});

beforeAll(async () => {
  const admin = await platformAdmin();
  await call(admin.token, 'post', '/v1/platform/support/announcements', { title: words, body: 'Words.' })
    .set('Idempotency-Key', key())
    .expect(201);
  await call(admin.token, 'post', '/v1/platform/support/faqs', {
    question: asked,
    answer: 'So.',
    position: 1,
    published: true,
  })
    .set('Idempotency-Key', key())
    .expect(201);
});

/** Open a ticket, read it, reply, and see what AlphaKolect has told. */
async function usesSupport(token: string) {
  const opened = await call(token, 'post', TICKETS, question).set('Idempotency-Key', key()).expect(201);
  const ticket = `${TICKETS}/${opened.body.id as string}`;
  await call(token, 'post', `${ticket}/messages`, { message: 'Still.' })
    .set('Idempotency-Key', key())
    .expect(204);
  expect((await call(token, 'get', ticket).expect(200)).body.messages).toHaveLength(2);
  await call(token, 'get', TICKETS).expect(200);
  const told = await call(token, 'get', '/v1/merchant/support/announcements').expect(200);
  expect(told.body.items.map((a: { title: string }) => a.title)).toContain(words);
  const faqs = await call(token, 'get', '/v1/merchant/support/faqs').expect(200);
  expect(faqs.body.items.map((f: { question: string }) => f.question)).toContain(asked);
}

/** What the restriction holds back: a change, answered with why. */
const refusedAChange = async (token: string) =>
  expectError(
    await call(token, 'post', '/v1/merchant/branches', { name: 'Second' }),
    402,
    'SUBSCRIPTION_SUSPENDED',
  );

describe('the owner of a restricted business', () => {
  it('reads the records and notices, sees what is owed and reports a payment', async () => {
    const b = await restricted();
    for (const path of ['/v1/merchant/customers', '/v1/merchant/branches', '/v1/notifications'])
      await call(b.owner.token, 'get', path).expect(200);
    await call(b.owner.token, 'get', '/v1/merchant/subscription/invoices').expect(200);
    await call(b.owner.token, 'post', '/v1/merchant/subscription/payments', payment(b))
      .set('Idempotency-Key', key())
      .expect(201);
  });

  it('opens, reads and replies to a ticket, and sees announcements and FAQs', async () => {
    await usesSupport((await restricted()).owner.token);
  });

  it('is refused a change', async () => {
    await refusedAChange((await restricted()).owner.token);
  });
});

describe('a staff member of a restricted business', () => {
  it('reads and reports a payment as the role allows', async () => {
    const b = await restricted();
    await call(b.cashier.token, 'get', '/v1/merchant/customers').expect(200);
    await call(b.cashier.token, 'get', '/v1/merchant/subscription/invoices').expect(200);
    await call(b.cashier.token, 'post', '/v1/merchant/subscription/payments', payment(b))
      .set('Idempotency-Key', key())
      .expect(201);
    await refusedAChange(b.cashier.token);
  });

  it('uses support as the role allows', async () => {
    await usesSupport((await restricted()).cashier.token);
  });

  it('without the permission is refused as before, not for the restriction', async () => {
    const b = await restricted();
    expectError(await call(b.colleague.token, 'get', TICKETS), 403, 'FORBIDDEN');
    expectError(
      await call(b.colleague.token, 'post', TICKETS, question).set('Idempotency-Key', key()),
      403,
      'FORBIDDEN',
    );
  });
});

describe('an agent of a restricted business', () => {
  it('is refused everything, support with it', async () => {
    const b = await restricted();
    // Agents are a mobile audience: they present a bearer token, never the web cookie.
    const as = (path: string) => request(app).get(path).set('Authorization', `Bearer ${b.agent.token}`);
    expectError(await as('/v1/agent/membership'), 403, 'MERCHANT_SUSPENDED');
    expectError(await as('/v1/agent/customers'), 403, 'MERCHANT_SUSPENDED');
    expectError(await as('/v1/agent/collections'), 403, 'MERCHANT_SUSPENDED');
    // Support is the web app's, which takes its cookie only: an agent's token signs nobody in there.
    expectError(await as(TICKETS), 401, 'UNAUTHENTICATED');
  });
});
