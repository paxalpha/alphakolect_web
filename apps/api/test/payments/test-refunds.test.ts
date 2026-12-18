import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PaystackProvider } from '../../src/integrations/payments/paystack-provider.js';
import { TestRefundService } from '../../src/modules/payments/test-refunds.js';
import { ngn } from '../../src/platform/money.js';
import type { TenantContext } from '../../src/platform/tenant.js';
import { createTestApp } from '../support/app.js';
import { tenancyFixtures } from '../support/tenancy.js';

const { app, db, auth } = await createTestApp({ paymentProvider: null });
const { owner, business, member } = tenancyFixtures(app, auth);
const json = (data: unknown) => new Response(JSON.stringify({ status: true, data }));
const initialProviderTime = '2026-12-18T10:00:00.000Z';
const syntheticTestKey = 'sk_test_0123456789abcdef'; // gitleaks:allow

function provider(fetch: typeof globalThis.fetch, key = syntheticTestKey) {
  return new PaystackProvider({
    secretKey: key,
    preferredBank: 'test-bank',
    walletEmailDomain: 'example.test',
    fetch,
  });
}

async function paidCheckout() {
  const b = await business();
  const checkoutId = randomUUID();
  await owner.query(
    `INSERT INTO payments.test_checkout_intents
     (id, merchant_id, actor_identity_id, request_digest, status, amount_minor, created_at)
     VALUES ($1, $2, $3, $4, 'successful', 25000, CURRENT_TIMESTAMP)`,
    [checkoutId, b.merchantId, b.owner.identityId, 'a'.repeat(64)],
  );
  const tenant: TenantContext = {
    ...b.owner,
    merchantId: b.merchantId,
    audience: 'merchant',
    kind: 'owner',
    roleId: null,
    branchId: null,
    branchStatus: null,
    permissions: ['merchant.checkout.test'],
  };
  return { b, tenant, checkoutId };
}

const refund = (checkoutId: string, amountMinor = '25000') => ({
  checkoutId,
  amountMinor,
  idempotencyKey: randomUUID(),
  reason: 'Duplicate collection',
});

describe('durable sandbox refunds', () => {
  it('recovers the same refund after a lost response with one POST and one durable record', async () => {
    const { tenant, checkoutId } = await paidCheckout();
    let posts = 0;
    let reference = '';
    let state = 'pending';
    let updatedAt = initialProviderTime;
    const service = new TestRefundService(
      db,
      provider(async (input, init) => {
        const url = new URL(String(input));
        if (init?.method === 'POST') {
          posts++;
          const payload = JSON.parse(String(init.body));
          reference = payload.reference;
          expect(payload).toEqual({ transaction: checkoutId, reference, amount: 25000, currency: 'NGN' });
          throw new Error('Paystack accepted the request before the response was lost');
        }
        if (url.pathname === '/refund') {
          expect(url.searchParams.get('reference')).toBe(reference);
          return json([{ reference, id: 10001 }]);
        }
        expect(url.pathname).toBe('/refund/10001');
        return json({
          id: 10001,
          reference,
          transaction_reference: checkoutId,
          status: state,
          updatedAt,
          amount: 25000,
          currency: 'NGN',
          domain: 'test',
        });
      }),
    );
    const input = refund(checkoutId);
    const first = await service.run(tenant, input);
    expect(first).toMatchObject({ status: 'dispatching', accountingStatus: 'none' });
    expect(first.reference).toBe(reference);
    const pending = await service.run(tenant, input);
    expect(pending).toMatchObject({ id: first.id, status: 'pending', accountingStatus: 'none' });
    state = 'processed';
    updatedAt = '2026-12-18T10:05:00.000Z';
    const observed = await Promise.all([service.run(tenant, input), service.run(tenant, input)]);
    expect(observed).toEqual(
      Array(2).fill({
        ...pending,
        status: 'processed',
        accountingStatus: 'pending',
        reconciliation: 'complete',
      }),
    );
    state = 'failed';
    expect(await service.run(tenant, input)).toEqual(observed[0]);
    expect(posts).toBe(1);

    const { rows } = await owner.query(
      `SELECT status, version FROM payments.test_checkout_refund_events WHERE refund_id = $1 ORDER BY version`,
      [first.id],
    );
    expect(rows).toEqual([
      { status: 'requested', version: 0 },
      { status: 'dispatching', version: 1 },
      { status: 'pending', version: 2 },
      { status: 'processed', version: 3 },
    ]);
  });

  it('replays the reconciled refund when the original POST acknowledgement arrives late', async () => {
    const { tenant, checkoutId } = await paidCheckout();
    const input = refund(checkoutId);
    let reference = '';
    let posts = 0;
    let signalPostStarted!: () => void;
    const postStarted = new Promise<void>((resolve) => {
      signalPostStarted = resolve;
    });
    let acknowledgePost!: () => void;
    const postAcknowledged = new Promise<void>((resolve) => {
      acknowledgePost = resolve;
    });
    const service = new TestRefundService(
      db,
      provider(async (request, init) => {
        if (init?.method === 'POST') {
          posts++;
          reference = JSON.parse(String(init.body)).reference;
          signalPostStarted();
          await postAcknowledged;
          return json({});
        }
        return new URL(String(request)).pathname === '/refund'
          ? json([{ id: 15001, reference }])
          : json({
              id: 15001,
              reference,
              transaction_reference: checkoutId,
              status: 'processed',
              updatedAt: initialProviderTime,
              amount: 25000,
              currency: 'NGN',
              domain: 'test',
            });
      }),
    );
    const original = service.run(tenant, input);
    // Observe either result, including a rejection, while the second request reconciles.
    const settled = Promise.allSettled([original]);
    try {
      await Promise.race([postStarted, original]);
      const reconciled = await service.run(tenant, input);
      expect(reconciled).toMatchObject({ status: 'processed', accountingStatus: 'pending' });
      acknowledgePost();
      expect(await settled).toEqual([{ status: 'fulfilled', value: reconciled }]);
      expect(posts).toBe(1);
    } finally {
      acknowledgePost();
      await settled;
    }
  });

  it('keeps failed refunds reserved and reconciles a later provider retry on the same reference', async () => {
    const { tenant, checkoutId } = await paidCheckout();
    let reference = '';
    let providerId = 15002;
    let state = 'failed';
    let updatedAt = initialProviderTime;
    let posts = 0;
    const service = new TestRefundService(
      db,
      provider(async (request, init) => {
        const url = new URL(String(request));
        if (init?.method === 'POST') {
          posts++;
          const payload = JSON.parse(String(init.body));
          if (payload.amount === 15000) reference = payload.reference;
          return json({});
        }
        if (url.pathname === '/refund')
          return json(url.searchParams.get('reference') === reference ? [{ id: providerId, reference }] : []);
        return json({
          id: providerId,
          reference,
          transaction_reference: checkoutId,
          status: state,
          updatedAt,
          amount: 15000,
          currency: 'NGN',
          domain: 'test',
        });
      }),
    );
    const input = refund(checkoutId, '15000');
    const failed = await service.run(tenant, input);
    expect(failed).toMatchObject({ status: 'failed', accountingStatus: 'none' });
    await expect(service.run(tenant, refund(checkoutId, '10001'))).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    await expect(service.run(tenant, refund(checkoutId, '10000'))).resolves.toMatchObject({
      status: 'submitted',
    });

    state = 'processing';
    updatedAt = '2026-12-18T10:01:00.000001Z';
    providerId = 15003;
    await expect(service.run(tenant, input)).rejects.toMatchObject({ code: 'CONFLICT' });
    providerId = 15002;
    const processing = { ...failed, status: 'processing' };
    await expect(service.run(tenant, input)).resolves.toEqual(processing);
    // A new lookup can still return an older provider observation, even with the latest local version.
    state = 'failed';
    updatedAt = initialProviderTime;
    await expect(service.run(tenant, input)).resolves.toEqual(processing);
    updatedAt = '2026-12-18T10:01:00.000Z';
    await expect(service.run(tenant, input)).resolves.toEqual(processing);
    updatedAt = '2026-12-18T10:01:00.000001Z';
    await expect(service.run(tenant, input)).rejects.toMatchObject({ code: 'CONFLICT' });
    state = 'processing';
    await expect(service.run(tenant, input)).resolves.toEqual(processing);
    // A newer observation of the same status must advance the cutoff.
    updatedAt = '2026-12-18T10:02:00.000Z';
    await expect(service.run(tenant, input)).resolves.toEqual(processing);
    state = 'failed';
    updatedAt = '2026-12-18T10:01:30.000Z';
    await expect(service.run(tenant, input)).resolves.toEqual(processing);

    state = 'needs-attention';
    updatedAt = '2026-12-18T10:02:30.000Z';
    await expect(service.run(tenant, input)).resolves.toEqual({ ...processing, status: state });
    state = 'processing';
    updatedAt = '2026-12-18T10:02:40.000Z';
    await expect(service.run(tenant, input)).resolves.toEqual(processing);
    const unbounded = await db.query<{ outcome: string }>(
      "SELECT outcome FROM payments.record_test_checkout_refund($1, $2, 0, 'failed', $3, 'infinity')",
      [tenant.sessionId, failed.id, providerId],
    );
    expect(unbounded).toEqual([{ outcome: 'evidence_conflict' }]);

    state = 'processed';
    updatedAt = '2026-12-18T10:03:00.000Z';
    await expect(service.run(tenant, input)).resolves.toEqual({
      ...failed,
      status: 'processed',
      accountingStatus: 'pending',
      reconciliation: 'complete',
    });
    expect(posts).toBe(2);
    const { rows } = await owner.query(
      `SELECT status, to_char(provider_updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                AS provider_time
         FROM payments.test_checkout_refund_events WHERE refund_id = $1 ORDER BY version`,
      [failed.id],
    );
    expect(rows).toEqual([
      { status: 'requested', provider_time: null },
      { status: 'dispatching', provider_time: null },
      { status: 'submitted', provider_time: null },
      { status: 'failed', provider_time: '2026-12-18T10:00:00.000000Z' },
      { status: 'processing', provider_time: '2026-12-18T10:01:00.000001Z' },
      { status: 'processing', provider_time: '2026-12-18T10:02:00.000000Z' },
      { status: 'needs-attention', provider_time: '2026-12-18T10:02:30.000000Z' },
      { status: 'processing', provider_time: '2026-12-18T10:02:40.000000Z' },
      { status: 'processed', provider_time: '2026-12-18T10:03:00.000000Z' },
    ]);
    const { rows: stored } = await owner.query(
      'SELECT provider_updated_at FROM payments.test_checkout_refunds WHERE id = $1',
      [failed.id],
    );
    expect(stored).toEqual([{ provider_updated_at: new Date(updatedAt) }]);
    const lateDispatch = await db.query<{ outcome: string }>(
      "SELECT outcome FROM payments.record_test_checkout_refund($1, $2, 0, 'dispatching', NULL, NULL)",
      [tenant.sessionId, failed.id],
    );
    expect(lateDispatch).toEqual([{ outcome: 'unchanged' }]);
  });

  it('serializes distinct reservations against the captured amount and refuses key reuse', async () => {
    const { tenant, checkoutId } = await paidCheckout();
    const service = new TestRefundService(
      db,
      provider(async (_input, init) => json(init?.method === 'POST' ? {} : [])),
    );
    const first = refund(checkoutId, '15000');
    const second = refund(checkoutId, '15000');
    const results = await Promise.allSettled([service.run(tenant, first), service.run(tenant, second)]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'CONFLICT' },
    });
    const accepted = results[0]?.status === 'fulfilled' ? first : second;
    await expect(service.run(tenant, { ...accepted, reason: 'Changed reason' })).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
    await expect(service.run(tenant, refund(checkoutId, '10000'))).resolves.toMatchObject({
      status: 'submitted',
    });
    await expect(service.run(tenant, refund(checkoutId, '1'))).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('refuses cross-tenant, staff and invalid-amount requests before provider access', async () => {
    const { b, tenant, checkoutId } = await paidCheckout();
    const other = await paidCheckout();
    const staff = await member(b, 'staff');
    const service = new TestRefundService(
      db,
      provider(async () => {
        throw new Error('Provider access was unexpected');
      }),
    );
    await expect(service.run(other.tenant, refund(checkoutId))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      service.run({ ...tenant, ...staff, kind: 'staff' }, refund(checkoutId)),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(service.run(tenant, refund(checkoutId, '0'))).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
  });

  it('rolls back the refund, history and capacity together when its transaction fails', async () => {
    const { tenant, checkoutId } = await paidCheckout();
    const digest = 'b'.repeat(64);
    await expect(
      db.transaction(async (tx) => {
        const [wrongCurrency] = await tx.query<{ outcome: string }>(
          'SELECT outcome FROM payments.reserve_test_checkout_refund($1, $2, $3, $4, $5, $6)',
          [tenant.sessionId, checkoutId, digest, '25000', 'USD', 'Refund under test'],
        );
        expect(wrongCurrency?.outcome).toBe('invalid_request');
        const [reserved] = await tx.query<{ outcome: string }>(
          'SELECT outcome FROM payments.reserve_test_checkout_refund($1, $2, $3, $4, $5, $6)',
          [tenant.sessionId, checkoutId, digest, '25000', 'NGN', 'Refund under test'],
        );
        expect(reserved?.outcome).toBe('reserved');
        throw new Error('Abort the transaction after writing the refund history');
      }),
    ).rejects.toThrow('Abort the transaction');
    const { rows } = await owner.query(
      `SELECT (SELECT count(*) FROM payments.test_checkout_refunds WHERE intent_id = $1) AS refunds,
              (SELECT count(*) FROM payments.test_checkout_refund_events WHERE merchant_id = $2) AS events`,
      [checkoutId, tenant.merchantId],
    );
    expect(rows).toEqual([{ refunds: '0', events: '0' }]);
    const service = new TestRefundService(
      db,
      provider(async (_input, init) => json(init?.method === 'POST' ? {} : [])),
    );
    await expect(service.run(tenant, refund(checkoutId))).resolves.toMatchObject({ status: 'submitted' });
  });

  it('rejects mismatched provider evidence and forbids using a live key', async () => {
    const order = { reference: 'ak-refund-example', checkoutReference: randomUUID(), amount: ngn(25000n) };
    const p = provider(async (input) =>
      new URL(String(input)).pathname === '/refund'
        ? json([{ id: 10002, reference: order.reference }])
        : json({
            id: 10002,
            reference: order.reference,
            transaction_reference: order.checkoutReference,
            status: 'processed',
            updatedAt: initialProviderTime,
            currency: 'NGN',
            amount: 25001,
            domain: 'test',
          }),
    );
    await expect(p.findTestRefund(order)).rejects.toMatchObject({ code: 'INVALID_EVENT' });
    const live = provider(async () => {
      throw new Error('Provider access was unexpected');
    }, 'sk_live_synthetic');
    await expect(live.submitTestRefund(order)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });

  it('keeps the reservation and reconciles the same refund when pending evidence has no update time', async () => {
    const { tenant, checkoutId } = await paidCheckout();
    let posts = 0;
    let reference: string;
    let processed = false;
    const service = new TestRefundService(
      db,
      provider(async (input, init) => {
        if (init?.method === 'POST') {
          posts++;
          reference = JSON.parse(String(init.body)).reference;
          return json({});
        }
        if (new URL(String(input)).pathname === '/refund') return json([{ id: 10004, reference }]);
        return json({
          id: 10004,
          reference,
          transaction_reference: checkoutId,
          status: processed ? 'processed' : 'pending',
          refunded_at: processed ? initialProviderTime : null,
          createdAt: '2026-12-18T09:00:00.000Z',
          currency: 'NGN',
          amount: 25000,
          domain: 'test',
        });
      }),
    );
    const command = refund(checkoutId);
    const first = await service.run(tenant, command);
    expect(first).toMatchObject({ status: 'submitted', accountingStatus: 'none' });
    expect(await service.run(tenant, command)).toEqual(first);
    await expect(service.run(tenant, { ...command, idempotencyKey: randomUUID() })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    processed = true;
    expect(await service.run(tenant, command)).toMatchObject({
      id: first.id,
      status: 'processed',
      accountingStatus: 'pending',
    });
    expect(posts).toBe(1);
  });

  it.each([undefined, 'not-a-timestamp', '2026-02-30T10:00:00.000Z'])(
    'rejects refund evidence with invalid provider update time %s',
    async (updatedAt) => {
      const order = { reference: 'ak-refund-no-time', checkoutReference: randomUUID(), amount: ngn(25000n) };
      const p = provider(async (input) =>
        new URL(String(input)).pathname === '/refund'
          ? json([{ id: 10003, reference: order.reference }])
          : json({
              id: 10003,
              reference: order.reference,
              transaction_reference: order.checkoutReference,
              status: 'processed',
              updatedAt,
              currency: 'NGN',
              amount: 25000,
              domain: 'test',
            }),
      );
      await expect(p.findTestRefund(order)).rejects.toMatchObject({ code: 'INVALID_EVENT' });
    },
  );
});
