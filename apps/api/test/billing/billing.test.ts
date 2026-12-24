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
