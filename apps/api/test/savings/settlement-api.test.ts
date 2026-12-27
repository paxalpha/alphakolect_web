import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createTestApp } from '../support/app.js';
import { uniquePhone } from '../support/customers.js';
import { expectError, tenancyFixtures } from '../support/tenancy.js';

// [D] Money owed to a removed customer. A restore can bring back money the business had already paid, or still owes, to
// a customer whose details were removed (the operator's repeat of the removal then answers money_left). Only for that
// customer, and only until nothing is held, owed or waiting, may it be paid out and their recorded collections approved.

const { app, auth } = await createTestApp();
const { owner, business, member, call } = tenancyFixtures(app, auth);
const key = () => `settle-${randomBytes(8).toString('hex')}`;
const BOTH = ['merchant.withdrawals.create', 'merchant.customers.anonymise'];

const post = (token: string, path: string, body?: object, idem = key()) =>
  call(token, 'post', path, body).set('Idempotency-Key', idem);

/** A business whose customer has 1000.00 saved and one more collection waiting with the agent. */
async function saved() {
  const b = await business();
  const agent = await member(b, 'agent');
  const pkg = await call(b.owner.token, 'post', '/v1/merchant/packages', {
    name: 'Daily',
    kind: 'fixed',
    amountMinor: '100000',
    feeRule: 'first_contribution',
  });
  const customer = async () => {
    const created = await call(b.owner.token, 'post', '/v1/merchant/customers', {
      branchId: b.branchId,
      fullName: 'Ada Obi',
      phone: uniquePhone(),
      agentMembershipId: agent.membershipId,
    });
    const customerId = created.body.customerId as string;
    await call(b.owner.token, 'put', `/v1/merchant/customers/${customerId}/enrolment`, {
      packageId: pkg.body.packageId,
    });
    return customerId;
  };
  const collect = async (customerId: string) => {
    const res = await request(app)
      .post('/v1/agent/collections')
      .set('Authorization', `Bearer ${agent.token}`)
      .set('Idempotency-Key', key())
      .send({ customerId, amountMinor: '100000' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.collectionId as string;
  };
  const approve = (token: string, collectionIds: string[]) =>
    post(token, '/v1/merchant/remittances', {
      agentMembershipId: agent.membershipId,
      collectionIds,
      cashMinor: String(100000 * collectionIds.length),
    });
  const ada = await customer();
  const other = await customer();
  for (const id of [ada, other]) {
    const done = await approve(b.owner.token, [await collect(id), await collect(id)]);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
  }
  const waiting = await collect(ada);
  return { b, agent, ada, other, waiting, approve, collect };
}
type Saved = Awaited<ReturnType<typeof saved>>;

/** What the operator's recovery runs for a customer the store says was removed. */
const restoreAndRepeat = async (customerId: string) =>
  (await owner.query(`SELECT customers.repeat_anonymisation($1) AS outcome`, [customerId])).rows[0]
    .outcome as string;

const books = async (s: Saved) =>
  (
    await owner.query(
      `SELECT a.code, a.type, a.subject_id, p.balance_minor::text AS balance
         FROM ledger.accounts a JOIN ledger.balance_projection p ON p.account_id = a.id
        WHERE a.merchant_id = $1 ORDER BY a.id`,
      [s.b.merchantId],
    )
  ).rows as { code: string; type: string; subject_id: string | null; balance: string }[];
/** Debit balances less credit balances: nothing, whatever has been posted. */
const trial = async (s: Saved) =>
  (await books(s)).reduce(
    (sum, row) => sum + (['asset', 'expense'].includes(row.type) ? 1n : -1n) * BigInt(row.balance),
    0n,
  );
const held = async (s: Saved, customerId: string) =>
  (await books(s)).filter((row) => row.subject_id === customerId && row.code === '2100')[0]!.balance;
const open = async (customerId: string) =>
  (
    await owner.query(
      `SELECT settlement_open_at IS NOT NULL AS open FROM customers.customers WHERE id = $1`,
      [customerId],
    )
  ).rows[0].open as boolean;
const movements = async (customerId: string) =>
  (
    await owner.query(
      `SELECT kind, amount_minor::text AS amount, settlement_payment AS payment,
              to_char(settlement_paid_on, 'YYYY-MM-DD') AS "paidOn"
         FROM savings.movements WHERE customer_id = $1 ORDER BY created_at, id`,
      [customerId],
    )
  ).rows;

const path = (customerId: string) => `/v1/merchant/customers/${customerId}/settlement`;
const ask = (token: string, customerId: string, body: object = {}, idem = key()) =>
  post(
    token,
    `${path(customerId)}/requests`,
    { wallet: 'savings', amountMinor: '100000', payment: 'paid_now', ...body },
    idem,
  );
const confirm = (token: string, customerId: string, id: string, idem = key()) =>
  post(token, `${path(customerId)}/requests/${id}/confirmation`, undefined, idem);
async function asked(token: string, customerId: string, body: object = {}) {
  const res = await ask(token, customerId, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.confirmationId as string;
}

/** A staff member holding what is given. */
async function clerk(s: Saved, permissions: string[]) {
  const who = await member(s.b, 'staff');
  const role = (
    await owner.query(`INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, $2) RETURNING id`, [
      s.b.merchantId,
      `Role ${key()}`,
    ])
  ).rows[0].id as string;
  for (const permission of permissions)
    await owner.query(
      `INSERT INTO tenancy.role_permissions (merchant_id, role_id, permission) VALUES ($1, $2, $3)`,
      [s.b.merchantId, role, permission],
    );
  await owner.query(`UPDATE tenancy.merchant_memberships SET role_id = $2 WHERE id = $1`, [
    who.membershipId,
    role,
  ]);
  return who;
}

describe('money owed to a removed customer after a restore', () => {
  it('is paid and approved until nothing is left, then closed', async () => {
    const s = await saved();
    const others = async () => (await books(s)).filter((row) => row.subject_id === s.other);
    const before = await others();
    expect(await restoreAndRepeat(s.ada)).toBe('money_left');

    const owed = await call(s.b.owner.token, 'get', path(s.ada));
    expect(owed.body).toEqual({ open: true, waiting: null });
    // Already handed over before the restore: recorded with its day, no words typed.
    const first = await asked(s.b.owner.token, s.ada, { payment: 'already_paid', paidOn: '2026-12-01' });
    expect((await call(s.b.owner.token, 'get', path(s.ada))).body.waiting).toMatchObject({
      confirmationId: first,
      amount: { amountMinor: '100000', currency: 'NGN' },
      payment: 'already_paid',
      paidOn: '2026-12-01',
      mine: true,
      wouldBeAlone: true,
    });
    expect(await movements(s.ada)).toEqual([]);
    const paid = await confirm(s.b.owner.token, s.ada, first);
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect(await held(s, s.ada)).toBe('0');
    // A collection still waits, so the way stays open; approving it is what they are owed next.
    expect(await open(s.ada)).toBe(true);
    const approved = await s.approve(s.b.owner.token, [s.waiting]);
    expect(approved.status, JSON.stringify(approved.body)).toBe(201);
    expect(await held(s, s.ada)).toBe('100000');

    const second = await asked(s.b.owner.token, s.ada);
    expect((await confirm(s.b.owner.token, s.ada, second)).status).toBe(200);
    expect(await movements(s.ada)).toEqual([
      { kind: 'savings_withdrawal', amount: '100000', payment: 'already_paid', paidOn: '2026-12-01' },
      { kind: 'savings_withdrawal', amount: '100000', payment: 'paid_now', paidOn: null },
    ]);
    const events = await owner.query(
      `SELECT summary FROM audit.audit_events WHERE target_id = $1 AND action = 'savings.settlement_paid'
        ORDER BY occurred_at`,
      [s.ada],
    );
    expect(events.rows.map((row) => row.summary)).toEqual([
      { wallet: 'savings', amountMinor: '100000', payment: 'already_paid', paidOn: '2026-12-01' },
      { wallet: 'savings', amountMinor: '100000', payment: 'paid_now' },
    ]);
    expect(await open(s.ada)).toBe(false);
    expectError(await ask(s.b.owner.token, s.ada), 409, 'SETTLEMENT_NOT_OPEN');
    expect(await restoreAndRepeat(s.ada)).toBe('already');
    expect(await others()).toEqual(before);
    expect(await trial(s)).toBe(0n);
    const record = await call(s.b.owner.token, 'get', `/v1/merchant/customers/${s.ada}`);
    expect(record.body).toMatchObject({ fullName: 'Removed customer', phone: null });
  });

  it('closes when the only thing left, a waiting collection, is cancelled', async () => {
    const s = await saved();
    await restoreAndRepeat(s.ada);
    const id = await asked(s.b.owner.token, s.ada);
    await confirm(s.b.owner.token, s.ada, id);
    expect(await open(s.ada)).toBe(true);
    const cancelled = await call(
      s.b.owner.token,
      'post',
      `/v1/merchant/collections/${s.waiting}/cancellation`,
      {
        reason: 'Never handed over',
      },
    );
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect(await open(s.ada)).toBe(false);
  });

  it('opens nothing else: every other way to move their money stays refused', async () => {
    const s = await saved();
    await restoreAndRepeat(s.ada);
    const before = await books(s);
    const customerPath = `/v1/merchant/customers/${s.ada}`;
    expectError(
      await post(s.b.owner.token, `${customerPath}/withdrawals`, { wallet: 'savings', amountMinor: '100' }),
      409,
      'INVALID_LIFECYCLE_TRANSITION',
    );
    expectError(
      await post(s.b.owner.token, `${customerPath}/target-transfers`, { amountMinor: '100' }),
      409,
      'INVALID_LIFECYCLE_TRANSITION',
    );
    const collected = await request(app)
      .post('/v1/agent/collections')
      .set('Authorization', `Bearer ${s.agent.token}`)
      .set('Idempotency-Key', key())
      .send({ customerId: s.ada, amountMinor: '100000' });
    expect(collected.status).toBeGreaterThanOrEqual(400);
    // The books refuse any other posting to them, the move to target savings among them.
    const posting = await owner.query(
      `SELECT outcome FROM ledger.post_template_locked(
         (SELECT id FROM ledger.ledgers WHERE merchant_id = $1), 'savings.to_target', 100,
         jsonb_build_object('customer', $2::text), $3, util.wat_date(), 'Refused', 'savings_movement', $3,
         NULL, NULL)`,
      [s.b.merchantId, s.ada, key()],
    );
    expect(posting.rows).toEqual([{ outcome: 'inactive_account' }]);
    expectError(await ask(s.b.owner.token, s.ada, { amountMinor: '100001' }), 422, 'INSUFFICIENT_BALANCE');
    expectError(
      await ask(s.b.owner.token, s.ada, { payment: 'already_paid', paidOn: '2999-01-01' }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(await ask(s.b.owner.token, s.ada, { payment: 'already_paid' }), 400, 'VALIDATION_ERROR');
    expect(await books(s)).toEqual(before);
  });

  it('gives a removed customer without the mark nothing at all', async () => {
    const s = await saved();
    await restoreAndRepeat(s.ada);
    await owner.query(`UPDATE customers.customers SET settlement_open_at = NULL WHERE id = $1`, [s.ada]);
    const before = await books(s);
    expect((await call(s.b.owner.token, 'get', path(s.ada))).body).toEqual({ open: false, waiting: null });
    expectError(await ask(s.b.owner.token, s.ada), 409, 'SETTLEMENT_NOT_OPEN');
    expectError(await s.approve(s.b.owner.token, [s.waiting]), 422, 'INACTIVE_CUSTOMER');
    expect(await books(s)).toEqual(before);
    // Nor an active customer.
    expectError(await ask(s.b.owner.token, s.other), 409, 'SETTLEMENT_NOT_OPEN');
  });

  it('takes a person who holds both permissions, in their branch, and a second one where there is one', async () => {
    const s = await saved();
    await restoreAndRepeat(s.ada);
    const payer = await clerk(s, ['merchant.withdrawals.create', 'merchant.savings.read']);
    const approver = await clerk(s, ['merchant.remittances.approve']);
    const second = await clerk(s, BOTH);
    expectError(await ask(payer.token, s.ada), 403, 'FORBIDDEN');
    expectError(await s.approve(approver.token, [s.waiting]), 403, 'FORBIDDEN');

    const id = await asked(s.b.owner.token, s.ada);
    expectError(await confirm(s.b.owner.token, s.ada, id), 403, 'SECOND_PERSON_NEEDED');
    expectError(await confirm(payer.token, s.ada, id), 403, 'FORBIDDEN');

    const stranger = await saved();
    expectError(await confirm(stranger.b.owner.token, s.ada, id), 404, 'NOT_FOUND');
    expectError(await ask(stranger.b.owner.token, s.ada), 404, 'NOT_FOUND');

    const branch = (
      await owner.query(`INSERT INTO tenancy.branches (merchant_id, name) VALUES ($1, 'Far') RETURNING id`, [
        s.b.merchantId,
      ])
    ).rows[0].id as string;
    const far = await clerk(s, BOTH);
    await owner.query(`UPDATE tenancy.merchant_memberships SET branch_id = $2 WHERE id = $1`, [
      far.membershipId,
      branch,
    ]);
    expectError(await confirm(far.token, s.ada, id), 404, 'NOT_FOUND');
    expect(await movements(s.ada)).toEqual([]);

    const done = await confirm(second.token, s.ada, id);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(await movements(s.ada)).toHaveLength(1);
  });

  it('withdraws only a payout request about the customer named, and only for those who reach them', async () => {
    const s = await saved();
    await restoreAndRepeat(s.ada);
    await restoreAndRepeat(s.other);
    const withdraw = (token: string, customerId: string, id: string) =>
      call(token, 'post', `${path(customerId)}/requests/${id}/withdrawal`);
    const status = async (id: string) =>
      (await owner.query(`SELECT status FROM tenancy.confirmation_requests WHERE id = $1`, [id])).rows[0]
        .status as string;
    const theirs = await asked(s.b.owner.token, s.other);
    const month = (
      await owner.query(
        `INSERT INTO tenancy.confirmation_requests
           (merchant_id, kind, subject_type, subject_id, reason, facts, requested_by_membership_id, expires_at)
         VALUES ($1, 'ledger.period_reopen', 'ledger_month', '2026-01', 'A month', '{}', $2,
                 now() + interval '1 hour') RETURNING id`,
        [s.b.merchantId, s.b.owner.membershipId],
      )
    ).rows[0].id as string;

    // Nothing waits for Ada, and then something does: neither lets another request be withdrawn through her.
    for (const round of ['nothing waiting', 'one waiting']) {
      if (round === 'one waiting') await asked(s.b.owner.token, s.ada);
      expectError(await withdraw(s.b.owner.token, s.ada, theirs), 404, 'NOT_FOUND');
      expectError(await withdraw(s.b.owner.token, s.ada, month), 404, 'NOT_FOUND');
      expect([await status(theirs), await status(month)]).toEqual(['waiting', 'waiting']);
    }

    const branch = (
      await owner.query(`INSERT INTO tenancy.branches (merchant_id, name) VALUES ($1, 'Far') RETURNING id`, [
        s.b.merchantId,
      ])
    ).rows[0].id as string;
    const far = await clerk(s, BOTH);
    await owner.query(`UPDATE tenancy.merchant_memberships SET branch_id = $2 WHERE id = $1`, [
      far.membershipId,
      branch,
    ]);
    expectError(await withdraw(far.token, s.other, theirs), 404, 'NOT_FOUND');
    expect(await status(theirs)).toBe('waiting');

    expect((await withdraw(s.b.owner.token, s.other, theirs)).status).toBe(200);
    expect((await withdraw(s.b.owner.token, s.other, theirs)).status).toBe(200);
    expect(await status(theirs)).toBe('withdrawn');
    expect(await status(month)).toBe('waiting');
  });

  it('pays once, when two confirm at the same time and when a request is repeated', async () => {
    const s = await saved();
    await restoreAndRepeat(s.ada);
    const two = [await clerk(s, BOTH), await clerk(s, BOTH)];
    const idem = key();
    const first = await ask(s.b.owner.token, s.ada, {}, idem);
    const again = await ask(s.b.owner.token, s.ada, {}, idem);
    expect(again.body).toEqual(first.body);
    expectError(await ask(s.b.owner.token, s.ada), 409, 'CONFIRMATION_WAITING');
    const id = first.body.confirmationId as string;
    const confirmKeys = [key(), key()];
    const results = await Promise.all(two.map((who, i) => confirm(who.token, s.ada, id, confirmKeys[i])));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = results[0]!.status === 200 ? 0 : 1;
    const retried = await confirm(two[winner]!.token, s.ada, id, confirmKeys[winner]);
    expect(retried.status).toBe(200);
    expect(await movements(s.ada)).toHaveLength(1);
    expect(await held(s, s.ada)).toBe('0');
    expect(await trial(s)).toBe(0n);
  });
});
