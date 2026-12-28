import { randomBytes } from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { describe, expect, inject, it } from 'vitest';
import { createTestApp } from '../support/app.js';
import { uniquePhone } from '../support/customers.js';
import { expectError, tenancyFixtures } from '../support/tenancy.js';

// [D] A customer is not removed while a collection of theirs waits for approval: the agent holds that cash, it is on no
// balance yet, and it could never be approved for a removed customer.

const { app, auth } = await createTestApp();
const { owner, business, member, call } = tenancyFixtures(app, auth);
const key = () => `wait-${randomBytes(8).toString('hex')}`;

async function saver() {
  const b = await business();
  const agent = await member(b, 'agent');
  const pkg = await call(b.owner.token, 'post', '/v1/merchant/packages', {
    name: 'Daily',
    kind: 'fixed',
    amountMinor: '100000',
    feeRule: 'first_contribution',
  });
  const created = await call(b.owner.token, 'post', '/v1/merchant/customers', {
    branchId: b.branchId,
    fullName: 'Ada Obi',
    phone: uniquePhone(),
    agentMembershipId: agent.membershipId,
  });
  const customerId = created.body.customerId as string;
  const enrolled = await call(b.owner.token, 'put', `/v1/merchant/customers/${customerId}/enrolment`, {
    packageId: pkg.body.packageId,
  });
  expect(enrolled.status, JSON.stringify(enrolled.body)).toBe(200);
  return { b, agent, customerId };
}
type Saver = Awaited<ReturnType<typeof saver>>;
const record = (s: Saver, amountMinor = '100000') =>
  request(app)
    .post('/v1/agent/collections')
    .set('Authorization', `Bearer ${s.agent.token}`)
    .set('Idempotency-Key', key())
    .send({ customerId: s.customerId, amountMinor });
async function recorded(s: Saver, amountMinor?: string) {
  const res = await record(s, amountMinor);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.collectionId as string;
}
const remove = (s: Saver) =>
  call(s.b.owner.token, 'post', `/v1/merchant/customers/${s.customerId}/anonymisation`);
const state = async (s: Saver) =>
  (
    await owner.query(
      `SELECT c.status, c.full_name,
              (SELECT count(*)::int FROM savings.collections x WHERE x.customer_id = c.id AND x.status = 'recorded') AS waiting
         FROM customers.customers c WHERE c.id = $1`,
      [s.customerId],
    )
  ).rows[0] as { status: string; full_name: string; waiting: number };

describe('a removal is not final until it is recorded outside this server', () => {
  it('says so on the answer and the record, and then that it is recorded', async () => {
    const s = await saver();
    const record = () => call(s.b.owner.token, 'get', `/v1/merchant/customers/${s.customerId}`);
    expect((await record()).body).not.toHaveProperty('removalRecordedAt');

    const removed = await remove(s);
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(removed.body.removalRecordedAt).toBeNull();
    expect((await record()).body.removalRecordedAt).toBeNull();

    await owner.query(`SELECT customers.mark_removals_recorded($1::uuid[], $2)`, [
      [s.customerId],
      '2026-12-27T10:00:00Z',
    ]);
    expect((await record()).body.removalRecordedAt).toBe('2026-12-27T10:00:00.000Z');
    const list = await call(s.b.owner.token, 'get', '/v1/merchant/customers');
    expect(list.body.items[0]).not.toHaveProperty('removalRecordedAt');
  });
});

describe('removing a customer whose collection waits for approval', () => {
  it('is refused with nothing changed, and allowed once the collection is cancelled', async () => {
    const s = await saver();
    const collectionId = await recorded(s);
    expectError(await remove(s), 422, 'BALANCE_NOT_ZERO');
    expect(await state(s)).toEqual({ status: 'active', full_name: 'Ada Obi', waiting: 1 });
    await call(s.b.owner.token, 'post', `/v1/merchant/collections/${collectionId}/cancellation`, {
      reason: 'Recorded by mistake',
    });
    const res = await remove(s);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });

  it('is allowed after approval, once the savings are paid out', async () => {
    const s = await saver();
    const collectionId = await recorded(s, '300000');
    const approved = await call(s.b.owner.token, 'post', '/v1/merchant/remittances', {
      agentMembershipId: s.agent.membershipId,
      collectionIds: [collectionId],
      cashMinor: '300000',
    });
    expect(approved.status, JSON.stringify(approved.body)).toBe(201);
    expectError(await remove(s), 422, 'BALANCE_NOT_ZERO');
    const paid = await call(s.b.owner.token, 'post', `/v1/merchant/customers/${s.customerId}/withdrawals`, {
      wallet: 'savings',
      amountMinor: '200000',
    }).set('Idempotency-Key', key());
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    const res = await remove(s);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });

  // Both wait for the customer, held here, in the order asked; then each takes its turn.
  it.each(['recording', 'removal'] as const)(
    'and a recording made at the same moment leave no waiting collection on a removed customer: the %s first',
    async (first) => {
      const s = await saver();
      const holder = new pg.Client({ connectionString: inject('ownerDatabaseUrl') });
      await holder.connect();
      const { rows } = await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      // Those behind the held row, directly or behind one another.
      const waiters = (n: number) =>
        expect
          .poll(
            async () =>
              (
                await owner.query<{ n: number }>(
                  `WITH RECURSIVE behind AS (
                     SELECT pid FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid))
                     UNION
                     SELECT a.pid FROM pg_stat_activity a JOIN behind b ON b.pid = ANY (pg_blocking_pids(a.pid)))
                   SELECT count(*)::int AS n FROM behind`,
                  [rows[0]!.pid],
                )
              ).rows[0]!.n,
            { timeout: 5000 },
          )
          .toBeGreaterThanOrEqual(n);
      try {
        await holder.query('BEGIN');
        await holder.query(`SELECT 1 FROM customers.customers WHERE id = $1 FOR UPDATE`, [s.customerId]);
        const start = {
          recording: () => record(s).then((res) => res),
          removal: () => remove(s).then((res) => res),
        };
        const second = first === 'recording' ? 'removal' : 'recording';
        const one = start[first]();
        await waiters(1);
        const two = start[second]();
        await waiters(2);
        await holder.query('COMMIT');
        const [a, b] = await Promise.all([one, two]);
        if (first === 'recording') {
          expect(a.status, JSON.stringify(a.body)).toBe(201);
          expectError(b, 422, 'BALANCE_NOT_ZERO');
          expect(await state(s)).toEqual({ status: 'active', full_name: 'Ada Obi', waiting: 1 });
        } else {
          expect(a.status, JSON.stringify(a.body)).toBe(200);
          expect(b.status, JSON.stringify(b.body)).toBeGreaterThanOrEqual(400);
          expect((await state(s)).waiting).toBe(0);
        }
      } finally {
        await holder.end();
      }
    },
  );

  it('is repeated after a restore: the details go, the waiting collection stays for a person', async () => {
    const s = await saver();
    const collectionId = await recorded(s);
    const repeat = async () =>
      (await owner.query(`SELECT customers.repeat_anonymisation($1) AS outcome`, [s.customerId])).rows[0]
        .outcome as string;
    const amount = async () =>
      (
        await owner.query(`SELECT status, amount_minor::text FROM savings.collections WHERE id = $1`, [
          collectionId,
        ])
      ).rows;
    expect(await repeat()).toBe('money_left');
    expect(await state(s)).toEqual({ status: 'anonymised', full_name: 'Removed customer', waiting: 1 });
    expect(await amount()).toEqual([{ status: 'recorded', amount_minor: '100000' }]);
    expect(await repeat()).toBe('money_left');
    expect(await amount()).toEqual([{ status: 'recorded', amount_minor: '100000' }]);
  });
});
