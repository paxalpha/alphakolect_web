import { spawn } from 'node:child_process';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { PlatformTestRefundDetail, PlatformTestRefundPage, TestRefund } from '@alphakolect/contracts';
import { connectionUrl, createTestDatabase, dropTestDatabase, migrateDeploy } from '@alphakolect/db/testing';
import { afterAll, expect, it } from 'vitest';
import request from 'supertest';
import { createWebhookProxy, PAYSTACK_SOURCES } from '../../scripts/webhook-proxy.js';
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

const genuineWebhookRun = process.env.PAYSTACK_REFUND_WEBHOOK === 'run';
const webhookKey = genuineWebhookRun ? (process.env.PAYSTACK_TEST_SECRET_KEY ?? '') : '';
if (
  genuineWebhookRun &&
  (!/^sk_test_[A-Za-z0-9]+$/.test(webhookKey) || process.env.PAYMENT_PROVIDER !== 'disabled')
)
  throw new Error('Genuine refund webhook tests require a Paystack test key and PAYMENT_PROVIDER=disabled');

const genuineProvider = genuineWebhookRun
  ? new PaystackProvider({
      secretKey: webhookKey,
      preferredBank: 'test-bank',
      walletEmailDomain: 'example.test',
      fetch: (input, init) => genuineRefundFetch(input, init),
    })
  : null;
let genuineRefundFetch: typeof globalThis.fetch;
const genuineApp = genuineProvider
  ? await createTestApp({ databaseUrl, paymentProvider: null, testRefundProvider: genuineProvider })
  : null;
const genuineFixtures = genuineApp ? tenancyFixtures(genuineApp.app, genuineApp.auth, ownerUrl) : null;

async function listenOnLoopback(server: Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a loopback port');
  return `http://127.0.0.1:${address.port}`;
}

it.runIf(genuineWebhookRun)(
  'receives and replays a genuine Paystack test refund notification',
  async () => {
    const checkoutId = process.env.PAYSTACK_REFUND_WEBHOOK_CHECKOUT ?? '';
    if (!/^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(checkoutId))
      throw new Error('Choose a synthetic checkout UUIDv7 for this test');
    const refundAmount = '25000';
    const webhookPath = '/v1/webhooks/paystack/test-refunds';
    const replayId = process.env.PAYSTACK_REFUND_WEBHOOK_REPLAY;
    if (replayId && !/^[\da-f]{24}$/.test(replayId)) throw new Error('Choose a Paystack test event ID');
    type Delivery = {
      _id: string;
      domain: string;
      event_name: string;
      status: string;
      response_code?: number;
      trial_count?: number;
    };
    type EventDetail = Delivery & {
      event_payload: {
        data: { transaction_reference: string; reference?: string; refund_reference?: string };
      };
    };
    async function providerApi(path: string, method = 'GET', body?: object) {
      const res = await fetch(`https://api.paystack.co${path}`, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
        headers: { Authorization: `Bearer ${webhookKey}`, 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      const result = (await res.json()) as { status?: boolean; data?: unknown; code?: string };
      if (!res.ok || result.status !== true) {
        const code = /^[a-z_]{1,50}$/.test(result.code ?? '') ? ` [${result.code}]` : '';
        throw new Error(`Paystack ${method} ${path.split('?')[0]} answered ${res.status}${code}`);
      }
      return result.data;
    }

    const capture = (await providerApi(`/transaction/verify/${checkoutId}`)) as {
      id: number;
      reference: string;
      domain: string;
      amount: number;
      currency: string;
      status: string;
      customer?: { email?: string };
    };
    expect(capture).toMatchObject({
      reference: checkoutId,
      domain: 'test',
      currency: 'NGN',
      status: replayId ? expect.stringMatching(/^(success|reversal-pending|reversed)$/) : 'success',
      amount: 25000,
    });
    expect(capture.customer?.email).toMatch(/^ak-checkout-/);
    expect(Number.isSafeInteger(capture.id)).toBe(true);
    const priorEvent = replayId
      ? ((await providerApi(`/integration/webhooks/events/${replayId}`)) as EventDetail)
      : undefined;
    let existingRefundId: string | undefined;
    if (priorEvent) {
      expect(priorEvent.domain).toBe('test');
      expect(priorEvent.event_name).toMatch(/^refund\./);
      expect(priorEvent.event_payload.data.transaction_reference).toBe(checkoutId);
      const reference =
        priorEvent.event_payload.data.refund_reference ?? priorEvent.event_payload.data.reference;
      expect(reference).toMatch(/^ak-refund-[\da-f-]{36}$/);
      existingRefundId = reference!.slice('ak-refund-'.length);
    } else {
      expect(await providerApi(`/refund?transaction=${capture.id}`)).toEqual([]);
    }

    const b = await genuineFixtures!.business();
    const admin = await genuineFixtures!.platformAdmin();
    await owner.query(
      `INSERT INTO payments.test_checkout_intents
       (id, merchant_id, actor_identity_id, request_digest, status, amount_minor, created_at)
     VALUES ($1, $2, $3, $4, 'successful', 25000, CURRENT_TIMESTAMP)`,
      [checkoutId, b.merchantId, b.owner.identityId, 'c'.repeat(64)],
    );
    let posts = 0;
    let lookups = 0;
    genuineRefundFetch = async (input, init) => {
      const url = new URL(String(input));
      expect(url.origin).toBe('https://api.paystack.co');
      if (init?.method === 'POST') {
        expect([replayId, ++posts, url.pathname]).toEqual([undefined, 1, '/refund']);
        const payload = JSON.parse(String(init.body));
        expect(payload).toMatchObject({ transaction: checkoutId, amount: 25000, currency: 'NGN' });
        process.stdout.write(
          `Submitting one test refund for ${checkoutId}, reference ${payload.reference}\n`,
        );
      } else {
        expect(init?.method).toBe('GET');
        expect(url.pathname).toMatch(/^\/refund(?:\/\d+)?$/);
        lookups++;
      }
      return fetch(input, { ...init, redirect: 'error' });
    };

    const server = createServer(genuineApp!.app);
    const acknowledgedDigests = new Map<string, number>();
    server.prependListener('request', (req, res) => {
      if (req.method !== 'POST' || req.url !== webhookPath) return;
      const hash = createHash('sha256');
      req.on('data', (chunk: Buffer) => hash.update(chunk));
      res.on('finish', () => {
        if (res.statusCode !== 200 || !req.complete) return;
        const digest = hash.digest('hex');
        acknowledgedDigests.set(digest, (acknowledgedDigests.get(digest) ?? 0) + 1);
      });
    });
    const upstream = await listenOnLoopback(server);
    const sshTunnel = process.env.PAYSTACK_REFUND_TUNNEL === 'ssh';
    const proxy = createWebhookProxy({
      upstream,
      path: webhookPath,
      ...(sshTunnel ? {} : { allowedSources: PAYSTACK_SOURCES }),
    });
    const gatewayStatuses = new Set<number>();
    proxy.on('request', (req, res) => {
      if (req.method === 'POST' && req.url === webhookPath) {
        res.once('finish', () => gatewayStatuses.add(res.statusCode));
      }
    });
    let tunnel: ReturnType<typeof spawn> | undefined;
    let endpoint: string | undefined;
    let registrationAttempted = false;
    let publicProbe = 'no response';
    const endpointName = `AlphaKolect temporary refund ${randomUUID()}`;
    const endpointPath = '/integration/webhooks/endpoints';
    async function poll<T>(check: () => Promise<T | undefined>, timeoutMs: number): Promise<T> {
      const deadline = Date.now() + timeoutMs;
      do {
        const found = await check();
        if (found !== undefined) return found;
        await delay(2000);
      } while (Date.now() < deadline);
      throw new Error('Timed out waiting for the sandbox rehearsal');
    }
    try {
      const local = await listenOnLoopback(proxy);
      const binary = process.env.PAYSTACK_REFUND_TUNNEL ?? 'cloudflared';
      const args = sshTunnel
        ? [
            '-o',
            'BatchMode=yes',
            '-o',
            'StrictHostKeyChecking=yes',
            '-o',
            `UserKnownHostsFile=${join(tmpdir(), 'alphakolect-lhr-known-hosts')}`,
            '-o',
            'HostKeyAlgorithms=ssh-ed25519',
            '-o',
            'IdentityFile=none',
            '-o',
            'IdentityAgent=none',
            '-o',
            'ExitOnForwardFailure=yes',
            '-T',
            '-R',
            `80:${new URL(local).host}`,
            'nokey@localhost.run',
            '--',
            '--output',
            'json',
          ]
        : ['tunnel', '--url', local, '--no-autoupdate', '--protocol', 'http2'];
      tunnel = spawn(binary, args, { windowsHide: true });
      const publicUrl = await new Promise<string>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error('Webhook-only tunnel did not announce a URL')),
          30000,
        );
        const fail = (error: Error) => {
          clearTimeout(timeout);
          reject(error);
        };
        tunnel!.once('error', fail);
        tunnel!.once('exit', () => fail(new Error('Webhook-only tunnel exited')));
        let output = '';
        const readAnnouncement = (chunk: Buffer) => {
          output = (output + chunk.toString()).slice(-16384);
          const pattern = sshTunnel
            ? /(https:\/\/[a-z0-9-]+\.(?:app\.)?lhr\.life)/
            : /\|\s+(https:\/\/[a-z0-9-]+\.trycloudflare\.com)\s+\|/;
          const match = pattern.exec(output);
          if (match) {
            clearTimeout(timeout);
            resolve(match[1]!);
          }
        };
        tunnel!.stderr?.on('data', readAnnouncement);
        tunnel!.stdout?.on('data', readAnnouncement);
      });
      await poll(async () => {
        const res = await fetch(publicUrl + '/health', {
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
        }).catch(() => undefined);
        publicProbe = res ? String(res.status) : 'connection failed';
        return res?.status === 404 && (await res.text()) === '' ? true : undefined;
      }, 30000).catch(() => {
        throw new Error(`Webhook-only tunnel did not reach the local proxy (${publicProbe})`);
      });
      registrationAttempted = true;
      const created = (await providerApi(endpointPath, 'POST', {
        name: endpointName,
        url: publicUrl + webhookPath,
        events: ['refund.pending', 'refund.processing', 'refund.processed', 'refund.failed'],
      })) as { webhook_url_code?: string };
      endpoint = created.webhook_url_code;
      expect(endpoint).toMatch(/^WHK_[A-Za-z0-9]+$/i);
      process.stdout.write(`Created temporary test webhook endpoint ${endpoint}\n`);
      const ping = (await providerApi(`${endpointPath}/${endpoint}/ping`, 'POST')) as {
        ok?: boolean;
        http_status?: number | null;
      };
      if (ping.ok !== true || !gatewayStatuses.has(200))
        throw new Error(
          `Signed Paystack ping did not pass (ok=${ping.ok}, HTTP=${ping.http_status}, proxy responses=${[...gatewayStatuses].join(',') || 'none'})`,
        );
      process.stdout.write('Paystack signed ping reached the isolated API and received HTTP 200\n');

      const submit = () =>
        genuineFixtures!
          .call(b.owner.token, 'post', checkoutRefunds(checkoutId), {
            amountMinor: refundAmount,
            reason: 'Genuine webhook rehearsal',
          })
          .set('Idempotency-Key', `genuine-refund-${checkoutId}`);
      let refundId: string;
      if (existingRefundId) {
        await owner.query(
          `INSERT INTO payments.test_checkout_refunds
             (id, merchant_id, intent_id, actor_identity_id, request_digest, amount_minor, currency,
              reason, status, accounting_status, version, created_at, lookup_attempts)
           VALUES ($1, $2, $3, $4, $5, 25000, 'NGN', 'Genuine webhook recovery',
                   'submitted', 'none', 1, CURRENT_TIMESTAMP, 12)`,
          [existingRefundId, b.merchantId, checkoutId, b.owner.identityId, 'd'.repeat(64)],
        );
        refundId = existingRefundId;
      } else {
        const first = await submit();
        expect(first.status).toBe(200);
        refundId = TestRefund.parse(first.body).id;
      }
      const listPath = `/integration/webhooks/events?webhook_url_code=${endpoint}&perPage=20`;
      const delivery =
        priorEvent ??
        (await poll(async () => {
          const events = (await providerApi(listPath)) as Delivery[];
          return events.find(
            (event) =>
              event.domain === 'test' &&
              event.event_name.startsWith('refund.') &&
              event.status === 'Delivered',
          );
        }, 90000));
      const eventPath = `/integration/webhooks/events/${delivery._id}`;
      const detail = (await providerApi(eventPath)) as EventDetail;
      expect(detail.event_payload.data.transaction_reference).toBe(checkoutId);
      const receipts = async () =>
        (
          await owner.query<{ event_digest: string }>(
            'SELECT event_digest FROM payments.test_refund_notifications WHERE checkout_reference = $1 AND event_type = $2',
            [checkoutId, detail.event_name],
          )
        ).rows;
      const resend = () =>
        providerApi('/integration/webhooks/events/resend', 'POST', {
          events: [{ id: delivery._id, webhook_url_code: endpoint }],
        });
      let deliveryError: unknown;
      try {
        if (priorEvent) {
          await resend();
        } else {
          expect(detail.response_code).toBe(200);
        }
        const digest = await poll(async () => {
          const rows = await receipts();
          const value = rows[0]?.event_digest;
          return rows.length === 1 && value && acknowledgedDigests.has(value) ? value : undefined;
        }, 20000);
        const acknowledgedBeforeReplay = acknowledgedDigests.get(digest)!;
        await resend();
        await poll(
          async () => ((acknowledgedDigests.get(digest) ?? 0) > acknowledgedBeforeReplay ? true : undefined),
          45000,
        );
        expect(await receipts()).toEqual([{ event_digest: digest }]);
        process.stdout.write(
          `Genuine ${detail.event_name} ${delivery._id} delivered twice with one inbox row\n`,
        );
      } catch (error) {
        deliveryError = error;
      }

      await owner.query(
        'UPDATE payments.test_checkout_refunds SET lookup_attempts = 12, lookup_due_at = NULL WHERE id = $1',
        [refundId],
      );
      const requeuePath = `/v1/platform/payments/test-refunds/${refundId}/requeue`;
      const requeue = await genuineFixtures!
        .call(admin.token, 'post', requeuePath, {
          note: 'Verify original sandbox refund after duplicate delivery',
        })
        .set('Idempotency-Key', randomUUID());
      expect(requeue.status).toBe(200);
      const lookupsBeforeRequeue = lookups;
      await new TestRefundWorker(workerDb, genuineProvider!).runOnce();
      const result = await owner.query(
        'SELECT lookup_attempts, lookup_result, status, accounting_status FROM payments.test_checkout_refunds WHERE id = $1',
        [refundId],
      );
      expect(lookups).toBeGreaterThan(lookupsBeforeRequeue);
      expect(result.rows[0]).toMatchObject({
        lookup_attempts: 1,
        lookup_result: expect.stringMatching(/^(observed|unavailable)$/),
        accounting_status: result.rows[0]?.status === 'processed' ? 'pending' : 'none',
      });
      if (!existingRefundId) expect((await submit()).status).toBe(200);
      expect(posts).toBe(existingRefundId ? 0 : 1);
      process.stdout.write(
        `Operator lookup outcome ${result.rows[0].lookup_result}, refund state ${result.rows[0].status}, refund POST count ${posts}\n`,
      );
      if (deliveryError) throw deliveryError;
    } finally {
      try {
        if (registrationAttempted && !endpoint) {
          const endpoints = (await providerApi(endpointPath)) as Array<{
            name: string;
            webhook_url_code: string;
          }>;
          endpoint = endpoints.find((candidate) => candidate.name === endpointName)?.webhook_url_code;
        }
        if (endpoint && /^WHK_[A-Za-z0-9]+$/i.test(endpoint)) {
          await providerApi(`/integration/webhooks/endpoints/${endpoint}`, 'DELETE');
          process.stdout.write(`Removed temporary test webhook endpoint ${endpoint}\n`);
        }
      } finally {
        tunnel?.kill();
        proxy.close();
        server.close();
      }
    }
  },
  240000,
);

const hosted = process.env.PAYSTACK_REFUND_RECOVERY === 'run';
const hostedKey = hosted ? (process.env.PAYSTACK_TEST_SECRET_KEY ?? '') : '';
if (hosted && (!/^sk_test_[A-Za-z0-9]+$/.test(hostedKey) || process.env.PAYMENT_PROVIDER !== 'disabled'))
  throw new Error('Hosted refund recovery requires a test key and PAYMENT_PROVIDER=disabled');

it.runIf(hosted).each([
  {
    checkoutId: '01a2871a-4c79-701c-88fe-04bd1727321d',
    refundId: '01a2871a-4c79-701c-88fe-04bd1727321d',
    providerId: '19688643',
    refundedAt: '2026-12-18T03:15:07.000Z',
  },
  {
    checkoutId: '01a28702-93e1-792e-abd5-e6edc5ddb53d',
    refundId: '01a28a80-ebf2-7510-a085-24f082d058b9',
    providerId: '19700088',
    refundedAt: '2026-12-18T19:15:07.000Z',
  },
])(
  'requeues Paystack refund $providerId with read-only sandbox calls',
  async ({ checkoutId, refundId, providerId, refundedAt }) => {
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
       VALUES ($1, $2, $5, $3, $4, 25000, 'NGN', 'Reconstructed sandbox fixture',
             'dispatching', 'none', 1, CURRENT_TIMESTAMP, 12)`,
      [refundId, b.merchantId, b.owner.identityId, 'b'.repeat(64), checkoutId],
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
          url.pathname === `/refund/${providerId}`;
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
      { provider_refund_id: providerId, provider_updated_at: new Date(refundedAt) },
    ]);
    const capacity = await owner.query(
      `SELECT (c.amount_minor - sum(r.amount_minor))::text AS remaining
         FROM payments.test_checkout_intents c
         JOIN payments.test_checkout_refunds r ON r.intent_id = c.id
        WHERE c.id = $1 GROUP BY c.id`,
      [checkoutId],
    );
    expect(capacity.rows).toEqual([{ remaining: '0' }]);
    expect(sent).toEqual(['/refund', `/refund/${providerId}`]);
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
  const investigation = `/v1/platform/payments/test-refunds/${refund.id}`;
  const detail = await call(admin.token, 'get', `${investigation}?limit=50`);
  expect(detail.status, JSON.stringify(detail.body)).toBe(200);
  const { refund: inspected, events } = PlatformTestRefundDetail.parse(detail.body);
  expect(inspected).toMatchObject({
    id: refund.id,
    merchantId: b.merchantId,
    providerRefundId: '701',
    accountingStatus: 'pending',
    lookupAttempts: 1,
    lastLookupResult: 'recorded',
  });
  expect(events.filter((event) => event.kind === 'requeue')).toHaveLength(1);
  expect(
    events.filter((event) => event.kind === 'notification' && event.eventType === 'refund.pending'),
  ).toHaveLength(2);
  expect(
    events.filter((event) => event.kind === 'notification' && event.eventType === 'refund.processed'),
  ).toHaveLength(1);
  expect(events).toContainEqual(expect.objectContaining({ kind: 'state', status: 'processed' }));
  expect(JSON.stringify(detail.body)).not.toContain('never-retain');
  const firstPage = PlatformTestRefundDetail.parse(
    (await call(admin.token, 'get', `${investigation}?limit=1`)).body,
  );
  const nextPage = PlatformTestRefundDetail.parse(
    (await call(admin.token, 'get', `${investigation}?limit=1&before=${firstPage.nextBefore}`)).body,
  );
  expect(firstPage.events[0]?.id).not.toBe(nextPage.events[0]?.id);
  expect(posts).toBe(1);
});

it('limits refund investigation to platform payments readers in HTTP and PostgreSQL', async () => {
  const first = await fixture();
  const second = await fixture();
  answer = async (_input, init) => json(init?.method === 'POST' ? {} : []);
  const refunds = [
    TestRefund.parse((await first.submit()).body),
    TestRefund.parse((await second.submit()).body),
  ];
  answer = async () => {
    throw new Error('An investigation must not contact Paystack');
  };
  const admin = await platformAdmin();
  const path = '/v1/platform/payments/test-refunds';
  const support = await platformAdmin('support');
  expect((await call(support.token, 'get', path)).status).toBe(403);
  const page = PlatformTestRefundPage.parse((await call(admin.token, 'get', `${path}?limit=50`)).body);
  expect(page.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: refunds[0]!.id, merchantId: first.b.merchantId }),
      expect.objectContaining({ id: refunds[1]!.id, merchantId: second.b.merchantId }),
    ]),
  );
  const denied = await db.transaction((tx) =>
    tx.query('SELECT outcome, payload FROM payments.platform_read_test_refunds($1, $2, NULL, 20, NULL)', [
      first.b.owner.sessionId,
      refunds[1]!.id,
    ]),
  );
  expect(denied).toEqual([{ outcome: 'forbidden', payload: null }]);
  const audit = await owner.query(
    "SELECT actor_identity_id FROM audit.audit_events WHERE action = 'platform.test_refunds_read' AND actor_identity_id = $1",
    [admin.identityId],
  );
  expect(audit.rows).toEqual([{ actor_identity_id: admin.identityId }]);
  expect((await call(first.b.owner.token, 'get', path)).status).toBeGreaterThanOrEqual(400);
  expect((await call(admin.token, 'get', `${path}/01a28a80-ebf2-7510-a085-24f082d058bc`)).status).toBe(404);
  const disabledAdmin = await disabledFixtures.platformAdmin();
  expect((await disabledFixtures.call(disabledAdmin.token, 'get', path)).status).toBe(503);
});

it('releases capacity once after independent finality review and freezes the capture on contradictory evidence', async () => {
  const { b, checkoutId, submit } = await fixture();
  let original = '';
  let outcome = 'failed';
  let posts = 0;
  answer = async (input, init) => {
    const url = new URL(String(input));
    if (init?.method === 'POST') {
      posts++;
      original ||= JSON.parse(String(init.body)).reference;
      return json({});
    }
    if (url.pathname === '/refund')
      return json(url.searchParams.get('reference') === original ? [{ id: 823, reference: original }] : []);
    return json({
      id: 823,
      reference: original,
      transaction_reference: checkoutId,
      domain: 'test',
      currency: 'NGN',
      amount: 15000,
      status: outcome,
      updatedAt: outcome === 'failed' ? '2026-12-18T10:00:00.000Z' : '2026-12-18T10:10:00.000Z',
    });
  };
  const refund = TestRefund.parse((await submit()).body);
  expect(refund.status).toBe('failed');
  const proposer = await platformAdmin();
  const verifier = await platformAdmin();
  const path = `/v1/platform/payments/test-refunds/${refund.id}`;
  const evidenceDigest = 'a'.repeat(64);
  const proposed = await call(proposer.token, 'post', `${path}/finality`, {
    caseReference: 'sandbox-case-823',
    providerRefundId: '823',
    evidenceDigest,
    note: 'Recorded finality evidence',
  }).set('Idempotency-Key', randomUUID());
  expect(proposed.status, JSON.stringify(proposed.body)).toBe(200);
  expect(proposed.body.released).toBe(false);
  const replacement = (amountMinor = '15000') =>
    call(b.owner.token, 'post', checkoutRefunds(checkoutId), { amountMinor, reason: 'Replacement' }).set(
      'Idempotency-Key',
      randomUUID(),
    );
  expect((await replacement()).status).toBe(409);
  const verificationKey = randomUUID();
  const confirm = (token: string, digest = evidenceDigest) =>
    call(token, 'post', `${path}/finality/${proposed.body.confirmationId}/verify`, {
      evidenceDigest: digest,
      note: 'Independently verified the provider confirmation',
    }).set('Idempotency-Key', verificationKey);
  expect((await confirm(proposer.token)).status).toBe(403);
  expect((await confirm(verifier.token, 'b'.repeat(64))).status).toBe(409);
  await owner.query(
    "ALTER TABLE payments.test_refund_finality ADD CONSTRAINT fail_finality_receipt CHECK (verification_reason <> 'Independently verified the provider confirmation') NOT VALID",
  );
  try {
    expect((await confirm(verifier.token)).status).toBe(500);
    expect((await replacement()).status).toBe(409);
  } finally {
    await owner.query('ALTER TABLE payments.test_refund_finality DROP CONSTRAINT fail_finality_receipt');
  }
  for (const result of await Promise.all([confirm(verifier.token), confirm(verifier.token)])) {
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(result.body).toEqual({ confirmationId: proposed.body.confirmationId, released: true });
  }
  const replacements = await Promise.all([replacement(), replacement()]);
  expect(replacements.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(posts).toBe(2);
  const released = PlatformTestRefundDetail.parse((await call(verifier.token, 'get', path)).body);
  expect(released.refund).toMatchObject({ status: 'failed', reservationStatus: 'released' });
  expect(released.events.filter((e) => e.kind === 'release-approved')).toHaveLength(1);

  outcome = 'processed';
  expect((await submit()).body).toMatchObject({ status: 'failed', accountingStatus: 'none' });
  expect((await replacement('1')).status).toBe(409);
  const disputed = PlatformTestRefundDetail.parse((await call(verifier.token, 'get', path)).body);
  expect(disputed.refund.reservationStatus).toBe('release-conflict');
  expect(disputed.events).toContainEqual(
    expect.objectContaining({ kind: 'release-conflict', status: 'processed' }),
  );
  expect(posts).toBe(2);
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
