import { InvestmentProduct, LoanProduct } from '@alphakolect/contracts';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createTestApp } from '../support/app.js';
import { uniquePhone } from '../support/customers.js';
import { switchOn } from '../support/loans.js';
import { tenancyFixtures } from '../support/tenancy.js';

// Words typed about a customer do not outlive the removal of their details: neither what was written before it nor
// what is written after. Every table of the database is searched for them.

const { app, auth } = await createTestApp();
const { owner, business, member, call } = tenancyFixtures(app, auth);
const key = () => `words-${randomBytes(8).toString('hex')}`;
const MARK = `zzwords${randomBytes(4).toString('hex')}`;
const say = (what: string) => `${MARK} ${what}`;

/** The tables holding the marker anywhere in a row. */
async function found() {
  const tables = await owner.query<{ name: string }>(
    `SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables
      WHERE schemaname NOT IN ('pg_catalog', 'information_schema')`,
  );
  const holding: string[] = [];
  for (const { name } of tables.rows) {
    const { rows } = await owner.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${name} t WHERE to_jsonb(t)::text LIKE $1`,
      [`%${MARK}%`],
    );
    if (rows[0]!.n > 0) holding.push(name);
  }
  return holding.sort();
}

async function ok(req: request.Test) {
  const res = await req;
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body as Record<string, string>;
}
const post = (token: string, path: string, body: object) =>
  call(token, 'post', path, body).set('Idempotency-Key', key());

async function setting() {
  const b = await business();
  await switchOn(owner, b.merchantId, 'loans');
  await switchOn(owner, b.merchantId, 'investments');
  const agent = await member(b, 'agent');
  const clerk = await member(b, 'staff');
  const role = (
    await owner.query(`INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, 'Clerk') RETURNING id`, [
      b.merchantId,
    ])
  ).rows[0].id as string;
  for (const p of ['merchant.loans.apply', 'merchant.investments.apply'])
    await owner.query(
      `INSERT INTO tenancy.role_permissions (merchant_id, role_id, permission) VALUES ($1, $2, $3)`,
      [b.merchantId, role, p],
    );
  await owner.query(`UPDATE tenancy.merchant_memberships SET role_id = $2 WHERE id = $1`, [
    clerk.membershipId,
    role,
  ]);
  const pkg = await ok(
    post(b.owner.token, '/v1/merchant/packages', {
      name: 'Daily',
      kind: 'fixed',
      amountMinor: '100000',
      feeRule: 'first_contribution',
    }),
  );
  const loan = LoanProduct.parse(
    await ok(
      post(b.owner.token, '/v1/merchant/loan-products', {
        name: 'Loan',
        interestRateBp: 1000,
        frequency: 'weekly',
        installments: 4,
        chargeMinor: '0',
        minPrincipalMinor: '1000',
        maxPrincipalMinor: '100000000',
      }),
    ),
  );
  const plan = InvestmentProduct.parse(
    await ok(
      post(b.owner.token, '/v1/merchant/investment-products', {
        name: 'Plan',
        rateBp: 1000,
        termDays: 90,
        minPrincipalMinor: '1000',
        maxPrincipalMinor: '100000000',
      }),
    ),
  );

  /** A customer with a collection not yet approved (so no balance), ready to be removed. */
  async function customer() {
    const { customerId } = await ok(
      post(b.owner.token, '/v1/merchant/customers', {
        branchId: b.branchId,
        fullName: 'Ada Obi',
        phone: uniquePhone(),
        agentMembershipId: agent.membershipId,
      }),
    );
    await ok(
      call(b.owner.token, 'put', `/v1/merchant/customers/${customerId}/enrolment`, {
        packageId: pkg.packageId,
      }),
    );
    const { collectionId } = await ok(
      request(app)
        .post('/v1/agent/collections')
        .set('Authorization', `Bearer ${agent.token}`)
        .set('Idempotency-Key', key())
        .send({ customerId, amountMinor: '100000' }),
    );
    return { customerId: customerId!, collectionId: collectionId! };
  }
  const apply = async (customerId: string, kind: 'loan' | 'investment') => {
    const { applicationId } = await ok(
      post(clerk.token, `/v1/merchant/customers/${customerId}/${kind}-applications`, {
        productId: kind === 'loan' ? loan.productId : plan.productId,
        principalMinor: '10000',
        purpose: say('purpose'),
      }),
    );
    return applicationId!;
  };
  const decide = (kind: string, id: string) =>
    ok(
      post(b.owner.token, `/v1/merchant/${kind}-applications/${id}/decision`, {
        decision: 'rejected',
        reason: say('decision'),
      }),
    );
  const withdraw = (kind: string, id: string) =>
    ok(
      post(b.owner.token, `/v1/merchant/${kind}-applications/${id}/cancellation`, { reason: say('cancel') }),
    );
  const cancelCollection = (id: string) =>
    ok(post(b.owner.token, `/v1/merchant/collections/${id}/cancellation`, { reason: say('collection') }));
  const remove = (customerId: string) =>
    ok(call(b.owner.token, 'post', `/v1/merchant/customers/${customerId}/anonymisation`));
  const approve = (collectionIds: string[]) =>
    ok(
      post(b.owner.token, '/v1/merchant/remittances', {
        agentMembershipId: agent.membershipId,
        collectionIds,
        cashMinor: String(100000 * collectionIds.length),
      }),
    );
  const collect = async (customerId: string) =>
    (
      await ok(
        request(app)
          .post('/v1/agent/collections')
          .set('Authorization', `Bearer ${agent.token}`)
          .set('Idempotency-Key', key())
          .send({ customerId, amountMinor: '100000' }),
      )
    ).collectionId!;
  return { b, customer, apply, decide, withdraw, cancelCollection, remove, approve, collect };
}

describe('the words typed about a removed customer', () => {
  it('are kept on the records staff read, and nowhere once the customer is removed, also after a restore', async () => {
    const s = await setting();
    const { customerId, collectionId } = await s.customer();
    await s.cancelCollection(collectionId);
    for (const kind of ['loan', 'investment'] as const) {
      await s.decide(kind, await s.apply(customerId, kind));
      await s.withdraw(kind, await s.apply(customerId, kind));
    }
    // Never the activity record or the journal, which nothing clears.
    const records = ['investments.applications', 'loans.applications', 'savings.collections'];
    expect(await found()).toEqual(records);

    await s.remove(customerId);
    expect(await found()).toEqual([]);

    // A restored backup holds the customer and the words again; the removal is then repeated.
    await owner.query(
      `UPDATE customers.customers SET status = 'active', anonymised_at = NULL, full_name = 'Restored Person',
              phone = $2 WHERE id = $1`,
      [customerId, uniquePhone()],
    );
    await owner.query(`UPDATE savings.collections SET cancel_reason = $2 WHERE customer_id = $1`, [
      customerId,
      say('restored'),
    ]);
    for (const table of ['loans.applications', 'investments.applications'])
      await owner.query(`UPDATE ${table} SET purpose = $2, decision_reason = $2 WHERE customer_id = $1`, [
        customerId,
        say('restored'),
      ]);
    expect(await found()).toEqual(records);
    const repeated = await owner.query(`SELECT customers.repeat_anonymisation($1) AS outcome`, [customerId]);
    expect(repeated.rows).toEqual([{ outcome: 'removed' }]);
    expect(await found()).toEqual([]);
  });

  it('and every detail are removed after a restore even where money is left, and the books do not move', async () => {
    const s = await setting();
    const { customerId, collectionId } = await s.customer();
    // Two approved (the first is the fee, the second is savings), and one more waiting with the agent.
    await s.approve([collectionId, await s.collect(customerId)]);
    await s.cancelCollection(await s.collect(customerId));
    await s.collect(customerId);
    await s.decide('loan', await s.apply(customerId, 'loan'));
    await owner.query(
      `UPDATE customers.customers SET full_name = $2, nickname = $2, address = $2 WHERE id = $1`,
      [customerId, say('detail')],
    );
    const books = async () => ({
      balances: (
        await owner.query(
          `SELECT p.account_id, p.balance_minor::text FROM ledger.balance_projection p
             JOIN ledger.accounts a ON a.id = p.account_id WHERE a.merchant_id = $1 ORDER BY p.account_id`,
          [s.b.merchantId],
        )
      ).rows,
      collections: (
        await owner.query(
          `SELECT id, status, amount_minor::text FROM savings.collections WHERE merchant_id = $1 ORDER BY id`,
          [s.b.merchantId],
        )
      ).rows,
    });
    const before = await books();
    expect(before.balances.some((row) => row.balance_minor !== '0')).toBe(true);
    expect(await found()).not.toEqual([]);

    const repeated = await owner.query(`SELECT customers.repeat_anonymisation($1) AS outcome`, [customerId]);
    expect(repeated.rows).toEqual([{ outcome: 'money_left' }]);
    expect(await found()).toEqual([]);
    expect(await books()).toEqual(before);
  });

  it('are answered money_left again while a collection waits, and already once it is settled', async () => {
    const s = await setting();
    const { customerId, collectionId } = await s.customer();
    const repeat = async () =>
      (await owner.query(`SELECT customers.repeat_anonymisation($1) AS outcome`, [customerId])).rows[0]!
        .outcome;
    const whole = async () =>
      (
        await owner.query(
          `SELECT to_jsonb(c) AS customer,
                  (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM savings.collections x
                    WHERE x.customer_id = c.id) AS collections,
                  (SELECT count(*)::int FROM audit.audit_events e WHERE e.target_id = c.id::text) AS events
             FROM customers.customers c WHERE c.id = $1`,
          [customerId],
        )
      ).rows[0];
    expect(await repeat()).toBe('money_left');
    const between = await whole();
    expect(await repeat()).toBe('money_left');
    expect(await whole()).toEqual(between);

    await s.cancelCollection(collectionId);
    expect(await repeat()).toBe('already');
  });

  it('are not kept when they are typed after the removal', async () => {
    const s = await setting();
    const { customerId, collectionId } = await s.customer();
    await s.cancelCollection(collectionId);
    const loan = await s.apply(customerId, 'loan');
    const investment = await s.apply(customerId, 'investment');
    await s.remove(customerId);
    await s.decide('loan', loan);
    await s.withdraw('investment', investment);
    // The cancelled collection's reason was typed before the removal and went with it.
    expect(await found()).toEqual([]);
  });

  it('are not kept by a collection cancelled for a removed customer, which only old or restored data can hold', async () => {
    const s = await setting();
    const { customerId, collectionId } = await s.customer();
    // A removal is refused while a collection waits, so the state is written directly.
    await owner.query(
      `UPDATE customers.customers SET status = 'anonymised', anonymised_at = now(), full_name = 'Removed customer',
              phone = NULL WHERE id = $1`,
      [customerId],
    );
    await s.cancelCollection(collectionId);
    expect(await found()).toEqual([]);
  });
});
