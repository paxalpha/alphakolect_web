import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectAs, expectSqlState, SQLSTATE } from './support/db.js';
import { clearOutbox, hold, release, resetOutbox } from './support/outbox.js';
import { giveSecondFactor } from './support/second-factor.js';

// Billing by hand (P10 slice 1): prices, a business's subscription and its invoices. Called as the API
// (alphakolect_app); effects are read as the table owner.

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
const email = (tag: string) => `${tag}-${process.pid}-${randomBytes(4).toString('hex')}@example.test`;
const unique = (tag: string) => `${tag} ${randomBytes(3).toString('hex')}`;
const one = async (sql: string, params: unknown[] = []) => (await owner.query(sql, params)).rows[0];
const call = async (sql: string, params: unknown[] = []) => (await app.query(sql, params)).rows[0];

/** True once the backend is waiting for a lock. */
async function waits(pid: number) {
  for (let i = 0; i < 100; i++) {
    // pg_locks, as the other race tests: another role's wait is hidden in pg_stat_activity
    if (await one(`SELECT 1 FROM pg_locks WHERE pid = $1 AND NOT granted`, [pid])) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

async function session(identityId: string, audience: string, membershipId: string) {
  if (audience === 'merchant') await giveSecondFactor(identityId);
  const { rows } = await app.query(
    `SELECT * FROM identity.create_session($1, $2, $3, 'full', $4, $5, $6, NULL, NULL)`,
    audience === 'platform'
      ? [identityId, audience, membershipId, hash(), 3600, 43200]
      : [identityId, audience, membershipId, hash(), 86400, 1209600],
  );
  return rows[0].session_id as string;
}

/** A business whose owner confirmed their email `daysAgo` days ago. */
async function business(daysAgo = 0) {
  const s = await call(`SELECT * FROM identity.signup_merchant_owner($1, $2, $3)`, [
    email('owner'),
    ARGON,
    unique('Billing'),
  ]);
  const verification = hash();
  await app.query(`SELECT identity.issue_one_time_token($1, 'email_verification', $2, 3600, NULL)`, [
    s.identity_id,
    verification,
  ]);
  await app.query(`SELECT identity.verify_email($1)`, [verification]);
  await owner.query(
    `UPDATE tenancy.merchants SET created_at = now() - make_interval(days => $2) WHERE id = $1`,
    [s.merchant_id, daysAgo],
  );
  await owner.query(
    `UPDATE identity.identities SET email_verified_at = now() - make_interval(days => $2) WHERE id = $1`,
    [s.identity_id, daysAgo],
  );
  const membershipId = (
    await one(`SELECT id FROM tenancy.merchant_memberships WHERE identity_id = $1`, [s.identity_id])
  ).id as string;
  return {
    merchantId: s.merchant_id as string,
    session: await session(s.identity_id, 'merchant', membershipId),
  };
}
type Business = Awaited<ReturnType<typeof business>>;

async function member(b: Business, kind: 'staff' | 'agent', permissions: string[] = []) {
  let roleId: string | null = null;
  if (kind === 'staff') {
    roleId = (
      await one(`INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, $2) RETURNING id`, [
        b.merchantId,
        unique('Role'),
      ])
    ).id as string;
    if (permissions.length)
      await call(`SELECT outcome FROM tenancy.set_role_permissions($1, $2, $3)`, [
        b.session,
        roleId,
        permissions,
      ]);
  }
  const identityId = (
    await one(
      `INSERT INTO identity.identities (email, email_verified_at, password_hash) VALUES ($1, now(), $2) RETURNING id`,
      [email(kind), ARGON],
    )
  ).id as string;
  const membershipId = (
    await one(
      `INSERT INTO tenancy.merchant_memberships (merchant_id, identity_id, kind, role_id)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [b.merchantId, identityId, kind, roleId],
    )
  ).id as string;
  return {
    membershipId,
    session: await session(identityId, kind === 'agent' ? 'agent' : 'merchant', membershipId),
  };
}

/** Agents who signed in `daysAgo` days ago: two, to count at today's billing date. */
async function activeAgents(b: Business, n: number, daysAgo = 2) {
  for (let i = 0; i < n; i++) {
    const a = await member(b, 'agent');
    await owner.query(
      `UPDATE identity.sessions SET created_at = now() - make_interval(days => $2) WHERE id = $1`,
      [a.session, daysAgo],
    );
  }
}

async function platformMember(role: 'super_admin' | 'support', grants: string[] = []) {
  const identityId = (
    await one(`INSERT INTO identity.identities (email, email_verified_at) VALUES ($1, now()) RETURNING id`, [
      email(role),
    ])
  ).id as string;
  const membershipId = (
    await one(`INSERT INTO identity.platform_memberships (identity_id, role) VALUES ($1, $2) RETURNING id`, [
      identityId,
      role,
    ])
  ).id as string;
  await owner.query(
    `INSERT INTO identity.totp_credentials (identity_id, secret_ciphertext, secret_key_id, confirmed_at)
     VALUES ($1, '\\x00', 'k1', now())`,
    [identityId],
  );
  for (const g of grants)
    await owner.query(
      `INSERT INTO identity.platform_membership_grants (platform_membership_id, permission) VALUES ($1, $2)`,
      [membershipId, g],
    );
  return session(identityId, 'platform', membershipId);
}

const start = async (s: string, merchantId: string) =>
  (await call(`SELECT outcome FROM billing.start_subscription($1, $2)`, [s, merchantId])).outcome as string;
const issue = async (s: string) =>
  call(`SELECT outcome, issued, unbilled FROM billing.issue_invoices($1)`, [s]);
const invoicesOf = async (merchantId: string) =>
  (
    await owner.query(
      `SELECT billing_on::text AS billing_on, period_end::text AS period_end, agents_counted,
              amount_minor::text AS amount, status
         FROM billing.invoices WHERE merchant_id = $1 ORDER BY billing_on`,
      [merchantId],
    )
  ).rows;
const subscriptionOf = async (merchantId: string) =>
  one(
    `SELECT status, trial_ends_on::text AS trial_ends_on, next_invoice_on::text AS next_invoice_on
       FROM billing.subscriptions WHERE merchant_id = $1`,
    [merchantId],
  );
const today = async () => (await one(`SELECT util.wat_date()::text AS d`)).d as string;
const plus = async (days: number) =>
  (await one(`SELECT (util.wat_date() + $1::int)::text AS d`, [days])).d as string;

describe('the trial (BR-2.5) and the subscription', () => {
  it('a new business is on trial for 90 days and is not invoiced', async () => {
    const admin = await platformMember('super_admin');
    const b = await business();
    expect(await start(admin, b.merchantId)).toBe('ok');
    expect(await subscriptionOf(b.merchantId)).toEqual({
      status: 'trial',
      trial_ends_on: await plus(90),
      next_invoice_on: await plus(90),
    });
    expect((await issue(admin)).outcome).toBe('ok');
    expect(await invoicesOf(b.merchantId)).toEqual([]);
  });

  it('one subscription for a business: a repeat answers already_exists and changes nothing', async () => {
    const admin = await platformMember('super_admin');
    const b = await business(100);
    expect(await start(admin, b.merchantId)).toBe('ok');
    const before = await subscriptionOf(b.merchantId);
    expect(await start(admin, b.merchantId)).toBe('already_exists');
    expect(await subscriptionOf(b.merchantId)).toEqual(before);
    // Q12: a trial that ended before enrolment is billed from today, never backwards.
    expect(before).toMatchObject({ status: 'active', next_invoice_on: await today() });
  });

  it('refuses an unknown business and a platform member without the grant', async () => {
    const admin = await platformMember('super_admin');
    const support = await platformMember('support', ['platform.billing.read']);
    const b = await business();
    expect(await start(admin, '01900000-0000-7000-8000-ffffffffffff')).toBe('not_found');
    expect(await start(support, b.merchantId)).toBe('forbidden');
    expect(await start(b.session, b.merchantId)).toBe('forbidden');
    expect(await subscriptionOf(b.merchantId)).toBeUndefined();
  });
});

describe('invoices (BR-10, BR-11)', () => {
  it.each([
    [0, '500000'],
    [3, '500000'],
    [4, '1000000'],
  ])('%i active agents are billed %s kobo, once', async (agents, amount) => {
    const admin = await platformMember('super_admin');
    const b = await business(100);
    await activeAgents(b, agents);
    expect(await start(admin, b.merchantId)).toBe('ok');
    expect((await issue(admin)).outcome).toBe('ok');
    const expected = [
      expect.objectContaining({
        billing_on: await today(),
        agents_counted: agents,
        amount,
        status: 'issued',
      }),
    ];
    expect(await invoicesOf(b.merchantId)).toEqual(expected);
    await issue(admin);
    expect(await invoicesOf(b.merchantId)).toEqual(expected);
  });

  it('posts no journal entry', async () => {
    const admin = await platformMember('super_admin');
    const b = await business(100);
    await start(admin, b.merchantId);
    const entries = async () =>
      (
        await one(`SELECT count(*)::int AS n FROM ledger.journal_entries WHERE merchant_id = $1`, [
          b.merchantId,
        ])
      ).n as number;
    const before = await entries();
    await issue(admin);
    expect(await invoicesOf(b.merchantId)).toHaveLength(1);
    expect(await entries()).toBe(before);
  });

  it('an issued invoice neither changes nor is deleted, even by the table owner', async () => {
    const admin = await platformMember('super_admin');
    const b = await business(100);
    await start(admin, b.merchantId);
    await issue(admin);
    await expectSqlState(
      owner.query(`UPDATE billing.invoices SET amount_minor = 1 WHERE merchant_id = $1`, [b.merchantId]),
      SQLSTATE.restrictViolation,
    );
    await expectSqlState(
      owner.query(`DELETE FROM billing.invoices WHERE merchant_id = $1`, [b.merchantId]),
      SQLSTATE.restrictViolation,
    );
  });

  it('a business deactivated on the date is not invoiced, and the date moves on (G1)', async () => {
    const admin = await platformMember('super_admin');
    const b = await business(100);
    await overdue(admin, b.merchantId, 5);
    await recorded(b.merchantId, true, 7);
    expect(await issue(admin)).toMatchObject({ outcome: 'ok' });
    expect(await invoicesOf(b.merchantId)).toEqual([]);
    expect((await subscriptionOf(b.merchantId)).next_invoice_on > (await today())).toBe(true);
  });

  it('21 or more agents: an invoice only with a custom price set before the date (F3, Q9)', async () => {
    const admin = await platformMember('super_admin');
    const unpriced = await business(100);
    const priced = await business(100);
    await activeAgents(unpriced, 21, 7);
    await activeAgents(priced, 21, 7);
    await overdue(admin, unpriced.merchantId, 5);
    await overdue(admin, priced.merchantId, 5);
    await pricedSince(priced.merchantId, 9000000, 8);
    await issue(admin);
    expect(await invoicesOf(unpriced.merchantId)).toEqual([]);
    expect(await invoicesOf(priced.merchantId)).toEqual([
      expect.objectContaining({ agents_counted: 21, amount: '9000000' }),
    ]);
  });
});

describe('the billable agents (BR-10.6a)', () => {
  /** How many agents count at today's billing date when one signed in `sinceMidnight` around `daysBefore` days ago. */
  const counted = async (b: Business, sessionId: string, daysBefore: number, sinceMidnight: string) => {
    await owner.query(
      `UPDATE identity.sessions SET created_at = util.wat_midnight(util.wat_date() - $2::int) + $3::interval
        WHERE id = $1`,
      [sessionId, daysBefore, sinceMidnight],
    );
    return (await one(`SELECT billing.active_agents($1, util.wat_date()) AS n`, [b.merchantId])).n as number;
  };

  it('counts activity after the start of the fifteenth day before, and not at it or earlier', async () => {
    const b = await business();
    const { session: s } = await member(b, 'agent');
    expect(await counted(b, s, 15, '1 microsecond')).toBe(1);
    expect(await counted(b, s, 15, '0')).toBe(0);
    expect(await counted(b, s, 16, '12 hours')).toBe(0);
  });

  it('leaves activity on the billing date itself to the next date', async () => {
    const b = await business();
    const { session: s } = await member(b, 'agent');
    expect(await counted(b, s, 0, '-1 microsecond')).toBe(1);
    expect(await counted(b, s, 0, '0')).toBe(0);
  });
});

describe('prices (BR-12.2)', () => {
  const price = async (s: string, from: string) =>
    (await call(`SELECT outcome FROM billing.create_price($1, 1, 3, 600000, $2)`, [s, from]))
      .outcome as string;

  it('an invoice takes the price in force on its billing date, not the first one and not a coming one (BR-10.2)', async () => {
    const admin = await platformMember('super_admin');
    const b = await business(100);
    await activeAgents(b, 1);
    expect(await start(admin, b.merchantId)).toBe('ok');
    // A price can only be set 30 days ahead, so the ones already in force and coming are written and rolled back.
    await owner.query('BEGIN');
    try {
      await owner.query(
        `INSERT INTO billing.plans (min_agents, max_agents, price_minor, effective_from)
         VALUES (1, 3, 600000, util.wat_date()), (1, 3, 700000, util.wat_date() + 1)`,
      );
      const run = await owner.query(`SELECT outcome FROM billing.issue_invoices($1)`, [admin]);
      expect(run.rows[0].outcome).toBe('ok');
      expect(await invoicesOf(b.merchantId)).toEqual([expect.objectContaining({ amount: '600000' })]);
    } finally {
      await owner.query('ROLLBACK');
    }
  });

  it('a price starts at least 30 days ahead, and one band has one price a date', async () => {
    const admin = await platformMember('super_admin');
    expect(await price(admin, await plus(29))).toBe('invalid');
    // A date far enough ahead that no other test's clock reaches it.
    const from = await plus(3650);
    expect(await price(admin, from)).toBe('ok');
    expect(await price(admin, from)).toBe('already_exists');
  });

  it('refuses bands that overlap on one start date, even when two people add them at once', async () => {
    const admin = await platformMember('super_admin');
    const from = await plus(3700);
    const band = async (min: number, max: number, on = from) =>
      (await call(`SELECT outcome FROM billing.create_price($1, $2, $3, 600000, $4)`, [admin, min, max, on]))
        .outcome as string;
    expect(await band(1, 5)).toBe('ok');
    expect(await band(4, 6)).toBe('already_exists');
    expect(await band(6, 10)).toBe('ok');
    const later = await plus(3701);
    const other = await connectAs('app');
    try {
      const [mine, theirs] = await Promise.all([
        band(1, 8, later),
        other.query(`SELECT outcome FROM billing.create_price($1, 8, 20, 600000, $2)`, [admin, later]),
      ]);
      expect([mine, theirs.rows[0].outcome].sort()).toEqual(['already_exists', 'ok']);
    } finally {
      await other.end();
    }
  });

  it('sets no price when the row price changes queue on is missing', async () => {
    const admin = await platformMember('super_admin');
    const from = await plus(3750);
    // the row is removed inside a transaction that is rolled back
    await owner.query('BEGIN');
    try {
      const gone = await owner.query(
        `DELETE FROM billing.plans WHERE min_agents = 1 AND effective_from = DATE '2026-01-01'`,
      );
      expect(gone.rowCount).toBe(1);
      await owner.query('SAVEPOINT without_the_row');
      const err = await expectSqlState(
        owner.query(`SELECT outcome FROM billing.create_price($1, 1, 3, 600000, $2)`, [admin, from]),
        '55000',
      );
      expect(err.message).toContain('BILLING_PRICE_GATE_MISSING');
      await owner.query('ROLLBACK TO SAVEPOINT without_the_row');
      const { n } = await one(`SELECT count(*)::int AS n FROM billing.plans WHERE effective_from = $1`, [
        from,
      ]);
      expect(n).toBe(0);
    } finally {
      await owner.query('ROLLBACK');
    }
    // the row is back, and the same change goes through
    expect(await price(admin, from)).toBe('ok');
  });

  it('keeps exactly one price in force for every count from 1 to 20, on any date', async () => {
    const admin = await platformMember('super_admin');
    await call(`SELECT outcome FROM billing.create_price($1, 2, 12, 700000, $2)`, [admin, await plus(3800)]);
    for (const on of [await today(), await plus(30), await plus(3800), await plus(9000)]) {
      const { rows } = await owner.query(
        `SELECT n FROM generate_series(1, 20) n
           LEFT JOIN billing.plans p ON n BETWEEN p.min_agents AND p.max_agents
            AND p.effective_from = (SELECT max(q.effective_from) FROM billing.plans q
                                     WHERE n BETWEEN q.min_agents AND q.max_agents AND q.effective_from <= $1::date)
          GROUP BY n HAVING count(p.id) <> 1`,
        [on],
      );
      expect(rows, on).toEqual([]);
    }
  });

  it('needs the prices grant', async () => {
    const reader = await platformMember('support', ['platform.billing.read', 'platform.billing.manage']);
    expect(await price(reader, await plus(400))).toBe('forbidden');
  });
});

describe('who may see what', () => {
  it('a business sees its own subscription and invoices, never another’s', async () => {
    const admin = await platformMember('super_admin');
    const mine = await business(100);
    const other = await business(100);
    await start(admin, mine.merchantId);
    await start(admin, other.merchantId);
    await issue(admin);

    const { rows } = await app.query(`SELECT * FROM billing.merchant_invoices($1, 50)`, [mine.session]);
    expect(rows).toHaveLength(1);
    const ids = await owner.query(`SELECT id FROM billing.invoices WHERE merchant_id = $1`, [
      mine.merchantId,
    ]);
    expect(rows[0].id).toBe(ids.rows[0].id);
    const sub = await call(`SELECT owed_minor::text AS owed FROM billing.merchant_subscription($1)`, [
      mine.session,
    ]);
    expect(sub.owed).toBe('500000');
  });

  it('staff need the permission; an agent and a platform member read nothing through the merchant reads', async () => {
    const admin = await platformMember('super_admin');
    const b = await business(100);
    await start(admin, b.merchantId);
    await issue(admin);
    const allowed = await member(b, 'staff', ['merchant.subscription.read']);
    const denied = await member(b, 'staff');
    const agent = await member(b, 'agent');
    const count = async (s: string) =>
      (await app.query(`SELECT * FROM billing.merchant_invoices($1, 50)`, [s])).rowCount;
    expect(await count(allowed.session)).toBe(1);
    expect(await count(denied.session)).toBe(0);
    expect(await count(agent.session)).toBe(0);
    expect(await count(admin)).toBe(0);
  });

  it('the platform lists need the read grant, and every read is recorded', async () => {
    const reader = await platformMember('support', ['platform.billing.read']);
    const without = await platformMember('support', ['platform.merchants.read']);
    for (const fn of ['platform_list_subscriptions', 'platform_list_invoices', 'platform_list_unbilled']) {
      const { rows } = await app.query(`SELECT outcome FROM billing.${fn}($1, 1)`, [without]);
      expect(rows.map((r) => r.outcome)).toEqual(['forbidden']);
      await app.query(`SELECT outcome FROM billing.${fn}($1, 1)`, [reader]);
    }
    const { rows } = await owner.query(
      `SELECT DISTINCT action FROM audit.audit_events WHERE action LIKE 'platform.billing%' ORDER BY action`,
    );
    expect(rows.map((r) => r.action)).toEqual([
      'platform.billing_invoices_read',
      'platform.billing_subscriptions_read',
      'platform.billing_unbilled_read',
    ]);
  });

  it('the app holds no privilege on the billing tables', async () => {
    for (const t of ['billing.plans', 'billing.subscriptions', 'billing.invoices'])
      await expectSqlState(app.query(`SELECT 1 FROM ${t} LIMIT 1`), SQLSTATE.insufficientPrivilege);
  });
});

/** A subscription started `daysAgo + 5` days ago whose next billing date is `daysAgo` days old: a late issue. */
async function overdue(admin: string, merchantId: string, daysAgo: number) {
  expect(await start(admin, merchantId)).toBe('ok');
  await owner.query(
    `UPDATE billing.subscriptions
        SET next_invoice_on = util.wat_date() - $2::int,
            anchor_day = extract(day FROM util.wat_date() - $2::int)::int,
            created_at = now() - make_interval(days => $2::int + 5)
      WHERE merchant_id = $1`,
    [merchantId, daysAgo],
  );
}
/** A custom price as it was set `daysAgo` days ago. */
const pricedSince = (merchantId: string, priceMinor: number, daysAgo: number) =>
  owner.query(
    `INSERT INTO billing.custom_prices (merchant_id, subscription_id, price_minor, set_at)
     SELECT merchant_id, id, $2, now() - make_interval(days => $3::int)
       FROM billing.subscriptions WHERE merchant_id = $1`,
    [merchantId, priceMinor, daysAgo],
  );
const setPrice = async (admin: string, merchantId: string, priceMinor: number) =>
  (await call(`SELECT outcome FROM billing.set_custom_price($1, $2, $3)`, [admin, merchantId, priceMinor]))
    .outcome as string;
/** A deactivation or reactivation as it was recorded `daysAgo` days ago. */
const recorded = (merchantId: string, deactivated: boolean, daysAgo: number) =>
  owner.query(
    `INSERT INTO billing.lifecycle_history (merchant_id, deactivated, changed_at)
     VALUES ($1, $2, now() - make_interval(days => $3::int))`,
    [merchantId, deactivated, daysAgo],
  );
const lifecycle = async (admin: string, merchantId: string, action: 'deactivate' | 'reactivate') =>
  (
    await call(`SELECT outcome FROM tenancy.set_merchant_status($1, $2, $3, $4)`, [
      admin,
      merchantId,
      action,
      'billing test',
    ])
  ).outcome as string;
const periodsOf = async (merchantId: string) =>
  (
    await owner.query(
      `SELECT p.billing_on::text AS billing_on, p.outcome, p.reason, i.amount_minor::text AS amount
         FROM billing.periods p LEFT JOIN billing.invoices i ON i.id = p.invoice_id
        WHERE p.merchant_id = $1 ORDER BY p.billing_on`,
      [merchantId],
    )
  ).rows;

describe('a date is decided by what was true on it, however late it is issued (F3, G1)', () => {
  it('lists an unbilled date and its reason for the platform team (Q9)', async () => {
    const admin = await platformMember('super_admin');
    const b = await business(100);
    await activeAgents(b, 21);
    await start(admin, b.merchantId);
    expect(await issue(admin)).toMatchObject({ outcome: 'ok' });
    const { rows } = await app.query(
      `SELECT merchant_id, billing_on::text AS billing_on, reason FROM billing.platform_list_unbilled($1, 100)`,
      [admin],
    );
    expect(rows.filter((r) => r.merchant_id === b.merchantId)).toEqual([
      { merchant_id: b.merchantId, billing_on: await today(), reason: 'awaiting_price' },
    ]);
  });

  it('21 agents with no price on the date stays unbilled, though a price is set before the issue', async () => {
    const admin = await platformMember('super_admin');
    const b = await business(100);
    await activeAgents(b, 21, 7);
    await overdue(admin, b.merchantId, 5);
    expect(await setPrice(admin, b.merchantId, 9000000)).toBe('ok');
    await issue(admin);
    expect(await periodsOf(b.merchantId)).toEqual([
      { billing_on: await plus(-5), outcome: 'unbilled', reason: 'awaiting_price', amount: null },
    ]);
  });

  it('a custom price changed after the date does not reprice it', async () => {
    const admin = await platformMember('super_admin');
    const b = await business(100);
    await activeAgents(b, 21, 7);
    await overdue(admin, b.merchantId, 5);
    await pricedSince(b.merchantId, 9000000, 8);
    expect(await setPrice(admin, b.merchantId, 8000000)).toBe('ok');
    await issue(admin);
    expect(await periodsOf(b.merchantId)).toEqual([
      expect.objectContaining({ outcome: 'invoiced', amount: '9000000' }),
    ]);
  });

  it('active on the date and deactivated afterwards: still invoiced', async () => {
    const admin = await platformMember('super_admin');
    const b = await business(100);
    await overdue(admin, b.merchantId, 5);
    expect(await lifecycle(admin, b.merchantId, 'deactivate')).toBe('ok');
    await issue(admin);
    expect(await periodsOf(b.merchantId)).toEqual([expect.objectContaining({ outcome: 'invoiced' })]);
  });

  it('deactivated on the date and reactivated afterwards: never billed for it', async () => {
    const admin = await platformMember('super_admin');
    const b = await business(100);
    await overdue(admin, b.merchantId, 5);
    await recorded(b.merchantId, true, 7);
    await recorded(b.merchantId, false, 3);
    await issue(admin);
    expect(await periodsOf(b.merchantId)).toEqual([
      { billing_on: await plus(-5), outcome: 'unbilled', reason: 'deactivated', amount: null },
    ]);
  });

  it('the lifecycle records each deactivation and reactivation with its time', async () => {
    const admin = await platformMember('super_admin');
    const b = await business();
    expect(await lifecycle(admin, b.merchantId, 'deactivate')).toBe('ok');
    expect(await lifecycle(admin, b.merchantId, 'reactivate')).toBe('ok');
    const { rows } = await owner.query(
      `SELECT deactivated FROM billing.lifecycle_history WHERE merchant_id = $1 ORDER BY changed_at`,
      [b.merchantId],
    );
    expect(rows).toEqual([{ deactivated: true }, { deactivated: false }]);
  });

  it('a first date on the day the subscription starts is decided at the start: a later price is too late', async () => {
    const admin = await platformMember('super_admin');
    const b = await business(100);
    await activeAgents(b, 21);
    expect(await start(admin, b.merchantId)).toBe('ok');
    expect(await setPrice(admin, b.merchantId, 9000000)).toBe('ok');
    await issue(admin);
    expect(await periodsOf(b.merchantId)).toEqual([
      expect.objectContaining({ outcome: 'unbilled', reason: 'awaiting_price' }),
    ]);
  });
});

describe('late and concurrent issuing', () => {
  it('decides every overdue date at once, each by its own day', async () => {
    const admin = await platformMember('super_admin');
    const b = await business(100);
    await overdue(admin, b.merchantId, 75);
    // Deactivated over the first overdue date alone.
    await recorded(b.merchantId, true, 80);
    await recorded(b.merchantId, false, 60);
    await issue(admin);
    const rows = await periodsOf(b.merchantId);
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(rows.map((r) => r.outcome)).toEqual(['unbilled', ...rows.slice(1).map(() => 'invoiced')]);
    expect(new Set(rows.map((r) => r.billing_on)).size).toBe(rows.length);
    expect((await subscriptionOf(b.merchantId)).next_invoice_on > (await today())).toBe(true);
  });

  it('two people pressing the button at once give one row and one invoice for a date', async () => {
    const [first, second] = [await platformMember('super_admin'), await platformMember('super_admin')];
    const b = await business(100);
    await overdue(first, b.merchantId, 5);
    const other = await connectAs('app');
    try {
      const results = await Promise.all([
        issue(first),
        other.query(`SELECT outcome FROM billing.issue_invoices($1)`, [second]),
      ]);
      expect(results[0].outcome).toBe('ok');
    } finally {
      await other.end();
    }
    expect(await periodsOf(b.merchantId)).toHaveLength(1);
    expect(await invoicesOf(b.merchantId)).toHaveLength(1);
  });
});

// ── P10 slice 2: a payment made outside the app, claimed by one person and decided by another ──

/** A business with one issued invoice of 500000 kobo. */
async function invoiced() {
  const admin = await platformMember('super_admin');
  const b = await business(100);
  expect(await start(admin, b.merchantId)).toBe('ok');
  await issue(admin);
  const invoiceId = (await one(`SELECT id FROM billing.invoices WHERE merchant_id = $1`, [b.merchantId]))
    .id as string;
  return { ...b, admin, invoiceId };
}
const reference = () => `BANK-${randomBytes(6).toString('hex').toUpperCase()}`;
const submit = async (
  session: string,
  invoiceId: string,
  { amount = 500000, ref = reference(), key = hash() } = {},
) =>
  (await call(`SELECT outcome, id FROM billing.submit_payment($1, $2, $3, 'bank_transfer', $4, $5)`, [
    session,
    invoiceId,
    amount,
    ref,
    key,
  ])) as { outcome: string; id: string | null };
const record = async (admin: string, invoiceId: string) =>
  (await call(`SELECT outcome, id FROM billing.record_payment($1, $2, 500000, 'cash', $3, $4)`, [
    admin,
    invoiceId,
    reference(),
    hash(),
  ])) as { outcome: string; id: string | null };
const decide = async (admin: string, paymentId: string, decision: string, why: string | null = null) =>
  (
    await call(`SELECT outcome FROM billing.decide_payment($1, $2, $3, $4)`, [
      admin,
      paymentId,
      decision,
      why,
    ])
  ).outcome as string;
const invoiceStatus = async (invoiceId: string) =>
  (await one(`SELECT status FROM billing.invoices WHERE id = $1`, [invoiceId])).status as string;
const paymentsOf = async (invoiceId: string) =>
  (await owner.query(`SELECT status, reference FROM billing.payments WHERE invoice_id = $1`, [invoiceId]))
    .rows;
const journals = async (merchantId: string) =>
  (await one(`SELECT count(*)::int AS n FROM ledger.journal_entries WHERE merchant_id = $1`, [merchantId]))
    .n as number;

describe('a submitted payment is only a claim', () => {
  it('changes neither the invoice, the subscription nor what is owed', async () => {
    const b = await invoiced();
    const before = await subscriptionOf(b.merchantId);
    expect((await submit(b.session, b.invoiceId)).outcome).toBe('ok');
    expect(await invoiceStatus(b.invoiceId)).toBe('issued');
    expect(await subscriptionOf(b.merchantId)).toEqual(before);
    const sub = await call(`SELECT owed_minor::text AS owed FROM billing.merchant_subscription($1)`, [
      b.session,
    ]);
    expect(sub.owed).toBe('500000');
  });

  it('a retry with the same key gets the same payment; the key with another request is refused', async () => {
    const b = await invoiced();
    const sent = { ref: reference(), key: hash() };
    const first = await submit(b.session, b.invoiceId, sent);
    expect(await submit(b.session, b.invoiceId, sent)).toEqual({ outcome: 'replayed', id: first.id });
    expect((await submit(b.session, b.invoiceId, { ...sent, ref: reference() })).outcome).toBe('key_reused');
    expect(await paymentsOf(b.invoiceId)).toHaveLength(1);
  });

  it('must match the invoice amount, carry a reference, and wait alone', async () => {
    const b = await invoiced();
    expect((await submit(b.session, b.invoiceId, { amount: 499999 })).outcome).toBe('amount_mismatch');
    expect((await submit(b.session, b.invoiceId, { ref: '  ' })).outcome).toBe('invalid');
    expect((await submit(b.session, b.invoiceId)).outcome).toBe('ok');
    expect((await submit(b.session, b.invoiceId)).outcome).toBe('pending_exists');
  });

  it('a bank reference cannot pay two invoices, however it is typed', async () => {
    const [a, b] = [await invoiced(), await invoiced()];
    const ref = reference();
    const mine = await submit(a.session, a.invoiceId, { ref });
    const theirs = await submit(b.session, b.invoiceId, { ref: ` ${ref.toLowerCase()} ` });
    // a claim holds nothing: a false one cannot take the reference from the business that really paid
    expect([mine.outcome, theirs.outcome]).toEqual(['ok', 'ok']);
    expect(await decide(a.admin, mine.id!, 'confirmed')).toBe('ok');
    expect(await decide(a.admin, theirs.id!, 'confirmed')).toBe('reference_used');
    expect(await invoiceStatus(b.invoiceId)).toBe('issued');
  });

  it('refuses another business, a member without the permission and an agent', async () => {
    const [mine, theirs] = [await invoiced(), await invoiced()];
    expect((await submit(theirs.session, mine.invoiceId)).outcome).toBe('not_found');
    const denied = await member(mine, 'staff');
    const agent = await member(mine, 'agent');
    expect((await submit(denied.session, mine.invoiceId)).outcome).toBe('forbidden');
    expect((await submit(agent.session, mine.invoiceId)).outcome).toBe('forbidden');
    const allowed = await member(mine, 'staff', ['merchant.subscription.pay']);
    expect((await submit(allowed.session, mine.invoiceId)).outcome).toBe('ok');
    expect(await paymentsOf(mine.invoiceId)).toHaveLength(1);
  });
});

describe('a different person decides', () => {
  it('a confirmation pays the invoice once and posts no journal entry', async () => {
    const b = await invoiced();
    const other = await platformMember('super_admin');
    const { id } = await submit(b.session, b.invoiceId);
    const before = await journals(b.merchantId);
    expect(await decide(b.admin, id!, 'confirmed')).toBe('ok');
    expect(await decide(b.admin, id!, 'confirmed')).toBe('replayed');
    expect(await decide(other, id!, 'confirmed')).toBe('already_decided');
    expect(await decide(other, id!, 'rejected', 'late')).toBe('already_decided');
    expect(await invoiceStatus(b.invoiceId)).toBe('paid');
    expect(await journals(b.merchantId)).toBe(before);
    expect((await submit(b.session, b.invoiceId)).outcome).toBe('already_paid');
  });

  it('whoever recorded a payment cannot decide it, in the function or in the table', async () => {
    const b = await invoiced();
    const { id } = await record(b.admin, b.invoiceId);
    expect(await decide(b.admin, id!, 'confirmed')).toBe('same_person');
    expect(await invoiceStatus(b.invoiceId)).toBe('issued');
    await expectSqlState(
      owner.query(
        `UPDATE billing.payments SET status = 'confirmed', decided_at = now(),
                decided_by_identity_id = submitted_by_identity_id WHERE id = $1`,
        [id],
      ),
      SQLSTATE.checkViolation,
    );
    expect(await decide(await platformMember('super_admin'), id!, 'confirmed')).toBe('ok');
  });

  it('a rejection needs a reason, leaves the invoice owed and allows another claim', async () => {
    const b = await invoiced();
    const ref = reference();
    const { id } = await submit(b.session, b.invoiceId, { ref });
    expect(await decide(b.admin, id!, 'rejected', ' ')).toBe('invalid');
    expect(await decide(b.admin, id!, 'rejected', 'Not on the bank statement')).toBe('ok');
    expect(await invoiceStatus(b.invoiceId)).toBe('issued');
    expect((await submit(b.session, b.invoiceId, { ref })).outcome).toBe('ok');
    expect(await paymentsOf(b.invoiceId)).toHaveLength(2);
  });

  it('two people confirming at once confirm once', async () => {
    const b = await invoiced();
    const second = await platformMember('super_admin');
    const { id } = await submit(b.session, b.invoiceId);
    const other = await connectAs('app');
    try {
      const [mine, theirs] = await Promise.all([
        decide(b.admin, id!, 'confirmed'),
        other.query(`SELECT outcome FROM billing.decide_payment($1, $2, 'confirmed', NULL)`, [second, id]),
      ]);
      expect([mine, theirs.rows[0].outcome].sort()).toEqual(['already_decided', 'ok']);
    } finally {
      await other.end();
    }
    expect(await invoiceStatus(b.invoiceId)).toBe('paid');
  });

  it('needs the verify grant, and a decided payment is history', async () => {
    const b = await invoiced();
    const reader = await platformMember('support', ['platform.billing.read']);
    const { id } = await submit(b.session, b.invoiceId);
    expect(await decide(reader, id!, 'confirmed')).toBe('forbidden');
    expect(await decide(b.session, id!, 'confirmed')).toBe('forbidden');
    expect(await decide(b.admin, id!, 'confirmed')).toBe('ok');
    for (const change of [
      `UPDATE billing.payments SET status = 'rejected', rejection_reason = 'x' WHERE id = $1`,
      `DELETE FROM billing.payments WHERE id = $1`,
    ])
      await expectSqlState(owner.query(change, [id]), SQLSTATE.restrictViolation);
    await expectSqlState(
      owner.query(`UPDATE billing.invoices SET status = 'issued' WHERE id = $1`, [b.invoiceId]),
      SQLSTATE.restrictViolation,
    );
  });
});

// Slice 3: an unpaid invoice restricts the business the day after it falls due, seven days after its billing date;
// only confirmed payments of everything owed restore it. The scheduler restricts; it never restores.

const RESTRICT = 'billing.restrict_overdue';
const switchRestriction = (enabled: boolean) =>
  owner.query(`UPDATE jobs.task_catalog SET enabled = $2 WHERE task = $1`, [RESTRICT, enabled]);
/**
 * Run the scheduler's task, as the scheduler does once the task is switched on. Returns how many businesses it
 * restricted.
 */
async function restrictOverdue() {
  const jobs = await connectAs('core_jobs');
  try {
    await switchRestriction(true);
    await owner.query(`UPDATE jobs.schedules SET next_run_at = now() + interval '1 day' WHERE task <> $1`, [
      RESTRICT,
    ]);
    await owner.query(
      `UPDATE jobs.schedules SET next_run_at = now(), lease_until = NULL, lease_token = NULL WHERE task = $1`,
      [RESTRICT],
    );
    const {
      rows: [claimed],
    } = await jobs.query(`SELECT * FROM jobs.claim_schedule(60)`);
    expect(claimed.task).toBe(RESTRICT);
    const {
      rows: [run],
    } = await jobs.query(`SELECT * FROM jobs.run_scheduled_task($1, $2, 5000)`, [
      RESTRICT,
      claimed.lease_token,
    ]);
    return run.processed as number;
  } finally {
    await switchRestriction(false);
    await jobs.end();
  }
}
/**
 * Another issued invoice, billed `daysAgo` days ago. Its notice reached the owner `told` days ago — the same day,
 * unless said otherwise. With `told: null` no notice has been queued yet.
 */
async function invoiceFrom(merchantId: string, daysAgo: number, { told = daysAgo as number | null } = {}) {
  const id = (
    await one(
      `INSERT INTO billing.invoices
         (merchant_id, subscription_id, billing_on, period_end, agents_counted, amount_minor)
       SELECT s.merchant_id, s.id, util.wat_date() - $2::int, util.wat_date() - $2::int + 27, 0, 500000
         FROM billing.subscriptions s WHERE s.merchant_id = $1
       RETURNING id`,
      [merchantId, daysAgo],
    )
  ).id as string;
  if (told !== null) {
    await owner.query(
      `INSERT INTO billing.queued_notices (merchant_id, kind, subject_id) VALUES ($1, 'invoice_issued', $2)`,
      [merchantId, id],
    );
    await owner.query(
      `INSERT INTO billing.notice_deliveries (merchant_id, invoice_id, outcome, shown_at)
       VALUES ($1, $2, 'shown', util.wat_midnight(util.wat_date() - $3::int) + interval '12 hours')`,
      [merchantId, id, told],
    );
  }
  return id;
}
const statusOf = async (merchantId: string) => (await subscriptionOf(merchantId))!.status as string;
const changesOf = async (merchantId: string) =>
  (
    await owner.query(
      `SELECT restricted, made_by, invoice_id, identity_id FROM billing.standing_changes
        WHERE merchant_id = $1 ORDER BY changed_at, id`,
      [merchantId],
    )
  ).rows;
const recordedReads = async (action: string) =>
  (await one(`SELECT count(*)::int AS n FROM audit.audit_events WHERE action = $1`, [action])).n as number;
const recordedEvents = async (merchantId: string, action: string) =>
  (
    await one(`SELECT count(*)::int AS n FROM audit.audit_events WHERE merchant_id = $1 AND action = $2`, [
      merchantId,
      action,
    ])
  ).n as number;

describe('an overdue invoice restricts the business (BR-10.4)', () => {
  it('not while the task is switched off, which is how it ships (review 73.3)', async () => {
    const b = await invoiced();
    await invoiceFrom(b.merchantId, 30);
    const jobs = await connectAs('core_jobs');
    try {
      await owner.query(
        `UPDATE jobs.schedules SET next_run_at = now(), lease_until = NULL, lease_token = NULL`,
      );
      const claimed: string[] = [];
      for (let next; (next = (await jobs.query(`SELECT * FROM jobs.claim_schedule(60)`)).rows[0]);)
        claimed.push(next.task as string);
      expect(claimed.length).toBeGreaterThan(0);
      expect(claimed).not.toContain(RESTRICT);
      // Nor by a lease it should never have been given.
      const token = randomUUID();
      await owner.query(
        `UPDATE jobs.schedules SET lease_until = now() + interval '1 minute', lease_token = $2 WHERE task = $1`,
        [RESTRICT, token],
      );
      await expectSqlState(
        jobs.query(`SELECT * FROM jobs.run_scheduled_task($1, $2, 5000)`, [RESTRICT, token]),
        SQLSTATE.checkViolation,
      );
    } finally {
      await owner.query(`UPDATE jobs.schedules SET lease_until = NULL, lease_token = NULL`);
      await jobs.end();
    }
    expect(await statusOf(b.merchantId)).toBe('active');
    expect(await changesOf(b.merchantId)).toEqual([]);
  });

  it('not on the day it falls due, and from the day after', async () => {
    const b = await invoiced();
    await invoiceFrom(b.merchantId, 7);
    await restrictOverdue();
    expect(await statusOf(b.merchantId)).toBe('active');
    const late = await invoiceFrom(b.merchantId, 8);
    await restrictOverdue();
    expect(await statusOf(b.merchantId)).toBe('suspended');
    expect(await changesOf(b.merchantId)).toEqual([
      { restricted: true, made_by: 'schedule', invoice_id: late, identity_id: null },
    ]);
    expect(await recordedEvents(b.merchantId, 'billing.restricted')).toBe(1);
  });

  it('once: running it again changes and records nothing', async () => {
    const b = await invoiced();
    await invoiceFrom(b.merchantId, 30);
    await restrictOverdue();
    await restrictOverdue();
    expect(await changesOf(b.merchantId)).toHaveLength(1);
    expect(await recordedEvents(b.merchantId, 'billing.restricted')).toBe(1);
  });

  it('a claim waiting to be confirmed does not put it off, and reporting one restores nothing', async () => {
    const b = await invoiced();
    const late = await invoiceFrom(b.merchantId, 8);
    expect((await submit(b.session, late)).outcome).toBe('ok');
    await restrictOverdue();
    expect(await statusOf(b.merchantId)).toBe('suspended');
    expect((await submit(b.session, b.invoiceId)).outcome).toBe('ok');
    expect(await statusOf(b.merchantId)).toBe('suspended');
  });

  it('a cancelled subscription is left alone', async () => {
    const b = await invoiced();
    await invoiceFrom(b.merchantId, 8);
    await owner.query(`UPDATE billing.subscriptions SET status = 'cancelled' WHERE merchant_id = $1`, [
      b.merchantId,
    ]);
    await restrictOverdue();
    expect(await statusOf(b.merchantId)).toBe('cancelled');
    expect(await changesOf(b.merchantId)).toEqual([]);
  });

  it('the app cannot run it itself, and the history is only added to', async () => {
    await expectSqlState(app.query(`SELECT billing.restrict_overdue(1)`), SQLSTATE.insufficientPrivilege);
    const b = await invoiced();
    await invoiceFrom(b.merchantId, 8);
    await restrictOverdue();
    for (const change of [
      `UPDATE billing.standing_changes SET restricted = false WHERE merchant_id = $1`,
      `DELETE FROM billing.standing_changes WHERE merchant_id = $1`,
    ])
      await expectSqlState(owner.query(change, [b.merchantId]), SQLSTATE.restrictViolation);
  });
});

describe('only confirmed payment of everything owed restores it (BR-10.5, Q5)', () => {
  it('not while any invoice is unpaid, and at once when the last is confirmed', async () => {
    const b = await invoiced();
    const late = await invoiceFrom(b.merchantId, 8);
    await restrictOverdue();
    const confirmer = await platformMember('super_admin');
    const first = await submit(b.session, late);
    expect(await decide(confirmer, first.id!, 'confirmed')).toBe('ok');
    expect(await statusOf(b.merchantId)).toBe('suspended');
    const second = await submit(b.session, b.invoiceId);
    expect(await decide(confirmer, second.id!, 'confirmed')).toBe('ok');
    expect(await statusOf(b.merchantId)).toBe('active');
    const changes = await changesOf(b.merchantId);
    expect(changes).toHaveLength(2);
    expect(changes[1]).toMatchObject({ restricted: false, made_by: 'team', invoice_id: b.invoiceId });
    expect(changes[1]!.identity_id).not.toBeNull();
    expect(await recordedEvents(b.merchantId, 'billing.restored')).toBe(1);
  });

  it('a rejection restores nothing', async () => {
    const b = await invoiced();
    const late = await invoiceFrom(b.merchantId, 8);
    await restrictOverdue();
    const { id } = await submit(b.session, late);
    expect(await decide(b.admin, id!, 'rejected', 'Not received')).toBe('ok');
    expect(await statusOf(b.merchantId)).toBe('suspended');
    expect(await changesOf(b.merchantId)).toHaveLength(1);
  });
});

describe('the restriction’s activity event', () => {
  const events = (merchantId: string) =>
    owner.query(
      `SELECT actor_identity_id, actor_audience, actor_membership_id, target_type, target_id, outcome, summary
         FROM audit.audit_events WHERE merchant_id = $1 AND action = 'billing.restricted'`,
      [merchantId],
    );

  it('[coverage billing.restricted/success] one row, naming no person and the invoice, commits with the change', async () => {
    const b = await invoiced();
    const late = await invoiceFrom(b.merchantId, 8);
    await restrictOverdue();
    expect((await events(b.merchantId)).rows).toEqual([
      {
        actor_identity_id: null,
        actor_audience: null,
        actor_membership_id: null,
        target_type: 'billing_invoice',
        target_id: late,
        outcome: 'success',
        summary: { billingOn: await plus(-8) },
      },
    ]);
    expect(await statusOf(b.merchantId)).toBe('suspended');
  });

  it("[coverage billing.restricted/success] with that pair's insert failing, nothing is restricted", async () => {
    const b = await invoiced();
    await invoiceFrom(b.merchantId, 8);
    await owner.query('BEGIN');
    try {
      // A test-only trigger, created and dropped inside this transaction.
      await owner.query(
        `CREATE FUNCTION audit.test_fail_restriction() RETURNS trigger LANGUAGE plpgsql AS $fn$
         BEGIN
           IF NEW.action = 'billing.restricted' THEN
             RAISE EXCEPTION 'injected audit storage failure' USING ERRCODE = 'XX000';
           END IF;
           RETURN NEW;
         END $fn$`,
      );
      await owner.query(
        `CREATE TRIGGER test_fail_restriction BEFORE INSERT ON audit.audit_events
           FOR EACH ROW EXECUTE FUNCTION audit.test_fail_restriction()`,
      );
      await expectSqlState(owner.query(`SELECT billing.restrict_overdue(5000)`), 'XX000');
    } finally {
      await owner.query('ROLLBACK');
    }
    expect(await statusOf(b.merchantId)).toBe('active');
    expect(await changesOf(b.merchantId)).toEqual([]);
  });
});

describe('what a restricted business may still do (BR-10.4)', () => {
  async function restricted() {
    const b = await invoiced();
    const agent = await member(b, 'agent');
    const late = await invoiceFrom(b.merchantId, 8);
    await restrictOverdue();
    expect(await statusOf(b.merchantId)).toBe('suspended');
    return { ...b, agent, late };
  }
  const authorityOf = async (session: string) =>
    (await app.query(`SELECT * FROM identity.session_authority($1)`, [session])).rows[0];
  const may = async (session: string, permission: string) =>
    (await one(`SELECT tenancy.assert_authority($1, $2) AS outcome`, [session, permission]))
      .outcome as string;

  it('keeps every merchant read, reporting a payment and contacting support, and no other change', async () => {
    const { rows } = await owner.query(
      `SELECT identifier FROM identity.permission_catalog
        WHERE scope = 'merchant' AND status = 'active'
          AND kept_when_restricted IS DISTINCT FROM
              (identifier LIKE '%.read' OR identifier IN ('merchant.subscription.pay', 'merchant.support.create'))`,
    );
    expect(rows).toEqual([]);
  });

  it('resolves only those for its owner, in the resolver and in the re-check', async () => {
    const b = await invoiced();
    const before = await authorityOf(b.session);
    expect(before.restricted).toBe(false);
    await invoiceFrom(b.merchantId, 8);
    await restrictOverdue();
    const after = await authorityOf(b.session);
    expect(after.restricted).toBe(true);
    expect(after.permissions).toEqual(
      (before.permissions as string[]).filter(
        (p) => p.endsWith('.read') || p === 'merchant.subscription.pay' || p === 'merchant.support.create',
      ),
    );
    expect(await may(b.session, 'merchant.subscription.pay')).toBe('ok');
    expect(await may(b.session, 'merchant.customers.read')).toBe('ok');
    expect(await may(b.session, 'merchant.customers.manage')).toBe('forbidden');
    expect(await may(b.session, 'merchant.roles.manage')).toBe('forbidden');
  });

  it('lets its owner and staff reach support as their roles allow, and its agents not at all', async () => {
    const b = await invoiced();
    const writer = await member(b, 'staff', ['merchant.support.read', 'merchant.support.create']);
    const reader = await member(b, 'staff', ['merchant.support.read']);
    const none = await member(b, 'staff');
    const agent = await member(b, 'agent');
    const open = async (session: string) =>
      (await one(`SELECT outcome, ticket_id FROM support.open_ticket($1, 'other', 'Words', 'More', $2)`, [
        session,
        hash(),
      ])) as { outcome: string; ticket_id: string | null };
    const reply = async (session: string, ticketId: string) =>
      (await one(`SELECT outcome FROM support.add_message($1, $2, 'Again', $3)`, [session, ticketId, hash()]))
        .outcome as string;
    const count = async (from: string, session: string) =>
      (await one(`SELECT count(*)::int AS n FROM ${from}`, [session])).n as number;
    const tickets = (session: string) => count(`support.list_tickets($1, NULL, NULL, 50)`, session);
    await invoiceFrom(b.merchantId, 8);
    await restrictOverdue();
    expect(await statusOf(b.merchantId)).toBe('suspended');

    // all on the owner connection and rolled back: announcements and FAQs are shared with other suites
    await owner.query('BEGIN');
    try {
      await owner.query(
        `SELECT support.publish_announcement($1, 'Words', 'More', ARRAY[$2::uuid], NULL, NULL, $3)`,
        [b.admin, b.merchantId, hash()],
      );
      await owner.query(`SELECT support.set_faq($1, NULL, 'Why?', 'So.', 1, true, $2)`, [b.admin, hash()]);
      for (const session of [b.session, writer.session]) {
        const ticket = await open(session);
        expect(ticket.outcome).toBe('ok');
        expect(await reply(session, ticket.ticket_id!)).toBe('ok');
      }
      expect((await open(reader.session)).outcome).toBe('forbidden');
      expect((await open(none.session)).outcome).toBe('forbidden');
      expect((await open(agent.session)).outcome).toBe('forbidden');
      for (const session of [b.session, writer.session, reader.session]) {
        expect(await tickets(session)).toBeGreaterThan(0);
        expect(await count(`support.list_announcements($1)`, session)).toBe(1);
        expect(await count(`support.list_faqs($1)`, session)).toBeGreaterThan(0);
      }
      for (const session of [none.session, agent.session]) {
        expect(await tickets(session)).toBe(0);
        expect(await count(`support.list_announcements($1)`, session)).toBe(0);
        expect(await count(`support.list_faqs($1)`, session)).toBe(0);
      }
    } finally {
      await owner.query('ROLLBACK');
    }
  });

  it('still requires the owner’s second factor', async () => {
    const b = await restricted();
    const { required } = await one(
      `SELECT identity.second_factor_required('merchant', v.membership_id) AS required
         FROM identity.validate_session($1) v`,
      [b.session],
    );
    expect(required).toBe(true);
  });

  it('refuses its agents a new customer and a collection', async () => {
    const b = await restricted();
    const added = await one(
      `SELECT outcome FROM customers.agent_create_customer($1, $2, 'Bola Ade', '+2348030000001')`,
      [b.agent.session, randomUUID()],
    );
    expect(added.outcome).toBe('forbidden');
    const recorded = await one(`SELECT outcome FROM savings.record_collection($1, $2, 100, $3)`, [
      b.agent.session,
      randomUUID(),
      hash(),
    ]);
    expect(recorded.outcome).toBe('forbidden');
  });

  it('restores it only when the last of several unpaid invoices is paid', async () => {
    const b = await invoiced();
    const older = await invoiceFrom(b.merchantId, 40);
    const late = await invoiceFrom(b.merchantId, 8);
    await restrictOverdue();
    const confirmer = await platformMember('super_admin');
    const pay = async (invoiceId: string) => {
      const { id } = await submit(b.session, invoiceId);
      expect(await decide(confirmer, id!, 'confirmed')).toBe('ok');
    };
    // The oldest first, then the one that is not yet due: neither settles everything.
    await pay(older);
    expect(await statusOf(b.merchantId)).toBe('suspended');
    await pay(b.invoiceId);
    expect(await statusOf(b.merchantId)).toBe('suspended');
    await pay(late);
    expect(await statusOf(b.merchantId)).toBe('active');
    expect((await changesOf(b.merchantId)).map((c) => c.restricted)).toEqual([true, false]);
  });

  it('gives everything back when it is restored, and never touches another business', async () => {
    const neighbour = await invoiced();
    const b = await restricted();
    expect((await authorityOf(neighbour.session)).restricted).toBe(false);
    const confirmer = await platformMember('super_admin');
    for (const invoiceId of [b.late, b.invoiceId]) {
      const { id } = await submit(b.session, invoiceId);
      expect(await decide(confirmer, id!, 'confirmed')).toBe('ok');
    }
    const after = await authorityOf(b.session);
    expect(after.restricted).toBe(false);
    expect(after.permissions).toContain('merchant.customers.manage');
    const added = await one(
      `SELECT outcome FROM customers.agent_create_customer($1, $2, 'Bola Ade', '+2348030000001')`,
      [b.agent.session, randomUUID()],
    );
    expect(added.outcome).toBe('invalid_branch');
  });
});

const askToCancel = async (session: string, invoiceId: string, reason = 'Issued in error') =>
  (await one(`SELECT outcome, id FROM billing.request_cancellation($1, $2, $3)`, [
    session,
    invoiceId,
    reason,
  ])) as { outcome: string; id: string | null };
const decideCancel = async (session: string, id: string, decision: string) =>
  (await one(`SELECT outcome FROM billing.decide_cancellation($1, $2, $3)`, [session, id, decision]))
    .outcome as string;
const cancellationsOf = async (invoiceId: string) =>
  (
    await owner.query(
      `SELECT status, reason FROM billing.invoice_cancellations WHERE invoice_id = $1 ORDER BY requested_at, id`,
      [invoiceId],
    )
  ).rows;

describe('cancelling an invoice issued by mistake takes two people', () => {
  it('needs a reason, is confirmed by somebody else, and keeps its history', async () => {
    const b = await invoiced();
    const second = await platformMember('super_admin');
    expect((await askToCancel(b.admin, b.invoiceId, '  ')).outcome).toBe('invalid');
    const asked = await askToCancel(b.admin, b.invoiceId);
    expect(asked.outcome).toBe('ok');
    expect((await askToCancel(b.admin, b.invoiceId)).outcome).toBe('replayed');
    expect((await askToCancel(second, b.invoiceId, 'Another reason')).outcome).toBe('already_requested');
    expect(await invoiceStatus(b.invoiceId)).toBe('issued');

    expect(await decideCancel(b.admin, asked.id!, 'confirmed')).toBe('same_person');
    const before = await journals(b.merchantId);
    expect(await decideCancel(second, asked.id!, 'confirmed')).toBe('ok');
    expect(await decideCancel(second, asked.id!, 'confirmed')).toBe('replayed');
    expect(await decideCancel(second, asked.id!, 'declined')).toBe('already_decided');
    expect(await invoiceStatus(b.invoiceId)).toBe('void');
    expect(await cancellationsOf(b.invoiceId)).toEqual([{ status: 'confirmed', reason: 'Issued in error' }]);
    expect(await journals(b.merchantId)).toBe(before);
    expect((await submit(b.session, b.invoiceId)).outcome).toBe('not_payable');
    expect((await askToCancel(b.admin, b.invoiceId)).outcome).toBe('not_payable');
  });

  it('is history: the request cannot be rewritten, and nothing voids an invoice without it', async () => {
    const b = await invoiced();
    const { id } = await askToCancel(b.admin, b.invoiceId);
    for (const change of [
      `UPDATE billing.invoice_cancellations SET reason = 'other' WHERE id = $1`,
      `DELETE FROM billing.invoice_cancellations WHERE id = $1`,
    ])
      await expectSqlState(owner.query(change, [id]), SQLSTATE.restrictViolation);
    await expectSqlState(
      owner.query(
        `UPDATE billing.invoice_cancellations SET status = 'confirmed', decided_at = now(),
                decided_by_identity_id = requested_by_identity_id WHERE id = $1`,
        [id],
      ),
      SQLSTATE.checkViolation,
    );
    await expectSqlState(
      owner.query(`UPDATE billing.invoices SET status = 'void' WHERE id = $1`, [b.invoiceId]),
      SQLSTATE.restrictViolation,
    );
  });

  it('a declined request leaves the invoice owed, and it can be asked again', async () => {
    const b = await invoiced();
    const { id } = await askToCancel(b.admin, b.invoiceId);
    // Whoever asked may withdraw their own request.
    expect(await decideCancel(b.admin, id!, 'declined')).toBe('ok');
    expect(await invoiceStatus(b.invoiceId)).toBe('issued');
    expect((await askToCancel(b.admin, b.invoiceId, 'Still wrong')).outcome).toBe('ok');
    expect(await cancellationsOf(b.invoiceId)).toHaveLength(2);
  });

  it('never a paid invoice, and not while a payment waits to be decided', async () => {
    const b = await invoiced();
    const second = await platformMember('super_admin');
    const claim = await submit(b.session, b.invoiceId);
    expect((await askToCancel(b.admin, b.invoiceId)).outcome).toBe('payment_pending');
    expect(await decide(b.admin, claim.id!, 'rejected', 'Invoice to be cancelled')).toBe('ok');
    const { id } = await askToCancel(b.admin, b.invoiceId);
    // A payment reported after the request blocks the confirmation in the same way.
    const later = await submit(b.session, b.invoiceId);
    expect(await decideCancel(second, id!, 'confirmed')).toBe('payment_pending');
    expect(await decide(b.admin, later.id!, 'confirmed')).toBe('ok');
    expect(await decideCancel(second, id!, 'confirmed')).toBe('already_paid');
    expect((await askToCancel(second, b.invoiceId)).outcome).toBe('already_paid');
    expect(await invoiceStatus(b.invoiceId)).toBe('paid');
    // What is left of the request is to decline it.
    expect(await decideCancel(second, id!, 'declined')).toBe('ok');
    expect(await invoiceStatus(b.invoiceId)).toBe('paid');
  });

  it('needs the grant to record to ask, and the grant to verify to confirm', async () => {
    const b = await invoiced();
    const recorder = await platformMember('support', ['platform.billing.record']);
    const verifier = await platformMember('support', ['platform.billing.verify']);
    expect((await askToCancel(verifier, b.invoiceId)).outcome).toBe('forbidden');
    expect((await askToCancel(b.session, b.invoiceId)).outcome).toBe('forbidden');
    const { id } = await askToCancel(recorder, b.invoiceId);
    expect(await decideCancel(recorder, id!, 'confirmed')).toBe('forbidden');
    expect(await decideCancel(b.session, id!, 'confirmed')).toBe('forbidden');
    expect(await decideCancel(verifier, id!, 'confirmed')).toBe('ok');
  });

  it('does not hold off the restriction while it waits', async () => {
    const b = await invoiced();
    const late = await invoiceFrom(b.merchantId, 8);
    expect((await askToCancel(b.admin, late)).outcome).toBe('ok');
    await restrictOverdue();
    expect(await statusOf(b.merchantId)).toBe('suspended');
    expect(await cancellationsOf(late)).toEqual([{ status: 'requested', reason: 'Issued in error' }]);
  });

  it('restores a restricted business in the same step, once nothing else is owed', async () => {
    const b = await invoiced();
    const late = await invoiceFrom(b.merchantId, 8);
    await restrictOverdue();
    const second = await platformMember('super_admin');
    const cancel = async (invoiceId: string) => {
      const { id } = await askToCancel(b.admin, invoiceId);
      expect(await decideCancel(second, id!, 'confirmed')).toBe('ok');
    };
    await cancel(late);
    expect(await statusOf(b.merchantId)).toBe('suspended');
    await cancel(b.invoiceId);
    expect(await statusOf(b.merchantId)).toBe('active');
    expect((await changesOf(b.merchantId))[1]).toMatchObject({
      restricted: false,
      made_by: 'team',
      invoice_id: b.invoiceId,
    });
    expect(await recordedEvents(b.merchantId, 'billing.restored')).toBe(1);
  });
});

/** Run the sweep until it has nothing left to tell. */
const queueNotices = async () => {
  while (((await one(`SELECT billing.queue_next_notice() AS n`)).n as number) > 0);
};
const queuedFor = async (merchantId: string) =>
  (
    await owner.query(
      `SELECT event_name FROM jobs.outbox_events WHERE merchant_id = $1 ORDER BY event_name`,
      [merchantId],
    )
  ).rows.map((r) => r.event_name as string);

describe('the owner is told once of each thing about the subscription', () => {
  it('an invoice issued, once', async () => {
    const b = await invoiced();
    await queueNotices();
    await queueNotices();
    expect(await queuedFor(b.merchantId)).toEqual(['billing.invoice.issued']);
  });

  it('a reminder in the last days before it falls due, once', async () => {
    const b = await invoiced();
    await invoiceFrom(b.merchantId, 5);
    await queueNotices();
    await queueNotices();
    expect(await queuedFor(b.merchantId)).toEqual(['billing.invoice.due_soon', 'billing.invoice.issued']);
  });

  it('the restriction and the restoration, and nothing of an invoice already past its last day', async () => {
    const b = await invoiced();
    expect(await decide(b.admin, (await submit(b.session, b.invoiceId)).id!, 'confirmed')).toBe('ok');
    const late = await invoiceFrom(b.merchantId, 8);
    await restrictOverdue();
    await queueNotices();
    expect(await queuedFor(b.merchantId)).toEqual([
      'billing.payment.confirmed',
      'billing.subscription.restricted',
    ]);
    expect(await decide(b.admin, (await submit(b.session, late)).id!, 'confirmed')).toBe('ok');
    await queueNotices();
    await queueNotices();
    expect(await queuedFor(b.merchantId)).toEqual([
      'billing.payment.confirmed',
      'billing.payment.confirmed',
      'billing.subscription.restored',
      'billing.subscription.restricted',
    ]);
  });

  it('a cancellation, only of an invoice the owner was told was issued', async () => {
    const b = await invoiced();
    const second = await platformMember('super_admin');
    const decideOn = async (invoiceId: string, decision: 'confirmed' | 'declined') => {
      const { id } = await askToCancel(b.admin, invoiceId);
      expect(await decideCancel(second, id!, decision)).toBe('ok');
    };
    // cancelled before the sweep reached it: nothing to take back
    await decideOn(await invoiceFrom(b.merchantId, 1, { told: null }), 'confirmed');
    await queueNotices();
    await decideOn(b.invoiceId, 'declined');
    await queueNotices();
    expect(await queuedFor(b.merchantId)).toEqual(['billing.invoice.issued']);
    await decideOn(b.invoiceId, 'confirmed');
    await queueNotices();
    await queueNotices();
    expect(await queuedFor(b.merchantId)).toEqual(['billing.invoice.cancelled', 'billing.invoice.issued']);
  });

  it('queues while the relay is held, one notice a call, and posts nothing', async () => {
    const b = await invoiced();
    const before = await journals(b.merchantId);
    expect((await one(`SELECT state FROM jobs.relay_state`)).state).toBe('held');
    await queueNotices();
    expect((await one(`SELECT billing.queue_next_notice() AS n`)).n).toBe(0);
    expect(await queuedFor(b.merchantId)).toEqual(['billing.invoice.issued']);
    expect(await journals(b.merchantId)).toBe(before);
    await expectSqlState(
      owner.query(`DELETE FROM billing.queued_notices WHERE merchant_id = $1`, [b.merchantId]),
      SQLSTATE.restrictViolation,
    );
  });
});

/** The relay's pass over what is queued, as its role makes it: each event reaches whom the rule names. */
async function relayQueued() {
  const platform = await connectAs('platform');
  try {
    for (;;) {
      const { rows } = await platform.query(`SELECT * FROM jobs.claim_events(50, 60)`);
      if (rows.length === 0) return;
      for (const e of rows)
        await platform.query(`SELECT jobs.record_event_dispatched($1, $2, $3::jsonb)`, [
          e.event_id,
          e.lease_token,
          JSON.stringify([
            {
              ruleId: 'billing.test',
              permission: 'merchant.members.manage',
              type: e.event_name,
              title: 'A notice',
              body: 'A notice',
            },
          ]),
        ]);
    }
  } finally {
    await platform.end();
  }
}

describe('seven days’ notice before a restriction (review 77.1)', () => {
  beforeAll(() => resetOutbox(owner));
  afterAll(() => clearOutbox(owner));

  /** Days from today to the invoice's last day to pay; null while no notice of it has reached an owner. */
  const daysLeft = async (invoiceId: string) =>
    (await one(`SELECT billing.last_day_to_pay($1) - util.wat_date() AS days`, [invoiceId])).days as
      number | null;
  const listed = async (admin: string, invoiceId: string) =>
    (await owner.query(`SELECT * FROM billing.platform_list_invoices($1, 100)`, [admin])).rows.find(
      (r) => r.id === invoiceId,
    );
  /** Keep a notice of this invoice as shown to its owner at `at` (SQL), as the relay's dispatch would. */
  const shownAt = async (merchantId: string, invoiceId: string, at: string) => {
    await owner.query(
      `INSERT INTO billing.queued_notices (merchant_id, kind, subject_id) VALUES ($1, 'invoice_issued', $2)`,
      [merchantId, invoiceId],
    );
    await owner.query(
      `INSERT INTO billing.notice_deliveries (merchant_id, invoice_id, outcome, shown_at)
       VALUES ($1, $2, 'shown', ${at})`,
      [merchantId, invoiceId],
    );
  };
  const deliveryOf = async (invoiceId: string) =>
    (
      await owner.query(`SELECT outcome, shown_at FROM billing.notice_deliveries WHERE invoice_id = $1`, [
        invoiceId,
      ])
    ).rows;
  const setOwner = (merchantId: string, status: 'active' | 'deactivated') =>
    owner.query(
      `UPDATE tenancy.merchant_memberships
          SET status = $2, deactivated_at = CASE WHEN $2 = 'deactivated' THEN now() END
        WHERE merchant_id = $1 AND kind = 'owner'`,
      [merchantId, status],
    );
  /** A business whose only unpaid invoice was billed `daysAgo` days ago and has not been told of. */
  async function untold(daysAgo: number) {
    const b = await invoiced();
    expect(await decide(b.admin, (await submit(b.session, b.invoiceId)).id!, 'confirmed')).toBe('ok');
    return { ...b, late: await invoiceFrom(b.merchantId, daysAgo, { told: null }) };
  }

  it('not while the relay is held; and seven days run from when the notice arrives', async () => {
    const b = await untold(30);
    await hold(owner);
    await queueNotices();
    await restrictOverdue();
    expect(await statusOf(b.merchantId)).toBe('active');
    expect(await daysLeft(b.late)).toBeNull();
    expect(await listed(b.admin, b.late)).toMatchObject({ warning: 'waiting', last_pay_on: null });
    await release(owner);
    await relayQueued();
    await queueNotices();
    expect(await daysLeft(b.late)).toBe(7);
    expect(await listed(b.admin, b.late)).toMatchObject({ warning: 'shown' });
    await restrictOverdue();
    expect(await statusOf(b.merchantId)).toBe('active');
  });

  it('to the day, in West Africa time', async () => {
    const early = await untold(30);
    const late = await untold(30);
    // the first moment of the seventh day before today, and the last of the eighth
    await shownAt(early.merchantId, early.late, `util.wat_midnight(util.wat_date() - 7)`);
    await shownAt(late.merchantId, late.late, `util.wat_midnight(util.wat_date() - 7) - interval '1 second'`);
    expect([await daysLeft(early.late), await daysLeft(late.late)]).toEqual([0, -1]);
    await restrictOverdue();
    expect(await statusOf(early.merchantId)).toBe('active');
    expect(await statusOf(late.merchantId)).toBe('suspended');
  });

  it('is kept as the relay writes the owner’s notice, and a duplicate never moves it', async () => {
    const b = await untold(30);
    await queueNotices();
    await relayQueued();
    // no sweep since: it was written with the notification
    const first = await deliveryOf(b.late);
    expect(first).toEqual([{ outcome: 'shown', shown_at: expect.any(Date) }]);
    const { event_id } = await one(
      `SELECT event_id FROM billing.queued_notices WHERE kind = 'invoice_issued' AND subject_id = $1`,
      [b.late],
    );
    await owner.query(
      `UPDATE notifications.notifications SET created_at = now() + interval '3 days' WHERE event_id = $1`,
      [event_id],
    );
    await owner.query(`SELECT billing.record_notice_shown_locked($1)`, [event_id]);
    await queueNotices();
    expect(await deliveryOf(b.late)).toEqual(first);
  });

  it('after the scheduler was down for days, the sweep still tells of an old invoice before anything', async () => {
    const b = await untold(12);
    await restrictOverdue();
    expect(await statusOf(b.merchantId)).toBe('active');
    await queueNotices();
    expect(await queuedFor(b.merchantId)).toContain('billing.invoice.issued');
  });

  it('an invoice issued long after its billing date gets its seven days', async () => {
    const b = await untold(45);
    await queueNotices();
    await relayQueued();
    await queueNotices();
    expect(await daysLeft(b.late)).toBe(7);
    await restrictOverdue();
    expect(await statusOf(b.merchantId)).toBe('active');
  });

  it('the billing date still counts when it is later than the notice', async () => {
    const b = await invoiced();
    const late = await invoiceFrom(b.merchantId, 3, { told: 20 });
    expect(await daysLeft(late)).toBe(4);
  });

  it('a business whose owner has no active membership is not restricted, and the team sees why', async () => {
    const b = await untold(30);
    await setOwner(b.merchantId, 'deactivated');
    await queueNotices();
    expect(await queuedFor(b.merchantId)).not.toContain('billing.invoice.issued');
    await restrictOverdue();
    expect(await statusOf(b.merchantId)).toBe('active');
    expect(await listed(b.admin, b.late)).toMatchObject({ warning: 'nobody', last_pay_on: null });
    // told once someone can be
    await setOwner(b.merchantId, 'active');
    await queueNotices();
    expect(await queuedFor(b.merchantId)).toContain('billing.invoice.issued');
  });

  it('a notice that reached nobody restricts nothing, and the team sees it', async () => {
    const b = await untold(30);
    await queueNotices();
    await setOwner(b.merchantId, 'deactivated');
    await relayQueued();
    await queueNotices();
    await restrictOverdue();
    expect(await statusOf(b.merchantId)).toBe('active');
    expect(await listed(b.admin, b.late)).toMatchObject({ warning: 'nobody', last_pay_on: null });
  });

  const failNotice = (invoiceId: string) =>
    owner.query(
      `UPDATE jobs.outbox_events SET state = 'dead', error_code = 'attempts_exhausted', terminal_at = now()
        WHERE id = (SELECT event_id FROM billing.queued_notices
                     WHERE kind = 'invoice_issued' AND subject_id = $1)`,
      [invoiceId],
    );

  it('a notice that failed for good restricts nothing, and the team sees it', async () => {
    const b = await untold(30);
    await queueNotices();
    await failNotice(b.late);
    await queueNotices();
    await restrictOverdue();
    expect(await statusOf(b.merchantId)).toBe('active');
    expect(await listed(b.admin, b.late)).toMatchObject({ warning: 'failed', last_pay_on: null });
    expect(await deliveryOf(b.late)).toEqual([{ outcome: 'failed', shown_at: null }]);
  });

  it('tells of a cancellation however late the invoice notice is, or if it never arrives', async () => {
    const second = await platformMember('super_admin');
    const [waiting, never] = [await untold(30), await untold(30)];
    await queueNotices();
    await failNotice(never.late);
    for (const b of [waiting, never]) {
      const { id } = await askToCancel(b.admin, b.late);
      expect(await decideCancel(second, id!, 'confirmed')).toBe('ok');
    }
    await queueNotices();
    // queued at once, though one invoice notice has not gone out and the other never will
    for (const b of [waiting, never])
      expect(await queuedFor(b.merchantId)).toEqual(
        expect.arrayContaining(['billing.invoice.cancelled', 'billing.invoice.issued']),
      );
    // the waiting one now arrives, after its invoice was cancelled
    await relayQueued();
    await queueNotices();
    const shownTo = async (merchantId: string) =>
      (
        await owner.query(
          `SELECT type FROM notifications.notifications WHERE merchant_id = $1 ORDER BY type`,
          [merchantId],
        )
      ).rows.map((r) => r.type as string);
    // each had paid an earlier invoice, which is now told too
    expect(await shownTo(waiting.merchantId)).toEqual([
      'billing.invoice.cancelled',
      'billing.invoice.issued',
      'billing.payment.confirmed',
    ]);
    expect(await shownTo(never.merchantId)).toEqual([
      'billing.invoice.cancelled',
      'billing.payment.confirmed',
    ]);
    await restrictOverdue();
    for (const b of [waiting, never]) {
      expect(await statusOf(b.merchantId)).toBe('active');
      expect(await listed(b.admin, b.late)).toMatchObject({ warning: null, last_pay_on: null });
    }
  });

  it('a cancelled invoice never counts towards a restriction', async () => {
    const b = await untold(30);
    await shownAt(b.merchantId, b.late, `util.wat_midnight(util.wat_date() - 20)`);
    const { id } = await askToCancel(b.admin, b.late);
    expect(await decideCancel(await platformMember('super_admin'), id!, 'confirmed')).toBe('ok');
    await restrictOverdue();
    expect(await statusOf(b.merchantId)).toBe('active');
  });

  const resend = async (session: string, invoiceId: string) =>
    (await one(`SELECT outcome FROM billing.resend_notice($1, $2)`, [session, invoiceId])).outcome as string;
  const problemOf = async (session: string, invoiceId: string) =>
    (await owner.query(`SELECT * FROM billing.platform_list_notice_problems($1, 100)`, [session])).rows.find(
      (r) => r.id === invoiceId,
    );
  /** The relay gives up on whatever of this invoice's notice is still waiting. */
  const giveUp = (invoiceId: string) =>
    owner.query(
      `UPDATE jobs.outbox_events SET state = 'dead', error_code = 'attempts_exhausted', terminal_at = now()
        WHERE state = 'pending' AND id IN (
          SELECT event_id FROM billing.queued_notices WHERE kind = 'invoice_issued' AND subject_id = $1
          UNION ALL SELECT event_id FROM billing.notice_resends WHERE invoice_id = $1)`,
      [invoiceId],
    );
  /** A business with an old invoice whose notice failed for good. */
  async function failed() {
    const b = await untold(30);
    await queueNotices();
    await giveUp(b.late);
    await queueNotices();
    return b;
  }
  const attemptsOf = async (invoiceId: string) =>
    (
      await owner.query(
        `SELECT attempt, outcome FROM billing.notice_deliveries WHERE invoice_id = $1 ORDER BY attempt`,
        [invoiceId],
      )
    ).rows;

  it('[coverage billing.notice_resent/success] a failed notice is sent again, and the seven days run from the new one', async () => {
    const b = await failed();
    expect(await problemOf(b.admin, b.late)).toMatchObject({
      problem: 'failed',
      attempts: 1,
      has_owner: true,
    });
    expect(await resend(b.admin, b.late)).toBe('ok');
    expect(await recordedEvents(b.merchantId, 'billing.notice_resent')).toBe(1);
    expect(await problemOf(b.admin, b.late)).toBeUndefined();
    expect(await listed(b.admin, b.late)).toMatchObject({ warning: 'waiting', last_pay_on: null });
    // one is on its way: a second press sends nothing
    expect(await resend(b.admin, b.late)).toBe('not_failed');
    await relayQueued();
    expect(await daysLeft(b.late)).toBe(7);
    expect(await resend(b.admin, b.late)).toBe('not_failed');
    expect(await attemptsOf(b.late)).toEqual([
      { attempt: 1, outcome: 'failed' },
      { attempt: 2, outcome: 'shown' },
    ]);
    await restrictOverdue();
    expect(await statusOf(b.merchantId)).toBe('active');
  });

  it('a notice that fails again is listed again, and can be sent again', async () => {
    const b = await failed();
    expect(await resend(b.admin, b.late)).toBe('ok');
    await giveUp(b.late);
    await queueNotices();
    expect(await problemOf(b.admin, b.late)).toMatchObject({ problem: 'failed', attempts: 2 });
    expect(await resend(b.admin, b.late)).toBe('ok');
    await relayQueued();
    expect(await attemptsOf(b.late)).toEqual([
      { attempt: 1, outcome: 'failed' },
      { attempt: 2, outcome: 'failed' },
      { attempt: 3, outcome: 'shown' },
    ]);
  });

  it('a notice nobody could be given is sent once there is an owner', async () => {
    const b = await untold(30);
    await queueNotices();
    await setOwner(b.merchantId, 'deactivated');
    await relayQueued();
    expect(await problemOf(b.admin, b.late)).toMatchObject({ problem: 'nobody', has_owner: false });
    expect(await resend(b.admin, b.late)).toBe('no_owner');
    await setOwner(b.merchantId, 'active');
    expect(await problemOf(b.admin, b.late)).toMatchObject({ problem: 'nobody', has_owner: true });
    expect(await resend(b.admin, b.late)).toBe('ok');
    await relayQueued();
    expect(await daysLeft(b.late)).toBe(7);
  });

  /** Put the dead notice of this invoice back, as the background work screen asks for it. */
  const putBack = async (session: string, invoiceId: string) =>
    (await one(
      `SELECT r.outcome, q.event_id FROM billing.queued_notices q
          CROSS JOIN LATERAL jobs.requeue_dead_event($1, q.event_id, 'the rule is fixed') r
          WHERE q.kind = 'invoice_issued' AND q.subject_id = $2`,
      [session, invoiceId],
    )) as { outcome: string; event_id: string };
  const stateOfEvent = async (eventId: string) =>
    (await one(`SELECT state FROM jobs.outbox_events WHERE id = $1`, [eventId])).state as string;
  /** Sent again from billing, it reaches the owner and the seven days start. */
  async function sendsAgain(b: { admin: string; late: string }) {
    expect(await resend(b.admin, b.late)).toBe('ok');
    await relayQueued();
    expect(await daysLeft(b.late)).toBe(7);
  }

  it('a dead invoice notice is not put back once its failure is recorded', async () => {
    const b = await failed();
    const refused = await putBack(b.admin, b.late);
    expect(refused.outcome).toBe('send_again');
    expect(await stateOfEvent(refused.event_id)).toBe('dead');
    await sendsAgain(b);
  });

  it('nor before the sweep has recorded it', async () => {
    const b = await untold(30);
    await queueNotices();
    await giveUp(b.late);
    const refused = await putBack(b.admin, b.late);
    expect(refused.outcome).toBe('send_again');
    expect(await stateOfEvent(refused.event_id)).toBe('dead');
    expect(await attemptsOf(b.late)).toEqual([]);
    await queueNotices();
    expect(await problemOf(b.admin, b.late)).toMatchObject({ problem: 'failed' });
    await sendsAgain(b);
  });

  it('nor once it has been sent again, neither the first sending nor the new one', async () => {
    const b = await failed();
    expect(await resend(b.admin, b.late)).toBe('ok');
    const first = await putBack(b.admin, b.late);
    expect(first.outcome).toBe('send_again');
    expect(await stateOfEvent(first.event_id)).toBe('dead');
    // the new sending dies too
    await giveUp(b.late);
    const { event_id } = await one(`SELECT event_id FROM billing.notice_resends WHERE invoice_id = $1`, [
      b.late,
    ]);
    expect(
      (
        await one(`SELECT outcome FROM jobs.requeue_dead_event($1, $2, 'the rule is fixed')`, [
          b.admin,
          event_id,
        ])
      ).outcome,
    ).toBe('send_again');
    expect(await stateOfEvent(event_id)).toBe('dead');
    await queueNotices();
    expect(await attemptsOf(b.late)).toEqual([
      { attempt: 1, outcome: 'failed' },
      { attempt: 2, outcome: 'failed' },
    ]);
  });

  it('another billing notice that died is put back as any event is', async () => {
    const b = await invoiced();
    await invoiceFrom(b.merchantId, 30, { told: 5 });
    await queueNotices();
    const { id } = await one(
      `UPDATE jobs.outbox_events SET state = 'dead', error_code = 'attempts_exhausted', terminal_at = now()
        WHERE merchant_id = $1 AND event_name = 'billing.invoice.due_soon' RETURNING id`,
      [b.merchantId],
    );
    expect(
      (await one(`SELECT outcome FROM jobs.requeue_dead_event($1, $2, 'the rule is fixed')`, [b.admin, id]))
        .outcome,
    ).toBe('ok');
  });

  it('[coverage platform.billing_notices_read/success] only the team reads the list or sends again', async () => {
    const b = await failed();
    const support = await platformMember('support');
    for (const session of [support, b.session]) {
      expect(await resend(session, b.late)).toBe('forbidden');
      const { rows } = await owner.query(
        `SELECT outcome FROM billing.platform_list_notice_problems($1, 100)`,
        [session],
      );
      expect(rows).toEqual([{ outcome: 'forbidden' }]);
    }
    const before = await recordedReads('platform.billing_notices_read');
    await problemOf(b.admin, b.late);
    expect(await recordedReads('platform.billing_notices_read')).toBe(before + 1);
    expect(await resend(b.admin, randomUUID())).toBe('not_found');
    expect(await resend(b.admin, b.invoiceId)).toBe('not_payable');
  });

  it("[coverage billing.notice_resent/success] with that pair's insert failing, nothing is sent", async () => {
    const b = await failed();
    await owner.query('BEGIN');
    try {
      // A test-only trigger, created and dropped inside this transaction.
      await owner.query(
        `CREATE FUNCTION audit.test_fail_resend() RETURNS trigger LANGUAGE plpgsql AS $fn$
         BEGIN
           IF NEW.action = 'billing.notice_resent' THEN
             RAISE EXCEPTION 'injected audit storage failure' USING ERRCODE = 'XX000';
           END IF;
           RETURN NEW;
         END $fn$`,
      );
      await owner.query(
        `CREATE TRIGGER test_fail_resend BEFORE INSERT ON audit.audit_events
           FOR EACH ROW EXECUTE FUNCTION audit.test_fail_resend()`,
      );
      await expectSqlState(resend(b.admin, b.late), 'XX000');
    } finally {
      await owner.query('ROLLBACK');
    }
    expect(await problemOf(b.admin, b.late)).toMatchObject({ problem: 'failed', attempts: 1 });
  });

  it('the reminder is timed from the real last day, not the billing date', async () => {
    const notYet = await invoiced();
    const due = await invoiced();
    await invoiceFrom(notYet.merchantId, 30, { told: 4 });
    await invoiceFrom(due.merchantId, 30, { told: 5 });
    await queueNotices();
    expect(await queuedFor(notYet.merchantId)).not.toContain('billing.invoice.due_soon');
    expect(await queuedFor(due.merchantId)).toContain('billing.invoice.due_soon');
  });

  it('shows the business the same last day the team sees', async () => {
    const b = await invoiced();
    const late = await invoiceFrom(b.merchantId, 30, { told: 2 });
    const { rows } = await owner.query(
      `SELECT last_pay_on::text FROM billing.merchant_invoices($1, 100) WHERE id = $2`,
      [b.session, late],
    );
    const expected = await one(`SELECT (util.wat_date() + 5)::text AS day`);
    expect(rows).toEqual([{ last_pay_on: expected.day }]);
    expect((await listed(b.admin, late))?.warning).toBe('shown');
  });
});

describe('where businesses pay AlphaKolect', () => {
  const words = { name: 'Synthetic AlphaKolect', bank: 'Synthetic Bank', words: 'Quote your business.' };
  const propose = async (session: string, number: string, over: Partial<typeof words> = {}) => {
    const w = { ...words, ...over };
    return (await one(`SELECT outcome, change_id FROM billing.propose_payment_account($1, $2, $3, $4, $5)`, [
      session,
      w.name,
      w.bank,
      number,
      w.words,
    ])) as { outcome: string; change_id: string | null };
  };
  const confirm = async (session: string, changeId: string) =>
    (await one(`SELECT outcome FROM billing.confirm_payment_account($1, $2)`, [session, changeId]))
      .outcome as string;
  const hide = async (session: string) =>
    (await one(`SELECT outcome FROM billing.hide_payment_account($1)`, [session])).outcome as string;
  const read = async (session: string) =>
    (await owner.query(`SELECT account_number, hidden FROM billing.current_payment_account($1)`, [session]))
      .rows;
  const pending = async (session: string) =>
    (await owner.query(`SELECT * FROM billing.proposed_payment_account($1)`, [session])).rows;
  /** Propose as one person and confirm as another. */
  async function set(first: string, second: string, number: string) {
    const made = await propose(first, number);
    expect(made.outcome).toBe('ok');
    expect(await confirm(second, made.change_id!)).toBe('ok');
  }
  const two = async () => [await platformMember('super_admin'), await platformMember('super_admin')] as const;
  const clear = async () => {
    await owner.query(`ALTER TABLE billing.payment_account_changes DISABLE TRIGGER ALL`);
    await owner.query(`DELETE FROM billing.payment_account_changes`);
    await owner.query(`ALTER TABLE billing.payment_account_changes ENABLE TRIGGER ALL`);
    await owner.query(`UPDATE billing.payment_account SET hidden = false, updated_at = NULL`);
  };
  beforeAll(() => resetOutbox(owner));
  beforeEach(clear);
  afterAll(async () => {
    await clear();
    await clearOutbox(owner);
  });

  it('shows nothing until a second person confirms the first account ever', async () => {
    const b = await invoiced();
    const [first, second] = await two();
    const made = await propose(first, '0123456789');
    expect(made.outcome).toBe('ok');
    expect(await read(b.session)).toEqual([{ account_number: null, hidden: false }]);
    expect(await confirm(first, made.change_id!)).toBe('same_person');
    expect(await read(b.session)).toEqual([{ account_number: null, hidden: false }]);
    expect(await confirm(second, made.change_id!)).toBe('ok');
    expect(await read(b.session)).toEqual([{ account_number: '0123456789', hidden: false }]);
  });

  it('keeps showing the old account until the new one is confirmed, and keeps every version', async () => {
    const b = await invoiced();
    const [first, second] = await two();
    await set(first, second, '0123456789');
    const next = await propose(first, '9876543210');
    expect(await read(b.session)).toEqual([{ account_number: '0123456789', hidden: false }]);
    expect(await pending(second)).toMatchObject([{ account_number: '9876543210', proposed_by_you: false }]);
    expect(await pending(first)).toMatchObject([{ proposed_by_you: true }]);
    // a later proposal replaces the waiting one, which can then no longer be confirmed
    const later = await propose(first, '1111111111');
    expect(await confirm(second, next.change_id!)).toBe('not_proposed');
    expect(await confirm(second, later.change_id!)).toBe('ok');
    expect(await read(b.session)).toEqual([{ account_number: '1111111111', hidden: false }]);
    const { rows } = await owner.query(
      `SELECT account_number, status FROM billing.payment_account_changes ORDER BY proposed_at, id`,
    );
    expect(rows).toEqual([
      { account_number: '0123456789', status: 'confirmed' },
      { account_number: '9876543210', status: 'replaced' },
      { account_number: '1111111111', status: 'confirmed' },
    ]);
    await expectSqlState(
      owner.query(`UPDATE billing.payment_account_changes SET account_number = '2222222222'`),
      SQLSTATE.restrictViolation,
    );
    await expectSqlState(
      owner.query(`DELETE FROM billing.payment_account_changes`),
      SQLSTATE.restrictViolation,
    );
  });

  it('an explicit hide withdraws a proposal made while the account was already hidden', async () => {
    const b = await invoiced();
    const [first, second] = await two();
    await set(first, second, '0123456789');
    expect(await hide(first)).toBe('ok');
    const later = await propose(second, '9876543210');
    expect(await hide(first)).toBe('ok');
    expect(await pending(first)).toEqual([]);
    expect(await confirm(first, later.change_id!)).toBe('not_proposed');
    expect(await read(b.session)).toEqual([{ account_number: null, hidden: true }]);
    expect(
      (
        await one(
          `SELECT summary->>'withdrawnChangeId' AS withdrawn FROM audit.audit_events
            WHERE action = 'billing.payment_account_hidden' ORDER BY id DESC LIMIT 1`,
        )
      ).withdrawn,
    ).toBe(later.change_id);
  });

  it('cannot be confirmed once its proposer may no longer propose', async () => {
    const b = await invoiced();
    const confirmer = await platformMember('super_admin');
    const proposer = await platformMember('support', ['platform.billing.account']);
    const made = await propose(proposer, '0123456789');
    expect(made.outcome).toBe('ok');
    await owner.query(
      `DELETE FROM identity.platform_membership_grants g USING identity.sessions s
        WHERE s.id = $1 AND g.platform_membership_id = s.platform_membership_id`,
      [proposer],
    );
    expect(await confirm(confirmer, made.change_id!)).toBe('proposer_lapsed');
    expect(await read(b.session)).toEqual([{ account_number: null, hidden: false }]);
    // it still waits, to be replaced or hidden
    expect(await pending(confirmer)).toMatchObject([{ account_number: '0123456789' }]);
  });

  it('is hidden at once by any one of them, and the waiting proposal goes with it', async () => {
    const b = await invoiced();
    const [first, second] = await two();
    await set(first, second, '0123456789');
    const waiting = await propose(second, '9876543210');
    expect(await hide(first)).toBe('ok');
    expect(await read(b.session)).toEqual([{ account_number: null, hidden: true }]);
    expect(await pending(first)).toEqual([]);
    expect(await confirm(first, waiting.change_id!)).toBe('not_proposed');
    expect(await hide(first)).toBe('ok');
    // shown again only by a proposal and a second person, the same account included
    await set(first, second, '0123456789');
    expect(await read(b.session)).toEqual([{ account_number: '0123456789', hidden: false }]);
  });

  it('[coverage billing.payment_account_proposed/success] records each step, with the old details', async () => {
    const [first, second] = await two();
    const recorded = async (action: string) =>
      (
        await owner.query(
          `SELECT summary FROM audit.audit_events WHERE action = $1 AND outcome = 'success'
            ORDER BY occurred_at DESC, id DESC LIMIT 1`,
          [action],
        )
      ).rows[0]?.summary as Record<string, string | null>;
    await set(first, second, '0123456789');
    expect(await recorded('billing.payment_account_proposed')).toMatchObject({ accountNumber: '0123456789' });
    expect(await recorded('billing.payment_account_confirmed')).toMatchObject({
      accountNumber: '0123456789',
      oldAccountNumber: null,
    });
    await set(first, second, '9876543210');
    expect(await recorded('billing.payment_account_confirmed')).toMatchObject({
      accountNumber: '9876543210',
      oldAccountNumber: '0123456789',
    });
    expect(await hide(second)).toBe('ok');
    expect(await recorded('billing.payment_account_hidden')).toMatchObject({ accountNumber: '9876543210' });
  });

  it('tells those with a billing permission of each proposal, confirmation and hiding', async () => {
    const [first, second] = await two();
    const count = async () =>
      (
        await owner.query(
          `SELECT event_name, count(*)::int AS n FROM jobs.outbox_events
            WHERE event_name LIKE 'billing.account.%' AND merchant_id IS NULL GROUP BY 1 ORDER BY 1`,
        )
      ).rows;
    await owner.query(`DELETE FROM jobs.outbox_events WHERE event_name LIKE 'billing.account.%'`);
    await set(first, second, '0123456789');
    await hide(first);
    expect(await count()).toEqual([
      { event_name: 'billing.account.confirmed', n: 1 },
      { event_name: 'billing.account.hidden', n: 1 },
      { event_name: 'billing.account.proposed', n: 1 },
    ]);
  });

  it('is changed only with its own permission, and only with a whole account', async () => {
    const b = await invoiced();
    const billing = await platformMember('support', ['platform.billing.read', 'platform.billing.manage']);
    const keeper = await platformMember('support', ['platform.billing.account']);
    const [first] = await two();
    expect((await propose(billing, '0123456789')).outcome).toBe('forbidden');
    expect((await propose(b.session, '0123456789')).outcome).toBe('forbidden');
    const made = await propose(keeper, '0123456789');
    expect(made.outcome).toBe('ok');
    expect(await confirm(billing, made.change_id!)).toBe('forbidden');
    expect(await hide(billing)).toBe('forbidden');
    expect(await confirm(first, made.change_id!)).toBe('ok');
    for (const [number, over] of [
      ['123', {}],
      ['01234-6789', {}],
      ['0123456789', { name: ' ' }],
      ['0123456789', { bank: '' }],
      ['0123456789', { words: 'x'.repeat(501) }],
    ] as const)
      expect((await propose(keeper, number, over)).outcome).toBe('invalid');
    expect((await propose(keeper, '0123456789')).outcome).toBe('unchanged');
  });

  it('is read by those who may see the subscription, restricted or not, and by no one else', async () => {
    const b = await invoiced();
    const reader = await member(b, 'staff', ['merchant.subscription.read']);
    const other = await member(b, 'staff');
    const agent = await member(b, 'agent');
    const [first, second] = await two();
    await set(first, second, '0123456789');
    await invoiceFrom(b.merchantId, 8);
    await restrictOverdue();
    for (const session of [b.session, reader.session, first])
      expect(await read(session)).toEqual([{ account_number: '0123456789', hidden: false }]);
    for (const session of [other.session, agent.session]) expect(await read(session)).toEqual([]);
    expect(await pending(b.session)).toEqual([]);
  });

  it("[coverage billing.payment_account_confirmed/success] with that pair's insert failing, nothing changes", async () => {
    const b = await invoiced();
    const [first, second] = await two();
    const made = await propose(first, '0123456789');
    await owner.query('BEGIN');
    try {
      // A test-only trigger, created and dropped inside this transaction.
      await owner.query(
        `CREATE FUNCTION audit.test_fail_account() RETURNS trigger LANGUAGE plpgsql AS $fn$
         BEGIN
           IF NEW.action = 'billing.payment_account_confirmed' THEN
             RAISE EXCEPTION 'injected audit storage failure' USING ERRCODE = 'XX000';
           END IF;
           RETURN NEW;
         END $fn$`,
      );
      await owner.query(
        `CREATE TRIGGER test_fail_account BEFORE INSERT ON audit.audit_events
           FOR EACH ROW EXECUTE FUNCTION audit.test_fail_account()`,
      );
      await expectSqlState(confirm(second, made.change_id!), 'XX000');
    } finally {
      await owner.query('ROLLBACK');
    }
    expect(await read(b.session)).toEqual([{ account_number: null, hidden: false }]);
  });

  it('[coverage billing.payment_account_hidden/success] is hidden even while the relay is held', async () => {
    const [first, second] = await two();
    await set(first, second, '0123456789');
    await hold(owner);
    try {
      expect(await hide(first)).toBe('ok');
    } finally {
      await release(owner);
    }
  });
});

/** Run one scheduled task as the scheduler does; returns what it processed. */
async function runTask(task: string) {
  const jobs = await connectAs('core_jobs');
  try {
    await owner.query(`UPDATE jobs.schedules SET next_run_at = now() + interval '1 day' WHERE task <> $1`, [
      task,
    ]);
    await owner.query(
      `UPDATE jobs.schedules SET next_run_at = now(), lease_until = NULL, lease_token = NULL WHERE task = $1`,
      [task],
    );
    const {
      rows: [claimed],
    } = await jobs.query(`SELECT * FROM jobs.claim_schedule(60)`);
    expect(claimed.task).toBe(task);
    const {
      rows: [run],
    } = await jobs.query(`SELECT * FROM jobs.run_scheduled_task($1, $2, 5000)`, [task, claimed.lease_token]);
    return run.processed as number;
  } finally {
    await jobs.end();
  }
}
const billedOf = async (merchantId: string) =>
  (
    await owner.query(
      `SELECT billing_on::text AS billing_on, amount_minor::text AS amount, agents_counted AS agents
         FROM billing.invoices WHERE merchant_id = $1 ORDER BY billing_on`,
      [merchantId],
    )
  ).rows;

describe('a date that waited for a price is not lost', () => {
  const waitingFor = async (admin: string, merchantId: string) =>
    (
      await app.query(
        `SELECT merchant_id, billing_on::text AS billing_on FROM billing.platform_list_unbilled($1, 100)`,
        [admin],
      )
    ).rows.filter((r) => r.merchant_id === merchantId);

  it('is billed once a price is set, by the agents it had, and is listed no longer', async () => {
    const admin = await platformMember('super_admin');
    const b = await business(100);
    await activeAgents(b, 21, 7);
    await overdue(admin, b.merchantId, 5);
    await issue(admin);
    expect(await billedOf(b.merchantId)).toEqual([]);
    expect(await waitingFor(admin, b.merchantId)).toEqual([
      { merchant_id: b.merchantId, billing_on: await plus(-5) },
    ]);
    expect(await setPrice(admin, b.merchantId, 9000000)).toBe('ok');
    expect(await issue(admin)).toMatchObject({ outcome: 'ok' });
    const billed = [{ billing_on: await plus(-5), amount: '9000000', agents: 21 }];
    expect(await billedOf(b.merchantId)).toEqual(billed);
    expect(await waitingFor(admin, b.merchantId)).toEqual([]);
    expect((await subscriptionOf(b.merchantId))!.status).toBe('active');
    await issue(admin);
    expect(await billedOf(b.merchantId)).toEqual(billed);
    // the history still says it waited
    expect(await periodsOf(b.merchantId)).toMatchObject([{ outcome: 'unbilled', reason: 'awaiting_price' }]);
  });

  describe('when it is billed long after its date', () => {
    beforeAll(() => resetOutbox(owner));
    afterAll(() => clearOutbox(owner));

    it('is not overdue at birth: seven days run from when the owner is shown it', async () => {
      const admin = await platformMember('super_admin');
      const b = await business(100);
      await activeAgents(b, 21, 40);
      await overdue(admin, b.merchantId, 20);
      await issue(admin);
      expect(await setPrice(admin, b.merchantId, 9000000)).toBe('ok');
      await issue(admin);
      const [invoice] = (
        await owner.query(
          `SELECT id, billing_on::text AS billing_on FROM billing.invoices WHERE merchant_id = $1`,
          [b.merchantId],
        )
      ).rows as { id: string; billing_on: string }[];
      expect(invoice!.billing_on).toBe(await plus(-20));
      const daysLeft = async () =>
        (await one(`SELECT billing.last_day_to_pay($1) - util.wat_date() AS days`, [invoice!.id])).days as
          number | null;
      // not told of yet: no last day, and nothing is restricted
      expect(await daysLeft()).toBeNull();
      await restrictOverdue();
      expect(await statusOf(b.merchantId)).toBe('active');
      await queueNotices();
      await relayQueued();
      await queueNotices();
      expect(await daysLeft()).toBe(7);
      await restrictOverdue();
      expect(await statusOf(b.merchantId)).toBe('active');
    });
  });
});

describe('issuing by itself', () => {
  const ISSUE = 'billing.issue_due';
  const automatic = async (session: string, enabled: boolean) =>
    (await one(`SELECT outcome FROM billing.set_automatic_issuing($1, $2)`, [session, enabled]))
      .outcome as string;
  const off = () => owner.query(`UPDATE billing.automatic_issuing SET enabled = false, updated_at = NULL`);
  beforeAll(off);
  afterAll(off);
  /** A business whose first billing date passed five days ago. */
  async function due() {
    const admin = await platformMember('super_admin');
    const b = await business(100);
    await overdue(admin, b.merchantId, 5);
    return { ...b, admin };
  }

  it('does nothing while switched off, which is how it starts', async () => {
    const b = await due();
    await runTask(ISSUE);
    expect(await billedOf(b.merchantId)).toEqual([]);
    const { rows } = await owner.query(`SELECT enabled FROM billing.automatic_issuing_state($1)`, [b.admin]);
    expect(rows).toEqual([{ enabled: false }]);
  });

  it('[coverage billing.automatic_issuing_set/success] switched on, issues what is due and names nobody', async () => {
    const b = await due();
    expect(await automatic(b.admin, true)).toBe('ok');
    await runTask(ISSUE);
    expect(await billedOf(b.merchantId)).toMatchObject([{ billing_on: await plus(-5) }]);
    const { rows } = await owner.query(
      `SELECT actor_identity_id, actor_audience FROM audit.audit_events
        WHERE merchant_id = $1 AND action = 'billing.invoice_issued'`,
      [b.merchantId],
    );
    expect(rows).toEqual([{ actor_identity_id: null, actor_audience: null }]);
    await runTask(ISSUE);
    expect(await billedOf(b.merchantId)).toHaveLength(1);
    const changed = await one(
      `SELECT summary FROM audit.audit_events WHERE action = 'billing.automatic_issuing_set'
        ORDER BY occurred_at DESC, id DESC LIMIT 1`,
    );
    expect(changed.summary).toEqual({ enabled: true });
  });

  it('gives one invoice when the button is pressed while the run is under way', async () => {
    const b = await due();
    expect(await automatic(b.admin, true)).toBe('ok');
    const run = await connectAs('migrator');
    const button = await connectAs('app');
    try {
      await run.query('BEGIN');
      await run.query(`SELECT billing.issue_due(5000)`);
      const { pid } = (await button.query(`SELECT pg_backend_pid() AS pid`)).rows[0];
      const pressed = button.query(`SELECT outcome FROM billing.issue_invoices($1)`, [b.admin]);
      expect(await waits(pid as number)).toBe(true);
      await run.query('COMMIT');
      expect((await pressed).rows[0].outcome).toBe('ok');
    } finally {
      await run.end();
      await button.end();
    }
    expect(await billedOf(b.merchantId)).toHaveLength(1);
  });

  it('gives one invoice when the run starts while the button is working', async () => {
    const b = await due();
    expect(await automatic(b.admin, true)).toBe('ok');
    const button = await connectAs('app');
    try {
      await button.query('BEGIN');
      await button.query(`SELECT outcome FROM billing.issue_invoices($1)`, [b.admin]);
      await runTask(ISSUE);
      await button.query('COMMIT');
    } finally {
      await button.end();
    }
    expect(await billedOf(b.merchantId)).toHaveLength(1);
    await runTask(ISSUE);
    expect(await billedOf(b.merchantId)).toHaveLength(1);
  });

  it('bills the others while one subscription is held', async () => {
    const held = await due();
    const free = await due();
    expect(await automatic(held.admin, true)).toBe('ok');
    const holder = await connectAs('migrator');
    try {
      await holder.query('BEGIN');
      await holder.query(`SELECT 1 FROM billing.subscriptions WHERE merchant_id = $1 FOR UPDATE`, [
        held.merchantId,
      ]);
      await runTask(ISSUE);
      expect(await billedOf(free.merchantId)).toHaveLength(1);
      expect(await billedOf(held.merchantId)).toEqual([]);
      await holder.query('ROLLBACK');
    } finally {
      await holder.end();
    }
  });

  it('can be switched off while a run is under way: that run finishes, and the next does nothing', async () => {
    const b = await due();
    expect(await automatic(b.admin, true)).toBe('ok');
    const run = await connectAs('migrator');
    try {
      await run.query('BEGIN');
      await run.query(`SELECT billing.issue_due(5000)`);
      // the switch does not wait for the run
      expect(await automatic(b.admin, false)).toBe('ok');
      await run.query('COMMIT');
    } finally {
      await run.end();
    }
    expect(await billedOf(b.merchantId)).toHaveLength(1);
    const after = await due();
    await runTask(ISSUE);
    expect(await billedOf(after.merchantId)).toEqual([]);
  });

  it('passes over a subscription somebody holds, and takes it the next time', async () => {
    const b = await due();
    expect(await automatic(b.admin, true)).toBe('ok');
    const holder = await connectAs('migrator');
    try {
      await holder.query('BEGIN');
      await holder.query(`SELECT 1 FROM billing.subscriptions WHERE merchant_id = $1 FOR UPDATE`, [
        b.merchantId,
      ]);
      await runTask(ISSUE);
      expect(await billedOf(b.merchantId)).toEqual([]);
      await holder.query('ROLLBACK');
    } finally {
      await holder.end();
    }
    await runTask(ISSUE);
    expect(await billedOf(b.merchantId)).toHaveLength(1);
  });

  it('lets no date that cannot be priced hold the others back, even one business a run', async () => {
    const admin = await platformMember('super_admin');
    expect(await automatic(admin, true)).toBe('ok');
    await runTask(ISSUE); // whatever earlier tests left due
    // made first, so first by id: a custom price, and a waiting date no price covers for its agents
    const stuck = await business(100);
    expect(await start(admin, stuck.merchantId)).toBe('ok');
    await owner.query(
      `UPDATE billing.subscriptions SET next_invoice_on = '2099-01-01' WHERE merchant_id = $1`,
      [stuck.merchantId],
    );
    expect(await setPrice(admin, stuck.merchantId, 9000000)).toBe('ok');
    await owner.query(
      `INSERT INTO billing.periods (merchant_id, subscription_id, billing_on, outcome, reason, decided_as_of)
       SELECT merchant_id, id, '2025-01-01', 'unbilled', 'awaiting_price', now()
         FROM billing.subscriptions WHERE merchant_id = $1`,
      [stuck.merchantId],
    );
    const next = await business(100);
    await overdue(admin, next.merchantId, 5);
    expect((await one(`SELECT billing.issue_due(1) AS n`)).n).toBe(1);
    expect(await billedOf(next.merchantId)).toHaveLength(1);
    expect(await billedOf(stuck.merchantId)).toEqual([]);
  });

  it('is switched only by those who may issue', async () => {
    const b = await due();
    const reader = await platformMember('support', ['platform.billing.read']);
    expect(await automatic(reader, true)).toBe('forbidden');
    expect(await automatic(b.session, true)).toBe('forbidden');
    const state = async (session: string) =>
      (await owner.query(`SELECT enabled FROM billing.automatic_issuing_state($1)`, [session])).rows;
    expect(await state(reader)).toHaveLength(1);
    expect(await state(b.session)).toEqual([]);
  });

  it("[coverage billing.automatic_issuing_set/success] with that pair's insert failing, nothing changes", async () => {
    const b = await due();
    expect(await automatic(b.admin, false)).toBe('ok');
    await owner.query('BEGIN');
    try {
      // A test-only trigger, created and dropped inside this transaction.
      await owner.query(
        `CREATE FUNCTION audit.test_fail_switch() RETURNS trigger LANGUAGE plpgsql AS $fn$
         BEGIN
           IF NEW.action = 'billing.automatic_issuing_set' THEN
             RAISE EXCEPTION 'injected audit storage failure' USING ERRCODE = 'XX000';
           END IF;
           RETURN NEW;
         END $fn$`,
      );
      await owner.query(
        `CREATE TRIGGER test_fail_switch BEFORE INSERT ON audit.audit_events
           FOR EACH ROW EXECUTE FUNCTION audit.test_fail_switch()`,
      );
      await expectSqlState(automatic(b.admin, true), 'XX000');
    } finally {
      await owner.query('ROLLBACK');
    }
    const { rows } = await owner.query(`SELECT enabled FROM billing.automatic_issuing`);
    expect(rows).toEqual([{ enabled: false }]);
  });
});

describe('what the business and the team are told about money and price', () => {
  beforeAll(() => resetOutbox(owner));
  afterAll(() => clearOutbox(owner));

  /** The events queued under this kind for this subject, with whose they are. */
  const eventsOf = async (kind: string, subject: string) =>
    (
      await owner.query(`SELECT event_name, merchant_id FROM jobs.outbox_events WHERE subject_ref = $1`, [
        `billing:${kind}:${subject}`,
      ])
    ).rows;
  const nameUuid = async (words: string) => (await one(`SELECT md5($1)::uuid AS id`, [words])).id as string;

  it('a waiting payment, to the team, with no business on the event', async () => {
    const b = await invoiced();
    const { id } = await submit(b.session, b.invoiceId);
    await queueNotices();
    await queueNotices();
    expect(await eventsOf('payment_submitted', id!)).toEqual([
      { event_name: 'billing.payment.submitted', merchant_id: null },
    ]);
  });

  it('a payment confirmed or rejected, to the business, once', async () => {
    const b = await invoiced();
    const first = (await submit(b.session, b.invoiceId)).id!;
    expect(await decide(b.admin, first, 'rejected', 'Not received')).toBe('ok');
    await queueNotices();
    const second = (await submit(b.session, b.invoiceId)).id!;
    expect(await decide(b.admin, second, 'confirmed')).toBe('ok');
    await queueNotices();
    await queueNotices();
    expect(await eventsOf('payment_rejected', first)).toEqual([
      { event_name: 'billing.payment.rejected', merchant_id: b.merchantId },
    ]);
    expect(await eventsOf('payment_confirmed', second)).toEqual([
      { event_name: 'billing.payment.confirmed', merchant_id: b.merchantId },
    ]);
    // a payment decided before the sweep reached it is not announced as waiting
    expect(await eventsOf('payment_submitted', second)).toEqual([]);
  });

  it('the coming charge, once for each date, in the seven days before it', async () => {
    const b = await invoiced();
    const due = async (days: number) => {
      await owner.query(
        `UPDATE billing.subscriptions SET next_invoice_on = util.wat_date() + $2::int WHERE merchant_id = $1`,
        [b.merchantId, days],
      );
      await queueNotices();
      return (
        await one(
          `SELECT md5(id::text || ':' || next_invoice_on::text)::uuid AS subject FROM billing.subscriptions
            WHERE merchant_id = $1`,
          [b.merchantId],
        )
      ).subject as string;
    };
    expect(await eventsOf('charge_coming', await due(8))).toEqual([]);
    const soon = await due(7);
    await queueNotices();
    expect(await eventsOf('charge_coming', soon)).toEqual([
      { event_name: 'billing.charge.coming', merchant_id: b.merchantId },
    ]);
    expect(await eventsOf('charge_coming', await due(1))).toHaveLength(1);
  });

  it('no coming charge while the business is deactivated, and one once it is back in time', async () => {
    const b = await invoiced();
    expect(await lifecycle(b.admin, b.merchantId, 'deactivate')).toBe('ok');
    await owner.query(
      `UPDATE billing.subscriptions SET next_invoice_on = util.wat_date() + 5 WHERE merchant_id = $1`,
      [b.merchantId],
    );
    const { subject } = await one(
      `SELECT md5(id::text || ':' || next_invoice_on::text)::uuid AS subject FROM billing.subscriptions
        WHERE merchant_id = $1`,
      [b.merchantId],
    );
    await queueNotices();
    expect(await eventsOf('charge_coming', subject as string)).toEqual([]);
    expect(await lifecycle(b.admin, b.merchantId, 'reactivate')).toBe('ok');
    await queueNotices();
    await queueNotices();
    expect(await eventsOf('charge_coming', subject as string)).toEqual([
      { event_name: 'billing.charge.coming', merchant_id: b.merchantId },
    ]);
  });

  it('a price change when it is set, to those it can reach', async () => {
    const b = await invoiced();
    expect(await setPrice(b.admin, b.merchantId, 9000000)).toBe('ok');
    const custom = (
      await one(`SELECT id FROM billing.custom_prices WHERE merchant_id = $1 ORDER BY set_at DESC LIMIT 1`, [
        b.merchantId,
      ])
    ).id as string;
    const subscription = (
      await one(`SELECT id FROM billing.subscriptions WHERE merchant_id = $1`, [b.merchantId])
    ).id as string;
    // a band price set after the business subscribed, and one from before it
    const plan = async (daysAgo: number, months: number) =>
      (
        await one(
          `INSERT INTO billing.plans (min_agents, max_agents, price_minor, effective_from, created_at)
           VALUES (1, 3, 600000, util.wat_date() + $2::int, now() - make_interval(days => $1)) RETURNING id`,
          [daysAgo, 40 + months],
        )
      ).id as string;
    const newer = await plan(0, 1);
    const older = await plan(30, 2);
    try {
      await queueNotices();
      await queueNotices();
      expect(await eventsOf('price_changed', custom)).toEqual([
        { event_name: 'billing.price.changed', merchant_id: b.merchantId },
      ]);
      expect(await eventsOf('price_changed', await nameUuid(`${newer}:${subscription}`))).toHaveLength(1);
      expect(await eventsOf('price_changed', await nameUuid(`${older}:${subscription}`))).toEqual([]);
    } finally {
      // these prices are not for other tests
      await owner.query(`ALTER TABLE billing.plans DISABLE TRIGGER ALL`);
      await owner.query(`DELETE FROM billing.plans WHERE id = ANY ($1)`, [[newer, older]]);
      await owner.query(`ALTER TABLE billing.plans ENABLE TRIGGER ALL`);
    }
  });

  it('a band’s price only to the businesses that have that many agents today', async () => {
    const inside = await invoiced();
    await activeAgents(inside, 5);
    const outside = await invoiced();
    const plan = (
      await one(`SELECT id FROM billing.create_price($1, 5, 6, 600000, $2)`, [inside.admin, await plus(4000)])
    ).id as string;
    const toldOf = async (merchantId: string) => {
      const { id } = await one(`SELECT id FROM billing.subscriptions WHERE merchant_id = $1`, [merchantId]);
      return eventsOf('price_changed', await nameUuid(`${plan}:${id as string}`));
    };
    try {
      await queueNotices();
      expect(await toldOf(inside.merchantId)).toHaveLength(1);
      expect(await toldOf(outside.merchantId)).toEqual([]);
      // a business that grows into the band later is not told of an old change as if it were new
      await activeAgents(outside, 5);
      await queueNotices();
      expect(await toldOf(outside.merchantId)).toEqual([]);
    } finally {
      await owner.query(`ALTER TABLE billing.plans DISABLE TRIGGER ALL`);
      await owner.query(`DELETE FROM billing.plans WHERE id = $1`, [plan]);
      await owner.query(`ALTER TABLE billing.plans ENABLE TRIGGER ALL`);
    }
  });

  it('what will be charged, shown to those who see the subscription', async () => {
    const b = await invoiced();
    const none = await member(b, 'staff');
    const charge = async (session: string) =>
      (await owner.query(`SELECT * FROM billing.merchant_next_charge($1)`, [session])).rows;
    expect(await charge(b.session)).toMatchObject([{ agents: 0, expected_minor: '500000' }]);
    await activeAgents(b, 4);
    expect(await charge(b.session)).toMatchObject([{ agents: 4, expected_minor: '1000000' }]);
    expect(await charge(none.session)).toEqual([]);
    const { rows } = await owner.query(`SELECT * FROM billing.merchant_plans($1)`, [b.session]);
    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect((await owner.query(`SELECT * FROM billing.merchant_plans($1)`, [none.session])).rows).toEqual([]);
  });
});

describe('invoice numbers and the document a business prints', () => {
  const lastNumber = async () =>
    Number((await one(`SELECT last_number FROM billing.invoice_counter`)).last_number);
  const numberOf = async (merchantId: string) =>
    (
      await owner.query(
        `SELECT number::int FROM billing.invoices WHERE merchant_id = $1 ORDER BY billing_on`,
        [merchantId],
      )
    ).rows.map((r) => r.number as number);
  /** Two businesses whose first billing date passed five days ago. */
  async function twoDue() {
    const admin = await platformMember('super_admin');
    const [first, second] = [await business(100), await business(100)];
    await overdue(admin, first.merchantId, 5);
    await overdue(admin, second.merchantId, 5);
    return { admin, first, second };
  }
  const document = async (session: string, invoiceId: string) =>
    (await owner.query(`SELECT * FROM billing.merchant_invoice($1, $2)`, [session, invoiceId])).rows;

  it('run on from the last one, in one run and across the button and the scheduler', async () => {
    await issue((await platformMember('super_admin')) as string);
    const before = await lastNumber();
    const { admin, first, second } = await twoDue();
    await issue(admin);
    const given = [...(await numberOf(first.merchantId)), ...(await numberOf(second.merchantId))].sort(
      (a, b) => a - b,
    );
    expect(given).toEqual([before + 1, before + 2]);
    const third = await business(100);
    await overdue(admin, third.merchantId, 5);
    await owner.query(`UPDATE billing.automatic_issuing SET enabled = true`);
    try {
      await runTask('billing.issue_due');
    } finally {
      await owner.query(`UPDATE billing.automatic_issuing SET enabled = false`);
    }
    expect(await numberOf(third.merchantId)).toEqual([before + 3]);
    expect(await lastNumber()).toBe(before + 3);
  });

  it('leave no gap when a run is undone', async () => {
    const { admin, first } = await twoDue();
    const before = await lastNumber();
    await owner.query('BEGIN');
    await owner.query(`SELECT * FROM billing.issue_invoices($1)`, [admin]);
    await owner.query('ROLLBACK');
    expect(await lastNumber()).toBe(before);
    expect(await numberOf(first.merchantId)).toEqual([]);
    await issue(admin);
    expect(Math.min(...(await numberOf(first.merchantId)))).toBeGreaterThan(before);
    const { rows } = await owner.query(
      `SELECT count(*)::int AS n, (max(number) - min(number) + 1)::int AS span
         FROM billing.invoices WHERE number > $1`,
      [before],
    );
    expect(rows[0].n).toBe(rows[0].span);
  });

  /** Every number given after `before` is one of an unbroken, unrepeated run. */
  async function unbroken(before: number) {
    const row = await one(
      `SELECT count(*)::int AS n, count(DISTINCT number)::int AS different,
              (max(number) - min(number) + 1)::int AS span, min(number)::int AS first
         FROM billing.invoices WHERE number > $1`,
      [before],
    );
    expect(row).toEqual({ n: row.n, different: row.n, span: row.n, first: before + 1 });
    return row.n as number;
  }
  const switched = (on: boolean) => owner.query(`UPDATE billing.automatic_issuing SET enabled = $1`, [on]);
  const scheduled = async () => (await one(`SELECT billing.issue_due(5000) AS n`)).n as number;

  it('are not repeated or skipped when the run starts while the button holds the counter', async () => {
    const { admin, first } = await twoDue();
    const before = await lastNumber();
    await switched(true);
    const button = await connectAs('app');
    try {
      await button.query('BEGIN');
      await button.query(`SELECT outcome FROM billing.issue_invoices($1)`, [admin]);
      // due only now: the run finds it, cannot have the counter, and leaves it
      const late = await business(100);
      await overdue((await platformMember('super_admin')) as string, late.merchantId, 5);
      expect(await scheduled()).toBe(0);
      expect(await numberOf(late.merchantId)).toEqual([]);
      await button.query('COMMIT');
      await scheduled();
      expect(await numberOf(late.merchantId)).toHaveLength(1);
    } finally {
      await button.end();
      await switched(false);
    }
    expect(await numberOf(first.merchantId)).toHaveLength(1);
    expect(await unbroken(before)).toBeGreaterThanOrEqual(3);
  });

  it('are not repeated or skipped when the button is pressed while the run holds the counter', async () => {
    const { admin } = await twoDue();
    const before = await lastNumber();
    await switched(true);
    const run = await connectAs('migrator');
    const button = await connectAs('app');
    try {
      await run.query('BEGIN');
      await run.query(`SELECT billing.issue_due(5000)`);
      const late = await business(100);
      await overdue((await platformMember('super_admin')) as string, late.merchantId, 5);
      const { pid } = (await button.query(`SELECT pg_backend_pid() AS pid`)).rows[0];
      const pressed = button.query(`SELECT outcome FROM billing.issue_invoices($1)`, [admin]);
      expect(await waits(pid as number)).toBe(true);
      await run.query('COMMIT');
      expect((await pressed).rows[0].outcome).toBe('ok');
      expect(await numberOf(late.merchantId)).toHaveLength(1);
    } finally {
      await run.end();
      await button.end();
      await switched(false);
    }
    expect(await unbroken(before)).toBeGreaterThanOrEqual(3);
  });

  it('stay with a cancelled invoice, and are not given again', async () => {
    const b = await invoiced();
    const [given] = await numberOf(b.merchantId);
    const { id } = await askToCancel(b.admin, b.invoiceId);
    expect(await decideCancel((await platformMember('super_admin')) as string, id!, 'confirmed')).toBe('ok');
    expect(
      await one(`SELECT status, number::int AS number FROM billing.invoices WHERE id = $1`, [b.invoiceId]),
    ).toEqual({ status: 'void', number: given });
    const { admin, first } = await twoDue();
    await issue(admin);
    expect((await numberOf(first.merchantId))[0]).toBeGreaterThan(given!);
  });

  it('do not change once given', async () => {
    const { admin, first } = await twoDue();
    await issue(admin);
    await expectSqlState(
      owner.query(`UPDATE billing.invoices SET number = number + 1000000 WHERE merchant_id = $1`, [
        first.merchantId,
      ]),
      SQLSTATE.restrictViolation,
    );
  });

  it('is printed by the business, with a receipt only once a payment is confirmed', async () => {
    const b = await invoiced();
    const other = await invoiced();
    const none = await member(b, 'staff');
    expect(await document(b.session, b.invoiceId)).toMatchObject([
      { number: expect.anything(), status: 'issued', confirmed_on: null, paid_reference: null },
    ]);
    const { id } = await submit(b.session, b.invoiceId, { ref: 'RECEIPT-1' });
    expect((await document(b.session, b.invoiceId))[0]).toMatchObject({ paid_reference: null });
    expect(await decide(b.admin, id!, 'confirmed')).toBe('ok');
    expect((await document(b.session, b.invoiceId))[0]).toMatchObject({
      status: 'paid',
      paid_method: 'bank_transfer',
      paid_reference: 'RECEIPT-1',
      confirmed_on: expect.any(Date),
    });
    expect(await document(other.session, b.invoiceId)).toEqual([]);
    expect(await document(none.session, b.invoiceId)).toEqual([]);
  });
});

// Last in the file: it leaves 1,000 businesses behind, which would crowd the first page of every list above.
describe('the notice sweep at size', () => {
  beforeAll(() => resetOutbox(owner));
  afterAll(() => clearOutbox(owner));

  it('queues the notices of 1,000 businesses with an invoice each, and says how long it took', async () => {
    const admin = await platformMember('super_admin');
    await queueNotices(); // whatever earlier suites left
    const ids = (
      await app.query(
        `SELECT s.merchant_id FROM generate_series(1, 1000) AS i
          CROSS JOIN LATERAL identity.signup_merchant_owner($1 || i || '@example.test', $2, 'Sweep ' || i) AS s`,
        [`sweep-${hash().slice(0, 12)}-`, ARGON],
      )
    ).rows.map((r) => r.merchant_id as string);
    await owner.query(
      `INSERT INTO billing.subscriptions (merchant_id, status, trial_ends_on, anchor_day, next_invoice_on)
       SELECT id, 'active', '2026-01-01', 1, '2099-01-01' FROM unnest($1::uuid[]) AS id`,
      [ids],
    );
    await owner.query(
      `INSERT INTO billing.invoices
         (merchant_id, subscription_id, billing_on, period_end, agents_counted, amount_minor)
       SELECT s.merchant_id, s.id, util.wat_date() - 1, util.wat_date() + 26, 0, 500000
         FROM billing.subscriptions s WHERE s.merchant_id = ANY ($1::uuid[])`,
      [ids],
    );
    // all four bands repriced after they subscribed: the sweep reads every price against every subscription
    const plans: string[] = [];
    const priced = Date.now();
    for (const [min, max] of [
      [1, 5],
      [6, 10],
      [11, 15],
      [16, 20],
    ]) {
      const { id } = await one(`SELECT id FROM billing.create_price($1, $2, $3, 600000, $4)`, [
        admin,
        min,
        max,
        await plus(5000),
      ]);
      plans.push(id as string);
    }
    const pricing = Date.now() - priced;
    try {
      // one call a transaction, as the jobs worker makes them
      const started = Date.now();
      let queued = 0;
      while (((await one(`SELECT billing.queue_next_notice() AS n`)).n as number) > 0) queued += 1;
      const took = Date.now() - started;
      // into the run's log, where the figure is read from
      process.stdout.write(
        `NOTICE SWEEP: 1,000 businesses, 1,000 invoices: ${queued} notices in ${took} ms (${(took / queued).toFixed(1)} ms each); setting four prices took ${pricing} ms\n`,
      );
      // an invoice and a price change each, and nothing for the bands they are not in
      expect(queued).toBeGreaterThanOrEqual(2000);
      expect(queued).toBeLessThan(3000);
    } finally {
      await owner.query(`ALTER TABLE billing.plans DISABLE TRIGGER ALL`);
      await owner.query(`DELETE FROM billing.plans WHERE id = ANY ($1)`, [plans]);
      await owner.query(`ALTER TABLE billing.plans ENABLE TRIGGER ALL`);
    }
  }, 1_800_000);
});
