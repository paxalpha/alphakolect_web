import {
  ConfirmationAccepted,
  LoanAccepted,
  LoanApplicationDetail,
  LoanDetail,
  LoanList,
  LoanProduct,
  LoanRepaymentAccepted,
  LoanReversalList,
  SavingsMovementList,
} from '@alphakolect/contracts';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { describe, expect, inject, it } from 'vitest';
import { createTestApp } from '../support/app.js';
import { uniquePhone } from '../support/customers.js';
import { ledgerResources } from '../support/ledger.js';
import { switchOn } from '../support/loans.js';
import { expectError, tenancyFixtures } from '../support/tenancy.js';

// A loan's money through the real app and database (LOAN_ACCOUNTING_CONTRACT.md): opened from an approved application,
// handed over, and reversed by two people. The ledger is checked account by account: ₦1,000 at 10% with a ₦20 charge
// is principal 100,000, interest 10,000 and charge 2,000 kobo.

const { app, auth } = await createTestApp();
const { owner, business: newBusiness, member, call } = tenancyFixtures(app, auth);

const key = () => `loan-money-${randomBytes(8).toString('hex')}`;
/** The business's day in Lagos, which is an hour ahead of UTC all year. */
const today = () => new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);
const plusDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

async function business() {
  const b = await newBusiness();
  await switchOn(owner, b.merchantId, 'loans');
  return b;
}
type Business = Awaited<ReturnType<typeof business>>;

const keyed = (token: string, path: string, body?: object, k = key()) =>
  call(token, 'post', path, body).set('Idempotency-Key', k);

/** A staff member with exactly these permissions, on a role of their own. */
async function staffWith(b: Business, permissions: string[], branchId: string | null = null) {
  const s = await member(b, 'staff');
  const roleId = (
    await owner.query(`INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, $2) RETURNING id`, [
      b.merchantId,
      `Role ${randomBytes(3).toString('hex')}`,
    ])
  ).rows[0].id as string;
  for (const p of permissions)
    await owner.query(
      `INSERT INTO tenancy.role_permissions (merchant_id, role_id, permission) VALUES ($1, $2, $3)`,
      [b.merchantId, roleId, p],
    );
  await owner.query(`UPDATE tenancy.merchant_memberships SET role_id = $2, branch_id = $3 WHERE id = $1`, [
    s.membershipId,
    roleId,
    branchId,
  ]);
  return { ...s, roleId };
}

/** Cash in the books, from capital; a negative amount takes it out again. */
async function putCash(b: Business, amountMinor: string) {
  const out = amountMinor.startsWith('-');
  const amount = amountMinor.replace('-', '');
  const ledger = await ledgerResources(owner, b.merchantId);
  const cash = (
    await owner.query(
      `SELECT id FROM ledger.accounts WHERE merchant_id = $1 AND code = '1200' AND subject_id IS NULL`,
      [b.merchantId],
    )
  ).rows[0].id as string;
  const res = await keyed(b.owner.token, '/v1/merchant/ledger/entries', {
    effectiveDate: today(),
    narrative: 'Cash brought in',
    lines: [
      { accountId: cash, side: out ? 'credit' : 'debit', amountMinor: amount },
      { accountId: ledger.capitalId, side: out ? 'debit' : 'credit', amountMinor: amount },
    ],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}

/** Balances by account code, a customer's own accounts marked `:own`; accounts never posted to are left out. */
async function balances(merchantId: string) {
  // Every account's kept balance is the sum of its journal lines, and debits equal credits.
  const drift = await owner.query(
    `SELECT a.code FROM ledger.accounts a JOIN ledger.balance_projection p ON p.account_id = a.id
      WHERE a.merchant_id = $1 AND p.balance_minor <> coalesce((
        SELECT sum(CASE WHEN l.side = CASE WHEN a.type IN ('asset', 'expense') THEN 'debit' ELSE 'credit' END
                        THEN l.amount_minor ELSE -l.amount_minor END)
          FROM ledger.journal_lines l WHERE l.account_id = a.id), 0)
     UNION ALL
     SELECT 'unbalanced entry' FROM ledger.journal_lines l WHERE l.merchant_id = $1
      GROUP BY l.entry_id HAVING sum(CASE WHEN l.side = 'debit' THEN l.amount_minor ELSE -l.amount_minor END) <> 0`,
    [merchantId],
  );
  expect(drift.rows).toEqual([]);
  const { rows } = await owner.query<{ code: string; own: boolean; balance: string }>(
    `SELECT a.code, a.subject_id IS NOT NULL AS own, p.balance_minor::text AS balance
       FROM ledger.accounts a JOIN ledger.balance_projection p ON p.account_id = a.id
      WHERE a.merchant_id = $1 AND a.code IN ('1200', '1300', '2100', '2300', '4200', '4300') AND p.balance_minor <> 0`,
    [merchantId],
  );
  return Object.fromEntries(rows.map((r) => [r.own ? `${r.code}:own` : r.code, r.balance]));
}

const entries = async (merchantId: string) =>
  (
    await owner.query(`SELECT count(*)::int AS n FROM ledger.journal_entries WHERE merchant_id = $1`, [
      merchantId,
    ])
  ).rows[0].n as number;

/** A customer with an approved application for ₦1,000; with `savingsMinor`, savings they had before. */
async function approved(b: Business, savingsMinor = '0', terms = {}) {
  const product = await call(b.owner.token, 'post', '/v1/merchant/loan-products', {
    name: `Loan ${randomBytes(3).toString('hex')}`,
    interestRateBp: 1000,
    frequency: 'weekly',
    installments: 4,
    chargeMinor: '2000',
    minPrincipalMinor: '1000',
    maxPrincipalMinor: '100000000',
    ...terms,
  });
  expect(product.status, JSON.stringify(product.body)).toBe(201);
  const customer = await call(b.owner.token, 'post', '/v1/merchant/customers', {
    branchId: b.branchId,
    fullName: 'Ada Obi',
    phone: uniquePhone(),
  });
  expect(customer.status, JSON.stringify(customer.body)).toBe(201);
  const customerId = customer.body.customerId as string;
  if (savingsMinor !== '0') {
    const opening = await keyed(b.owner.token, `/v1/merchant/customers/${customerId}/opening-balances`, {
      wallet: 'savings',
      amountMinor: savingsMinor,
      reason: 'Savings from the notebook',
    });
    expect(opening.status, JSON.stringify(opening.body)).toBe(201);
  }
  const clerk = await staffWith(b, ['merchant.loans.apply']);
  const submitted = await keyed(clerk.token, `/v1/merchant/customers/${customerId}/loan-applications`, {
    productId: LoanProduct.parse(product.body).productId,
    principalMinor: '100000',
  });
  const { applicationId } = LoanApplicationDetail.parse(submitted.body);
  const decided = await call(
    b.owner.token,
    'post',
    `/v1/merchant/loan-applications/${applicationId}/decision`,
    {
      decision: 'approved',
      reason: 'Good record',
    },
  );
  expect(decided.status, JSON.stringify(decided.body)).toBe(200);
  return { customerId, applicationId };
}

const open = (token: string, applicationId: string, k = key()) =>
  keyed(token, `/v1/merchant/loan-applications/${applicationId}/loan`, undefined, k);
const disburse = (token: string, loanId: string, k = key()) =>
  keyed(token, `/v1/merchant/loans/${loanId}/disbursement`, undefined, k);
const loanOf = async (b: Business, loanId: string) =>
  LoanDetail.parse((await call(b.owner.token, 'get', `/v1/merchant/loans/${loanId}`)).body);

/** A business with cash, and a loan opened for a customer with enough savings for the charge. */
async function waiting(savingsMinor = '3000') {
  const b = await business();
  await putCash(b, '500000');
  const a = await approved(b, savingsMinor);
  const opened = await open(b.owner.token, a.applicationId);
  expect(opened.status, JSON.stringify(opened.body)).toBe(201);
  return { b, ...a, loanId: LoanAccepted.parse(opened.body).loanId };
}

async function disbursed(savingsMinor?: string) {
  const w = await waiting(savingsMinor);
  const res = await disburse(w.b.owner.token, w.loanId);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return w;
}

const askReversal = (token: string, loanId: string, k = key()) =>
  keyed(
    token,
    `/v1/merchant/loans/${loanId}/disbursement-reversal-requests`,
    { reason: 'The cash was never handed over' },
    k,
  );
const confirm = (token: string, reversalId: string, k = key()) =>
  keyed(token, `/v1/merchant/loan-reversal-requests/${reversalId}/confirmation`, undefined, k);

const HANDED_OVER = {
  '1200': '400000',
  '1300:own': '110000',
  '2100:own': '1000',
  '2300': '10000',
  '4300': '2000',
};
const BEFORE = { '1200': '500000', '2100:own': '3000' };

describe('handing a loan over', () => {
  it('opening posts nothing; disbursement posts principal, interest and charge and sets the due dates', async () => {
    const { b, loanId, applicationId, customerId } = await waiting();
    expect(await balances(b.merchantId)).toEqual(BEFORE);
    expect(await loanOf(b, loanId)).toMatchObject({
      status: 'awaiting_disbursement',
      disbursedOn: null,
      schedule: [],
    });

    const res = await disburse(b.owner.token, loanId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await balances(b.merchantId)).toEqual(HANDED_OVER);
    const loan = await loanOf(b, loanId);
    expect(loan).toMatchObject({
      applicationId,
      customerId,
      status: 'active',
      disbursedOn: today(),
      principal: { amountMinor: '100000' },
      interest: { amountMinor: '10000' },
      total: { amountMinor: '110000' },
      charge: { amountMinor: '2000' },
      paid: { amountMinor: '0' },
    });
    expect(loan.schedule.map((i) => [i.number, i.dueOn, i.amount.amountMinor])).toEqual(
      [1, 2, 3, 4].map((n) => [n, plusDays(loan.disbursedOn!, 7 * n), '27500']),
    );
    const narratives = await owner.query(
      `SELECT idempotency_key, narrative FROM ledger.journal_entries
        WHERE merchant_id = $1 AND source_type = 'loan' ORDER BY idempotency_key`,
      [b.merchantId],
    );
    expect(narratives.rows.map((r) => r.idempotency_key)).toEqual(
      ['charge', 'interest', 'principal'].map((part) => `loan:${loanId}:disbursement:${part}`),
    );
    for (const r of narratives.rows) expect(r.narrative).toContain(loan.reference);
    const list = LoanList.parse(
      (await call(b.owner.token, 'get', `/v1/merchant/loans?applicationId=${applicationId}`)).body,
    );
    expect(list.items.map((l) => l.loanId)).toEqual([loanId]);
  });

  it('a retry posts once; a second attempt under another key is refused', async () => {
    const { b, loanId } = await waiting();
    const k = key();
    const first = await disburse(b.owner.token, loanId, k);
    expect(first.status).toBe(200);
    const posted = await entries(b.merchantId);
    const again = await disburse(b.owner.token, loanId, k);
    expect([again.status, again.body]).toEqual([200, { loanId }]);
    expectError(await disburse(b.owner.token, loanId), 409, 'INVALID_LIFECYCLE_TRANSITION');
    expect(await entries(b.merchantId)).toBe(posted);
  });

  it('two disbursements at once: one posts', async () => {
    const { b, loanId } = await waiting();
    const results = await Promise.all([disburse(b.owner.token, loanId), disburse(b.owner.token, loanId)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await balances(b.merchantId)).toEqual(HANDED_OVER);
  });

  it('refused, with nothing posted, without the cash in the books or the savings for the charge', async () => {
    const poor = await business();
    const a = await approved(poor, '3000');
    const { loanId } = LoanAccepted.parse((await open(poor.owner.token, a.applicationId)).body);
    let posted = await entries(poor.merchantId);
    expectError(await disburse(poor.owner.token, loanId), 409, 'INSUFFICIENT_CASH');
    expect(await entries(poor.merchantId)).toBe(posted);

    await putCash(poor, '500000');
    const second = await approved(poor, '1999');
    const other = LoanAccepted.parse((await open(poor.owner.token, second.applicationId)).body);
    posted = await entries(poor.merchantId);
    expectError(await disburse(poor.owner.token, other.loanId), 409, 'INSUFFICIENT_SAVINGS');
    expect(await entries(poor.merchantId)).toBe(posted);
    expect((await loanOf(poor, other.loanId)).status).toBe('awaiting_disbursement');
  });

  it('an application has one loan; a cancelled one makes way, and cancelling posts nothing', async () => {
    const { b, loanId, applicationId } = await waiting();
    expectError(await open(b.owner.token, applicationId), 409, 'LOAN_ALREADY_OPEN');
    const posted = await entries(b.merchantId);
    const cancel = () =>
      keyed(b.owner.token, `/v1/merchant/loans/${loanId}/cancellation`, { reason: 'Changed their mind' });
    expect((await cancel()).status).toBe(200);
    expect(await entries(b.merchantId)).toBe(posted);
    expect((await loanOf(b, loanId)).status).toBe('cancelled');
    expectError(await disburse(b.owner.token, loanId), 409, 'INVALID_LIFECYCLE_TRANSITION');
    expectError(await cancel(), 409, 'INVALID_LIFECYCLE_TRANSITION');
    expect((await open(b.owner.token, applicationId)).status).toBe(201);
  });

  it('refuses a role without the permission, another branch, another business, and loans switched off', async () => {
    const { b, loanId } = await waiting();
    const reader = await staffWith(b, ['merchant.loans.read']);
    expectError(await disburse(reader.token, loanId), 403, 'FORBIDDEN');
    const branch = await call(b.owner.token, 'post', '/v1/merchant/branches', { name: 'Elsewhere' });
    const elsewhere = await staffWith(
      b,
      ['merchant.loans.read', 'merchant.loans.disburse'],
      branch.body.branchId as string,
    );
    expectError(await disburse(elsewhere.token, loanId), 404, 'NOT_FOUND');
    const stranger = await business();
    expectError(await disburse(stranger.owner.token, loanId), 404, 'NOT_FOUND');

    await owner.query(`SELECT * FROM tenancy.set_product_access($1, 'loans', false, 'test', 'test')`, [
      b.merchantId,
    ]);
    expectError(await disburse(b.owner.token, loanId), 403, 'FORBIDDEN');
    expect(await balances(b.merchantId)).toEqual(BEFORE);
  });
});

const setStatus = (customerId: string, status: 'active' | 'deactivated') =>
  owner.query(
    `UPDATE customers.customers SET status = $2::text,
            deactivated_at = CASE WHEN $2::text = 'deactivated' THEN now() END WHERE id = $1`,
    [customerId, status],
  );

describe('a loan of simple terms, and a deactivated customer', () => {
  it('with no charge and no interest, the principal alone is posted, and reversed', async () => {
    const b = await business();
    await putCash(b, '500000');
    const a = await approved(b, '0', { interestRateBp: 0, chargeMinor: '0' });
    const { loanId } = LoanAccepted.parse((await open(b.owner.token, a.applicationId)).body);
    const res = await disburse(b.owner.token, loanId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await balances(b.merchantId)).toEqual({ '1200': '400000', '1300:own': '100000' });

    const { confirmationId } = ConfirmationAccepted.parse((await askReversal(b.owner.token, loanId)).body);
    expect((await confirm(b.owner.token, confirmationId)).status).toBe(200);
    expect(await balances(b.merchantId)).toEqual({ '1200': '500000' });
  });

  it('nothing is recorded for a deactivated customer: not the payout, nor its reversal', async () => {
    const { b, loanId, customerId } = await waiting();
    await setStatus(customerId, 'deactivated');
    expectError(await disburse(b.owner.token, loanId), 409, 'INVALID_LIFECYCLE_TRANSITION');
    expect(await balances(b.merchantId)).toEqual(BEFORE);

    await setStatus(customerId, 'active');
    expect((await disburse(b.owner.token, loanId)).status).toBe(200);
    const { confirmationId } = ConfirmationAccepted.parse((await askReversal(b.owner.token, loanId)).body);
    await setStatus(customerId, 'deactivated');
    expectError(await confirm(b.owner.token, confirmationId), 409, 'INVALID_LIFECYCLE_TRANSITION');
    expect(await balances(b.merchantId)).toEqual(HANDED_OVER);

    // The request is still waiting.
    await setStatus(customerId, 'active');
    expect((await confirm(b.owner.token, confirmationId)).status).toBe(200);
    expect(await balances(b.merchantId)).toEqual(BEFORE);
  });
});

describe('reversing a disbursement takes two people', () => {
  it('the asker cannot confirm while someone else may; the second person does, and every entry is mirrored', async () => {
    const { b, loanId } = await disbursed();
    const second = await staffWith(b, ['merchant.loans.reverse']);
    const asked = await askReversal(b.owner.token, loanId);
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const { confirmationId } = ConfirmationAccepted.parse(asked.body);
    expect(await balances(b.merchantId)).toEqual(HANDED_OVER);
    expectError(await askReversal(b.owner.token, loanId), 409, 'CONFIRMATION_WAITING');
    expectError(await confirm(b.owner.token, confirmationId), 403, 'SECOND_PERSON_NEEDED');

    const seen = LoanReversalList.parse(
      (await call(second.token, 'get', '/v1/merchant/loan-reversal-requests')).body,
    );
    expect(seen.items).toMatchObject([{ reversalId: confirmationId, loanId, mine: false, mayConfirm: true }]);

    const k = key();
    const res = await confirm(second.token, confirmationId, k);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await confirm(second.token, confirmationId, k)).status).toBe(200);
    expect(await balances(b.merchantId)).toEqual(BEFORE);
    expect((await loanOf(b, loanId)).status).toBe('reversed');
    const events = await owner.query(
      `SELECT actor_membership_id, summary FROM audit.audit_events
        WHERE merchant_id = $1 AND action = 'loans.disbursement_reversed'`,
      [b.merchantId],
    );
    expect(events.rows).toEqual([
      {
        actor_membership_id: second.membershipId,
        summary: expect.objectContaining({ secondPerson: true, principalMinor: '100000' }),
      },
    ]);
  });

  it('with nobody else, the owner confirms alone and the record says so', async () => {
    const { b, loanId } = await disbursed();
    const { confirmationId } = ConfirmationAccepted.parse((await askReversal(b.owner.token, loanId)).body);
    expect((await confirm(b.owner.token, confirmationId)).status).toBe(200);
    const events = await owner.query(
      `SELECT summary ->> 'secondPerson' AS second FROM audit.audit_events
        WHERE merchant_id = $1 AND action = 'loans.disbursement_reversed'`,
      [b.merchantId],
    );
    expect(events.rows).toEqual([{ second: 'false' }]);
    expectError(await askReversal(b.owner.token, loanId), 409, 'INVALID_LIFECYCLE_TRANSITION');
  });

  it('refused when the asker may no longer ask, when expired, and twice over', async () => {
    const { b, loanId } = await disbursed();
    const asker = await staffWith(b, ['merchant.loans.reverse']);
    const first = ConfirmationAccepted.parse((await askReversal(asker.token, loanId)).body);
    await owner.query(`DELETE FROM tenancy.role_permissions WHERE merchant_id = $1 AND role_id = $2`, [
      b.merchantId,
      asker.roleId,
    ]);
    expectError(await confirm(b.owner.token, first.confirmationId), 409, 'CONFIRMATION_CHANGED');
    expectError(await confirm(b.owner.token, first.confirmationId), 409, 'CONFIRMATION_DECIDED');

    const second = ConfirmationAccepted.parse((await askReversal(b.owner.token, loanId)).body);
    await owner.query(
      `UPDATE tenancy.confirmation_requests SET expires_at = now() - interval '1 second' WHERE id = $1`,
      [second.confirmationId],
    );
    expectError(await confirm(b.owner.token, second.confirmationId), 409, 'CONFIRMATION_EXPIRED');
    expect(await balances(b.merchantId)).toEqual(HANDED_OVER);
  });

  it('two confirmations at once: one posts the mirrors', async () => {
    const { b, loanId } = await disbursed();
    const one = await staffWith(b, ['merchant.loans.reverse']);
    const two = await staffWith(b, ['merchant.loans.reverse']);
    const { confirmationId } = ConfirmationAccepted.parse((await askReversal(b.owner.token, loanId)).body);
    const results = await Promise.all([
      confirm(one.token, confirmationId),
      confirm(two.token, confirmationId),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await balances(b.merchantId)).toEqual(BEFORE);
  });

  it('the asker or the owner withdraws; nobody else does', async () => {
    const { b, loanId } = await disbursed();
    const asker = await staffWith(b, ['merchant.loans.reverse']);
    const other = await staffWith(b, ['merchant.loans.reverse']);
    const { confirmationId } = ConfirmationAccepted.parse((await askReversal(asker.token, loanId)).body);
    const withdraw = (token: string) =>
      call(token, 'post', `/v1/merchant/loan-reversal-requests/${confirmationId}/withdrawal`);
    expectError(await withdraw(other.token), 409, 'CONFIRMATION_NOT_YOURS');
    expect((await withdraw(asker.token)).status).toBe(200);
    expectError(await confirm(other.token, confirmationId), 409, 'CONFIRMATION_DECIDED');
  });
});

const repay = (token: string, loanId: string, amountMinor: string, source = 'cash', k = key()) =>
  keyed(token, `/v1/merchant/loans/${loanId}/repayments`, { amountMinor, source }, k);
async function repaid(b: Business, loanId: string, amountMinor: string, source = 'cash') {
  const res = await repay(b.owner.token, loanId, amountMinor, source);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return LoanRepaymentAccepted.parse(res.body).repaymentId;
}
const askUndo = (token: string, loanId: string, repaymentId: string, k = key()) =>
  keyed(
    token,
    `/v1/merchant/loans/${loanId}/repayment-reversal-requests`,
    { repaymentId, reason: 'Recorded twice' },
    k,
  );
const confirmUndo = (token: string, reversalId: string, k = key()) =>
  keyed(token, `/v1/merchant/loan-repayment-reversal-requests/${reversalId}/confirmation`, undefined, k);
const paidPerInstalment = async (b: Business, loanId: string) =>
  (await loanOf(b, loanId)).schedule.map((i) => i.paid.amountMinor);
/** The interest each standing repayment earned, in the order recorded. */
const earned = async (b: Business, loanId: string) =>
  (await loanOf(b, loanId)).repayments.filter((r) => !r.reversedAt).map((r) => r.interest.amountMinor);

describe('repaying a loan', () => {
  it('cash and savings pay the oldest instalment first and earn interest as they go, up to repaid', async () => {
    const { b, loanId } = await disbursed('40000'); // 38,000 left after the charge
    await repaid(b, loanId, '10000');
    expect(await paidPerInstalment(b, loanId)).toEqual(['10000', '0', '0', '0']);
    expect(await earned(b, loanId)).toEqual(['909']); // floor(10,000 × 10,000 / 110,000)
    expect(await balances(b.merchantId)).toEqual({
      '1200': '410000',
      '1300:own': '100000',
      '2100:own': '38000',
      '2300': '9091',
      '4200': '909',
      '4300': '2000',
    });

    await repaid(b, loanId, '27500', 'savings');
    expect(await paidPerInstalment(b, loanId)).toEqual(['27500', '10000', '0', '0']);
    expect(await earned(b, loanId)).toEqual(['909', '2500']); // floor(37,500 / 11) = 3,409 so far
    expect((await balances(b.merchantId))['2100:own']).toBe('10500');
    expect((await balances(b.merchantId))['1200']).toBe('410000');

    const posted = await entries(b.merchantId);
    expectError(await repay(b.owner.token, loanId, '72501'), 409, 'LOAN_OVERPAYMENT');
    expectError(await repay(b.owner.token, loanId, '10501', 'savings'), 409, 'INSUFFICIENT_SAVINGS');
    expectError(await repay(b.owner.token, loanId, '1', 'target_savings'), 409, 'INSUFFICIENT_SAVINGS');
    expect(await entries(b.merchantId)).toBe(posted);

    await repaid(b, loanId, '72500'); // early: all of the interest is owed and earned
    const loan = await loanOf(b, loanId);
    expect([loan.status, loan.paid.amountMinor]).toEqual(['repaid', '110000']);
    expect(await paidPerInstalment(b, loanId)).toEqual(['27500', '27500', '27500', '27500']);
    expect(await balances(b.merchantId)).toEqual({
      '1200': '482500',
      '2100:own': '10500',
      '4200': '10000',
      '4300': '2000',
    });
    expectError(await repay(b.owner.token, loanId, '1'), 409, 'INVALID_LIFECYCLE_TRANSITION');
    expectError(await askReversal(b.owner.token, loanId), 409, 'INVALID_LIFECYCLE_TRANSITION');
  });

  it('a retry posts once; two at once that together exceed what is owed: one posts', async () => {
    const { b, loanId } = await disbursed();
    const k = key();
    const first = await repay(b.owner.token, loanId, '60000', 'cash', k);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const posted = await entries(b.merchantId);
    expect((await repay(b.owner.token, loanId, '60000', 'cash', k)).body).toEqual(first.body);
    expect(await entries(b.merchantId)).toBe(posted);
    const both = await Promise.all([
      repay(b.owner.token, loanId, '30000'),
      repay(b.owner.token, loanId, '30000'),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await loanOf(b, loanId)).paid.amountMinor).toBe('90000');
  });

  it('needs its own permission, and the loan’s branch', async () => {
    const { b, loanId } = await disbursed();
    const lender = await staffWith(b, ['merchant.loans.read', 'merchant.loans.disburse']);
    expectError(await repay(lender.token, loanId, '1000'), 403, 'FORBIDDEN');
    const branch = await call(b.owner.token, 'post', '/v1/merchant/branches', { name: 'Elsewhere' });
    const elsewhere = await staffWith(b, ['merchant.loans.repay'], branch.body.branchId as string);
    expectError(await repay(elsewhere.token, loanId, '1000'), 404, 'NOT_FOUND');
    expect(await balances(b.merchantId)).toEqual(HANDED_OVER);
  });

  it('is reversed newest first, by two people, back to exactly what was there', async () => {
    const { b, loanId } = await disbursed();
    const second = await staffWith(b, ['merchant.loans.reverse']);
    const first = await repaid(b, loanId, '10000');
    const before = await balances(b.merchantId);
    const newest = await repaid(b, loanId, '100000');
    expect((await loanOf(b, loanId)).status).toBe('repaid');

    expectError(await askUndo(b.owner.token, loanId, first), 409, 'LOAN_NOT_NEWEST_REPAYMENT');
    expectError(await askReversal(b.owner.token, loanId), 409, 'INVALID_LIFECYCLE_TRANSITION');
    const { confirmationId } = ConfirmationAccepted.parse(
      (await askUndo(b.owner.token, loanId, newest)).body,
    );
    expectError(await confirmUndo(b.owner.token, confirmationId), 403, 'SECOND_PERSON_NEEDED');
    const waitingList = LoanReversalList.parse(
      (await call(second.token, 'get', '/v1/merchant/loan-reversal-requests')).body,
    );
    expect(waitingList.items).toMatchObject([
      { kind: 'repayment', repaymentId: newest, amount: { amountMinor: '100000' }, mayConfirm: true },
    ]);
    expect((await confirmUndo(second.token, confirmationId)).status).toBe(200);
    expect(await balances(b.merchantId)).toEqual(before);
    const loan = await loanOf(b, loanId);
    expect([loan.status, loan.paid.amountMinor]).toEqual(['active', '10000']);
    expect(await paidPerInstalment(b, loanId)).toEqual(['10000', '0', '0', '0']);
    expect(await earned(b, loanId)).toEqual(['909']);
    expectError(await askReversal(b.owner.token, loanId), 409, 'LOAN_HAS_REPAYMENTS');
    expectError(await askUndo(b.owner.token, loanId, newest), 409, 'LOAN_NOT_NEWEST_REPAYMENT');
  });

  it('a repayment recorded after asking: the confirmation is refused as changed (S-10)', async () => {
    const { b, loanId } = await disbursed();
    const second = await staffWith(b, ['merchant.loans.reverse']);
    const first = await repaid(b, loanId, '10000');
    const { confirmationId } = ConfirmationAccepted.parse((await askUndo(b.owner.token, loanId, first)).body);
    await repaid(b, loanId, '5000');
    const before = await balances(b.merchantId);
    expectError(await confirmUndo(second.token, confirmationId), 409, 'CONFIRMATION_CHANGED');
    expect(await balances(b.merchantId)).toEqual(before);
  });

  it('a reversal withdrawn, expired or no longer the asker’s to ask posts nothing', async () => {
    const { b, loanId } = await disbursed();
    const second = await staffWith(b, ['merchant.loans.reverse']);
    const asker = await staffWith(b, ['merchant.loans.reverse']);
    const made = await repaid(b, loanId, '10000');
    const before = await balances(b.merchantId);
    const posted = await entries(b.merchantId);
    const ask = async (token: string) =>
      ConfirmationAccepted.parse((await askUndo(token, loanId, made)).body).confirmationId;

    const withdrawn = await ask(asker.token);
    const withdrawal = `/v1/merchant/loan-reversal-requests/${withdrawn}/withdrawal`;
    expect((await call(asker.token, 'post', withdrawal)).status).toBe(200);
    expectError(await confirmUndo(second.token, withdrawn), 409, 'CONFIRMATION_DECIDED');

    const expired = await ask(asker.token);
    await owner.query(
      `UPDATE tenancy.confirmation_requests SET expires_at = now() - interval '1 second' WHERE id = $1`,
      [expired],
    );
    expectError(await confirmUndo(second.token, expired), 409, 'CONFIRMATION_EXPIRED');

    const revoked = await ask(asker.token);
    await owner.query(`DELETE FROM tenancy.role_permissions WHERE merchant_id = $1 AND role_id = $2`, [
      b.merchantId,
      asker.roleId,
    ]);
    expectError(await confirmUndo(second.token, revoked), 409, 'CONFIRMATION_CHANGED');

    expect(await balances(b.merchantId)).toEqual(before);
    expect(await entries(b.merchantId)).toBe(posted);
  });

  it('a part too small to earn interest is recorded and reversed with no interest entry', async () => {
    const { b, loanId } = await disbursed();
    const made = await repaid(b, loanId, '5');
    expect(await earned(b, loanId)).toEqual(['0']);
    const { confirmationId } = ConfirmationAccepted.parse((await askUndo(b.owner.token, loanId, made)).body);
    expect((await confirmUndo(b.owner.token, confirmationId)).status).toBe(200);
    expect(await balances(b.merchantId)).toEqual(HANDED_OVER);
  });

  it('nothing is recorded for a deactivated customer: not a repayment, nor its reversal', async () => {
    const { b, loanId, customerId } = await disbursed();
    const made = await repaid(b, loanId, '10000');
    const before = await balances(b.merchantId);
    const { confirmationId } = ConfirmationAccepted.parse((await askUndo(b.owner.token, loanId, made)).body);
    await setStatus(customerId, 'deactivated');
    expectError(await repay(b.owner.token, loanId, '10000'), 409, 'INVALID_LIFECYCLE_TRANSITION');
    expectError(await confirmUndo(b.owner.token, confirmationId), 409, 'INVALID_LIFECYCLE_TRANSITION');
    expect(await balances(b.merchantId)).toEqual(before);

    await setStatus(customerId, 'active');
    expect((await confirmUndo(b.owner.token, confirmationId)).status).toBe(200);
    expect(await balances(b.merchantId)).toEqual(HANDED_OVER);
  });

  it('adds up to the kobo however it is paid, and undoes to exactly what was there', async () => {
    const { b, loanId } = await disbursed();
    const second = await staffWith(b, ['merchant.loans.reverse']);
    const made = [];
    for (const amountMinor of ['33333', '33333', '7', '43327'])
      made.push(await repaid(b, loanId, amountMinor));
    // floor(paid × 10,000 / 110,000) after each, less what was earned before it.
    expect(await earned(b, loanId)).toEqual(['3030', '3030', '1', '3939']);
    const after = await balances(b.merchantId);
    expect([after['4200'], after['2300'], after['1300:own']]).toEqual(['10000', undefined, undefined]);
    for (const repaymentId of [...made].reverse()) {
      const asked = await askUndo(b.owner.token, loanId, repaymentId);
      const { confirmationId } = ConfirmationAccepted.parse(asked.body);
      expect((await confirmUndo(second.token, confirmationId)).status).toBe(200);
    }
    expect(await balances(b.merchantId)).toEqual(HANDED_OVER);
    expect(await paidPerInstalment(b, loanId)).toEqual(['0', '0', '0', '0']);
  });

  it('a cash repayment is not reversed once the cash has left the books; the request waits', async () => {
    const { b, loanId } = await disbursed();
    const second = await staffWith(b, ['merchant.loans.reverse']);
    const made = await repaid(b, loanId, '10000');
    const { confirmationId } = ConfirmationAccepted.parse((await askUndo(b.owner.token, loanId, made)).body);
    await putCash(b, '-410000');
    expectError(await confirmUndo(second.token, confirmationId), 409, 'INSUFFICIENT_CASH');
    await putCash(b, '10000');
    expect((await confirmUndo(second.token, confirmationId)).status).toBe(200);
  });
});

/** Resolves once a backend waits on a lock that `pid` holds; fails if none ever does. */
async function someoneWaitsOn(pid: number) {
  for (let i = 0; i < 200; i += 1) {
    const { rows } = await owner.query(
      `SELECT 1 FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid))`,
      [pid],
    );
    if (rows.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('nothing waited on the held row');
}

const elsewhere = async (b: Business) => {
  const res = await call(b.owner.token, 'post', '/v1/merchant/branches', { name: 'Elsewhere' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.branchId as string;
};

describe('P14 proof: a customer leaves the confirmer’s branch during the confirmation', () => {
  it('the confirmer of the old branch is refused and nothing is mirrored', async () => {
    const { b, loanId, customerId } = await disbursed();
    const there = await staffWith(b, ['merchant.loans.reverse'], b.branchId);
    const { confirmationId } = ConfirmationAccepted.parse((await askReversal(b.owner.token, loanId)).body);
    const newBranch = await elsewhere(b);

    // The move holds the customer's row until it commits, as customers.update_customer does.
    const mover = new pg.Client({ connectionString: inject('ownerDatabaseUrl') });
    await mover.connect();
    try {
      const { rows } = await mover.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await mover.query('BEGIN');
      await mover.query(`UPDATE customers.customers SET branch_id = $2 WHERE id = $1`, [
        customerId,
        newBranch,
      ]);
      const confirming = confirm(there.token, confirmationId).then((res) => res);
      await someoneWaitsOn(rows[0]!.pid);
      await mover.query('COMMIT');
      expectError(await confirming, 404, 'NOT_FOUND');
    } finally {
      await mover.end();
    }
    expect(await balances(b.merchantId)).toEqual(HANDED_OVER);
  });
});

describe('P14 proof: the one who asked is moved out of the loan’s branch', () => {
  it('the request no longer stands: confirming it is refused and nothing is mirrored', async () => {
    const { b, loanId } = await disbursed();
    const asker = await staffWith(b, ['merchant.loans.reverse'], b.branchId);
    const second = await staffWith(b, ['merchant.loans.reverse']);
    const { confirmationId } = ConfirmationAccepted.parse((await askReversal(asker.token, loanId)).body);
    await owner.query(`UPDATE tenancy.merchant_memberships SET branch_id = $2 WHERE id = $1`, [
      asker.membershipId,
      await elsewhere(b),
    ]);
    // They could not ask now, nor withdraw what they asked.
    expectError(await askReversal(asker.token, loanId), 404, 'NOT_FOUND');
    const withdrawn = await owner.query(
      `SELECT w.outcome
         FROM (SELECT id FROM identity.sessions WHERE merchant_membership_id = $1
                ORDER BY created_at DESC LIMIT 1) s
        CROSS JOIN LATERAL tenancy.withdraw_confirmation(s.id, $2) w`,
      [asker.membershipId, confirmationId],
    );
    expect(withdrawn.rows).toEqual([{ outcome: 'not_found' }]);

    expectError(await confirm(second.token, confirmationId), 409, 'CONFIRMATION_CHANGED');
    expect(await balances(b.merchantId)).toEqual(HANDED_OVER);
  });
});

describe('the shared list of requests waiting', () => {
  it('shows a loan’s request to its branch only, and follows the loan when the customer moves', async () => {
    const { b, loanId, customerId } = await disbursed();
    const newBranch = await elsewhere(b);
    const here = await staffWith(b, ['merchant.loans.reverse'], b.branchId);
    const there = await staffWith(b, ['merchant.loans.reverse'], newBranch);
    const { confirmationId } = ConfirmationAccepted.parse((await askReversal(b.owner.token, loanId)).body);
    const seen = async (membershipId: string) =>
      (
        await owner.query(
          `SELECT l.id, l.may_confirm
             FROM (SELECT id FROM identity.sessions WHERE merchant_membership_id = $1
                    ORDER BY created_at DESC LIMIT 1) s
            CROSS JOIN LATERAL tenancy.list_confirmations(s.id) l`,
          [membershipId],
        )
      ).rows;
    const request = [{ id: confirmationId, may_confirm: true }];
    expect(await seen(here.membershipId)).toEqual(request);
    expect(await seen(there.membershipId)).toEqual([]);

    await owner.query(`UPDATE customers.customers SET branch_id = $2 WHERE id = $1`, [customerId, newBranch]);
    expect(await seen(here.membershipId)).toEqual([]);
    expect(await seen(there.membershipId)).toEqual(request);
  });
});

describe('P14 proof: the only other reverser belongs to an archived branch', () => {
  it('nobody else can be found, so the owner confirms alone', async () => {
    const { b, loanId } = await disbursed();
    const stranded = await staffWith(b, ['merchant.loans.reverse'], b.branchId);
    const archived = await call(b.owner.token, 'patch', `/v1/merchant/branches/${b.branchId}`, {
      status: 'archived',
    });
    expect(archived.status, JSON.stringify(archived.body)).toBe(200);
    const asked = await askReversal(b.owner.token, loanId);
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const { confirmationId } = ConfirmationAccepted.parse(asked.body);
    // The other member cannot: an archived branch gives no reach.
    expect((await confirm(stranded.token, confirmationId)).status).not.toBe(200);

    const res = await confirm(b.owner.token, confirmationId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });
});

const switchOff = async (b: Business) => {
  const { rows } = await owner.query(
    `SELECT outcome FROM tenancy.set_product_access($1, 'loans', false, 'Paused', 'test')`,
    [b.merchantId],
  );
  expect(rows[0].outcome).toBe('ok');
};

describe('the switch goes off while a loan is open', () => {
  it('nothing new is taken on; the loan is still read, and reversed by two people', async () => {
    const { b, loanId } = await disbursed();
    const toDisburse = await approved(b, '3000');
    const opened = await open(b.owner.token, toDisburse.applicationId);
    const waitingId = LoanAccepted.parse(opened.body).loanId;
    const toOpen = await approved(b, '3000');
    await switchOff(b);

    expectError(await disburse(b.owner.token, waitingId), 403, 'FORBIDDEN');
    expectError(await open(b.owner.token, toOpen.applicationId), 403, 'FORBIDDEN');
    const clerk = await staffWith(b, ['merchant.loans.apply']);
    const submitted = await keyed(
      clerk.token,
      `/v1/merchant/customers/${toOpen.customerId}/loan-applications`,
      { productId: '00000000-0000-7000-8000-000000000000', principalMinor: '100000' },
    );
    expectError(submitted, 403, 'FORBIDDEN');

    expect((await loanOf(b, loanId)).status).toBe('active');
    const second = await staffWith(b, ['merchant.loans.reverse']);
    const { confirmationId } = ConfirmationAccepted.parse((await askReversal(b.owner.token, loanId)).body);
    const res = await confirm(second.token, confirmationId);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await loanOf(b, loanId)).status).toBe('reversed');
    expect((await balances(b.merchantId))['1200']).toBe('500000');
  });
});

describe('a removed customer', () => {
  it('leaves no words of a reversal request behind', async () => {
    const b = await business();
    await putCash(b, '500000');
    const a = await approved(b, '0', { chargeMinor: '0' });
    const { loanId } = LoanAccepted.parse((await open(b.owner.token, a.applicationId)).body);
    expect((await disburse(b.owner.token, loanId)).status).toBe(200);
    const { confirmationId } = ConfirmationAccepted.parse((await askReversal(b.owner.token, loanId)).body);
    expect((await confirm(b.owner.token, confirmationId)).status).toBe(200);
    const removed = await call(b.owner.token, 'post', `/v1/merchant/customers/${a.customerId}/anonymisation`);
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    const { rows } = await owner.query(
      `SELECT reason, status, about_customer_id FROM tenancy.confirmation_requests WHERE id = $1`,
      [confirmationId],
    );
    expect(rows).toEqual([
      { reason: "Removed with the customer's details", status: 'confirmed', about_customer_id: a.customerId },
    ]);
  });

  it('leaves no words of a cancellation behind, on the loan or in the activity record', async () => {
    const b = await business();
    const a = await approved(b, '0', { chargeMinor: '0' });
    const { loanId } = LoanAccepted.parse((await open(b.owner.token, a.applicationId)).body);
    const words = 'Moved to another town';
    expect(
      (await keyed(b.owner.token, `/v1/merchant/loans/${loanId}/cancellation`, { reason: words })).status,
    ).toBe(200);
    const recorded = async () =>
      (
        await owner.query(
          `SELECT count(*)::int AS n FROM audit.audit_events WHERE merchant_id = $1 AND summary::text LIKE $2`,
          [b.merchantId, `%${words}%`],
        )
      ).rows[0].n as number;
    expect(await recorded()).toBe(0);
    const removed = await call(b.owner.token, 'post', `/v1/merchant/customers/${a.customerId}/anonymisation`);
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    const { rows } = await owner.query(`SELECT cancel_reason FROM loans.loans WHERE id = $1`, [loanId]);
    expect(rows).toEqual([{ cancel_reason: "Removed with the customer's details" }]);
  });
  it('keeps none of the words of a cancellation made after the removal', async () => {
    const b = await business();
    const a = await approved(b, '0', { chargeMinor: '0' });
    const { loanId } = LoanAccepted.parse((await open(b.owner.token, a.applicationId)).body);
    const removed = await call(b.owner.token, 'post', `/v1/merchant/customers/${a.customerId}/anonymisation`);
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    const words = 'Went abroad to join family';
    const cancelled = await keyed(b.owner.token, `/v1/merchant/loans/${loanId}/cancellation`, {
      reason: words,
    });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    const { rows } = await owner.query(`SELECT status, cancel_reason FROM loans.loans WHERE id = $1`, [
      loanId,
    ]);
    expect(rows).toEqual([{ status: 'cancelled', cancel_reason: "Removed with the customer's details" }]);
    const recorded = await owner.query(
      `SELECT count(*)::int AS n FROM audit.audit_events WHERE merchant_id = $1 AND to_jsonb(audit_events)::text LIKE $2`,
      [b.merchantId, `%${words}%`],
    );
    expect(recorded.rows).toEqual([{ n: 0 }]);
  });
  it('is refused a request to reverse a repayment of theirs, and no words are stored', async () => {
    const { b, loanId, customerId } = await disbursed('2000'); // savings that the charge takes whole: a balance keeps a customer
    const made = await repaid(b, loanId, '110000');
    expect((await loanOf(b, loanId)).status).toBe('repaid');
    const removed = await call(b.owner.token, 'post', `/v1/merchant/customers/${customerId}/anonymisation`);
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expectError(await askUndo(b.owner.token, loanId, made), 409, 'INVALID_LIFECYCLE_TRANSITION');
    const { rows } = await owner.query(
      `SELECT count(*)::int AS n FROM tenancy.confirmation_requests WHERE merchant_id = $1 AND kind LIKE 'loans.%'`,
      [b.merchantId],
    );
    expect(rows).toEqual([{ n: 0 }]);
  });
  it('is refused a request to reverse their write-off, and no words are stored', async () => {
    const { b, loanId, customerId } = await disbursed('2000'); // savings that the charge takes whole: a balance keeps a customer
    expect((await mark(b.owner.token, loanId)).status).toBe(200);
    const asked = requestId((await askWriteOff(b.owner.token, loanId)).body);
    expect((await confirmWriteOff(b.owner.token, asked)).status).toBe(200);
    const removed = await call(b.owner.token, 'post', `/v1/merchant/customers/${customerId}/anonymisation`);
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expectError(await askWriteOffUndo(b.owner.token, loanId), 409, 'INVALID_LIFECYCLE_TRANSITION');
    const { rows } = await owner.query(
      `SELECT count(*)::int AS n FROM tenancy.confirmation_requests WHERE merchant_id = $1 AND kind LIKE 'loans.%'`,
      [b.merchantId],
    );
    expect(rows).toEqual([{ n: 1 }]);
  });
});

describe('the savings history', () => {
  const history = async (b: Business, customerId: string) =>
    SavingsMovementList.parse(
      (await call(b.owner.token, 'get', `/v1/merchant/customers/${customerId}/savings/movements`)).body,
    ).items.map((m) => [m.kind, m.amount.amountMinor, m.loanId, m.reversedAt !== null]);

  it('shows the charge a loan took from savings, and that a reversal gave it back', async () => {
    const { b, loanId, customerId } = await disbursed();
    expect(await history(b, customerId)).toEqual([['savings_withdrawal', '2000', loanId, false]]);
    const { confirmationId } = ConfirmationAccepted.parse((await askReversal(b.owner.token, loanId)).body);
    expect((await confirm(b.owner.token, confirmationId)).status).toBe(200);
    expect(await history(b, customerId)).toEqual([['savings_withdrawal', '2000', loanId, true]]);
  });
});

describe('repayments under the same rules', () => {
  it('a repayment from savings shows in the savings history, and so does its return', async () => {
    const { b, loanId, customerId } = await disbursed('40000');
    const made = await repaid(b, loanId, '10000', 'savings');
    const history = async () =>
      SavingsMovementList.parse(
        (await call(b.owner.token, 'get', `/v1/merchant/customers/${customerId}/savings/movements`)).body,
      ).items.map((m) => [m.kind, m.amount.amountMinor, m.loanId, m.reversedAt !== null]);
    const charge = ['savings_withdrawal', '2000', loanId, false];
    expect(await history()).toEqual([charge, ['savings_withdrawal', '10000', loanId, false]]);
    const { confirmationId } = ConfirmationAccepted.parse((await askUndo(b.owner.token, loanId, made)).body);
    expect((await confirmUndo(b.owner.token, confirmationId)).status).toBe(200);
    expect(await history()).toEqual([charge, ['savings_withdrawal', '10000', loanId, true]]);
  });

  it('the confirmer of a branch the customer has just left is refused', async () => {
    const { b, loanId, customerId } = await disbursed();
    const made = await repaid(b, loanId, '10000');
    const there = await staffWith(b, ['merchant.loans.reverse'], b.branchId);
    const { confirmationId } = ConfirmationAccepted.parse((await askUndo(b.owner.token, loanId, made)).body);
    const newBranch = await elsewhere(b);
    const before = await balances(b.merchantId);
    const mover = new pg.Client({ connectionString: inject('ownerDatabaseUrl') });
    await mover.connect();
    try {
      const { rows } = await mover.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await mover.query('BEGIN');
      await mover.query(`UPDATE customers.customers SET branch_id = $2 WHERE id = $1`, [
        customerId,
        newBranch,
      ]);
      const confirming = confirmUndo(there.token, confirmationId).then((res) => res);
      await someoneWaitsOn(rows[0]!.pid);
      await mover.query('COMMIT');
      expectError(await confirming, 404, 'NOT_FOUND');
    } finally {
      await mover.end();
    }
    expect(await balances(b.merchantId)).toEqual(before);
  });

  it('are still recorded, and reversed, after the switch goes off', async () => {
    const { b, loanId } = await disbursed();
    await switchOff(b);
    const second = await staffWith(b, ['merchant.loans.reverse']);
    const made = await repaid(b, loanId, '10000');
    const { confirmationId } = ConfirmationAccepted.parse((await askUndo(b.owner.token, loanId, made)).body);
    expect((await confirmUndo(second.token, confirmationId)).status).toBe(200);
    await repaid(b, loanId, '110000'); // settlement
    expect((await loanOf(b, loanId)).status).toBe('repaid');
  });
});

const mark = (token: string, loanId: string) =>
  keyed(token, `/v1/merchant/loans/${loanId}/default`, {
    reasonCode: 'missed_repayments',
    reason: 'No payment in two months',
  });
const correct = (token: string, loanId: string) =>
  keyed(token, `/v1/merchant/loans/${loanId}/default-correction`, {
    reasonCode: 'marked_in_error',
    reason: 'Marked the wrong loan',
  });
const askWriteOff = (token: string, loanId: string) =>
  keyed(token, `/v1/merchant/loans/${loanId}/write-off-requests`, { reason: 'The borrower is gone' });
const confirmWriteOff = (token: string, requestId: string) =>
  keyed(token, `/v1/merchant/loan-write-off-requests/${requestId}/confirmation`);
const askWriteOffUndo = (token: string, loanId: string) =>
  keyed(token, `/v1/merchant/loans/${loanId}/write-off-reversal-requests`, { reason: 'Found again' });
const confirmWriteOffUndo = (token: string, requestId: string) =>
  keyed(token, `/v1/merchant/loan-write-off-reversal-requests/${requestId}/confirmation`);
const badDebts = async (merchantId: string) =>
  (
    await owner.query(
      `SELECT coalesce(sum(p.balance_minor), 0)::text AS n FROM ledger.accounts a
         JOIN ledger.balance_projection p ON p.account_id = a.id
        WHERE a.merchant_id = $1 AND a.code = '5400'`,
      [merchantId],
    )
  ).rows[0].n as string;
const requestId = (body: unknown) => ConfirmationAccepted.parse(body).confirmationId;

describe('a defaulted loan', () => {
  it('posts nothing, still takes repayments, and is corrected by someone else', async () => {
    const { b, loanId } = await disbursed();
    const second = await staffWith(b, ['merchant.loans.default']);
    const posted = await entries(b.merchantId);
    expect((await mark(b.owner.token, loanId)).status).toBe(200);
    expect(await entries(b.merchantId)).toBe(posted);
    await repaid(b, loanId, '10000');
    expect((await loanOf(b, loanId)).status).toBe('defaulted');
    expectError(await correct(b.owner.token, loanId), 403, 'SECOND_PERSON_NEEDED');
    expect((await correct(second.token, loanId)).status).toBe(200);
    const loan = await loanOf(b, loanId);
    expect([loan.status, loan.defaultMark]).toEqual(['active', null]);
    expectError(await correct(second.token, loanId), 409, 'INVALID_LIFECYCLE_TRANSITION');
  });
});

describe('writing a loan off', () => {
  it('cancels the unearned interest, records the principal as a bad debt, and is undone exactly', async () => {
    const { b, loanId } = await disbursed('40000');
    const second = await staffWith(b, ['merchant.loans.write_off', 'merchant.loans.reverse']);
    expect((await mark(b.owner.token, loanId)).status).toBe(200);
    await repaid(b, loanId, '10000');
    await repaid(b, loanId, '27500');
    expect(await earned(b, loanId)).toEqual(['909', '2500']); // 3,409 earned of 10,000
    const before = await balances(b.merchantId);

    const asked = requestId((await askWriteOff(b.owner.token, loanId)).body);
    expectError(await confirmWriteOff(b.owner.token, asked), 403, 'SECOND_PERSON_NEEDED');
    expect((await confirmWriteOff(second.token, asked)).status).toBe(200);
    expect((await loanOf(b, loanId)).status).toBe('written_off');
    expect((await loanOf(b, loanId)).writeOffs).toMatchObject([
      { principal: { amountMinor: '65909' }, interest: { amountMinor: '6591' }, reversedAt: null },
    ]);
    expect(await balances(b.merchantId)).toEqual({
      '1200': '437500',
      '2100:own': '38000',
      '4200': '3409',
      '4300': '2000',
    });
    expect(await badDebts(b.merchantId)).toBe('65909');
    expectError(await repay(b.owner.token, loanId, '1'), 409, 'INVALID_LIFECYCLE_TRANSITION');

    const undo = requestId((await askWriteOffUndo(b.owner.token, loanId)).body);
    expect((await confirmWriteOffUndo(second.token, undo)).status).toBe(200);
    expect((await loanOf(b, loanId)).status).toBe('defaulted');
    expect(await balances(b.merchantId)).toEqual(before);
    expect(await badDebts(b.merchantId)).toBe('0');
  });

  it('a repayment after asking: the confirmation is refused as changed', async () => {
    const { b, loanId } = await disbursed();
    const second = await staffWith(b, ['merchant.loans.write_off']);
    const asked = requestId((await askWriteOff(b.owner.token, loanId)).body);
    await repaid(b, loanId, '10000');
    const before = await balances(b.merchantId);
    expectError(await confirmWriteOff(second.token, asked), 409, 'CONFIRMATION_CHANGED');
    expect(await balances(b.merchantId)).toEqual(before);
  });

  it('is not confirmed from a branch the customer has left', async () => {
    const { b, loanId, customerId } = await disbursed();
    const there = await staffWith(b, ['merchant.loans.write_off'], b.branchId);
    const asked = requestId((await askWriteOff(b.owner.token, loanId)).body);
    await owner.query(`UPDATE customers.customers SET branch_id = $2 WHERE id = $1`, [
      customerId,
      await elsewhere(b),
    ]);
    expectError(await confirmWriteOff(there.token, asked), 404, 'NOT_FOUND');
    expect(await badDebts(b.merchantId)).toBe('0');
  });

  it('leaves no words about a removed customer behind', async () => {
    const b = await business();
    await putCash(b, '500000');
    const a = await approved(b, '0', { chargeMinor: '0' });
    const { loanId } = LoanAccepted.parse((await open(b.owner.token, a.applicationId)).body);
    expect((await disburse(b.owner.token, loanId)).status).toBe(200);
    expect((await mark(b.owner.token, loanId)).status).toBe(200);
    const asked = requestId((await askWriteOff(b.owner.token, loanId)).body);
    expect((await confirmWriteOff(b.owner.token, asked)).status).toBe(200);
    const removed = await call(b.owner.token, 'post', `/v1/merchant/customers/${a.customerId}/anonymisation`);
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    const { rows } = await owner.query(
      `SELECT l.default_reason, r.reason FROM loans.loans l, tenancy.confirmation_requests r
        WHERE l.id = $1 AND r.id = $2`,
      [loanId, asked],
    );
    expect(rows).toEqual([
      {
        default_reason: "Removed with the customer's details",
        reason: "Removed with the customer's details",
      },
    ]);
  });
});

describe('the words typed when a default is marked or taken back', () => {
  const MARKED = 'No payment in two months';
  const CORRECTED = 'Marked the wrong loan';

  it('never reach the activity record or the outbox, and go with the customer, also after a restore', async () => {
    const b = await business();
    await putCash(b, '500000');
    const a = await approved(b, '0', { chargeMinor: '0' });
    const { loanId } = LoanAccepted.parse((await open(b.owner.token, a.applicationId)).body);
    expect((await disburse(b.owner.token, loanId)).status).toBe(200);
    const second = await staffWith(b, ['merchant.loans.default']);
    expect((await mark(b.owner.token, loanId)).status).toBe(200);
    expect((await correct(second.token, loanId)).status).toBe(200);
    expect((await mark(b.owner.token, loanId)).status).toBe(200);
    const asked = requestId((await askWriteOff(b.owner.token, loanId)).body);
    expect((await confirmWriteOff(b.owner.token, asked)).status).toBe(200);

    const kept = async () =>
      (
        await owner.query(`SELECT default_reason, default_correction_reason FROM loans.loans WHERE id = $1`, [
          loanId,
        ])
      ).rows[0] as object;
    const elsewhereKept = async () =>
      (
        await owner.query(
          `SELECT (SELECT count(*) FROM audit.audit_events e WHERE e.merchant_id = $1 AND to_jsonb(e)::text ~ $2)::int
                  + (SELECT count(*) FROM jobs.outbox_events o WHERE to_jsonb(o)::text ~ $2)::int AS n`,
          [b.merchantId, `${MARKED}|${CORRECTED}`],
        )
      ).rows[0].n as number;
    expect(await kept()).toEqual({ default_reason: MARKED, default_correction_reason: CORRECTED });
    // The activity record keeps the codes instead.
    const codes = await owner.query(
      `SELECT DISTINCT summary ->> 'reasonCode' AS code FROM audit.audit_events
        WHERE merchant_id = $1 AND action IN ('loans.loan_defaulted', 'loans.default_corrected') ORDER BY 1`,
      [b.merchantId],
    );
    expect(codes.rows).toEqual([{ code: 'marked_in_error' }, { code: 'missed_repayments' }]);
    expect(await elsewhereKept()).toBe(0);

    const gone = "Removed with the customer's details";
    const removed = await call(b.owner.token, 'post', `/v1/merchant/customers/${a.customerId}/anonymisation`);
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(await kept()).toEqual({ default_reason: gone, default_correction_reason: gone });

    // A restored backup holds the customer and the words again; the removal is then repeated.
    await owner.query(
      `UPDATE customers.customers SET status = 'active', anonymised_at = NULL, full_name = 'Restored Person',
              phone = '+2348039990001'
        WHERE id = $1`,
      [a.customerId],
    );
    await owner.query(
      `UPDATE loans.loans SET default_reason = $2, default_correction_reason = $3 WHERE id = $1`,
      [loanId, MARKED, CORRECTED],
    );
    const repeated = await owner.query(`SELECT customers.repeat_anonymisation($1) AS outcome`, [
      a.customerId,
    ]);
    expect(repeated.rows).toEqual([{ outcome: 'removed' }]);
    expect(await kept()).toEqual({ default_reason: gone, default_correction_reason: gone });
    expect(await elsewhereKept()).toBe(0);
  });
});
