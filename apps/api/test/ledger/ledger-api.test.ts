import { randomBytes } from 'node:crypto';
import {
  AccountStatement,
  AUTH_COOKIES,
  BalanceSheet,
  CSRF_HEADER,
  JournalEntry,
  LedgerAccount,
  LedgerAccountList,
  LedgerPeriods,
  PeriodReopenRequestList,
  ProfitAndLoss,
  TrialBalance,
} from '@alphakolect/contracts';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createTestApp, TEST_WEB_ORIGIN } from '../support/app.js';
import { expectError, tenancyFixtures } from '../support/tenancy.js';

// P6 through the real app and database (docs/architecture/P6_IMPLEMENTATION_PLAN.md §5): the chart with balances, the
// business's own accounts, manual entries and their reversal under an Idempotency-Key (TA-6), statements, entries and
// the three reports. The business is the session's; another business's entry is 404 like a missing one; each endpoint
// needs its permission, which the owner can give to a role (P6_OWNER_LEDGER_PERMISSIONS.md).

const { app, auth } = await createTestApp();
const { owner, business, member, call, auditFor } = tenancyFixtures(app, auth);

const CSRF = 'csrf-token-for-the-test';
const today = () => new Date().toISOString().slice(0, 10);
const key = () => `key-${randomBytes(8).toString('hex')}`;

/** A POST as the web app makes it, with an Idempotency-Key. */
const postWithKey = (token: string, path: string, idempotencyKey: string | null, body: object) => {
  const req = request(app)
    .post(path)
    .set('Cookie', `${AUTH_COOKIES.access}=${token}; ${AUTH_COOKIES.csrf}=${CSRF}`)
    .set('Origin', TEST_WEB_ORIGIN)
    .set(CSRF_HEADER, CSRF);
  return (idempotencyKey ? req.set('Idempotency-Key', idempotencyKey) : req).send(body);
};

async function books() {
  const b = await business();
  const res = await call(b.owner.token, 'get', '/v1/merchant/ledger/accounts');
  const accounts = LedgerAccountList.parse(res.body).items;
  const id = (code: string) => accounts.find((a) => a.code === code)!.accountId;
  return { b, id };
}
type Books = Awaited<ReturnType<typeof books>>;

const entry = (lines: Array<[string, 'debit' | 'credit', string]>, effectiveDate = today()) => ({
  effectiveDate,
  narrative: 'Opening balance',
  lines: lines.map(([accountId, side, amountMinor]) => ({ accountId, side, amountMinor })),
});
const capitalIn = (bk: Books, amount: string) =>
  entry([
    [bk.id('1000'), 'debit', amount],
    [bk.id('3000'), 'credit', amount],
  ]);

describe('the chart of accounts', () => {
  it('every business starts with the owner’s chart, every balance zero', async () => {
    const { b } = await books();
    const res = await call(b.owner.token, 'get', '/v1/merchant/ledger/accounts');
    expect(res.status).toBe(200);
    const { items } = LedgerAccountList.parse(res.body);
    expect(items).toHaveLength(27);
    expect(items[0]).toMatchObject({
      code: '1000',
      name: 'Cash at bank',
      type: 'asset',
      nonNegative: true,
      isSystem: true,
      subject: null,
      balance: { amountMinor: '0', currency: 'NGN' },
    });
  });

  it('the business adds its own account (BR-9.1): recorded, its code unique', async () => {
    const { b } = await books();
    const res = await call(b.owner.token, 'post', '/v1/merchant/ledger/accounts', {
      code: '6100',
      name: 'Rent',
      type: 'expense',
    });
    expect(res.status).toBe(201);
    const account = LedgerAccount.parse(res.body);
    expect(account).toMatchObject({ code: '6100', name: 'Rent', isSystem: false, nonNegative: false });
    expect(await auditFor(res)).toEqual([
      expect.objectContaining({
        action: 'ledger.account_created',
        outcome: 'success',
        target_id: account.accountId,
        summary: { code: '6100', name: 'Rent', type: 'expense' },
      }),
    ]);
    const again = await call(b.owner.token, 'post', '/v1/merchant/ledger/accounts', {
      code: '1000',
      name: 'Another bank',
      type: 'asset',
    });
    expectError(again, 409, 'CODE_TAKEN');
    expectError(
      await call(b.owner.token, 'post', '/v1/merchant/ledger/accounts', {
        code: '61',
        name: 'X',
        type: 'asset',
      }),
      400,
      'VALIDATION_ERROR',
    );
  });
});

describe('manual journal entries (TA-6)', () => {
  it('posted once under its key: a retry gets the first answer; another body with the key is refused', async () => {
    const bk = await books();
    const k = key();
    const first = await postWithKey(
      bk.b.owner.token,
      '/v1/merchant/ledger/entries',
      k,
      capitalIn(bk, '500000'),
    );
    expect(first.status).toBe(201);
    expect(await auditFor(first)).toEqual([
      expect.objectContaining({
        action: 'ledger.manual_entry_posted',
        outcome: 'success',
        summary: { entryId: first.body.entryId, lineCount: 2, totalMinor: '500000', effectiveDate: today() },
      }),
    ]);
    const retry = await postWithKey(
      bk.b.owner.token,
      '/v1/merchant/ledger/entries',
      k,
      capitalIn(bk, '500000'),
    );
    expect(retry.status).toBe(201);
    expect(retry.body).toEqual(first.body);
    expect(await auditFor(retry)).toEqual([]);
    expectError(
      await postWithKey(bk.b.owner.token, '/v1/merchant/ledger/entries', k, capitalIn(bk, '1')),
      409,
      'IDEMPOTENCY_KEY_REUSED',
    );
    const accounts = LedgerAccountList.parse(
      (await call(bk.b.owner.token, 'get', '/v1/merchant/ledger/accounts')).body,
    ).items;
    expect(accounts.find((a) => a.code === '1000')!.balance.amountMinor).toBe('500000');

    const read = await call(bk.b.owner.token, 'get', `/v1/merchant/ledger/entries/${first.body.entryId}`);
    expect(JournalEntry.parse(read.body)).toMatchObject({
      entryType: 'manual',
      templateVersion: null,
      narrative: 'Opening balance',
      createdBy: bk.b.owner.identityId,
      reversesEntryId: null,
      reversedByEntryId: null,
    });
    expect(read.body.lines).toHaveLength(2);
  });

  it('requires an Idempotency-Key', async () => {
    const bk = await books();
    expectError(
      await postWithKey(bk.b.owner.token, '/v1/merchant/ledger/entries', null, capitalIn(bk, '1')),
      400,
      'VALIDATION_ERROR',
    );
  });

  it('a refused entry writes nothing and frees its key', async () => {
    const bk = await books();
    const k = key();
    const unbalanced = entry([
      [bk.id('1000'), 'debit', '100'],
      [bk.id('3000'), 'credit', '99'],
    ]);
    expectError(
      await postWithKey(bk.b.owner.token, '/v1/merchant/ledger/entries', k, unbalanced),
      422,
      'UNBALANCED_ENTRY',
    );
    const ok = await postWithKey(bk.b.owner.token, '/v1/merchant/ledger/entries', k, capitalIn(bk, '100'));
    expect(ok.status).toBe(201);
  });

  it.each([
    ['a control account (post to its sub-accounts)', '2100', '422', 'ACCOUNT_NOT_POSTABLE'],
    ['cash that is not there', '1200', '422', 'INSUFFICIENT_BALANCE'],
  ])('refuses %s', async (_label, code, status, error) => {
    const bk = await books();
    const lines = entry([
      [bk.id('5100'), 'debit', '100'],
      [bk.id(code), 'credit', '100'],
    ]);
    expectError(
      await postWithKey(bk.b.owner.token, '/v1/merchant/ledger/entries', key(), lines),
      Number(status),
      error,
    );
  });

  // Domain records must stay equal to these accounts (the loan and investment contracts, and collections), so only
  // the domain that owns one posts to it, on either side.
  it.each([
    ['cash with an agent', '1210', 'agent'],
    ['a customer’s loan', '1300', 'customer'],
    ['a customer’s investment', '2120', 'customer'],
    ['collections awaiting confirmation', '2190', null],
    ['unearned loan interest', '2300', null],
    ['accrued investment interest', '2310', null],
  ] as const)('refuses %s: only its domain posts to it', async (_label, code, subject) => {
    const bk = await books();
    let accountId = bk.id(code);
    if (subject) {
      const subjectId =
        subject === 'agent'
          ? (await member(bk.b, 'agent')).membershipId
          : (
              await owner.query(
                `INSERT INTO customers.customers (merchant_id, branch_id, full_name, phone)
                 VALUES ($1, $2, 'Domain account', '+2348000000002') RETURNING id`,
                [bk.b.merchantId, bk.b.branchId],
              )
            ).rows[0].id;
      const opened = await owner.query(
        `SELECT s.account_id FROM ledger.ledgers l, ledger.open_subaccount(l.id, $2, $3, $4) s
          WHERE l.merchant_id = $1`,
        [bk.b.merchantId, code, subject, subjectId],
      );
      accountId = opened.rows[0].account_id;
    }
    for (const side of ['debit', 'credit'] as const) {
      const other = side === 'debit' ? 'credit' : 'debit';
      const res = await postWithKey(
        bk.b.owner.token,
        '/v1/merchant/ledger/entries',
        key(),
        entry([
          [accountId, side, '100'],
          [bk.id('3000'), other, '100'],
        ]),
      );
      expectError(res, 422, 'ACCOUNT_NOT_POSTABLE');
      expect(res.body.error.message).toContain(code);
    }
  });

  // An entry made by hand before these accounts were closed to it is still corrected by reversing it.
  it.each(['2300', '2190'])('reverses an older manual entry on %s', async (code) => {
    const bk = await books();
    const older = await owner.query(
      `SELECT p.entry_id FROM ledger.ledgers l,
              ledger.post_entry(l.id, $2, 'manual', CURRENT_DATE, 'Posted before the restriction', NULL, NULL,
                                $3::jsonb, $4, $5) p
        WHERE l.merchant_id = $1`,
      [
        bk.b.merchantId,
        `manual:older-${code}`,
        JSON.stringify(
          entry([
            [bk.id('5100'), 'debit', '100'],
            [bk.id(code), 'credit', '100'],
          ]).lines,
        ),
        bk.b.owner.identityId,
        bk.b.owner.membershipId,
      ],
    );
    const res = await postWithKey(
      bk.b.owner.token,
      `/v1/merchant/ledger/entries/${older.rows[0].entry_id}/reversal`,
      key(),
      { narrative: 'Posted to the wrong account' },
    );
    expect(res.status).toBe(201);
    const accounts = LedgerAccountList.parse(
      (await call(bk.b.owner.token, 'get', '/v1/merchant/ledger/accounts')).body,
    ).items;
    expect(accounts.find((a) => a.code === code)!.balance.amountMinor).toBe('0');
  });

  it('refuses a future date and another business’s account', async () => {
    const bk = await books();
    const other = await books();
    const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    expectError(
      await postWithKey(bk.b.owner.token, '/v1/merchant/ledger/entries', key(), {
        ...capitalIn(bk, '1'),
        effectiveDate: tomorrow,
      }),
      400,
      'VALIDATION_ERROR',
    );
    expectError(
      await postWithKey(
        bk.b.owner.token,
        '/v1/merchant/ledger/entries',
        key(),
        entry([
          [other.id('1000'), 'debit', '1'],
          [bk.id('3000'), 'credit', '1'],
        ]),
      ),
      422,
      'ACCOUNT_NOT_POSTABLE',
    );
  });
});

describe('reversal (TA-4, BR-11.1)', () => {
  it('reverses a manual entry once; a reversal is never reversed; another business’s entry is not found', async () => {
    const bk = await books();
    const posted = await postWithKey(
      bk.b.owner.token,
      '/v1/merchant/ledger/entries',
      key(),
      capitalIn(bk, '700'),
    );
    const path = `/v1/merchant/ledger/entries/${posted.body.entryId}/reversal`;
    const k = key();
    const reversed = await postWithKey(bk.b.owner.token, path, k, { narrative: 'Posted twice' });
    expect(reversed.status).toBe(201);
    expect(await auditFor(reversed)).toEqual([
      expect.objectContaining({
        action: 'ledger.entry_reversed',
        summary: { entryId: posted.body.entryId, reversalId: reversed.body.entryId },
      }),
    ]);
    expect((await postWithKey(bk.b.owner.token, path, k, { narrative: 'Posted twice' })).body).toEqual(
      reversed.body,
    );
    expectError(await postWithKey(bk.b.owner.token, path, key(), {}), 409, 'ALREADY_REVERSED');
    expectError(
      await postWithKey(
        bk.b.owner.token,
        `/v1/merchant/ledger/entries/${reversed.body.entryId}/reversal`,
        key(),
        {},
      ),
      422,
      'NOT_REVERSIBLE',
    );
    const original = JournalEntry.parse(
      (await call(bk.b.owner.token, 'get', `/v1/merchant/ledger/entries/${posted.body.entryId}`)).body,
    );
    expect(original.reversedByEntryId).toBe(reversed.body.entryId);

    const other = await books();
    expectError(await postWithKey(other.b.owner.token, path, key(), {}), 404, 'NOT_FOUND');
    expectError(
      await call(other.b.owner.token, 'get', `/v1/merchant/ledger/entries/${posted.body.entryId}`),
      404,
      'NOT_FOUND',
    );
  });
});

describe('statements and reports', () => {
  it('a statement pages oldest first with running balances; the reports balance', async () => {
    const bk = await books();
    for (const amount of ['1000', '250', '50'])
      await postWithKey(bk.b.owner.token, '/v1/merchant/ledger/entries', key(), capitalIn(bk, amount));
    await postWithKey(
      bk.b.owner.token,
      '/v1/merchant/ledger/entries',
      key(),
      entry([
        [bk.id('5100'), 'debit', '300'],
        [bk.id('1000'), 'credit', '300'],
      ]),
    );
    const base = `/v1/merchant/ledger/accounts/${bk.id('1000')}/statement?from=2000-01-01&to=${today()}`;
    const page1 = AccountStatement.parse((await call(bk.b.owner.token, 'get', `${base}&limit=2`)).body);
    expect(page1.items.map((i) => i.balance.amountMinor)).toEqual(['1000', '1250']);
    expect(page1.account.balance.amountMinor).toBe('1000');
    // The period's opening and closing balances, the same on every page.
    expect([page1.openingBalance.amountMinor, page1.closingBalance.amountMinor]).toEqual(['0', '1000']);
    const page2 = AccountStatement.parse(
      (await call(bk.b.owner.token, 'get', `${base}&limit=2&cursor=${page1.nextCursor}`)).body,
    );
    expect(page2.items.map((i) => [i.side, i.balance.amountMinor])).toEqual([
      ['debit', '1300'],
      ['credit', '1000'],
    ]);
    expect(page2.nextCursor).toBeNull();
    expectError(
      await call(
        bk.b.owner.token,
        'get',
        `${base.replace('2000-01-01', '2001-01-01')}&cursor=${page1.nextCursor}`,
      ),
      400,
      'INVALID_CURSOR',
    );
    expectError(
      await call(
        bk.b.owner.token,
        'get',
        `/v1/merchant/ledger/accounts/${bk.id('1000')}/statement?from=2026-02-01&to=2026-01-01`,
      ),
      400,
      'VALIDATION_ERROR',
    );

    const trial = TrialBalance.parse(
      (await call(bk.b.owner.token, 'get', `/v1/merchant/reports/trial-balance?asOf=${today()}`)).body,
    );
    expect(trial.totalDebit).toEqual(trial.totalCredit);
    expect(trial.totalDebit.amountMinor).toBe('1300');

    const sheet = BalanceSheet.parse(
      (await call(bk.b.owner.token, 'get', `/v1/merchant/reports/balance-sheet?asOf=${today()}`)).body,
    );
    expect(sheet.assets.total.amountMinor).toBe('1000');
    expect(sheet.equity.total.amountMinor).toBe('1300');
    expect(sheet.currentEarnings.amountMinor).toBe('-300');
    expect(BigInt(sheet.assets.total.amountMinor)).toBe(
      BigInt(sheet.liabilities.total.amountMinor) +
        BigInt(sheet.equity.total.amountMinor) +
        BigInt(sheet.currentEarnings.amountMinor),
    );

    const pnl = ProfitAndLoss.parse(
      (
        await call(
          bk.b.owner.token,
          'get',
          `/v1/merchant/reports/profit-and-loss?from=${today()}&to=${today()}`,
        )
      ).body,
    );
    expect(pnl.expenses.total.amountMinor).toBe('300');
    expect(pnl.netProfit.amountMinor).toBe('-300');
    expect(
      ProfitAndLoss.parse(
        (
          await call(
            bk.b.owner.token,
            'get',
            `/v1/merchant/reports/profit-and-loss?from=2000-01-01&to=2000-12-31`,
          )
        ).body,
      ).netProfit.amountMinor,
    ).toBe('0');
  });
});

describe('permissions (P6-3; the owner’s answers)', () => {
  it('a staff member holds only what the role grants; the owner can give each ledger permission', async () => {
    const bk = await books();
    const staff = await member(bk.b, 'staff');
    expectError(await call(staff.token, 'get', '/v1/merchant/ledger/accounts'), 403, 'FORBIDDEN');
    expectError(
      await postWithKey(staff.token, '/v1/merchant/ledger/entries', key(), capitalIn(bk, '1')),
      403,
      'FORBIDDEN',
    );
    const grant = await owner.query(`SELECT outcome FROM tenancy.set_role_permissions($1, $2, $3)`, [
      bk.b.owner.sessionId,
      bk.b.roleId,
      ['merchant.ledger.read', 'merchant.ledger.post'],
    ]);
    expect(grant.rows[0].outcome).toBe('ok');
    expect((await call(staff.token, 'get', '/v1/merchant/ledger/accounts')).status).toBe(200);
    expect(
      (await postWithKey(staff.token, '/v1/merchant/ledger/entries', key(), capitalIn(bk, '1'))).status,
    ).toBe(201);
    expectError(
      await call(staff.token, 'post', '/v1/merchant/ledger/accounts', {
        code: '6200',
        name: 'Fuel',
        type: 'expense',
      }),
      403,
      'FORBIDDEN',
    );
  });

  it('an agent cannot reach the books at all', async () => {
    const bk = await books();
    const agent = await member(bk.b, 'agent');
    const res = await call(agent.token, 'get', '/v1/merchant/ledger/accounts');
    expect([401, 403]).toContain(res.status);
  });
});

describe('a business’s own account: renamed, archived, restored (§3.1, BR-9.1)', () => {
  it('renamed; archived only when empty, then refused to postings; restored; the chart’s accounts are kept', async () => {
    const bk = await books();
    const created = LedgerAccount.parse(
      (
        await call(bk.b.owner.token, 'post', '/v1/merchant/ledger/accounts', {
          code: '6100',
          name: 'Rent',
          type: 'expense',
        })
      ).body,
    );
    const path = `/v1/merchant/ledger/accounts/${created.accountId}`;
    const renamed = await call(bk.b.owner.token, 'patch', path, { name: 'Office rent' });
    expect(renamed.status).toBe(200);
    expect(LedgerAccount.parse(renamed.body)).toMatchObject({ name: 'Office rent', status: 'active' });
    expect(await auditFor(renamed)).toEqual([
      expect.objectContaining({
        action: 'ledger.account_updated',
        target_id: created.accountId,
        summary: { name: 'Office rent', status: 'active' },
      }),
    ]);

    const spend = entry([
      [created.accountId, 'debit', '50'],
      [bk.id('3000'), 'credit', '50'],
    ]);
    expect((await postWithKey(bk.b.owner.token, '/v1/merchant/ledger/entries', key(), spend)).status).toBe(
      201,
    );
    expectError(await call(bk.b.owner.token, 'patch', path, { status: 'archived' }), 422, 'BALANCE_NOT_ZERO');
    const back = entry([
      [bk.id('3000'), 'debit', '50'],
      [created.accountId, 'credit', '50'],
    ]);
    expect((await postWithKey(bk.b.owner.token, '/v1/merchant/ledger/entries', key(), back)).status).toBe(
      201,
    );
    const archived = await call(bk.b.owner.token, 'patch', path, { status: 'archived' });
    expect(LedgerAccount.parse(archived.body)).toMatchObject({
      status: 'archived',
      balance: { amountMinor: '0' },
    });
    expectError(
      await postWithKey(bk.b.owner.token, '/v1/merchant/ledger/entries', key(), spend),
      422,
      'ACCOUNT_NOT_POSTABLE',
    );
    expect((await call(bk.b.owner.token, 'patch', path, { status: 'active' })).body.status).toBe('active');

    expectError(
      await call(bk.b.owner.token, 'patch', `/v1/merchant/ledger/accounts/${bk.id('1000')}`, {
        name: 'Bank',
      }),
      422,
      'SYSTEM_ACCOUNT',
    );
    expectError(await call(bk.b.owner.token, 'patch', path, {}), 400, 'VALIDATION_ERROR');
    const other = await books();
    expectError(await call(other.b.owner.token, 'patch', path, { name: 'Mine' }), 404, 'NOT_FOUND');
  });
});

describe('a control account’s statement and a template entry’s version (§3.5, §4)', () => {
  it('covers its sub-accounts; an entry posted by a template shows its version', async () => {
    const bk = await books();
    const customer = (
      await owner.query(
        `INSERT INTO customers.customers (merchant_id, branch_id, full_name, phone)
         VALUES ($1, $2, 'Statement customer', '+2348000000001') RETURNING id`,
        [bk.b.merchantId, bk.b.branchId],
      )
    ).rows[0].id as string;
    const { rows } = await owner.query(
      `SELECT s.account_id FROM ledger.ledgers l, ledger.open_subaccount(l.id, '2100', 'customer', $2) s
        WHERE l.merchant_id = $1`,
      [bk.b.merchantId, customer],
    );
    const posted = await owner.query(
      `SELECT p.entry_id FROM ledger.ledgers l,
              ledger.post_template(l.id, 'collection.live', 700, $2::jsonb, 'cov-tpl', CURRENT_DATE, NULL, 'test', NULL, NULL, NULL) p
        WHERE l.merchant_id = $1`,
      [bk.b.merchantId, JSON.stringify({ customer })],
    );
    const entryId = posted.rows[0].entry_id as string;
    const statement = AccountStatement.parse(
      (
        await call(
          bk.b.owner.token,
          'get',
          `/v1/merchant/ledger/accounts/${bk.id('2100')}/statement?from=2000-01-01&to=${today()}`,
        )
      ).body,
    );
    expect(statement.items.map((i) => [i.accountId, i.balance.amountMinor])).toEqual([
      [rows[0].account_id, '700'],
    ]);
    expect(statement.closingBalance.amountMinor).toBe('700');
    expect(statement.account.balance.amountMinor).toBe('700');
    const read = JournalEntry.parse(
      (await call(bk.b.owner.token, 'get', `/v1/merchant/ledger/entries/${entryId}`)).body,
    );
    expect(read).toMatchObject({ entryType: 'collection.live', templateVersion: 1 });
  });
});

describe('period close (PERIOD_CLOSE_CONTRACT.md)', () => {
  /** The month `ago` months before this one in Lagos, YYYY-MM. */
  const month = (ago: number) => {
    const now = new Date(Date.now() + 3_600_000);
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - ago, 1)).toISOString().slice(0, 7);
  };
  const post = (bk: Books, date: string) =>
    postWithKey(bk.b.owner.token, '/v1/merchant/ledger/entries', key(), {
      ...capitalIn(bk, '100'),
      effectiveDate: date,
    });
  const close = (token: string, m: string) =>
    call(token, 'post', '/v1/merchant/ledger/period-closes', { month: m });

  it('the owner closes an ended month; nothing more is dated into it, and a reversal names it', async () => {
    const bk = await books();
    const original = await post(bk, `${month(1)}-15`);
    expect(original.status).toBe(201);
    const open = await call(bk.b.owner.token, 'get', '/v1/merchant/ledger/periods');
    expect(LedgerPeriods.parse(open.body)).toEqual({
      closedThrough: null,
      nextMonth: month(1),
      nextMonthHasEnded: true,
    });
    // The current month has not ended; a month before the first that holds anything is not the next to close.
    expectError(await close(bk.b.owner.token, month(0)), 409, 'PERIOD_NOT_ENDED');
    expectError(await close(bk.b.owner.token, month(2)), 409, 'PERIOD_OUT_OF_ORDER');

    const closed = await close(bk.b.owner.token, month(1));
    expect(closed.status).toBe(200);
    expect(LedgerPeriods.parse(closed.body)).toMatchObject({
      nextMonth: month(0),
      nextMonthHasEnded: false,
    });
    expect(await auditFor(closed)).toEqual([
      expect.objectContaining({ action: 'ledger.period_closed', summary: { month: month(1) } }),
    ]);
    const again = await close(bk.b.owner.token, month(1));
    expect(again.body).toEqual(closed.body);
    expect(await auditFor(again)).toEqual([]);
    expectError(await close(bk.b.owner.token, month(0)), 409, 'PERIOD_NOT_ENDED');
    expectError(await close(bk.b.owner.token, '2026-13'), 400, 'VALIDATION_ERROR');

    expectError(await post(bk, `${month(1)}-20`), 422, 'PERIOD_CLOSED');
    expect((await post(bk, `${month(0)}-01`)).status).toBe(201);
    const reversed = await postWithKey(
      bk.b.owner.token,
      `/v1/merchant/ledger/entries/${original.body.entryId}/reversal`,
      key(),
      {},
    );
    expect(reversed.status).toBe(201);
    const read = await call(bk.b.owner.token, 'get', `/v1/merchant/ledger/entries/${reversed.body.entryId}`);
    expect(JournalEntry.parse(read.body).belongsToMonth).toBe(month(1));
  });

  it('is the owner’s alone', async () => {
    const bk = await books();
    const staff = await member(bk.b, 'staff');
    const grant = await owner.query(`SELECT outcome FROM tenancy.set_role_permissions($1, $2, $3)`, [
      bk.b.owner.sessionId,
      bk.b.roleId,
      ['merchant.ledger.read', 'merchant.ledger.post'],
    ]);
    expect(grant.rows[0].outcome).toBe('ok');
    expect((await post(bk, `${month(1)}-01`)).status).toBe(201);
    expectError(await close(staff.token, month(1)), 403, 'FORBIDDEN');
    const seen = await call(staff.token, 'get', '/v1/merchant/ledger/periods');
    expect(seen.status).toBe(200);
  });

  it('is reopened by two people, or by the owner alone when there is nobody else', async () => {
    const bk = await books();
    const staff = await member(bk.b, 'staff');
    const grant = async (permissions: string[]) => {
      const set = await owner.query(`SELECT outcome FROM tenancy.set_role_permissions($1, $2, $3)`, [
        bk.b.owner.sessionId,
        bk.b.roleId,
        permissions,
      ]);
      expect(set.rows[0].outcome).toBe('ok');
    };
    await grant(['merchant.ledger.read', 'merchant.periods.reopen.confirm']);
    const path = '/v1/merchant/ledger/period-reopen-requests';
    const ask = (k: string, m = month(1)) =>
      postWithKey(bk.b.owner.token, path, k, { month: m, reason: 'A receipt was missed' });
    const confirm = (token: string, id: string, k = key()) =>
      postWithKey(token, `${path}/${id}/confirmation`, k, {});

    expect((await post(bk, `${month(1)}-10`)).status).toBe(201);
    expectError(await ask(key()), 409, 'PERIOD_NOT_LATEST');
    expect((await close(bk.b.owner.token, month(1))).status).toBe(200);

    const k = key();
    const asked = await ask(k);
    expect(asked.status).toBe(201);
    expect((await ask(k)).body).toEqual(asked.body);
    expectError(await ask(key()), 409, 'CONFIRMATION_WAITING');
    const id = asked.body.confirmationId as string;
    expect(await auditFor(asked)).toEqual([
      expect.objectContaining({
        action: 'confirmation.requested',
        summary: { kind: 'ledger.period_reopen', subject: month(1) },
      }),
    ]);
    const list = await call(staff.token, 'get', path);
    expect(PeriodReopenRequestList.parse(list.body).items).toEqual([
      expect.objectContaining({
        confirmationId: id,
        month: month(1),
        reason: 'A receipt was missed',
        mine: false,
        mayConfirm: true,
        wouldBeAlone: false,
      }),
    ]);

    expectError(await confirm(bk.b.owner.token, id), 403, 'SECOND_PERSON_NEEDED');
    const confirmKey = key();
    const confirmed = await confirm(staff.token, id, confirmKey);
    expect(confirmed.status).toBe(200);
    expect((await confirm(staff.token, id, confirmKey)).body).toEqual(confirmed.body);
    expectError(await confirm(staff.token, id), 409, 'CONFIRMATION_DECIDED');
    expect((await post(bk, `${month(1)}-12`)).status).toBe(201);

    // Nobody else may: the owner confirms their own request.
    expect((await close(bk.b.owner.token, month(1))).status).toBe(200);
    await grant(['merchant.ledger.read']);
    const alone = (await ask(key())).body.confirmationId as string;
    const own = await confirm(bk.b.owner.token, alone);
    expect(own.status).toBe(200);
    expect(await auditFor(own)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'ledger.period_reopened',
          summary: { month: month(1), secondPerson: false },
        }),
      ]),
    );
    expectError(await confirm(staff.token, alone), 403, 'FORBIDDEN');
  });

  it('a request can be withdrawn', async () => {
    const bk = await books();
    expect((await post(bk, `${month(1)}-10`)).status).toBe(201);
    expect((await close(bk.b.owner.token, month(1))).status).toBe(200);
    const path = '/v1/merchant/ledger/period-reopen-requests';
    const asked = await postWithKey(bk.b.owner.token, path, key(), { month: month(1), reason: 'Mistake' });
    const id = asked.body.confirmationId as string;
    const withdrawn = await call(bk.b.owner.token, 'post', `${path}/${id}/withdrawal`);
    expect(withdrawn.status).toBe(200);
    expect((await call(bk.b.owner.token, 'post', `${path}/${id}/withdrawal`)).status).toBe(200);
    expectError(
      await postWithKey(bk.b.owner.token, `${path}/${id}/confirmation`, key(), {}),
      409,
      'CONFIRMATION_DECIDED',
    );
  });
});
