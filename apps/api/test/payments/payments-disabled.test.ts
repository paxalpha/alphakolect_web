import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createTestApp } from '../support/app.js';
import { paymentResources, PAYMENTS_SNAPSHOT_SQL } from '../support/payments.js';
import { expectError, tenancyFixtures } from '../support/tenancy.js';

// Payments switched off (PAYMENT_PROVIDER=disabled), through the real app and database: every payment route and the
// webhook answer the same refusal, and nothing is created, credited, resolved or stored, even where there is money
// already recorded to act on.

const { app, auth } = await createTestApp({ paymentProvider: null });
const { owner, business, platformAdmin, call } = tenancyFixtures(app, auth);

const UNAVAILABLE = 'PAYMENTS_UNAVAILABLE';

describe('payments disabled', () => {
  it('every payment route refuses a caller who may use it, and changes nothing', async () => {
    const b = await business();
    const admin = await platformAdmin();
    const p = await paymentResources(owner, b.merchantId);
    const snapshot = async () => ({
      payments: (await owner.query(`SELECT json_build_object(${PAYMENTS_SNAPSHOT_SQL}) AS s`, [b.merchantId]))
        .rows[0].s,
      entries: (
        await owner.query(`SELECT count(*)::int AS n FROM ledger.journal_entries WHERE merchant_id = $1`, [
          b.merchantId,
        ])
      ).rows[0].n,
    });
    const before = await snapshot();

    const merchant = (method: 'get' | 'post', path: string, body?: object) =>
      call(b.owner.token, method, path, body);
    const platform = (method: 'get' | 'post', path: string, body?: object) =>
      call(admin.token, method, path, body);
    const answers = [
      await merchant('get', '/v1/merchant/wallet'),
      await merchant('get', '/v1/merchant/wallet/receipts'),
      await merchant('post', `/v1/merchant/wallet/receipts/${p.openReceiptId}/classification`, {
        accountId: p.capitalId,
      }),
      await platform('get', '/v1/platform/payments/wallets'),
      await platform('get', '/v1/platform/payments/unmatched'),
      await platform('get', '/v1/platform/payments/findings'),
      await platform('post', `/v1/platform/payments/unmatched/${p.transactionId}/resolution`, {
        resolution: 'dismissed',
        note: 'While payments are off',
      }),
      await platform('post', `/v1/platform/payments/findings/${p.findingId}/resolution`, {
        note: 'While payments are off',
      }),
      await platform('post', '/v1/platform/wallet'),
    ];
    for (const res of answers) expectError(res, 503, UNAVAILABLE);

    expect(await snapshot()).toEqual(before);
    const requested = await owner.query(
      `SELECT count(*)::int AS n FROM payments.live_wallets w
         JOIN identity.platform_memberships m ON m.identity_id = w.requested_by
        WHERE m.id = $1`,
      [admin.membershipId],
    );
    expect(requested.rows[0].n).toBe(0);
  });

  it('the webhook refuses a notification and stores nothing of it', async () => {
    const reference = `off-${randomBytes(8).toString('hex')}`;
    const res = await request(app)
      .post('/v1/webhooks/transactpay')
      .send({ type: 'transfer.inbound', providerTxId: reference, reference });
    expectError(res, 503, UNAVAILABLE);
    const stored = await owner.query(
      `SELECT count(*)::int AS n FROM payments.provider_events WHERE body LIKE '%' || $1 || '%'`,
      [reference],
    );
    expect(stored.rows[0].n).toBe(0);
  });

  it('a caller without a session learns only that', async () => {
    expect((await request(app).get('/v1/merchant/wallet')).status).toBe(401);
    expect((await request(app).post('/v1/platform/wallet')).status).toBe(401);
  });
});
