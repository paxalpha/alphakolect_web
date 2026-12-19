import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { TestCheckoutIntent } from '@alphakolect/contracts';
import { connectionUrl, createTestDatabase, dropTestDatabase, migrateDeploy } from '@alphakolect/db/testing';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { PaystackProvider } from '../../src/integrations/payments/paystack-provider.js';
import { createTestApp } from '../support/app.js';
import { expectError, tenancyFixtures } from '../support/tenancy.js';

const path = '/v1/merchant/payments/test-checkout';
const mailbox = 'checkout@example.test';
const checkoutUrl = 'https://checkout.paystack.com/synthetic-checkout';

// Wallet worker suites sweep all active merchants in the shared test database.
// Use a separate migrated database so the no-wallet assertions measure checkout alone.
const checkoutDatabase = await createTestDatabase();
try {
  migrateDeploy(checkoutDatabase);
} catch (error) {
  await dropTestDatabase(checkoutDatabase);
  throw error;
}
afterAll(() => dropTestDatabase(checkoutDatabase));
const databaseUrl = connectionUrl('app', checkoutDatabase);
const ownerDatabaseUrl = connectionUrl('migrator', checkoutDatabase);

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
  databaseUrl,
  paymentProvider: null,
  testCheckout: { provider, email: mailbox },
});
const { owner, business, member, token, call } = tenancyFixtures(app, auth, ownerDatabaseUrl);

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

  it('posts one sandbox credit and its equal reversal under concurrent retries and lost API replies', async () => {
    const b = await business();
    const key = randomUUID();
    let reference = '';
    let initializationRequests = 0;
    let providerStatus = 'success';
    let releaseLookups: (() => void) | undefined;
    let lookups = 0;
    let bothLookups: Promise<void>;
    const arm = () => {
      lookups = 0;
      bothLookups = new Promise<void>((resolve) => {
        releaseLookups = resolve;
      });
    };
    answer = async (url, init) => {
      if (init.method === 'POST') {
        initializationRequests += 1;
        reference = JSON.parse(String(init.body)).reference;
        return initialized(reference);
      }
      expect(url.pathname).toBe(`/transaction/verify/${reference}`);
      if (releaseLookups) {
        lookups += 1;
        if (lookups === 2) {
          releaseLookups();
          releaseLookups = undefined;
        }
        await bothLookups;
      }
      return verification(reference, providerStatus);
    };

    expect((await start(b.owner.token, key)).status).toBe(200);
    const journal = async () =>
      (
        await owner.query(
          `SELECT id, kind, amount_minor, debit_account, credit_account, reverses_entry_id
           FROM payments.test_checkout_journal WHERE intent_id = $1 ORDER BY kind`,
          [reference],
        )
      ).rows;
    expect(await journal()).toEqual([]);

    arm();
    // The caller ignores the first response during each race, then retries after both requests have completed.
    const [, creditReplay] = await Promise.all([start(b.owner.token, key), start(b.owner.token, key)]);
    expect(intent(creditReplay)).toMatchObject({ id: reference, status: 'successful' });
    expect(intent(await start(b.owner.token, key))).toEqual(intent(creditReplay));
    const [credit] = await journal();
    expect(await journal()).toEqual([
      {
        id: credit.id,
        kind: 'credit',
        amount_minor: '25000',
        debit_account: 'sandbox_provider_clearing',
        credit_account: 'sandbox_checkout_proceeds',
        reverses_entry_id: null,
      },
    ]);

    providerStatus = 'reversed';
    arm();
    const [, reverseReplay] = await Promise.all([start(b.owner.token, key), start(b.owner.token, key)]);
    expect(intent(reverseReplay)).toMatchObject({ id: reference, status: 'reversed' });
    providerStatus = 'success';
    expect(intent(await start(b.owner.token, key))).toEqual(intent(reverseReplay));
    expect(initializationRequests).toBe(1);
    expect(await journal()).toEqual([
      credit,
      {
        id: expect.any(String),
        kind: 'reversal',
        amount_minor: credit.amount_minor,
        debit_account: credit.credit_account,
        credit_account: credit.debit_account,
        reverses_entry_id: credit.id,
      },
    ]);

    const { rows } = await owner.query(
      `SELECT (SELECT count(*) FROM ledger.journal_entries WHERE merchant_id = $1) AS journals,
              (SELECT count(*) FROM payments.live_wallets WHERE merchant_id = $1) AS wallets`,
      [b.merchantId],
    );
    expect(rows).toEqual([{ journals: '0', wallets: '0' }]);
  });

  it('does not invent a credit or reversal when the first verified state is already reversed', async () => {
    const b = await business();
    const key = randomUUID();
    let reference = '';
    answer = (_url, init) => {
      if (init.method === 'GET') return verification(reference, 'reversed');
      reference = JSON.parse(String(init.body)).reference;
      return initialized(reference);
    };
    expect((await start(b.owner.token, key)).status).toBe(200);
    expect(intent(await start(b.owner.token, key))).toMatchObject({ reference, status: 'reversed' });
    expect(
      (await owner.query('SELECT id FROM payments.test_checkout_journal WHERE intent_id = $1', [reference]))
        .rows,
    ).toEqual([]);
  });

  it('keeps the original credit during delayed, failed and stale refund reports', async () => {
    const b = await business();
    const key = randomUUID();
    let reference = '';
    let reportedStatus = 'success';
    answer = (_url, init) => {
      if (init.method === 'GET') return verification(reference, reportedStatus);
      reference = JSON.parse(String(init.body)).reference;
      return initialized(reference);
    };
    expect(intent(await start(b.owner.token, key)).status).toBe('pending');
    expect(intent(await start(b.owner.token, key)).status).toBe('successful');
    const journal = async () =>
      (
        await owner.query(
          'SELECT id, kind, reverses_entry_id FROM payments.test_checkout_journal WHERE intent_id = $1 ORDER BY kind',
          [reference],
        )
      ).rows;
    const original = await journal();
    expect(original).toEqual([{ id: expect.any(String), kind: 'credit', reverses_entry_id: null }]);
    // Paystack keeps the transaction reversal-pending while the refund is pending, processing or needs attention.
    // If the refund fails, the transaction returns to success.
    for (const status of ['reversal-pending', 'reversal-pending', 'success']) {
      reportedStatus = status;
      expect(intent(await start(b.owner.token, key)).status).toBe('successful');
      expect(await journal()).toEqual(original);
    }
    reportedStatus = 'reversed';
    expect(intent(await start(b.owner.token, key)).status).toBe('reversed');
    reportedStatus = 'reversal-pending';
    expect(intent(await start(b.owner.token, key)).status).toBe('reversed');
    expect(await journal()).toEqual([
      original[0],
      { id: expect.any(String), kind: 'reversal', reverses_entry_id: original[0].id },
    ]);
  });

  it('rolls back the status change if the checkout credit cannot be written and retries safely', async () => {
    const b = await business();
    const key = randomUUID();
    let reference = '';
    answer = (_url, init) => {
      if (init.method === 'GET') return verification(reference);
      reference = JSON.parse(String(init.body)).reference;
      return initialized(reference);
    };
    expect(intent(await start(b.owner.token, key))).toMatchObject({ reference, status: 'pending' });

    // Only the migration owner can inject the inconsistency. The app's posting must fail atomically.
    await owner.query(
      `INSERT INTO payments.test_checkout_journal
         (merchant_id, intent_id, kind, amount_minor, debit_account, credit_account, created_at)
       VALUES ($1, $2, 'credit', 25000, 'sandbox_provider_clearing', 'sandbox_checkout_proceeds', now())`,
      [b.merchantId, reference],
    );
    try {
      expect((await start(b.owner.token, key)).status).toBe(500);
      const { rows } = await owner.query(
        'SELECT status, version FROM payments.test_checkout_intents WHERE id = $1',
        [reference],
      );
      expect(rows).toEqual([{ status: 'pending', version: 1 }]);
    } finally {
      await owner.query('DELETE FROM payments.test_checkout_journal WHERE intent_id = $1', [reference]);
    }
    expect(intent(await start(b.owner.token, key))).toMatchObject({ reference, status: 'successful' });
    expect(
      (await owner.query('SELECT kind FROM payments.test_checkout_journal WHERE intent_id = $1', [reference]))
        .rows,
    ).toEqual([{ kind: 'credit' }]);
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

  it('does not record success from mismatched verification evidence and can recover on the next retry', async () => {
    const b = await business();
    const key = randomUUID();
    let reference = '';
    let lookups = 0;
    const methods: string[] = [];
    answer = (_url, init) => {
      methods.push(init.method!);
      if (init.method === 'POST') {
        reference = JSON.parse(String(init.body)).reference;
        throw new Error('Initialization response lost');
      }
      lookups += 1;
      if (lookups === 1) return verification(randomUUID());
      if (lookups === 2)
        return json({
          status: true,
          data: {
            reference,
            domain: 'test',
            currency: 'NGN',
            amount: 25001,
            channel: 'card',
            status: 'success',
          },
        });
      return verification(reference);
    };

    const first = intent(await start(b.owner.token, key));
    expect(first).toMatchObject({ reference, status: 'unconfirmed' });
    expect(intent(await start(b.owner.token, key))).toEqual(first);
    expect(intent(await start(b.owner.token, key))).toEqual(first);
    const { rows } = await owner.query(
      'SELECT status, version, fee_minor FROM payments.test_checkout_intents WHERE id = $1',
      [first.id],
    );
    expect(rows).toEqual([{ status: 'unconfirmed', version: 0, fee_minor: null }]);
    expect(
      (await owner.query('SELECT id FROM payments.test_checkout_journal WHERE intent_id = $1', [first.id]))
        .rows,
    ).toEqual([]);
    expect(intent(await start(b.owner.token, key))).toMatchObject({
      id: first.id,
      reference,
      status: 'successful',
    });
    expect(methods).toEqual(['POST', 'GET', 'GET', 'GET']);
  });

  it('replays the saved link after an API reply is lost and verifies the same checkout after payment', async () => {
    const b = await business();
    const key = randomUUID();
    let reference = '';
    let paid = false;
    const methods: string[] = [];
    answer = (_url, init) => {
      methods.push(init.method!);
      if (init.method === 'POST') {
        reference = JSON.parse(String(init.body)).reference;
        return initialized(reference);
      }
      return verification(reference, paid ? 'success' : 'abandoned');
    };

    expect((await start(b.owner.token, key)).status).toBe(200);
    const retry = intent(await start(b.owner.token, key));
    expect(retry).toMatchObject({ reference, status: 'abandoned', authorizationUrl: checkoutUrl });
    paid = true;
    expect(intent(await start(b.owner.token, key))).toMatchObject({
      id: retry.id,
      reference,
      status: 'successful',
      authorizationUrl: null,
    });
    expect(methods).toEqual(['POST', 'GET', 'GET']);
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
    await expect(db.query('SELECT * FROM payments.test_checkout_journal')).rejects.toMatchObject({
      code: '42501',
    });
    expectError(await call(b.owner.token, 'get', '/v1/merchant/wallet'), 503, 'PAYMENTS_UNAVAILABLE');
  });
});

const disabled = await createTestApp({ databaseUrl, paymentProvider: null });
const disabledFixtures = tenancyFixtures(disabled.app, disabled.auth, ownerDatabaseUrl);

it('refuses test checkout by default even for an authenticated owner', async () => {
  const b = await disabledFixtures.business();
  const response = await disabledFixtures
    .call(b.owner.token, 'post', path, { amountMinor: '25000' })
    .set('Idempotency-Key', randomUUID());
  expectError(response, 503, 'PAYMENTS_UNAVAILABLE');
});

// Opt in separately from the DVA sandbox suite. Ordinary CI uses only the mocked provider above.
const hostedMode = process.env.PAYSTACK_HOSTED_CHECKOUT;
const refundCheckout = hostedMode === 'refund';
const reconcileRefund = hostedMode === 'reconcile-refund';
const replayLink = hostedMode === 'replay' || refundCheckout;
const submitCard = hostedMode === 'pay' || replayLink;
if (hostedMode === 'run' || submitCard || reconcileRefund) {
  const secretKey = process.env.PAYSTACK_TEST_SECRET_KEY ?? '';
  const emailDomain = process.env.PAYSTACK_TEST_WALLET_EMAIL_DOMAIN ?? '';
  const completedSignal = process.env.PAYSTACK_HOSTED_CHECKOUT_COMPLETED;
  if (process.env.PAYMENT_PROVIDER !== 'disabled' || !/^sk_test_[A-Za-z0-9]{8,}$/.test(secretKey))
    throw new Error('Hosted checkout requires PAYMENT_PROVIDER=disabled and a Paystack test key');
  if (
    !reconcileRefund &&
    (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(emailDomain) ||
      /\.(test|invalid|example|localhost|local)$/.test(emailDomain))
  )
    throw new Error('Hosted checkout requires a configured synthetic email domain');
  if (submitCard && (!completedSignal || existsSync(completedSignal)))
    throw new Error('Hosted payment requires a fresh PAYSTACK_HOSTED_CHECKOUT_COMPLETED marker path');

  const methods: string[] = [];
  let originalReference: string | undefined;
  let hostedUrl: URL | null = null;
  const sandbox = new PaystackProvider({
    secretKey,
    preferredBank: 'test-bank',
    walletEmailDomain: emailDomain,
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method;
      if (url.origin !== 'https://api.paystack.co') throw new Error('Unexpected sandbox API origin');
      const isInitialize = method === 'POST' && url.pathname === '/transaction/initialize';
      const isVerify = method === 'GET' && url.pathname === `/transaction/verify/${originalReference}`;
      if (!isVerify && (reconcileRefund || !isInitialize)) throw new Error('Unexpected sandbox request');
      methods.push(method!);
      if (isInitialize && methods.length !== 1) throw new Error('Checkout initialized twice');
      const response = await fetch(input, { ...init, redirect: 'error' });
      if (!isInitialize || !response.ok) return response;
      const result = (await response.clone().json()) as {
        status?: boolean;
        data?: { reference?: string; authorization_url?: string };
      };
      const reference = (JSON.parse(String(init?.body)) as { reference: string }).reference;
      const checkout = URL.parse(result.data?.authorization_url ?? '');
      if (
        result.status === true &&
        result.data?.reference === reference &&
        checkout?.origin === 'https://checkout.paystack.com' &&
        !checkout.username &&
        !checkout.password
      ) {
        originalReference = reference;
        hostedUrl = checkout;
      }
      if (replayLink) return response;
      throw new Error('Discard the successful initialization response before the adapter sees it');
    },
  });

  const { app: sandboxApp, auth: sandboxAuth } = await createTestApp({
    databaseUrl,
    paymentProvider: null,
    testCheckout: { provider: sandbox, email: `ak-checkout-${randomUUID()}@${emailDomain}` },
  });
  const fixtures = tenancyFixtures(sandboxApp, sandboxAuth, ownerDatabaseUrl);

  if (reconcileRefund) {
    it('reconciles an existing processed Paystack test refund without sending any POST to Paystack', async () => {
      const reference = process.env.PAYSTACK_HOSTED_CHECKOUT_REFERENCE ?? '';
      const refundId = process.env.PAYSTACK_HOSTED_REFUND_ID ?? '';
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(reference))
        throw new Error('Reconciliation requires the original test checkout UUIDv7');
      if (!/^[1-9][0-9]*$/.test(refundId)) throw new Error('Reconciliation requires the Paystack refund ID');
      originalReference = reference;
      const refundReference = `ak-refund-${reference}`;
      const response = await fetch(`https://api.paystack.co/refund/${refundId}`, {
        headers: { Authorization: `Bearer ${secretKey}` },
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      const refund = (await response.json()) as { status?: boolean; data?: unknown };
      expect({ http: response.status, accepted: refund.status }).toEqual({ http: 200, accepted: true });
      expect(refund.data).toMatchObject({
        id: Number(refundId),
        domain: 'test',
        reference: refundReference,
        transaction_reference: reference,
        amount: 25000,
        currency: 'NGN',
        status: 'processed',
      });

      // Reconstruct the paid fixture from the earlier run, whose throwaway database has been removed.
      const b = await fixtures.business();
      const key = randomUUID();
      await fixtures.owner.query(
        `INSERT INTO payments.test_checkout_intents
           (id, merchant_id, actor_identity_id, request_digest, amount_minor, created_at)
         VALUES ($1, $2, $3, $4, 25000, now())`,
        [reference, b.merchantId, b.owner.identityId, createHash('sha256').update(key).digest('hex')],
      );
      const {
        rows: [{ outcome }],
      } = await fixtures.owner.query(
        `SELECT outcome FROM payments.record_test_checkout($1, $2, 0, 'successful', NULL, NULL)`,
        [b.owner.sessionId, reference],
      );
      expect(outcome).toBe('ok');
      const journal = async () =>
        (
          await fixtures.owner.query(
            `SELECT id, kind, amount_minor, debit_account, credit_account, reverses_entry_id
             FROM payments.test_checkout_journal
            WHERE merchant_id = $1 AND intent_id = $2 ORDER BY kind`,
            [b.merchantId, reference],
          )
        ).rows;
      const original = await journal();
      expect(original).toEqual([expect.objectContaining({ kind: 'credit', amount_minor: '25000' })]);
      const [credit] = original;
      const retry = () =>
        fixtures.call(b.owner.token, 'post', path, { amountMinor: '25000' }).set('Idempotency-Key', key);
      for (const reply of await Promise.all([retry(), retry(), retry()])) {
        expect(intent(reply)).toMatchObject({ id: reference, reference, status: 'reversed' });
      }
      expect(intent(await retry())).toMatchObject({ id: reference, status: 'reversed' });
      expect(methods.length).toBeGreaterThan(0);
      expect(new Set(methods)).toEqual(new Set(['GET']));
      expect(await journal()).toEqual([
        credit,
        {
          id: expect.any(String),
          kind: 'reversal',
          amount_minor: credit.amount_minor,
          debit_account: credit.credit_account,
          credit_account: credit.debit_account,
          reverses_entry_id: credit.id,
        },
      ]);
      const { rows } = await fixtures.owner.query(
        `SELECT (SELECT count(*) FROM ledger.journal_entries WHERE merchant_id = $1) AS journals,
                (SELECT count(*) FROM payments.live_wallets WHERE merchant_id = $1) AS wallets`,
        [b.merchantId],
      );
      expect(rows).toEqual([{ journals: '0', wallets: '0' }]);
      process.stdout.write(
        `Reconciled processed sandbox refund ${refundId}: one credit, one linked reversal\n`,
      );
    }, 60_000);
  } else
    it(
      'recovers the Paystack hosted sandbox reference without a second initialization',
      async () => {
        const b = await fixtures.business();
        const key = randomUUID();
        const send = () =>
          fixtures.call(b.owner.token, 'post', path, { amountMinor: '25000' }).set('Idempotency-Key', key);

        const first = await send();
        expect(originalReference).toBeDefined();
        let recovered: TestCheckoutIntent;
        if (replayLink) {
          // Ignore the first reply. The only link used by the operator must come from the authenticated retry.
          expect(first.status).toBe(200);
          recovered = intent(await send());
          expect(recovered).toMatchObject({
            reference: originalReference,
            authorizationUrl: hostedUrl!.href,
          });
        } else {
          recovered = intent(first);
          expect(recovered).toMatchObject({
            reference: originalReference,
            status: 'unconfirmed',
            authorizationUrl: null,
          });
        }

        if (submitCard) {
          // This out-of-band test handoff lets an operator pay even though the provider response was dropped.
          // Never print this URL in ordinary CI or in the noninteractive sandbox check.
          expect(hostedUrl).not.toBeNull();
          const checkoutLink = replayLink ? recovered.authorizationUrl : hostedUrl!.href;
          process.stdout.write(`Paystack TEST checkout: ${checkoutLink}\n`);
          for (let attempt = 0; attempt < 70 && !existsSync(completedSignal!); attempt += 1) {
            await delay(5_000);
          }
          expect(existsSync(completedSignal!), 'Operator did not confirm hosted card submission').toBe(true);
          const paid = intent(await send());
          expect(paid).toMatchObject({
            id: recovered.id,
            reference: originalReference,
            amount: recovered.amount,
            status: 'successful',
            authorizationUrl: null,
          });
          expect(intent(await send())).toEqual(paid);
          expect(methods).toEqual(replayLink ? ['POST', 'GET', 'GET', 'GET'] : ['POST', 'GET', 'GET']);
          const { rows } = await fixtures.owner.query(
            `SELECT (SELECT count(*) FROM payments.test_checkout_intents WHERE merchant_id = $1) AS intents,
                (SELECT count(*) FROM ledger.journal_entries WHERE merchant_id = $1) AS journals,
                (SELECT count(*) FROM payments.live_wallets WHERE merchant_id = $1) AS wallets`,
            [b.merchantId],
          );
          expect(rows).toEqual([{ intents: '1', journals: '0', wallets: '0' }]);
          process.stdout.write(
            `Verified successful sandbox checkout ${paid.reference} for ${paid.amount.amountMinor} kobo\n`,
          );
          if (refundCheckout) {
            const journal = async () =>
              (
                await fixtures.owner.query(
                  `SELECT id, kind, amount_minor, debit_account, credit_account, reverses_entry_id
                 FROM payments.test_checkout_journal
                WHERE merchant_id = $1 AND intent_id = $2 ORDER BY kind`,
                  [b.merchantId, paid.id],
                )
              ).rows;
            const credits = await journal();
            expect(credits).toEqual([
              expect.objectContaining({ kind: 'credit', amount_minor: paid.amount.amountMinor }),
            ]);
            const [credit] = credits;
            const refundReference = `ak-refund-${paid.reference}`;
            // The only refund POST in this rehearsal. Further attempts use the application's verification route.
            const response = await fetch('https://api.paystack.co/refund', {
              method: 'POST',
              headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({
                transaction: paid.reference,
                reference: refundReference,
                amount: Number(paid.amount.amountMinor),
                currency: 'NGN',
              }),
              signal: AbortSignal.timeout(10_000),
              redirect: 'error',
            });
            const refund = (await response.json()) as {
              status?: boolean;
              data?: {
                id?: number;
                status?: string;
                domain?: string;
                amount?: number;
                currency?: string;
                transaction?: { reference?: string };
              };
            };
            expect({ http: response.status, accepted: refund.status }).toEqual({ http: 200, accepted: true });
            expect(refund.data).toMatchObject({
              id: expect.any(Number),
              domain: 'test',
              amount: Number(paid.amount.amountMinor),
              currency: 'NGN',
              transaction: { reference: paid.reference },
            });
            process.stdout.write(
              `Sandbox refund ${refund.data!.id} accepted for ${paid.reference}, status ${refund.data!.status}\n`,
            );
            await expect
              .poll(async () => intent(await send()).status, {
                timeout: 120_000,
                interval: 5_000,
              })
              .toBe('reversed');
            const replays = await Promise.all([send(), send(), send()]);
            for (const reply of replays) {
              expect(intent(reply)).toMatchObject({
                id: paid.id,
                reference: paid.reference,
                status: 'reversed',
              });
            }
            expect(methods.filter((method) => method === 'POST')).toEqual(['POST']);
            expect(await journal()).toEqual([
              credit,
              {
                id: expect.any(String),
                kind: 'reversal',
                amount_minor: credit.amount_minor,
                debit_account: credit.credit_account,
                credit_account: credit.debit_account,
                reverses_entry_id: credit.id,
              },
            ]);
            process.stdout.write(
              `Sandbox refund verified on ${paid.reference}: one credit, one linked reversal\n`,
            );
          }
        } else {
          const retry = intent(await send());
          expect(retry).toMatchObject({
            id: recovered.id,
            reference: originalReference,
            amount: recovered.amount,
          });
          expect(['pending', 'abandoned']).toContain(retry.status);
          expect(retry.authorizationUrl).toBeNull();
          expect(methods).toEqual(['POST', 'GET']);
        }
      },
      refundCheckout ? 520_000 : submitCard ? 390_000 : 60_000,
    );
}
