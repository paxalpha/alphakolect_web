import { InvestmentApplication, InvestmentApplicationList, InvestmentProduct } from '@alphakolect/contracts';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createTestApp } from '../support/app.js';
import { uniquePhone } from '../support/customers.js';
import { switchOn } from '../support/loans.js';
import { expectError, tenancyFixtures } from '../support/tenancy.js';

// P11 investments, first slice, through the real app and database: products, applications with a preview of the return
// in whole kobo, approval or rejection by a different person with a reason, the refusals, and no money moved.

const { app, auth } = await createTestApp();
const { owner, business: newBusiness, member, call } = tenancyFixtures(app, auth);
/** A business with investments switched on: it is off until the platform says otherwise. */
const business = async (name?: string) => {
  const b = await newBusiness(name);
  await switchOn(owner, b.merchantId, 'investments');
  return b;
};

type Business = Awaited<ReturnType<typeof business>>;
const key = () => `invest-${randomBytes(8).toString('hex')}`;
const TERMS = { rateBp: 1000, termDays: 90, minPrincipalMinor: '1000', maxPrincipalMinor: '100000000' };

async function product(b: Business, terms: object = {}) {
  const res = await call(b.owner.token, 'post', '/v1/merchant/investment-products', {
    name: `Plan ${randomBytes(3).toString('hex')}`,
    ...TERMS,
    ...terms,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return InvestmentProduct.parse(res.body);
}

async function customer(b: Business, branchId = b.branchId) {
  const res = await call(b.owner.token, 'post', '/v1/merchant/customers', {
    branchId,
    fullName: 'Ada Obi',
    phone: uniquePhone(),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.customerId as string;
}

/** A staff member with exactly these permissions, on a role of their own. */
async function staffWith(b: Business, permissions: string[], branchId: string | null = null) {
  const s = await member(b, 'staff');
  const role = (
    await owner.query(`INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, $2) RETURNING id`, [
      b.merchantId,
      `Role ${randomBytes(3).toString('hex')}`,
    ])
  ).rows[0].id as string;
  for (const p of permissions)
    await owner.query(
      `INSERT INTO tenancy.role_permissions (merchant_id, role_id, permission) VALUES ($1, $2, $3)`,
      [b.merchantId, role, p],
    );
  await owner.query(`UPDATE tenancy.merchant_memberships SET role_id = $2, branch_id = $3 WHERE id = $1`, [
    s.membershipId,
    role,
    branchId,
  ]);
  return s;
}

const submit = (token: string, customerId: string, productId: string, principalMinor: string, k = key()) =>
  call(token, 'post', `/v1/merchant/customers/${customerId}/investment-applications`, {
    productId,
    principalMinor,
  }).set('Idempotency-Key', k);
const decide = (token: string, applicationId: string, body: object) =>
  call(token, 'post', `/v1/merchant/investment-applications/${applicationId}/decision`, body);

describe('an investment application, end to end', () => {
  it('is submitted by one person, approved by another, with a preview of the return in whole kobo', async () => {
    const b = await business();
    const p = await product(b, { rateBp: 333 });
    const c = await customer(b);
    const clerk = await staffWith(b, ['merchant.investments.apply', 'merchant.investments.read']);
    const k = key();
    const res = await submit(clerk.token, c, p.productId, '100001', k);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const a = InvestmentApplication.parse(res.body);
    // 100,001 kobo at 3.33%: 3,330.0333 rounded down.
    expect(a).toMatchObject({
      status: 'submitted',
      returnPreview: { amountMinor: '3330' },
      totalPreview: { amountMinor: '103331' },
    });
    expect((await submit(clerk.token, c, p.productId, '100001', k)).body.applicationId).toBe(a.applicationId);
    expectError(await submit(clerk.token, c, p.productId, '100002', k), 409, 'IDEMPOTENCY_KEY_REUSED');
    expectError(await submit(clerk.token, c, p.productId, '100001'), 409, 'APPLICATION_WAITING');
    expectError(await submit(clerk.token, c, p.productId, '999'), 422, 'INVALID_AMOUNT');

    const approved = await decide(b.owner.token, a.applicationId, {
      decision: 'approved',
      reason: 'Known saver',
    });
    expect(InvestmentApplication.parse(approved.body).status).toBe('approved');
    expectError(
      await decide(b.owner.token, a.applicationId, { decision: 'approved', reason: 'Again' }),
      409,
      'INVALID_LIFECYCLE_TRANSITION',
    );
  });

  it('refuses whoever submitted it, keeps a product’s terms fixed, and needs a reason', async () => {
    const b = await business();
    const p = await product(b);
    const res = await submit(b.owner.token, await customer(b), p.productId, '100000');
    const { applicationId } = InvestmentApplication.parse(res.body);
    expectError(
      await decide(b.owner.token, applicationId, { decision: 'approved', reason: 'Mine' }),
      403,
      'SELF_APPROVAL_REFUSED',
    );
    expectError(
      await decide(b.owner.token, applicationId, { decision: 'approved' }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(
      await call(b.owner.token, 'patch', `/v1/merchant/investment-products/${p.productId}`, { rateBp: 5000 }),
      400,
      'VALIDATION_ERROR',
    );
    await call(b.owner.token, 'patch', `/v1/merchant/investment-products/${p.productId}`, {
      name: 'Renamed',
    });
    const read = await call(b.owner.token, 'get', `/v1/merchant/investment-applications/${applicationId}`);
    expect(InvestmentApplication.parse(read.body)).toMatchObject({
      rateBp: 1000,
      returnPreview: { amountMinor: '10000' },
    });
  });
});

describe('approved means approved only, and every decision is on record', () => {
  /** Every row the ledger holds for the business. Other test files post for their own businesses at the same time. */
  const ledger = async (merchantId: string) =>
    (
      await owner.query(
        `SELECT json_build_object(
           'accounts', (SELECT json_agg(a ORDER BY a.id) FROM ledger.accounts a WHERE a.merchant_id = $1),
           'balances', (SELECT json_agg(p ORDER BY p.account_id) FROM ledger.balance_projection p WHERE p.merchant_id = $1),
           'entries', (SELECT json_agg(e ORDER BY e.id) FROM ledger.journal_entries e WHERE e.merchant_id = $1),
           'lines', (SELECT count(*) FROM ledger.journal_lines l WHERE l.merchant_id = $1))::text AS s`,
        [merchantId],
      )
    ).rows[0].s as string;

  it('submitting, approving, rejecting and withdrawing write nothing to the ledger, and are audited', async () => {
    const b = await business();
    const p = await product(b);
    const clerk = await staffWith(b, ['merchant.investments.apply', 'merchant.investments.read']);
    const customers = [await customer(b), await customer(b), await customer(b)];
    const before = await ledger(b.merchantId);
    const ids: string[] = [];
    for (const c of customers)
      ids.push(
        InvestmentApplication.parse((await submit(clerk.token, c, p.productId, '100000')).body).applicationId,
      );
    const decisions = [
      [
        'investments.application_approved',
        await decide(b.owner.token, ids[0]!, { decision: 'approved', reason: 'Good record' }),
      ],
      [
        'investments.application_rejected',
        await decide(b.owner.token, ids[1]!, { decision: 'rejected', reason: 'Too high' }),
      ],
      [
        'investments.application_cancelled',
        await call(b.owner.token, 'post', `/v1/merchant/investment-applications/${ids[2]}/cancellation`, {
          reason: 'Entered twice',
        }),
      ],
    ] as const;
    expect(await ledger(b.merchantId)).toBe(before);

    const reasons = ['Good record', 'Too high', 'Entered twice'];
    for (const [i, [action, res]] of decisions.entries()) {
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(InvestmentApplication.parse(res.body)).toMatchObject({
        decidedByMembershipId: b.owner.membershipId,
        decisionReason: reasons[i],
      });
      const events = await owner.query(
        `SELECT action, actor_membership_id, occurred_at, summary FROM audit.audit_events WHERE request_id = $1`,
        [res.headers['x-request-id']],
      );
      expect(events.rows).toEqual([
        {
          action,
          actor_membership_id: b.owner.membershipId,
          occurred_at: expect.any(Date),
          // The typed reason is never in the record, which nothing clears.
          summary: { customerId: customers[i], principalMinor: '100000' },
        },
      ]);
    }
  });

  it('a decision without a reason is refused', async () => {
    const b = await business();
    const p = await product(b);
    const clerk = await staffWith(b, ['merchant.investments.apply']);
    const res = await submit(clerk.token, await customer(b), p.productId, '100000');
    const { applicationId } = InvestmentApplication.parse(res.body);
    expectError(
      await decide(b.owner.token, applicationId, { decision: 'approved' }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(
      await call(
        b.owner.token,
        'post',
        `/v1/merchant/investment-applications/${applicationId}/cancellation`,
        {
          reason: '   ',
        },
      ),
      400,
      'VALIDATION_ERROR',
    );
  });
});

describe('who may reach what', () => {
  it('refuses a role without the permission, another business, and another branch', async () => {
    const b = await business();
    const p = await product(b);
    const c = await customer(b);
    const a = InvestmentApplication.parse((await submit(b.owner.token, c, p.productId, '100000')).body);
    const path = `/v1/merchant/investment-applications/${a.applicationId}`;

    const reader = await staffWith(b, ['merchant.investments.read']);
    expectError(await submit(reader.token, c, p.productId, '100000'), 403, 'FORBIDDEN');
    expectError(
      await decide(reader.token, a.applicationId, { decision: 'approved', reason: 'Known saver' }),
      403,
      'FORBIDDEN',
    );
    expectError(
      await call(reader.token, 'post', '/v1/merchant/investment-products', { name: 'x', ...TERMS }),
      403,
      'FORBIDDEN',
    );

    const other = await business();
    expectError(await call(other.owner.token, 'get', path), 404, 'NOT_FOUND');
    expectError(
      await decide(other.owner.token, a.applicationId, { decision: 'approved', reason: 'Known saver' }),
      404,
      'NOT_FOUND',
    );
    expectError(await submit(other.owner.token, c, p.productId, '100000'), 404, 'NOT_FOUND');
    expect(
      InvestmentApplicationList.parse(
        (await call(other.owner.token, 'get', '/v1/merchant/investment-applications')).body,
      ).items,
    ).toEqual([]);

    const branch = (
      await owner.query(
        `INSERT INTO tenancy.branches (merchant_id, name) VALUES ($1, 'Second') RETURNING id`,
        [b.merchantId],
      )
    ).rows[0].id as string;
    const elsewhere = await staffWith(
      b,
      ['merchant.investments.read', 'merchant.investments.apply', 'merchant.investments.approve'],
      branch,
    );
    expectError(await call(elsewhere.token, 'get', path), 404, 'NOT_FOUND');
    expectError(
      await decide(elsewhere.token, a.applicationId, { decision: 'approved', reason: 'Known saver' }),
      404,
      'NOT_FOUND',
    );
    expectError(await submit(elsewhere.token, c, p.productId, '100000'), 404, 'NOT_FOUND');
    expect(
      InvestmentApplicationList.parse(
        (await call(elsewhere.token, 'get', '/v1/merchant/investment-applications')).body,
      ).items,
    ).toEqual([]);
  });
});
