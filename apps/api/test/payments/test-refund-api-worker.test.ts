import { randomUUID } from 'node:crypto';
import { TestRefund } from '@alphakolect/contracts';
import { connectionUrl, createTestDatabase, dropTestDatabase, migrateDeploy } from '@alphakolect/db/testing';
import { afterAll, expect, it } from 'vitest';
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
const provider = new PaystackProvider({
  secretKey: 'sk_test_0123456789abcdef', // gitleaks:allow
  preferredBank: 'test-bank',
  walletEmailDomain: 'example.test',
  fetch: (input, init) => answer(input, init),
});
const { app, auth, db } = await createTestApp({
  databaseUrl,
  paymentProvider: null,
  testRefundProvider: provider,
});
const { owner, business, call, member } = tenancyFixtures(app, auth, ownerUrl);
const disabled = await createTestApp({ databaseUrl, paymentProvider: null });
const disabledFixtures = tenancyFixtures(disabled.app, disabled.auth, ownerUrl);
const checkoutRefunds = (checkoutId: string) => `/v1/merchant/payments/test-checkouts/${checkoutId}/refunds`;
const refundPath = (id: string) => `/v1/merchant/payments/test-refunds/${id}`;
const json = (data: unknown) => new Response(JSON.stringify({ status: true, data }));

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
