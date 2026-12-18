import { createHmac, randomUUID } from 'node:crypto';
import { TestRefund } from '@alphakolect/contracts';
import { connectionUrl, createTestDatabase, dropTestDatabase, migrateDeploy } from '@alphakolect/db/testing';
import { afterAll, expect, it } from 'vitest';
import request from 'supertest';
import { PaystackProvider } from '../../src/integrations/payments/paystack-provider.js';
import { TestRefundWorker } from '../../src/modules/payments/test-refund-worker.js';
import { createDb } from '../../src/platform/db.js';
import { createTestApp } from '../support/app.js';
import { expectError, tenancyFixtures } from '../support/tenancy.js';

const database = await createTestDatabase();
try {
  migrateDeploy(database);
} catch (error) {
  await dropTestDatabase(database);
  throw error;
}
afterAll(() => dropTestDatabase(database));
const databaseUrl = connectionUrl('app', database);
const ownerUrl = connectionUrl('migrator', database);
const workerDb = createDb(connectionUrl('worker', database));
afterAll(() => workerDb.close());
let answer: typeof globalThis.fetch;
const testKey = 'sk_test_0123456789abcdef'; // gitleaks:allow
const provider = new PaystackProvider({
  secretKey: testKey,
  preferredBank: 'test-bank',
  walletEmailDomain: 'example.test',
  fetch: (input, init) => answer(input, init),
});
const { app, auth, db } = await createTestApp({
  databaseUrl,
  paymentProvider: null,
  testRefundProvider: provider,
});
const { owner, business, call, member, platformAdmin } = tenancyFixtures(app, auth, ownerUrl);
const disabled = await createTestApp({ databaseUrl, paymentProvider: null });
const disabledFixtures = tenancyFixtures(disabled.app, disabled.auth, ownerUrl);
const checkoutRefunds = (checkoutId: string) => `/v1/merchant/payments/test-checkouts/${checkoutId}/refunds`;
const refundPath = (id: string) => `/v1/merchant/payments/test-refunds/${id}`;
const json = (data: unknown) => new Response(JSON.stringify({ status: true, data }));

const hosted = process.env.PAYSTACK_REFUND_RECOVERY === 'run';
const hostedKey = hosted ? (process.env.PAYSTACK_TEST_SECRET_KEY ?? '') : '';
if (hosted && (!/^sk_test_[A-Za-z0-9]+$/.test(hostedKey) || process.env.PAYMENT_PROVIDER !== 'disabled'))
  throw new Error('Hosted refund recovery requires a test key and PAYMENT_PROVIDER=disabled');

it.runIf(hosted)(
  'requeues an existing refund and verifies it with read-only Paystack sandbox calls',
  async () => {
    const checkoutId = '01a2871a-4c79-701c-88fe-04bd1727321d';
    const refundId = checkoutId;
    const reference = `ak-refund-${refundId}`;
    const b = await business();
    const admin = await platformAdmin();
    await owner.query(
      `INSERT INTO payments.test_checkout_intents
       (id, merchant_id, actor_identity_id, request_digest, status, amount_minor, created_at)
     VALUES ($1, $2, $3, $4, 'successful', 25000, CURRENT_TIMESTAMP)`,
      [checkoutId, b.merchantId, b.owner.identityId, 'a'.repeat(64)],
    );
    await owner.query(
      `INSERT INTO payments.test_checkout_refunds
       (id, merchant_id, intent_id, actor_identity_id, request_digest, amount_minor, currency,
        reason, status, accounting_status, version, created_at, lookup_attempts)
     VALUES ($1, $2, $1, $3, $4, 25000, 'NGN', 'Reconstructed sandbox fixture',
             'dispatching', 'none', 1, CURRENT_TIMESTAMP, 12)`,
      [refundId, b.merchantId, b.owner.identityId, 'b'.repeat(64)],
    );
    const sent: string[] = [];
    const sandbox = new PaystackProvider({
      secretKey: hostedKey,
      preferredBank: 'test-bank',
      walletEmailDomain: 'example.test',
      fetch: (input, init) => {
        const url = new URL(String(input));
        const allowed =
          (url.pathname === '/refund' && url.searchParams.get('reference') === reference) ||
          url.pathname === '/refund/19688643';
        expect([url.origin, init?.method, allowed]).toEqual(['https://api.paystack.co', 'GET', true]);
        sent.push(url.pathname);
        return fetch(input, { ...init, redirect: 'error' });
      },
    });
    const body = JSON.stringify({
      event: 'refund.processed',
      data: {
        domain: 'test',
        currency: 'NGN',
        amount: '25000',
        refund_reference: reference,
        transaction_reference: checkoutId,
      },
    });
    // Locally signed fixture. This checks ingress and deduplication, not provider delivery.
    const signature = createHmac('sha512', testKey).update(body).digest('hex');
    const deliver = () =>
      request(app)
        .post('/v1/webhooks/paystack/test-refunds')
        .type('json')
        .set('x-paystack-signature', signature)
        .send(body);
    for (const res of await Promise.all([deliver(), deliver()])) expect(res.status).toBe(200);
    const inbox = await owner.query(
      'SELECT scheduled FROM payments.test_refund_notifications WHERE refund_reference = $1',
      [reference],
    );
    expect(inbox.rows).toEqual([{ scheduled: false }]);
    const requeue = await call(
      admin.token,
      'post',
      `/v1/platform/payments/test-refunds/${refundId}/requeue`,
      {
        note: 'Reconcile original Paystack sandbox refund',
      },
    ).set('Idempotency-Key', randomUUID());
    expect(requeue.status, JSON.stringify(requeue.body)).toBe(200);
    await owner.query(
      "UPDATE payments.test_checkout_refunds SET lookup_due_at = '1900-01-01' WHERE id = $1",
      [refundId],
    );
    await new TestRefundWorker(workerDb, sandbox).runOnce();
    const outcome = await call(b.owner.token, 'get', refundPath(refundId));
    expect(outcome.body).toMatchObject({ status: 'processed', accountingStatus: 'pending' });
    const evidence = await owner.query(
      'SELECT provider_refund_id, provider_updated_at FROM payments.test_checkout_refunds WHERE id = $1',
      [refundId],
    );
    expect(evidence.rows).toEqual([
      { provider_refund_id: '19688643', provider_updated_at: expect.any(Date) },
    ]);
    expect(sent).toEqual(['/refund', '/refund/19688643']);
  },
  30000,
);

it('durably deduplicates signed refund hints and audits idempotent operator requeue without a second POST', async () => {
  const { b, checkoutId, submit } = await fixture();
  let posts = 0;
  let verified = false;
  let reference = '';
  answer = async (input, init) => {
    if (init?.method === 'POST') {
      posts++;
      reference = JSON.parse(String(init.body)).reference;
      throw new Error('Lost refund acceptance');
    }
    if (new URL(String(input)).pathname === '/refund') return json(verified ? [{ id: 701, reference }] : []);
    return json({
      id: 701,
      reference,
      transaction_reference: checkoutId,
      status: 'processed',
      currency: 'NGN',
      domain: 'test',
      amount: 15000,
      refunded_at: '2026-12-18T10:08:00.000Z',
    });
  };
  const refund = TestRefund.parse((await submit()).body);
  const url = '/v1/webhooks/paystack/test-refunds';
  const hint = {
    domain: 'test',
    currency: 'NGN',
    amount: '15000',
    refund_reference: reference,
    transaction_reference: checkoutId,
    customer: { email: 'never-retain@example.test' },
  };
  const raw = (event: string, changes: object = {}) =>
    JSON.stringify({ event, data: { ...hint, ...changes } }, null, 2);
  const sign = (body: string) => createHmac('sha512', testKey).update(body).digest('hex');
  const deliver = (body: string, signature = sign(body)) =>
    request(app).post(url).type('json').set('x-paystack-signature', signature).send(body);
  const processed = raw('refund.processed');
  expect((await deliver(processed + ' ', sign(processed))).status).toBe(401);
  expect((await deliver(raw('refund.processed', { domain: 'live' }))).status).toBe(200);
  expect((await deliver(raw('refund.processing', { refund_reference: null }))).status).toBe(200);
  const pending = raw('refund.pending', { refund_reference: null, reference });
  for (const res of await Promise.all([deliver(pending), deliver(pending)]))
    expect([res.status, res.body]).toEqual([200, { received: true }]);
  expect((await deliver(raw('refund.failed', { amount: '15001' }))).status).toBe(200);
  for (const res of await Promise.all([deliver(processed), deliver(processed)]))
    expect([res.status, res.body]).toEqual([200, { received: true }]);
  const { rows: inbox } = await owner.query(
    'SELECT event_type, scheduled, to_jsonb(n)::text AS stored FROM payments.test_refund_notifications n WHERE checkout_reference = $1',
    [checkoutId],
  );
  expect(inbox).toHaveLength(4);
  expect(
    inbox
      .filter((row) => row.scheduled)
      .map((row) => row.event_type)
      .sort(),
  ).toEqual(['refund.pending', 'refund.processed']);
  expect(inbox.every((row) => !row.stored.includes('never-retain'))).toBe(true);
  expect((await call(b.owner.token, 'get', refundPath(refund.id))).body.status).toBe('dispatching');

  const admin = await platformAdmin();
  const path = `/v1/platform/payments/test-refunds/${refund.id}/requeue`;
  const requeue = (token = admin.token, note = 'Recheck the original provider reference') =>
    call(token, 'post', path, { note }).set('Idempotency-Key', 'review-sandbox-refund-01');
  expect((await requeue(b.owner.token)).status).toBe(403);
  expectError(await requeue(), 409, 'INVALID_LIFECYCLE_TRANSITION');
  await owner.query(
    'UPDATE payments.test_checkout_refunds SET lookup_attempts = 12, lookup_due_at = NULL WHERE id = $1',
    [refund.id],
  );
  await owner.query(
    "ALTER TABLE payments.test_refund_requeues ADD CONSTRAINT block_test_requeue CHECK (note <> 'Recheck the original provider reference') NOT VALID",
  );
  try {
    expect((await requeue()).status).toBe(500);
    expect((await call(b.owner.token, 'get', refundPath(refund.id))).body.reconciliation).toBe(
      'needs-review',
    );
  } finally {
    await owner.query('ALTER TABLE payments.test_refund_requeues DROP CONSTRAINT block_test_requeue');
  }
  for (const res of await Promise.all([requeue(), requeue()]))
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  expectError(await requeue(admin.token, 'Altered explanation'), 409, 'IDEMPOTENCY_KEY_REUSED');
  const { rows } = await owner.query(
    'SELECT actor_identity_id, note FROM payments.test_refund_requeues WHERE refund_id = $1',
    [refund.id],
  );
  expect(rows).toEqual([
    { actor_identity_id: admin.identityId, note: 'Recheck the original provider reference' },
  ]);
  // The worker alone advances status. Pin this refund first to avoid older test fixtures in the queue.
  await owner.query("UPDATE payments.test_checkout_refunds SET lookup_due_at = '1900-01-01' WHERE id = $1", [
    refund.id,
  ]);
  verified = true;
  await new TestRefundWorker(workerDb, provider).runOnce();
  expect((await deliver(raw('refund.pending'))).status).toBe(200);
  expect((await call(b.owner.token, 'get', refundPath(refund.id))).body).toMatchObject({
    status: 'processed',
    accountingStatus: 'pending',
  });
  expect(posts).toBe(1);
});

async function fixture() {
  const b = await business();
  const { rows } = await owner.query<{ id: string }>(
    `INSERT INTO payments.test_checkout_intents
     (merchant_id, actor_identity_id, request_digest, status, amount_minor, created_at)
     VALUES ($1, $2, $3, 'successful', 25000, CURRENT_TIMESTAMP) RETURNING id`,
    [b.merchantId, b.owner.identityId, 'a'.repeat(64)],
  );
  const checkoutId = rows[0]!.id;
  const key = randomUUID();
  const submit = (token = b.owner.token) =>
    call(token, 'post', checkoutRefunds(checkoutId), {
      amountMinor: '15000',
      reason: 'Duplicate collection',
    }).set('Idempotency-Key', key);
  return { b, checkoutId, submit };
}

it('scopes refund writes and reads, and reconciles one lost POST through competing lookup workers', async () => {
  const { b, checkoutId, submit } = await fixture();
  let reference = '';
  let posts = 0;
  let reads = 0;
  let lookupUnavailable = true;
  answer = async (input, init) => {
    const url = new URL(String(input));
    if (init?.method === 'POST') {
      posts++;
      reference = JSON.parse(String(init.body)).reference;
      throw new Error('Simulated lost POST response after acceptance');
    }
    if (url.pathname === '/refund') {
      reads++;
      expect(url.searchParams.get('reference')).toBe(reference);
      if (lookupUnavailable) throw new Error('Simulated lookup timeout');
      return json([{ reference, id: 19001 }]);
    }
    return json({
      reference,
      id: 19001,
      transaction_reference: checkoutId,
      amount: 15000,
      currency: 'NGN',
      domain: 'test',
      status: 'processed',
      updatedAt: '2026-12-18T10:06:00.000Z',
    });
  };
  const initial = await submit();
  expect(initial.status, JSON.stringify(initial.body)).toBe(200);
  expect(initial.headers['cache-control']).toBe('no-store');
  const refund = TestRefund.parse(initial.body);
  expect(refund).toMatchObject({ status: 'dispatching', accountingStatus: 'none', reference });
  const other = await business();
  const staff = await member(b, 'staff');
  expectError(await submit(staff.token), 403, 'FORBIDDEN');
  expectError(await submit(other.owner.token), 404, 'NOT_FOUND');
  expectError(await call(other.owner.token, 'get', refundPath(refund.id)), 404, 'NOT_FOUND');
  expectError(await call(staff.token, 'get', refundPath(refund.id)), 403, 'FORBIDDEN');
  expect((await call(other.owner.token, 'get', checkoutRefunds(checkoutId))).body).toEqual({
    items: [],
    nextBefore: null,
  });
  expect((await call(b.owner.token, 'get', `${checkoutRefunds(checkoutId)}?limit=1`)).body).toEqual({
    items: [refund],
    nextBefore: null,
  });
  expect(reads).toBe(0);

  const due = () =>
    owner.query("UPDATE payments.test_checkout_refunds SET lookup_due_at = '2000-01-01' WHERE id = $1", [
      refund.id,
    ]);
  const worker = new TestRefundWorker(workerDb, provider);
  await due();
  await Promise.all([worker.runOnce(), worker.runOnce()]);
  expect(reads).toBe(1);
  await worker.runOnce();
  expect(reads).toBe(1);
  const { rows } = await owner.query(
    'SELECT lookup_attempts, lookup_result, lookup_lease_token FROM payments.test_checkout_refunds WHERE id = $1',
    [refund.id],
  );
  expect(rows).toEqual([{ lookup_attempts: 1, lookup_result: 'unavailable', lookup_lease_token: null }]);

  await due();
  const [expired] = await workerDb.query<{ lookup_lease_token: string }>(
    'SELECT * FROM payments.claim_test_refund_lookup()',
  );
  await owner.query(
    "UPDATE payments.test_checkout_refunds SET lookup_lease_until = '2000-01-01' WHERE id = $1",
    [refund.id],
  );
  lookupUnavailable = false;
  await new TestRefundWorker(workerDb, provider).runOnce();
  expect(posts).toBe(1);
  expect(reads).toBe(2);
  const current = await call(b.owner.token, 'get', refundPath(refund.id));
  expect(current.body).toEqual({
    ...refund,
    status: 'processed',
    accountingStatus: 'pending',
    reconciliation: 'complete',
  });
  expect((await submit()).body).toEqual(current.body);
  const [result] = await workerDb.query<{ outcome: string }>(
    "SELECT payments.finish_test_refund_lookup($1, $2, 'not_found', NULL, NULL, NULL) AS outcome",
    [refund.id, expired!.lookup_lease_token],
  );
  expect(result).toEqual({ outcome: 'stale' });
  const [checkout] = await db.query<{ status: string }>(
    "SELECT (intent).status FROM payments.record_test_checkout($1, $2, 0, 'reversed', NULL, NULL)",
    [b.owner.sessionId, checkoutId],
  );
  expect(checkout).toEqual({ status: 'successful' });
  const history = await owner.query(
    'SELECT status, actor_identity_id FROM payments.test_checkout_refund_events WHERE refund_id = $1 ORDER BY version',
    [refund.id],
  );
  expect(history.rows.at(-1)).toEqual({ status: 'processed', actor_identity_id: null });
  const money = await owner.query(
    `SELECT (SELECT count(*) FROM payments.test_checkout_journal WHERE intent_id = $1) AS sandbox,
            (SELECT count(*) FROM ledger.journal_entries WHERE merchant_id = $2) AS ledger`,
    [checkoutId, b.merchantId],
  );
  expect(money.rows).toEqual([{ sandbox: '0', ledger: '0' }]);
});

it('does not expose refunds without the sandbox dependency', async () => {
  const b = await disabledFixtures.business();
  expectError(
    await disabledFixtures.call(b.owner.token, 'get', refundPath('01900000-0000-7000-8000-00000000dead')),
    503,
    'PAYMENTS_UNAVAILABLE',
  );
});

it('pages through stored refunds and preserves capacity after lookup exhaustion', async () => {
  const { b, checkoutId, submit } = await fixture();
  let posts = 0;
  let lookups = 0;
  answer = async (_input, init) => {
    if (init?.method === 'POST') {
      posts++;
      return json({});
    }
    lookups++;
    return json([]);
  };
  const first = TestRefund.parse((await submit()).body);
  const response = await call(b.owner.token, 'post', checkoutRefunds(checkoutId), {
    amountMinor: '10000',
    reason: 'Second partial sandbox record',
  }).set('Idempotency-Key', randomUUID());
  const second = TestRefund.parse(response.body);
  const list = (query: string) => call(b.owner.token, 'get', `${checkoutRefunds(checkoutId)}${query}`);
  const [higher, lower] = first.id > second.id ? [first, second] : [second, first];
  expect((await list('?limit=1')).body).toEqual({ items: [higher], nextBefore: higher.id });
  expect((await list(`?limit=1&before=${higher.id}`)).body).toEqual({ items: [lower], nextBefore: null });

  await owner.query(
    "UPDATE payments.test_checkout_refunds SET lookup_attempts = 11, lookup_due_at = '2000-01-01' WHERE id = $1",
    [first.id],
  );
  await new TestRefundWorker(workerDb, provider).runOnce();
  expect((await call(b.owner.token, 'get', refundPath(first.id))).body).toEqual({
    ...first,
    reconciliation: 'needs-review',
  });
  expectError(
    await call(b.owner.token, 'post', checkoutRefunds(checkoutId), {
      amountMinor: '1',
      reason: 'Cannot reuse exhausted capacity',
    }).set('Idempotency-Key', randomUUID()),
    409,
    'CONFLICT',
  );
  expect(posts).toBe(2);
  expect(lookups).toBe(3);
});
