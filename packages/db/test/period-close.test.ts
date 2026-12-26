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

// Reopening takes a second person (SECOND_PERSON_RULE.md; its cases are named S-n there). The same database functions
// will carry the loan and investment reversals. Two confirmations at once are in ledger-races.test.ts.
describe('reopening a month takes a second person', () => {
  const CONFIRM = 'merchant.periods.reopen.confirm';

  /** A staff member of `b` with a role of their own holding `permissions`, signed in. */
  async function staff(b: Business, permissions: string[]) {
    const roleId = (
      await one(`INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, $2) RETURNING id`, [
        b.merchantId,
        `Role ${randomBytes(4).toString('hex')}`,
      ])
    ).id as string;
    const grant = (held: string[]) =>
      call(`SELECT outcome FROM tenancy.set_role_permissions($1, $2, $3)`, [b.session, roleId, held]);
    expect((await grant(permissions)).outcome).toBe('ok');
    const identityId = (
      await one(
        `INSERT INTO identity.identities (email, email_verified_at, password_hash) VALUES ($1, now(), $2) RETURNING id`,
        [email(), ARGON],
      )
    ).id as string;
    const membershipId = (
      await one(
        `INSERT INTO tenancy.merchant_memberships (merchant_id, identity_id, kind, role_id) VALUES ($1, $2, 'staff', $3) RETURNING id`,
        [b.merchantId, identityId, roleId],
      )
    ).id as string;
    return { identityId, membershipId, roleId, grant, session: await session(identityId, membershipId) };
  }

  /** A business whose month two months ago is closed. */
  async function closedBusiness() {
    const b = await business();
    expect((await manual(b, await day(2))).outcome).toBe('ok');
    expect((await close(b.session, await day(2))).outcome).toBe('ok');
    return b;
  }
  async function ask(s: string, month: string, reason = 'A receipt was missed') {
    const k = key();
    const fingerprint = hash();
    await app.query(`SELECT * FROM util.claim_idempotency($1, 'ledger.period_reopen_request', $2, $3)`, [
      s,
      k,
      fingerprint,
    ]);
    return call(`SELECT * FROM ledger.request_period_reopen($1, $2, $3, $4::date, $5)`, [
      s,
      k,
      fingerprint,
      month,
      reason,
    ]) as Promise<{ outcome: string; confirmation_id: string }>;
  }
  async function confirm(s: string, confirmationId: string) {
    const k = key();
    const fingerprint = hash();
    await app.query(`SELECT * FROM util.claim_idempotency($1, 'ledger.period_reopen_confirm', $2, $3)`, [
      s,
      k,
      fingerprint,
    ]);
    return (
      await call(`SELECT outcome FROM ledger.confirm_period_reopen($1, $2, $3, $4)`, [
        s,
        confirmationId,
        k,
        fingerprint,
      ])
    ).outcome as string;
  }
  const withdraw = async (s: string, id: string) =>
    (await call(`SELECT outcome FROM tenancy.withdraw_confirmation($1, $2)`, [s, id])).outcome as string;
  const waiting = async (s: string) =>
    (
      await app.query(
        `SELECT id, subject_id, mine, may_confirm, would_be_alone FROM tenancy.list_confirmations($1)`,
        [s],
      )
    ).rows;
  const closedThrough = async (b: Business) =>
    (await one(`SELECT closed_through::text AS d FROM ledger.ledgers WHERE id = $1`, [b.ledgerId])).d as
      string | null;
  const status = async (id: string) =>
    (await one(`SELECT status FROM tenancy.confirmation_requests WHERE id = $1`, [id])).status as string;
  const record = async (b: Business, ...actions: string[]) =>
    (
      await owner.query(
        `SELECT action, summary FROM audit.audit_events
          WHERE merchant_id = $1 AND action = ANY ($2) AND outcome = 'success' ORDER BY action, id`,
        [b.merchantId, actions],
      )
    ).rows;

  it('S-1, S-2: the one who asked cannot confirm while someone else may; two people reopen it, both named', async () => {
    const b = await closedBusiness();
    const second = await staff(b, ['merchant.ledger.read', CONFIRM]);
    const before = await written(b);
    const month = (await day(2)).slice(0, 7);
    const asked = await ask(b.session, await day(2));
    expect(asked.outcome).toBe('ok');
    // Asking changes nothing.
    expect(await closedThrough(b)).toBe(await day(1, -1));
    expect((await ask(b.session, await day(2))).outcome).toBe('already_waiting');
    expect(await waiting(b.session)).toEqual([
      { id: asked.confirmation_id, subject_id: month, mine: true, may_confirm: false, would_be_alone: false },
    ]);
    expect(await waiting(second.session)).toEqual([
      { id: asked.confirmation_id, subject_id: month, mine: false, may_confirm: true, would_be_alone: false },
    ]);

    expect(await confirm(b.session, asked.confirmation_id)).toBe('second_person_needed');
    expect(await closedThrough(b)).toBe(await day(1, -1));
    expect(await confirm(second.session, asked.confirmation_id)).toBe('ok');
    expect(await closedThrough(b)).toBe(await day(2, -1));
    expect(await written(b)).toEqual(before);
    expect(await confirm(second.session, asked.confirmation_id)).toBe('decided');

    const membership = (
      await one(`SELECT requested_by_membership_id AS id FROM tenancy.confirmation_requests WHERE id = $1`, [
        asked.confirmation_id,
      ])
    ).id as string;
    expect(
      await record(b, 'confirmation.requested', 'confirmation.confirmed', 'ledger.period_reopened'),
    ).toEqual([
      {
        action: 'confirmation.confirmed',
        summary: {
          kind: 'ledger.period_reopen',
          subject: month,
          askedByMembershipId: membership,
          secondPerson: true,
        },
      },
      { action: 'confirmation.requested', summary: { kind: 'ledger.period_reopen', subject: month } },
      { action: 'ledger.period_reopened', summary: { month, secondPerson: true } },
    ]);
    // The month takes entries again, and closes again under the same conditions.
    expect((await manual(b, await day(2, 3))).outcome).toBe('ok');
    expect((await close(b.session, await day(2))).outcome).toBe('ok');
  });

  it('S-3: with nobody else the owner confirms alone, and the record says there was no second person', async () => {
    const b = await closedBusiness();
    const asked = await ask(b.session, await day(2));
    expect(await waiting(b.session)).toMatchObject([{ mine: true, may_confirm: true, would_be_alone: true }]);
    expect(await confirm(b.session, asked.confirmation_id)).toBe('ok');
    expect(await closedThrough(b)).toBe(await day(2, -1));
    expect((await record(b, 'ledger.period_reopened')).map((r) => r.summary.secondPerson)).toEqual([false]);
  });

  it('S-4: not without the second factor', async () => {
    const b = await closedBusiness();
    const asked = await ask(b.session, await day(2));
    await owner.query(
      `UPDATE identity.totp_credentials SET confirmed_at = NULL
        WHERE identity_id = (SELECT identity_id FROM tenancy.merchant_memberships
                              WHERE merchant_id = $1 AND kind = 'owner')`,
      [b.merchantId],
    );
    expect(await confirm(b.session, asked.confirmation_id)).toBe('forbidden');
    expect(await closedThrough(b)).toBe(await day(1, -1));
  });

  it('a permission changed between asking and confirming is what counts when it is confirmed', async () => {
    const b = await closedBusiness();
    // Alone when asked; someone else may by the time it is confirmed.
    const alone = await ask(b.session, await day(2));
    const second = await staff(b, ['merchant.ledger.read', CONFIRM]);
    expect(await confirm(b.session, alone.confirmation_id)).toBe('second_person_needed');
    // And the other way: the permission is taken from the one about to confirm.
    expect((await second.grant(['merchant.ledger.read'])).outcome).toBe('ok');
    expect(await confirm(second.session, alone.confirmation_id)).toBe('forbidden');
    expect(await status(alone.confirmation_id)).toBe('waiting');
    expect(await closedThrough(b)).toBe(await day(1, -1));
  });

  /** Two branches of `b`, and a confirmer held to the first. */
  async function branched(b: Business) {
    const branch = async (name: string) =>
      (
        await one(`INSERT INTO tenancy.branches (merchant_id, name) VALUES ($1, $2) RETURNING id`, [
          b.merchantId,
          name,
        ])
      ).id as string;
    const here = await branch('Here');
    const there = await branch('There');
    const second = await staff(b, ['merchant.ledger.read', CONFIRM]);
    await owner.query(`UPDATE tenancy.merchant_memberships SET branch_id = $2 WHERE id = $1`, [
      second.membershipId,
      here,
    ]);
    const archive = () =>
      owner.query(`UPDATE tenancy.branches SET status = 'archived', archived_at = now() WHERE id = $1`, [
        here,
      ]);
    return { here, there, second, archive };
  }

  it('one reach rule: a member held to another branch, or to an archived one, is no second person', async () => {
    const b = await closedBusiness();
    const { here, there, second, archive } = await branched(b);
    const reach = (branchId: string | null) =>
      one(
        `SELECT tenancy.member_may($1, $2, $3) AS may,
                tenancy.two_people_exist($4, 'merchant.periods.close', $2, $3) AS two`,
        [second.membershipId, CONFIRM, branchId, b.merchantId],
      );
    expect(await reach(here)).toEqual({ may: true, two: true });
    expect(await reach(there)).toEqual({ may: false, two: false });
    // Something that belongs to no branch is not narrowed.
    expect(await reach(null)).toEqual({ may: true, two: true });
    await archive();
    expect(await reach(here)).toEqual({ may: false, two: false });
  });

  it('judges who confirms, and whether anybody else could, for the branch of what is asked about', async () => {
    const b = await closedBusiness();
    const { here, there, second, archive } = await branched(b);
    const asked = await ask(b.session, await day(2));
    const asker = (
      await one(`SELECT requested_by_membership_id AS id FROM tenancy.confirmation_requests WHERE id = $1`, [
        asked.confirmation_id,
      ])
    ).id as string;
    const judge = (actor: string, branchId: string) =>
      one(`SELECT * FROM tenancy.judge_confirmation($1, $2, $3, $4)`, [
        b.merchantId,
        actor,
        asked.confirmation_id,
        branchId,
      ]);
    expect(await judge(second.membershipId, here)).toEqual({ outcome: 'ok', second_person: true });
    expect(await judge(second.membershipId, there)).toEqual({ outcome: 'not_found', second_person: null });
    // A month is the whole business's: a member held to one branch is not shown the request, or who made it.
    expect(await waiting(second.session)).toEqual([]);
    expect((await waiting(b.session)).map((r) => r.id)).toEqual([asked.confirmation_id]);
    expect(await judge(asker, here)).toEqual({ outcome: 'second_person_needed', second_person: null });
    expect(await judge(asker, there)).toEqual({ outcome: 'ok', second_person: false });
    await archive();
    expect(await judge(asker, here)).toEqual({ outcome: 'ok', second_person: false });
    expect(await status(asked.confirmation_id)).toBe('waiting');
  });

  it('the reason of a request about a customer goes when the customer’s details are removed', async () => {
    const b = await closedBusiness();
    const branchId = (
      await one(`INSERT INTO tenancy.branches (merchant_id, name) VALUES ($1, 'Main') RETURNING id`, [
        b.merchantId,
      ])
    ).id as string;
    const customerId = (
      await one(
        `INSERT INTO customers.customers (merchant_id, branch_id, full_name, phone)
         VALUES ($1, $2, 'Ada Obi', '+2348030000000') RETURNING id`,
        [b.merchantId, branchId],
      )
    ).id as string;
    const asked = await ask(b.session, await day(2), 'Ada Obi paid in cash');
    await owner.query(`UPDATE tenancy.confirmation_requests SET about_customer_id = $2 WHERE id = $1`, [
      asked.confirmation_id,
      customerId,
    ]);
    const removed = await call(`SELECT outcome FROM customers.anonymise_customer($1, $2)`, [
      b.session,
      customerId,
    ]);
    expect(removed.outcome).toBe('ok');
    expect(
      await one(`SELECT reason, status FROM tenancy.confirmation_requests WHERE id = $1`, [
        asked.confirmation_id,
      ]),
    ).toEqual({ reason: "Removed with the customer's details", status: 'stale' });
    expect(await confirm(b.session, asked.confirmation_id)).toBe('decided');
  });

  it('an owner who takes the permission away to act alone leaves that in the record', async () => {
    const b = await closedBusiness();
    const second = await staff(b, ['merchant.ledger.read', CONFIRM]);
    const asked = await ask(b.session, await day(2));
    expect(await confirm(b.session, asked.confirmation_id)).toBe('second_person_needed');
    expect((await second.grant(['merchant.ledger.read'])).outcome).toBe('ok');
    expect(await confirm(b.session, asked.confirmation_id)).toBe('ok');

    const events = await record(b, 'merchant.role_permissions_set', 'confirmation.confirmed');
    // By action, then in the order written: the confirmation, the grant, the removal.
    expect(events.map((e) => e.action)).toEqual([
      'confirmation.confirmed',
      'merchant.role_permissions_set',
      'merchant.role_permissions_set',
    ]);
    expect(events[0]!.summary.secondPerson).toBe(false);
    expect(events[2]!.summary.before).toContain(CONFIRM);
    expect(events[2]!.summary.after).not.toContain(CONFIRM);
  });

  it('a request expires after 72 hours, and can then be made again', async () => {
    const b = await closedBusiness();
    const second = await staff(b, [CONFIRM]);
    const first = await ask(b.session, await day(2));
    expect(
      (
        await one(
          `SELECT (expires_at - requested_at) = interval '72 hours' AS ok
             FROM tenancy.confirmation_requests WHERE id = $1`,
          [first.confirmation_id],
        )
      ).ok,
    ).toBe(true);
    const age = () =>
      owner.query(`UPDATE tenancy.confirmation_requests SET expires_at = now() WHERE id = $1`, [
        first.confirmation_id,
      ]);
    await age();
    expect(await waiting(second.session)).toEqual([]);
    expect(await confirm(second.session, first.confirmation_id)).toBe('expired');
    expect(await status(first.confirmation_id)).toBe('expired');
    expect(await closedThrough(b)).toBe(await day(1, -1));

    const again = await ask(b.session, await day(2));
    expect(again.outcome).toBe('ok');
    // One that nobody tried to confirm makes way too.
    await owner.query(`UPDATE tenancy.confirmation_requests SET expires_at = now() WHERE id = $1`, [
      again.confirmation_id,
    ]);
    expect((await ask(b.session, await day(2))).outcome).toBe('ok');
    expect(await status(again.confirmation_id)).toBe('expired');
  });

  it('is refused when the month is no longer the latest closed one', async () => {
    const b = await closedBusiness();
    const second = await staff(b, [CONFIRM]);
    expect((await ask(b.session, await day(1))).outcome).toBe('not_latest');
    const asked = await ask(b.session, await day(2));
    expect((await close(b.session, await day(1))).outcome).toBe('ok');
    expect(await confirm(second.session, asked.confirmation_id)).toBe('changed');
    expect(await status(asked.confirmation_id)).toBe('stale');
    expect(await closedThrough(b)).toBe(await day(0, -1));
  });

  it('is asked for by the owner alone, and withdrawn by the owner; nobody else sees it', async () => {
    const b = await closedBusiness();
    const second = await staff(b, [CONFIRM]);
    const reader = await staff(b, ['merchant.ledger.read']);
    expect((await ask(second.session, await day(2))).outcome).toBe('forbidden');
    const asked = await ask(b.session, await day(2));
    expect(await waiting(reader.session)).toEqual([]);
    expect(await confirm(reader.session, asked.confirmation_id)).toBe('forbidden');
    expect(await withdraw(second.session, asked.confirmation_id)).toBe('forbidden');

    const other = await closedBusiness();
    expect(await waiting(other.session)).toEqual([]);
    expect(await confirm(other.session, asked.confirmation_id)).toBe('not_found');
    expect(await withdraw(other.session, asked.confirmation_id)).toBe('not_found');

    expect(await withdraw(b.session, asked.confirmation_id)).toBe('ok');
    expect(await withdraw(b.session, asked.confirmation_id)).toBe('replayed');
    expect(await confirm(second.session, asked.confirmation_id)).toBe('decided');
    expect((await record(b, 'confirmation.withdrawn')).length).toBe(1);
  });
});
