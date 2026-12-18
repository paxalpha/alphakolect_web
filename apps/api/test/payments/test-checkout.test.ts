import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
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

const disabled = await createTestApp({ paymentProvider: null });
const disabledFixtures = tenancyFixtures(disabled.app, disabled.auth);

it('refuses test checkout by default even for an authenticated owner', async () => {
  const b = await disabledFixtures.business();
  const response = await disabledFixtures
    .call(b.owner.token, 'post', path, { amountMinor: '25000' })
    .set('Idempotency-Key', randomUUID());
  expectError(response, 503, 'PAYMENTS_UNAVAILABLE');
});

// Opt in separately from the DVA sandbox suite. Ordinary CI uses only the mocked provider above.
const hostedMode = process.env.PAYSTACK_HOSTED_CHECKOUT;
const replayLink = hostedMode === 'replay';
const submitCard = hostedMode === 'pay' || replayLink;
if (hostedMode === 'run' || submitCard) {
  const secretKey = process.env.PAYSTACK_TEST_SECRET_KEY ?? '';
  const emailDomain = process.env.PAYSTACK_TEST_WALLET_EMAIL_DOMAIN ?? '';
  const completedSignal = process.env.PAYSTACK_HOSTED_CHECKOUT_COMPLETED;
  if (process.env.PAYMENT_PROVIDER !== 'disabled' || !/^sk_test_[A-Za-z0-9]{8,}$/.test(secretKey))
    throw new Error('Hosted checkout requires PAYMENT_PROVIDER=disabled and a Paystack test key');
  if (
    !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(emailDomain) ||
    /\.(test|invalid|example|localhost|local)$/.test(emailDomain)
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
      if (!isInitialize && !isVerify) throw new Error('Unexpected sandbox request');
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
    paymentProvider: null,
    testCheckout: { provider: sandbox, email: `ak-checkout-${randomUUID()}@${emailDomain}` },
  });
  const fixtures = tenancyFixtures(sandboxApp, sandboxAuth);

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
        expect(recovered).toMatchObject({ reference: originalReference, authorizationUrl: hostedUrl!.href });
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
    submitCard ? 390_000 : 60_000,
  );
}
