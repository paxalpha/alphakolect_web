import { randomUUID } from 'node:crypto';
import { TestCheckoutIntent } from '@alphakolect/contracts';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { PaystackProvider } from '../../src/integrations/payments/paystack-provider.js';
import { createTestApp } from '../support/app.js';
import { expectError, tenancyFixtures } from '../support/tenancy.js';

const path = '/v1/merchant/payments/test-checkout';
const mailbox = 'checkout@example.test';
const checkoutUrl = 'https://checkout.paystack.com/synthetic-checkout';
const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status });
const verification = (reference: string, status = 'success') =>
  json({
    status: true,
    data: { reference, domain: 'test', currency: 'NGN', amount: 25000, channel: 'card', status },
  });
const initialized = (reference: string) =>
  json({ status: true, data: { reference, authorization_url: checkoutUrl } });

let answer: (url: URL, init: RequestInit) => Promise<Response> | Response;
const provider = new PaystackProvider({
  secretKey: 'sk_test_0123456789abcdef', // gitleaks:allow
  preferredBank: 'test-bank',
  walletEmailDomain: 'example.test',
  fetch: async (input, init) => answer(new URL(String(input)), init!),
});
const { app, auth, db } = await createTestApp({
  paymentProvider: null,
  testCheckout: { provider, email: mailbox },
});
const { owner, business, member, token, call } = tenancyFixtures(app, auth);

const start = (session: string, key: string, amountMinor = '25000') =>
  call(session, 'post', path, { amountMinor }).set('Idempotency-Key', key);
const intent = (response: request.Response) => {
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  expect(response.headers['cache-control']).toBe('no-store');
  return TestCheckoutIntent.parse(response.body);
};

describe('merchant test checkout intents', () => {
  it('reserves before sending and verifies the same reference after a lost provider response', async () => {
    const b = await business();
    const key = randomUUID();
    let reference = '';
    let sent: unknown;
    let stateAtDispatch: unknown;
    const calls: string[] = [];
    answer = async (url, init) => {
      calls.push(init.method!);
      if (init.method === 'POST') {
        const payload = JSON.parse(String(init.body));
        reference = payload.reference;
        sent = payload;
        const { rows } = await owner.query(
          'SELECT status FROM payments.test_checkout_intents WHERE id = $1 AND merchant_id = $2',
          [reference, b.merchantId],
        );
        stateAtDispatch = rows;
        throw new Error('Provider committed but initialization response was lost');
      }
      expect(url.pathname).toBe(`/transaction/verify/${reference}`);
      return verification(reference);
    };

    const first = intent(await start(b.owner.token, key));
    expect(sent).toEqual({ reference, amount: '25000', email: mailbox, currency: 'NGN' });
    expect(stateAtDispatch).toEqual([{ status: 'unconfirmed' }]);
    expect(first).toMatchObject({ id: reference, reference, status: 'unconfirmed', authorizationUrl: null });
    const freshSession = await token(b.owner.identityId, 'merchant', b.owner.membershipId);
    const retried = intent(await start(freshSession.token, key));
    expect(retried).toMatchObject({ id: reference, status: 'successful', authorizationUrl: null });
    expectError(await start(freshSession.token, key, '25001'), 409, 'IDEMPOTENCY_KEY_REUSED');
    expect(calls).toEqual(['POST', 'GET']);

    const { rows } = await owner.query(
      `SELECT (SELECT count(*) FROM payments.test_checkout_intents WHERE merchant_id = $1) AS intents,
              (SELECT count(*) FROM ledger.journal_entries j JOIN ledger.ledgers l ON l.id = j.ledger_id
                WHERE l.merchant_id = $1) AS journals,
              (SELECT count(*) FROM payments.live_wallets WHERE merchant_id = $1) AS wallets`,
      [b.merchantId],
    );
    expect(rows).toEqual([{ intents: '1', journals: '0', wallets: '0' }]);
  });

  it('does not reinitialize on concurrent retries, including a lookup that cannot yet see the transaction', async () => {
    const b = await business();
    const key = randomUUID();
    let markEntered!: (reference: string) => void;
    const entered = new Promise<string>((resolve) => {
      markEntered = resolve;
    });
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls: string[] = [];
    answer = async (_url, init) => {
      calls.push(init.method!);
      if (init.method === 'GET') return json({ status: false, message: 'Transaction not found' }, 404);
      const { reference } = JSON.parse(String(init.body));
      markEntered(reference);
      await released;
      return initialized(reference);
    };
    const first = start(b.owner.token, key).then(intent);
    const reference = await Promise.race([
      entered,
      first.then(() => {
        throw new Error('Checkout completed before reaching the provider');
      }),
    ]);
    try {
      expect(intent(await start(b.owner.token, key))).toMatchObject({ reference, status: 'unconfirmed' });
    } finally {
      release();
    }
    expect(await first).toMatchObject({ reference, status: 'pending', authorizationUrl: checkoutUrl });
    expect(intent(await start(b.owner.token, key))).toMatchObject({
      reference,
      authorizationUrl: checkoutUrl,
    });
    expect(calls).toEqual(['POST', 'GET', 'GET']);
  });

  it('scopes keys and references to the owner and tenant, including direct database calls', async () => {
    const b = await business();
    const other = await business();
    const staff = await member(b, 'staff');
    const key = randomUUID();
    answer = (_url, init) => initialized(JSON.parse(String(init.body)).reference);
    expectError(
      await request(app).post(path).set('Idempotency-Key', key).send({ amountMinor: '25000' }),
      401,
      'UNAUTHENTICATED',
    );
    expectError(await start(staff.token, key), 403, 'FORBIDDEN');
    const one = intent(await start(b.owner.token, key));
    const two = intent(await start(other.owner.token, key));
    expect(one.reference).not.toBe(two.reference);
    await expect(
      db.query(`SELECT outcome FROM payments.record_test_checkout($1, $2, 1, 'successful', NULL, 0)`, [
        other.owner.sessionId,
        one.id,
      ]),
    ).resolves.toEqual([{ outcome: 'not_found' }]);
    await expect(
      db.query(`SELECT outcome FROM payments.reserve_test_checkout($1, repeat('a', 64), 25000)`, [
        staff.sessionId,
      ]),
    ).resolves.toEqual([{ outcome: 'forbidden' }]);
    await expect(db.query('SELECT * FROM payments.test_checkout_intents')).rejects.toMatchObject({
      code: '42501',
    });
    expectError(await call(b.owner.token, 'get', '/v1/merchant/wallet'), 503, 'PAYMENTS_UNAVAILABLE');
  });
});

const disabled = await createTestApp({ paymentProvider: null });
const disabledFixtures = tenancyFixtures(disabled.app, disabled.auth);

it('refuses test checkout by default even for an authenticated owner', async () => {
  const b = await disabledFixtures.business();
  const response = await disabledFixtures
    .call(b.owner.token, 'post', path, { amountMinor: '25000' })
    .set('Idempotency-Key', randomUUID());
  expectError(response, 503, 'PAYMENTS_UNAVAILABLE');
});
