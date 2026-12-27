import {
  LoanApplication,
  LoanApplicationDetail,
  LoanApplicationList,
  LoanProduct,
} from '@alphakolect/contracts';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createTestApp } from '../support/app.js';
import { uniquePhone } from '../support/customers.js';
import { switchOn } from '../support/loans.js';
import { expectError, tenancyFixtures } from '../support/tenancy.js';

// P11, first slice, through the real app and database: loan products, applications with their schedules in whole kobo,
// approval or rejection by a different person, the refusals (wrong role, other business, other branch, self-approval),
// and no money moved.

const { app, auth } = await createTestApp();
const { owner, business: newBusiness, member, call, auditFor } = tenancyFixtures(app, auth);
/** A business with loans switched on: it is off until the platform says otherwise. */
const business = async (name?: string) => {
  const b = await newBusiness(name);
  await switchOn(owner, b.merchantId, 'loans');
  return b;
};

type Business = Awaited<ReturnType<typeof business>>;
const key = () => `loan-${randomBytes(8).toString('hex')}`;
const TERMS = {
  interestRateBp: 1000,
  frequency: 'weekly',
  installments: 4,
  chargeMinor: '0',
  minPrincipalMinor: '1000',
  maxPrincipalMinor: '100000000',
};

async function product(b: Business, terms: object = {}) {
  const res = await call(b.owner.token, 'post', '/v1/merchant/loan-products', {
    name: `Loan ${randomBytes(3).toString('hex')}`,
    ...TERMS,
    ...terms,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return LoanProduct.parse(res.body);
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
  call(token, 'post', `/v1/merchant/customers/${customerId}/loan-applications`, {
    productId,
    principalMinor,
  }).set('Idempotency-Key', k);
const decide = (token: string, applicationId: string, body: object) =>
  call(token, 'post', `/v1/merchant/loan-applications/${applicationId}/decision`, body);

describe('a loan application, end to end', () => {
  it('is submitted by one person, approved by another, and moves no money', async () => {
    const b = await business();
    const p = await product(b);
    const c = await customer(b);
    const clerk = await staffWith(b, ['merchant.loans.apply', 'merchant.loans.read']);
    const k = key();
    const res = await submit(clerk.token, c, p.productId, '10000000', k);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const a = LoanApplicationDetail.parse(res.body);
    expect(a).toMatchObject({
      status: 'submitted',
      principal: { amountMinor: '10000000' },
      interest: { amountMinor: '1000000' },
      total: { amountMinor: '11000000' },
    });
    expect(a.schedulePreview.map((i) => i.amount.amountMinor)).toEqual([
      '2750000',
      '2750000',
      '2750000',
      '2750000',
    ]);
    expect((await submit(clerk.token, c, p.productId, '10000000', k)).body.applicationId).toBe(
      a.applicationId,
    );
    expectError(await submit(clerk.token, c, p.productId, '10000001', k), 409, 'IDEMPOTENCY_KEY_REUSED');
    expectError(await submit(clerk.token, c, p.productId, '10000000'), 409, 'APPLICATION_WAITING');

    const approved = await decide(b.owner.token, a.applicationId, {
      decision: 'approved',
      reason: 'Known trader',
    });
    expect(LoanApplication.parse(approved.body)).toMatchObject({
      status: 'approved',
      decidedByMembershipId: b.owner.membershipId,
    });
    expect((await auditFor(approved)).map((e) => e.action)).toEqual(['loans.application_approved']);
    expectError(
      await decide(b.owner.token, a.applicationId, { decision: 'approved', reason: 'Known trader' }),
      409,
      'INVALID_LIFECYCLE_TRANSITION',
    );
    const entries = await owner.query(
      `SELECT count(*)::int AS n FROM ledger.journal_entries WHERE merchant_id = $1`,
      [b.merchantId],
    );
    expect(entries.rows[0].n).toBe(0);
  });

  it('refuses whoever submitted it, the owner included', async () => {
    const b = await business();
    const p = await product(b);
    const res = await submit(b.owner.token, await customer(b), p.productId, '100000');
    const { applicationId } = LoanApplicationDetail.parse(res.body);
    expectError(
      await decide(b.owner.token, applicationId, { decision: 'approved', reason: 'Known trader' }),
      403,
      'SELF_APPROVAL_REFUSED',
    );
    expectError(
      await decide(b.owner.token, applicationId, { decision: 'rejected', reason: 'No' }),
      403,
      'SELF_APPROVAL_REFUSED',
    );
    const both = await staffWith(b, ['merchant.loans.apply', 'merchant.loans.approve']);
    expect((await decide(both.token, applicationId, { decision: 'rejected', reason: 'No' })).status).toBe(
      200,
    );
  });

  it('keeps the terms it was made under when the product changes, and can be withdrawn', async () => {
    const b = await business();
    const p = await product(b);
    const c = await customer(b);
    const a = LoanApplicationDetail.parse((await submit(b.owner.token, c, p.productId, '100000')).body);
    const changed = await call(b.owner.token, 'patch', `/v1/merchant/loan-products/${p.productId}`, {
      interestRateBp: 5000,
      installments: 2,
    });
    expect(LoanProduct.parse(changed.body).interestRateBp).toBe(5000);
    const read = await call(b.owner.token, 'get', `/v1/merchant/loan-applications/${a.applicationId}`);
    expect(LoanApplicationDetail.parse(read.body)).toMatchObject({
      interestRateBp: 1000,
      installments: 4,
      interest: { amountMinor: '10000' },
    });
    const cancelled = await call(
      b.owner.token,
      'post',
      `/v1/merchant/loan-applications/${a.applicationId}/cancellation`,
      { reason: 'Entered twice' },
    );
    expect(LoanApplication.parse(cancelled.body).status).toBe('cancelled');
    expectError(await submit(b.owner.token, c, p.productId, '999'), 422, 'INVALID_AMOUNT');
    await call(b.owner.token, 'patch', `/v1/merchant/loan-products/${p.productId}`, { status: 'archived' });
    expectError(await submit(b.owner.token, c, p.productId, '100000'), 422, 'PRODUCT_ARCHIVED');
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
    const p = await product(b, { chargeMinor: '200000' });
    const clerk = await staffWith(b, ['merchant.loans.apply', 'merchant.loans.read']);
    const customers = [await customer(b), await customer(b), await customer(b)];
    const before = await ledger(b.merchantId);
    const ids: string[] = [];
    for (const c of customers)
      ids.push(
        LoanApplicationDetail.parse((await submit(clerk.token, c, p.productId, '100000')).body).applicationId,
      );
    const decisions = [
      [
        'loans.application_approved',
        await decide(b.owner.token, ids[0]!, { decision: 'approved', reason: 'Good record' }),
      ],
      [
        'loans.application_rejected',
        await decide(b.owner.token, ids[1]!, { decision: 'rejected', reason: 'Too high' }),
      ],
      [
        'loans.application_cancelled',
        await call(b.owner.token, 'post', `/v1/merchant/loan-applications/${ids[2]}/cancellation`, {
          reason: 'Entered twice',
        }),
      ],
    ] as const;
    expect(await ledger(b.merchantId)).toBe(before);

    const reasons = ['Good record', 'Too high', 'Entered twice'];
    for (const [i, [action, res]] of decisions.entries()) {
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(LoanApplication.parse(res.body)).toMatchObject({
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
    const clerk = await staffWith(b, ['merchant.loans.apply']);
    const res = await submit(clerk.token, await customer(b), p.productId, '100000');
    const { applicationId } = LoanApplicationDetail.parse(res.body);
    expectError(
      await decide(b.owner.token, applicationId, { decision: 'approved' }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(
      await call(b.owner.token, 'post', `/v1/merchant/loan-applications/${applicationId}/cancellation`, {
        reason: '   ',
      }),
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
    const a = LoanApplicationDetail.parse((await submit(b.owner.token, c, p.productId, '100000')).body);
    const path = `/v1/merchant/loan-applications/${a.applicationId}`;

    const reader = await staffWith(b, ['merchant.loans.read']);
    expectError(await submit(reader.token, c, p.productId, '100000'), 403, 'FORBIDDEN');
    expectError(
      await decide(reader.token, a.applicationId, { decision: 'approved', reason: 'Known trader' }),
      403,
      'FORBIDDEN',
    );
    expectError(
      await call(reader.token, 'post', '/v1/merchant/loan-products', { name: 'x', ...TERMS }),
      403,
      'FORBIDDEN',
    );

    const other = await business();
    expectError(await call(other.owner.token, 'get', path), 404, 'NOT_FOUND');
    expectError(
      await decide(other.owner.token, a.applicationId, { decision: 'approved', reason: 'Known trader' }),
      404,
      'NOT_FOUND',
    );
    expectError(await submit(other.owner.token, c, p.productId, '100000'), 404, 'NOT_FOUND');
    expect(
      LoanApplicationList.parse((await call(other.owner.token, 'get', '/v1/merchant/loan-applications')).body)
        .items,
    ).toEqual([]);

    const branch = (
      await owner.query(
        `INSERT INTO tenancy.branches (merchant_id, name) VALUES ($1, 'Second') RETURNING id`,
        [b.merchantId],
      )
    ).rows[0].id as string;
    const elsewhere = await staffWith(
      b,
      ['merchant.loans.read', 'merchant.loans.apply', 'merchant.loans.approve'],
      branch,
    );
    expectError(await call(elsewhere.token, 'get', path), 404, 'NOT_FOUND');
    expectError(
      await decide(elsewhere.token, a.applicationId, { decision: 'approved', reason: 'Known trader' }),
      404,
      'NOT_FOUND',
    );
    expectError(await submit(elsewhere.token, c, p.productId, '100000'), 404, 'NOT_FOUND');
    expect(
      LoanApplicationList.parse((await call(elsewhere.token, 'get', '/v1/merchant/loan-applications')).body)
        .items,
    ).toEqual([]);
  });
});

describe('the schedule is in whole kobo', () => {
  it.each([
    ['1000', 0, 3],
    ['1001', 3333, 7],
    ['99999', 1, 400],
    ['100000000', 100000, 13],
  ])('principal %s at %i bps over %i parts adds up', async (principalMinor, interestRateBp, installments) => {
    const b = await business();
    const p = await product(b, { interestRateBp, installments, minPrincipalMinor: '1000' });
    const res = await submit(b.owner.token, await customer(b), p.productId, principalMinor);
    const a = LoanApplicationDetail.parse(res.body);
    const sum = (f: (i: (typeof a.schedulePreview)[number]) => string) =>
      a.schedulePreview.reduce((n, i) => n + BigInt(f(i)), 0n);
    expect(a.schedulePreview).toHaveLength(installments);
    expect(BigInt(a.interest.amountMinor)).toBe((BigInt(principalMinor) * BigInt(interestRateBp)) / 10000n);
    expect(sum((i) => i.principal.amountMinor)).toBe(BigInt(principalMinor));
    expect(sum((i) => i.interest.amountMinor)).toBe(BigInt(a.interest.amountMinor));
    expect(sum((i) => i.amount.amountMinor)).toBe(BigInt(a.total.amountMinor));
  });
});

describe('the loans switch', () => {
  it('is off for a business until the platform switches it on: nobody there may use loans', async () => {
    const b = await newBusiness();
    const read = () => call(b.owner.token, 'get', '/v1/merchant/loan-products');
    expectError(await read(), 403, 'FORBIDDEN');
    const permissions = async () =>
      (await call(b.owner.token, 'get', '/v1/merchant/membership')).body.permissions as string[];
    expect((await permissions()).filter((p) => p.startsWith('merchant.loans.'))).toEqual([]);

    await switchOn(owner, b.merchantId, 'loans');
    expect((await read()).status).toBe(200);
    expect(await permissions()).toContain('merchant.loans.manage');
    expectError(await call(b.owner.token, 'get', '/v1/merchant/investment-products'), 403, 'FORBIDDEN');
  });
});
