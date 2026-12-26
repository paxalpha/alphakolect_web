import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectAs } from './support/db.js';
import { giveSecondFactor } from './support/second-factor.js';

// Period close (PERIOD_CLOSE_CONTRACT.md): the owner closes months, oldest first, once each has ended, and nothing is
// dated into a closed month by any path. The close against a posting at the same moment is in ledger-races.test.ts.
// The commands are called as the API calls them (alphakolect_app); the posting core, and what a test sets up that the
// product cannot (a closed current month), as the table owner.

let app: pg.Client;
let owner: pg.Client;
beforeAll(async () => {
  [app, owner] = await Promise.all([connectAs('app'), connectAs('migrator')]);
});
afterAll(async () => {
  await Promise.all([app.end(), owner.end()]);
});

const hash = () => createHash('sha256').update(randomBytes(32)).digest('hex');
const ARGON = `$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$x`;
const email = () => `period-${randomBytes(6).toString('hex')}@example.test`;
const key = () => `period-${randomBytes(8).toString('hex')}`;
const one = async (sql: string, params: unknown[] = []) => (await owner.query(sql, params)).rows[0];
const call = async (sql: string, params: unknown[] = []) => (await app.query(sql, params)).rows[0];

async function session(identityId: string, membershipId: string) {
  await giveSecondFactor(identityId);
  return (
    await call(
      `SELECT * FROM identity.create_session($1, 'merchant', $2, 'full', $3, 86400, 1209600, NULL, NULL)`,
      [identityId, membershipId, hash()],
    )
  ).session_id as string;
}

async function business() {
  const s = await call(`SELECT * FROM identity.signup_merchant_owner($1, $2, 'Months')`, [email(), ARGON]);
  const verification = hash();
  await app.query(`SELECT identity.issue_one_time_token($1, 'email_verification', $2, 3600, NULL)`, [
    s.identity_id,
    verification,
  ]);
  await app.query(`SELECT identity.verify_email($1)`, [verification]);
  const membershipId = (
    await one(`SELECT id FROM tenancy.merchant_memberships WHERE identity_id = $1`, [s.identity_id])
  ).id as string;
  const ledgerId = (await one(`SELECT id FROM ledger.ledgers WHERE merchant_id = $1`, [s.merchant_id]))
    .id as string;
  const account = async (code: string) =>
    (
      await one(`SELECT id FROM ledger.accounts WHERE ledger_id = $1 AND code = $2 AND subject_id IS NULL`, [
        ledgerId,
        code,
      ])
    ).id as string;
  const lines = JSON.stringify([
    { accountId: await account('1000'), side: 'debit', amountMinor: '500' },
    { accountId: await account('3000'), side: 'credit', amountMinor: '500' },
  ]);
  return {
    merchantId: s.merchant_id as string,
    ledgerId,
    session: await session(s.identity_id, membershipId),
    lines,
  };
}
type Business = Awaited<ReturnType<typeof business>>;

/** The first day of the month `ago` months before this one, in Lagos; `plus` days later. */
const day = async (ago: number, plus = 0) =>
  (
    await one(
      `SELECT to_char(date_trunc('month', util.wat_date()) - $1 * interval '1 month' + $2 * interval '1 day',
                      'YYYY-MM-DD') AS d`,
      [ago, plus],
    )
  ).d as string;
const today = async () => (await one(`SELECT util.wat_date()::text AS d`)).d as string;

/** A manual journal entry, claimed and posted as the API does it. */
async function manual(b: Business, date: string, k = key(), fingerprint = hash()) {
  await app.query(`SELECT * FROM util.claim_idempotency($1, 'ledger.manual_entry', $2, $3)`, [
    b.session,
    k,
    fingerprint,
  ]);
  return call(`SELECT * FROM ledger.post_manual_entry($1, $2, $3, $4::date, 'Cash put in', $5)`, [
    b.session,
    k,
    fingerprint,
    date,
    b.lines,
  ]) as Promise<{ outcome: string; entry_id: string | null }>;
}
const reverse = async (b: Business, entryId: string) => {
  const k = key();
  const fingerprint = hash();
  await app.query(`SELECT * FROM util.claim_idempotency($1, 'ledger.entry_reversal', $2, $3)`, [
    b.session,
    k,
    fingerprint,
  ]);
  return call(`SELECT * FROM ledger.reverse_entry($1, $2, $3, $4, NULL)`, [
    b.session,
    entryId,
    k,
    fingerprint,
  ]) as Promise<{ outcome: string; entry_id: string | null }>;
};
const close = async (s: string, month: string) =>
  (await call(`SELECT outcome, closed_through::text AS closed_through FROM ledger.close_period($1, $2)`, [
    s,
    month,
  ])) as { outcome: string; closed_through: string | null };
const periods = async (s: string) =>
  call(
    `SELECT closed_through::text AS closed_through, next_month::text AS next_month, next_has_ended
       FROM ledger.read_periods($1)`,
    [s],
  );
const written = async (b: Business) =>
  one(
    `SELECT (SELECT count(*) FROM ledger.journal_entries WHERE ledger_id = $1)::int AS entries,
            (SELECT sum(p.balance_minor) FROM ledger.balance_projection p WHERE p.merchant_id = $2)::text AS balances`,
    [b.ledgerId, b.merchantId],
  );

describe('closing months', () => {
  it('goes oldest first, only once each has ended, and is recorded once', async () => {
    const b = await business();
    expect((await manual(b, await day(2))).outcome).toBe('ok');
    expect(await periods(b.session)).toEqual({
      closed_through: null,
      next_month: await day(2),
      next_has_ended: true,
    });
    expect((await close(b.session, await day(2, 1))).outcome).toBe('invalid');
    expect((await close(b.session, await day(1))).outcome).toBe('out_of_order');
    expect((await close(b.session, await day(3))).outcome).toBe('out_of_order');

    expect(await close(b.session, await day(2))).toEqual({
      outcome: 'ok',
      closed_through: await day(1, -1),
    });
    // A closed month, and any before it, answers as closed: nothing is recorded again.
    expect((await close(b.session, await day(2))).outcome).toBe('replayed');
    expect((await close(b.session, await day(3))).outcome).toBe('replayed');
    expect((await close(b.session, await day(1))).outcome).toBe('ok');
    expect((await close(b.session, await day(0))).outcome).toBe('not_ended');
    expect(await periods(b.session)).toEqual({
      closed_through: await day(0, -1),
      next_month: await day(0),
      next_has_ended: false,
    });

    const { rows } = await owner.query(
      `SELECT summary ->> 'month' AS month FROM audit.audit_events
        WHERE merchant_id = $1 AND action = 'ledger.period_closed' AND outcome = 'success' ORDER BY 1`,
      [b.merchantId],
    );
    expect(rows.map((r) => r.month)).toEqual([(await day(2)).slice(0, 7), (await day(1)).slice(0, 7)]);
  });

  it('starts, for books with no earlier entry, at the month they were opened', async () => {
    const b = await business();
    expect(await periods(b.session)).toEqual({
      closed_through: null,
      next_month: await day(0),
      next_has_ended: false,
    });
    expect((await close(b.session, await day(0))).outcome).toBe('not_ended');
  });

  it('is the owner’s alone, and cannot be given to a role', async () => {
    const b = await business();
    expect((await manual(b, await day(1))).outcome).toBe('ok');
    const role = (
      await one(`INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, 'Bookkeeper') RETURNING id`, [
        b.merchantId,
      ])
    ).id as string;
    const give = (permissions: string[]) =>
      call(`SELECT outcome FROM tenancy.set_role_permissions($1, $2, $3)`, [b.session, role, permissions]);
    expect((await give(['merchant.periods.close'])).outcome).not.toBe('ok');
    expect(
      (await give(['merchant.ledger.read', 'merchant.ledger.manage', 'merchant.ledger.post'])).outcome,
    ).toBe('ok');
    const identityId = (
      await one(
        `INSERT INTO identity.identities (email, email_verified_at, password_hash) VALUES ($1, now(), $2) RETURNING id`,
        [email(), ARGON],
      )
    ).id as string;
    const membershipId = (
      await one(
        `INSERT INTO tenancy.merchant_memberships (merchant_id, identity_id, kind, role_id) VALUES ($1, $2, 'staff', $3) RETURNING id`,
        [b.merchantId, identityId, role],
      )
    ).id as string;
    const staff = await session(identityId, membershipId);

    expect((await close(staff, await day(1))).outcome).toBe('forbidden');
    // They see what is closed, and no other business's months.
    expect((await periods(staff)).next_month).toBe(await day(1));
    expect((await close(b.session, await day(1))).outcome).toBe('ok');
    expect((await periods((await business()).session)).closed_through).toBeNull();
  });
});

describe('a closed month takes nothing more', () => {
  it('refuses a manual entry dated in it, writing nothing; a later date is taken', async () => {
    const b = await business();
    const k = key();
    const fingerprint = hash();
    const first = await manual(b, await day(1), k, fingerprint);
    expect(first.outcome).toBe('ok');
    expect((await close(b.session, await day(1))).outcome).toBe('ok');

    const before = await written(b);
    for (const date of [await day(1), await day(0, -1), await day(5)])
      expect((await manual(b, date)).outcome).toBe('period_closed');
    expect(await written(b)).toEqual(before);
    expect((await manual(b, await day(0))).outcome).toBe('ok');

    // What was posted before the close is still answered to a retry, by the core that posted it.
    const entry = await one(
      `SELECT ledger_id, idempotency_key, effective_date::text AS d, entry_type, narrative, created_by
         FROM ledger.journal_entries WHERE id = $1`,
      [first.entry_id],
    );
    expect(
      await one(
        `SELECT outcome, entry_id FROM ledger.post_entry($1, $2, $3, $4, $5, NULL, NULL, $6, $7, NULL)`,
        [
          entry.ledger_id,
          entry.idempotency_key,
          entry.entry_type,
          entry.d,
          entry.narrative,
          b.lines,
          entry.created_by,
        ],
      ),
    ).toEqual({ outcome: 'replayed', entry_id: first.entry_id });
  });

  it('is corrected by a reversal dated the day it is made', async () => {
    const b = await business();
    const original = (await manual(b, await day(1, 2))).entry_id!;
    expect((await close(b.session, await day(1))).outcome).toBe('ok');
    const reversed = await reverse(b, original);
    expect(reversed.outcome).toBe('ok');
    expect(
      await one(
        `SELECT effective_date::text AS d, reverses_entry_id FROM ledger.journal_entries WHERE id = $1`,
        [reversed.entry_id],
      ),
    ).toEqual({ d: await today(), reverses_entry_id: original });
  });

  it('refuses every path that would date into it', async () => {
    const b = await business();
    const original = (await manual(b, await today())).entry_id!;
    const branch = (
      await one(`INSERT INTO tenancy.branches (merchant_id, name) VALUES ($1, 'Main') RETURNING id`, [
        b.merchantId,
      ])
    ).id as string;
    const customer = (
      await call(`SELECT * FROM customers.create_customer($1, $2, 'Ada Obi', $3, NULL, NULL, NULL, NULL)`, [
        b.session,
        branch,
        `+234${String(randomBytes(5).readUIntBE(0, 5) % 10_000_000_000).padStart(10, '0')}`,
      ])
    ).id as string;
    // The product never closes a month that has not ended. Set here, so that today falls in a closed one.
    await owner.query(`UPDATE ledger.ledgers SET closed_through = $2::date - 1 WHERE id = $1`, [
      b.ledgerId,
      await day(-1),
    ]);

    const before = await written(b);
    expect((await manual(b, await today())).outcome).toBe('period_closed');
    expect((await reverse(b, original)).outcome).toBe('period_closed');
    expect(
      (
        await one(
          `SELECT outcome FROM ledger.post_entry($1, $2, 'test', $3, 'Test', NULL, NULL, $4, NULL, NULL)`,
          [b.ledgerId, key(), await today(), b.lines],
        )
      ).outcome,
    ).toBe('period_closed');
    // A command that records something beside its entry refuses as a whole.
    await expect(
      app.query(`SELECT * FROM savings.record_opening_balance($1, $2, 'savings', 1000, 'Passbook', $3)`, [
        b.session,
        customer,
        key(),
      ]),
    ).rejects.toThrow(/period_closed/);
    expect(await written(b)).toEqual(before);
    expect(
      await one(`SELECT count(*)::int AS n FROM savings.opening_balances WHERE merchant_id = $1`, [
        b.merchantId,
      ]),
    ).toEqual({ n: 0 });
  });

  it('because one function alone writes journal entries, and it checks', async () => {
    const { rows } = await owner.query(
      `SELECT n.nspname || '.' || p.proname AS f, p.prosrc LIKE '%closed_through%' AS checks
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE p.prosrc ~* 'insert\\s+into\\s+ledger\\.journal_entries'`,
    );
    expect(rows).toEqual([{ f: 'ledger.post_entry_locked', checks: true }]);
  });
});
