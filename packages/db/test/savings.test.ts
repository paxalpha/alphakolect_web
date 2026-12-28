import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectAs, expectSqlState, SQLSTATE } from './support/db.js';
import { giveSecondFactor } from './support/second-factor.js';

// Savings (P8; docs/architecture/P8_IMPLEMENTATION_PLAN.md; the owner's answers of 2026-10-25,
// docs/business/P8_OWNER_SAVINGS.md): packages with one fee rule, enrolment, cash collections by the customer's agent
// (BR-3, D1), remittances and their fees (BR-5.3, 5.5, 5.6, 6.1, 6.2), 31-day cycles (BR-5.2), cancellation (Q6),
// withdrawals and target savings (BR-7.1–7.4, Q9), the reads and TA-14. Commands and reads are called as the API calls
// them (alphakolect_app); effects are read as the table owner. The races are in savings-races.test.ts.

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
const phone = () => `080${String(randomBytes(4).readUInt32BE(0) % 100_000_000).padStart(8, '0')}`;
const key = () => `k-${randomBytes(8).toString('hex')}`;
const one = async (sql: string, params: unknown[] = []) => (await owner.query(sql, params)).rows[0];
const call = async (sql: string, params: unknown[]) => (await app.query(sql, params)).rows[0];

async function session(identityId: string, audience: string, membershipId: string) {
  if (audience === 'merchant') await giveSecondFactor(identityId);
  const { rows } = await app.query(
    `SELECT * FROM identity.create_session($1, $2, $3, 'full', $4, 86400, 1209600, NULL, NULL)`,
    [identityId, audience, membershipId, hash()],
  );
  return rows[0].session_id as string;
}

/** An active business with an owner session and two branches. */
async function business() {
  const {
    rows: [s],
  } = await app.query(`SELECT * FROM identity.signup_merchant_owner($1, $2, $3)`, [
    email('owner'),
    ARGON,
    unique('Savers'),
  ]);
  const verification = hash();
  await app.query(`SELECT identity.issue_one_time_token($1, 'email_verification', $2, 3600, NULL)`, [
    s.identity_id,
    verification,
  ]);
  await app.query(`SELECT identity.verify_email($1)`, [verification]);
  const membershipId = (
    await one(`SELECT id FROM tenancy.merchant_memberships WHERE identity_id = $1`, [s.identity_id])
  ).id as string;
  const branch = async () =>
    (
      await one(`INSERT INTO tenancy.branches (merchant_id, name) VALUES ($1, $2) RETURNING id`, [
        s.merchant_id,
        unique('Branch'),
      ])
    ).id as string;
  return {
    merchantId: s.merchant_id as string,
    name: (await one(`SELECT name FROM tenancy.merchants WHERE id = $1`, [s.merchant_id])).name as string,
    membershipId,
    branchA: await branch(),
    branchB: await branch(),
    session: await session(s.identity_id, 'merchant', membershipId),
  };
}
type Business = Awaited<ReturnType<typeof business>>;

/** A staff member (a role holding exactly `permissions`, optionally restricted to a branch) or an agent. */
async function member(
  b: Business,
  kind: 'staff' | 'agent',
  opts: { permissions?: string[]; branchId?: string | null } = {},
) {
  let roleId: string | null = null;
  if (kind === 'staff') {
    roleId = (
      await one(`INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, $2) RETURNING id`, [
        b.merchantId,
        unique('Role'),
      ])
    ).id as string;
    if (opts.permissions?.length) {
      const r = await call(`SELECT outcome FROM tenancy.set_role_permissions($1, $2, $3)`, [
        b.session,
        roleId,
        opts.permissions,
      ]);
      expect(r.outcome).toBe('ok');
    }
  }
  const identityId = (
    await one(
      `INSERT INTO identity.identities (email, email_verified_at, password_hash) VALUES ($1, now(), $2) RETURNING id`,
      [email(kind), ARGON],
    )
  ).id as string;
  const membershipId = (
    await one(
      `INSERT INTO tenancy.merchant_memberships (merchant_id, identity_id, kind, role_id, branch_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [b.merchantId, identityId, kind, roleId, opts.branchId ?? null],
    )
  ).id as string;
  return {
    identityId,
    membershipId,
    session: await session(identityId, kind === 'agent' ? 'agent' : 'merchant', membershipId),
  };
}

const customer = async (b: Business, agent: string | null, branchId = b.branchA) => {
  const r = await call(
    `SELECT * FROM customers.create_customer($1, $2, 'Ada Obi', $3, NULL, NULL, NULL, $4)`,
    [b.session, branchId, phone(), agent],
  );
  expect(r.outcome).toBe('ok');
  return r.id as string;
};
const createPackage = (
  s: string,
  p: { name?: string; kind?: string; amount?: number; rule?: string; bp?: number | null } = {},
) =>
  call(
    `SELECT * FROM savings.create_package($1, $2, $3, $4, $5, $6, '203.0.113.9', 'savings-test', 'rq-1')`,
    [
      s,
      p.name ?? unique('Alpha 1K'),
      p.kind ?? 'fixed',
      p.amount ?? 100_000,
      p.rule ?? 'first_contribution',
      p.bp === undefined ? null : p.bp,
    ],
  );
const enrol = (s: string, customerId: string, packageId: string) =>
  call(`SELECT * FROM savings.enrol_customer($1, $2, $3)`, [s, customerId, packageId]);
const record = (s: string, customerId: string, amount: number, k = key()) =>
  call(`SELECT * FROM savings.record_collection($1, $2, $3, $4, '203.0.113.9', 'agent-app', 'rq-2')`, [
    s,
    customerId,
    amount,
    k,
  ]);
const approve = (s: string, agent: string, ids: string[], cash: number) =>
  call(`SELECT * FROM savings.approve_remittance($1, $2, $3, $4)`, [s, agent, ids, cash]);
const cancel = (s: string, id: string, reason: string | null = 'Recorded twice') =>
  call(`SELECT * FROM savings.cancel_collection($1, $2, $3)`, [s, id, reason]);
const move = (s: string, customerId: string, kind: string, amount: number, k = key()) =>
  call(`SELECT * FROM savings.move_savings($1, $2, $3, $4, $5)`, [s, customerId, kind, amount, k]);
const balance = async (subject: string, code: string) =>
  Number(
    (
      await one(
        `SELECT p.balance_minor::text AS b FROM ledger.accounts a JOIN ledger.balance_projection p ON p.account_id = a.id
          WHERE a.subject_id = $1 AND a.code = $2`,
        [subject, code],
      )
    ).b,
  );
const systemBalance = async (b: Business, code: string) =>
  Number(
    (
      await one(
        `SELECT p.balance_minor::text AS b FROM ledger.accounts a JOIN ledger.balance_projection p ON p.account_id = a.id
          WHERE a.merchant_id = $1 AND a.code = $2 AND a.subject_id IS NULL`,
        [b.merchantId, code],
      )
    ).b,
  );

/** A business with an agent, an enrolled customer of theirs, and a package (fixed ₦1,000, first contribution). */
async function saver(pkg: Parameters<typeof createPackage>[1] = {}) {
  const b = await business();
  const agent = await member(b, 'agent');
  const p = await createPackage(b.session, pkg);
  expect(p.outcome).toBe('ok');
  const c = await customer(b, agent.membershipId);
  expect((await enrol(b.session, c, p.id)).outcome).toBe('ok');
  return { b, agent, packageId: p.id as string, customerId: c };
}

describe('packages (Q1, Q2; BR-6.1)', () => {
  it('a fixed or a flexible package, with exactly one fee rule', async () => {
    const b = await business();
    const fixed = await createPackage(b.session, { name: 'Alpha 1K' });
    expect(fixed).toMatchObject({
      outcome: 'ok',
      kind: 'fixed',
      fee_rule: 'first_contribution',
      fee_rate_bp: null,
    });
    const flex = await createPackage(b.session, {
      kind: 'flexible',
      amount: 50_000,
      rule: 'percentage',
      bp: 200,
    });
    expect(flex).toMatchObject({ outcome: 'ok', kind: 'flexible', fee_rule: 'percentage', fee_rate_bp: 200 });
    // A rate with the first-contribution rule, a percentage without one, an unknown kind: refused.
    expect((await createPackage(b.session, { bp: 200 })).outcome).toBe('invalid');
    expect((await createPackage(b.session, { rule: 'percentage', bp: null })).outcome).toBe('invalid');
    expect((await createPackage(b.session, { kind: 'variable' })).outcome).toBe('invalid');
    expect((await createPackage(b.session, { amount: 0 })).outcome).toBe('invalid');
    expect((await createPackage(b.session, { name: 'alpha 1k' })).outcome).toBe('name_taken');
  });

  it('BR-6.1 in the schema: a package never holds both fee rules', async () => {
    const b = await business();
    await expectSqlState(
      owner.query(
        `INSERT INTO savings.packages (merchant_id, name, kind, amount_minor, fee_rule, fee_rate_bp)
         VALUES ($1, 'Both', 'fixed', 100000, 'first_contribution', 200)`,
        [b.merchantId],
      ),
      SQLSTATE.checkViolation,
    );
  });

  it('is renamed or archived, never re-termed (P8-7); an archived package takes no new enrolment', async () => {
    const { b, packageId } = await saver();
    const renamed = await call(`SELECT * FROM savings.update_package($1, $2, $3)`, [
      b.session,
      packageId,
      JSON.stringify({ name: 'Alpha Daily' }),
    ]);
    expect(renamed).toMatchObject({ outcome: 'ok', name: 'Alpha Daily' });
    expect(
      (
        await call(`SELECT * FROM savings.update_package($1, $2, $3)`, [
          b.session,
          packageId,
          JSON.stringify({ amountMinor: '5' }),
        ])
      ).outcome,
    ).toBe('invalid');
    const archived = await call(`SELECT * FROM savings.update_package($1, $2, $3)`, [
      b.session,
      packageId,
      JSON.stringify({ status: 'archived' }),
    ]);
    expect(archived.status).toBe('archived');
    expect(archived.archived_at).not.toBeNull();
    expect((await enrol(b.session, await customer(b, null), packageId)).outcome).toBe('invalid_package');
  });

  it('needs merchant.packages.manage; agents and other permissions are refused', async () => {
    const b = await business();
    const reader = await member(b, 'staff', { permissions: ['merchant.savings.read'] });
    const agent = await member(b, 'agent');
    expect((await createPackage(reader.session)).outcome).toBe('forbidden');
    expect((await createPackage(agent.session)).outcome).toBe('forbidden');
    const manager = await member(b, 'staff', { permissions: ['merchant.packages.manage'] });
    expect((await createPackage(manager.session)).outcome).toBe('ok');
  });
});

describe('enrolment (BR-5.1, Q10)', () => {
  it('one package at a time; a change with no cycle running takes effect now', async () => {
    const { b, customerId, packageId } = await saver();
    const other = (await createPackage(b.session)).id;
    const changed = await enrol(b.session, customerId, other);
    expect(changed).toMatchObject({
      outcome: 'ok',
      package_id: other,
      next_package_id: null,
      effective: 'now',
    });
    expect(
      (await one(`SELECT count(*)::int AS n FROM savings.enrolments WHERE customer_id = $1`, [customerId])).n,
    ).toBe(1);
    await expectSqlState(
      owner.query(
        `INSERT INTO savings.enrolments (merchant_id, customer_id, package_id) VALUES ($1, $2, $3)`,
        [b.merchantId, customerId, packageId],
      ),
      SQLSTATE.uniqueViolation,
    );
  });

  it('Q10: during a cycle the change waits for the next one, and takes effect with it', async () => {
    const { b, agent, customerId } = await saver();
    const first = await record(agent.session, customerId, 100_000);
    expect((await approve(b.session, agent.membershipId, [first.id], 100_000)).outcome).toBe('ok');
    const next = (await createPackage(b.session, { amount: 200_000 })).id;
    const waiting = await enrol(b.session, customerId, next);
    expect(waiting).toMatchObject({ outcome: 'ok', next_package_id: next, effective: 'next_cycle' });
    // A contribution after the cycle's 31 days opens the next cycle, on the new package (one day's ₦2,000 as its fee).
    // (The cycle moved into the past: its 31 days have ended.)
    await owner.query(
      `UPDATE savings.cycles SET starts_on = current_date - 40, ends_on = current_date - 10 WHERE customer_id = $1`,
      [customerId],
    );
    const later = await record(agent.session, customerId, 200_000);
    expect((await approve(b.session, agent.membershipId, [later.id], 200_000)).outcome).toBe('ok');
    expect(
      await one(`SELECT package_id, next_package_id FROM savings.enrolments WHERE customer_id = $1`, [
        customerId,
      ]),
    ).toEqual({
      package_id: next,
      next_package_id: null,
    });
    expect(
      await one(
        `SELECT number, package_id FROM savings.cycles WHERE customer_id = $1 ORDER BY number DESC LIMIT 1`,
        [customerId],
      ),
    ).toEqual({ number: 2, package_id: next });
  });

  it('refuses a deactivated customer, and another branch’s customer to a restricted staff member', async () => {
    const b = await business();
    const p = (await createPackage(b.session)).id;
    const c = await customer(b, null, b.branchB);
    const restricted = await member(b, 'staff', {
      permissions: ['merchant.packages.manage'],
      branchId: b.branchA,
    });
    expect((await enrol(restricted.session, c, p)).outcome).toBe('not_found');
    await call(`SELECT * FROM customers.set_customer_status($1, $2, 'deactivated')`, [b.session, c]);
    expect((await enrol(b.session, c, p)).outcome).toBe('invalid_status');
  });
});

describe('cash collections (BR-3, 5.3, 5.6; D1)', () => {
  it('the customer’s agent records: cash with the agent and awaiting confirmation; savings do not move (BR-5.6)', async () => {
    const { b, agent, customerId, packageId } = await saver();
    const r = await record(agent.session, customerId, 300_000);
    expect(r).toMatchObject({
      outcome: 'ok',
      customer_id: customerId,
      package_id: packageId,
      days: 3,
      status: 'recorded',
    });
    expect(await balance(agent.membershipId, '1210')).toBe(300_000);
    expect(await systemBalance(b, '2190')).toBe(300_000);
    expect(await balance(customerId, '2100')).toBe(0);
  });

  it('a recorded collection makes its agent active for billing, with no sign-in in the window (BR-10.6a)', async () => {
    const { b, agent, customerId } = await saver();
    const c = await record(agent.session, customerId, 100_000);
    // the only sign-in is long before the window
    await owner.query(`UPDATE identity.sessions SET created_at = now() - interval '40 days' WHERE id = $1`, [
      agent.session,
    ]);
    const active = async (daysAfter: number) =>
      (
        await one(
          `SELECT billing.active_agents($1, (created_at AT TIME ZONE 'Africa/Lagos')::date + $2::int) AS n
             FROM savings.collections WHERE id = $3`,
          [b.merchantId, daysAfter, c.id],
        )
      ).n;
    expect(await active(1)).toBe(1);
    expect(await active(15)).toBe(1);
    expect(await active(16)).toBe(0);
  });

  it('D1: an agent records only for their own customers now — a moved customer is refused at once', async () => {
    const { b, agent, customerId } = await saver();
    const other = await member(b, 'agent');
    expect((await record(other.session, customerId, 100_000)).outcome).toBe('not_found');
    expect(
      (
        await call(`SELECT * FROM customers.assign_agent($1, $2, $3)`, [
          b.session,
          customerId,
          other.membershipId,
        ])
      ).outcome,
    ).toBe('ok');
    expect((await record(agent.session, customerId, 100_000)).outcome).toBe('not_found');
    expect((await record(other.session, customerId, 100_000)).outcome).toBe('ok');
    // P8-4: the new agent's cash account was opened when the customer was given to them.
    expect(await balance(other.membershipId, '1210')).toBe(100_000);
  });

  it('Q1: a fixed package takes multiples of its amount (up to 31 days); a flexible one anything from its minimum', async () => {
    const fixed = await saver();
    for (const bad of [0, 50_000, 150_000, 3_200_000])
      expect((await record(fixed.agent.session, fixed.customerId, bad)).outcome).toBe('invalid_amount');
    expect((await record(fixed.agent.session, fixed.customerId, 3_100_000)).days).toBe(31);
    const flexible = await saver({ kind: 'flexible', amount: 50_000, rule: 'percentage', bp: 200 });
    expect((await record(flexible.agent.session, flexible.customerId, 49_999)).outcome).toBe(
      'invalid_amount',
    );
    expect(await record(flexible.agent.session, flexible.customerId, 73_350)).toMatchObject({
      outcome: 'ok',
      days: null,
    });
  });

  it('a retried recording records once; the key with another request is refused', async () => {
    const { agent, customerId } = await saver();
    const k = key();
    const first = await record(agent.session, customerId, 100_000, k);
    const again = await record(agent.session, customerId, 100_000, k);
    expect(again).toMatchObject({ outcome: 'replayed', id: first.id });
    expect((await record(agent.session, customerId, 200_000, k)).outcome).toBe('key_reused');
    expect(await balance(agent.membershipId, '1210')).toBe(100_000);
  });

  it('refuses a customer not enrolled or not active, and a staff session', async () => {
    const b = await business();
    const agent = await member(b, 'agent');
    const c = await customer(b, agent.membershipId);
    expect((await record(agent.session, c, 100_000)).outcome).toBe('not_enrolled');
    await enrol(b.session, c, (await createPackage(b.session)).id);
    await call(`SELECT * FROM customers.set_customer_status($1, $2, 'deactivated')`, [b.session, c]);
    expect((await record(agent.session, c, 100_000)).outcome).toBe('invalid_status');
    expect((await record(b.session, c, 100_000)).outcome).toBe('forbidden');
  });
});

describe('remittances and fees (Q2, Q4, Q5; BR-5.5, 5.6, 6.1, 6.2; TA-13)', () => {
  it('approves the collections the cash covers; the rest stay recorded; savings grow only on approval', async () => {
    const { b, agent, customerId } = await saver();
    const one1 = await record(agent.session, customerId, 500_000);
    const two = await record(agent.session, customerId, 100_000);
    const r = await approve(b.session, agent.membershipId, [one1.id], 500_000);
    expect(r).toMatchObject({
      outcome: 'ok',
      collection_count: 1,
      cash_minor: '500000',
      fee_total_minor: '100000',
    });
    // Q4: five days at once on a fixed ₦1,000 package — one day's ₦1,000 is the fee, ₦4,000 is savings.
    expect(await balance(customerId, '2100')).toBe(400_000);
    expect(await systemBalance(b, '4100')).toBe(100_000);
    expect(await systemBalance(b, '1200')).toBe(500_000);
    expect(await balance(agent.membershipId, '1210')).toBe(100_000);
    expect(await systemBalance(b, '2190')).toBe(100_000);
    expect((await one(`SELECT status FROM savings.collections WHERE id = $1`, [two.id])).status).toBe(
      'recorded',
    );
    // In the same cycle, no second first-contribution fee.
    expect((await approve(b.session, agent.membershipId, [two.id], 100_000)).fee_total_minor).toBe('0');
    expect(await balance(customerId, '2100')).toBe(500_000);
  });

  it('Q4: on a flexible package the whole first contribution of a cycle is the fee', async () => {
    const { b, agent, customerId } = await saver({ kind: 'flexible', amount: 50_000 });
    const c = await record(agent.session, customerId, 70_000);
    expect((await approve(b.session, agent.membershipId, [c.id], 70_000)).fee_total_minor).toBe('70000');
    expect(await balance(customerId, '2100')).toBe(0);
  });

  it('Q2, BR-6.2: the percentage, rounded down to the kobo, as its own entry with its narrative', async () => {
    const { b, agent, customerId } = await saver({
      kind: 'flexible',
      amount: 10_000,
      rule: 'percentage',
      bp: 200,
    });
    const c = await record(agent.session, customerId, 107_575); // 2% is 2,151.5 kobo
    expect((await approve(b.session, agent.membershipId, [c.id], 107_575)).fee_total_minor).toBe('2151');
    expect(await balance(customerId, '2100')).toBe(105_424);
    const row = await one(
      `SELECT c.fee_minor::text AS fee, c.confirmed_entry_id <> c.fee_entry_id AS own_entry, e.narrative, e.entry_type
         FROM savings.collections c JOIN ledger.journal_entries e ON e.id = c.fee_entry_id WHERE c.id = $1`,
      [c.id],
    );
    expect(row).toMatchObject({ fee: '2151', own_entry: true, entry_type: 'fee.percentage' });
    expect(row.narrative).toMatch(
      new RegExp(`^2% deducted for ${b.name} on \\d{2} \\w{3} \\d{4} \\d{2}:\\d{2}$`),
    );
    // A fraction of a percent, and a fee that rounds to nothing: no entry at all.
    const half = await saver({ kind: 'flexible', amount: 1, rule: 'percentage', bp: 250 });
    const tiny = await record(half.agent.session, half.customerId, 39);
    expect((await approve(half.b.session, half.agent.membershipId, [tiny.id], 39)).fee_total_minor).toBe('0');
    expect(
      (await one(`SELECT fee_entry_id FROM savings.collections WHERE id = $1`, [tiny.id])).fee_entry_id,
    ).toBeNull();
    const big = await record(half.agent.session, half.customerId, 100_000);
    await approve(half.b.session, half.agent.membershipId, [big.id], 100_000);
    expect(
      (
        await one(
          `SELECT e.narrative FROM savings.collections c JOIN ledger.journal_entries e ON e.id = c.fee_entry_id
            WHERE c.id = $1`,
          [big.id],
        )
      ).narrative,
    ).toMatch(/^2\.5% deducted for /);
  });

  it('BR-5.2, Q3: a cycle is 31 days from the first contribution; the next starts with the first after them', async () => {
    const { b, agent, customerId } = await saver();
    const at = async (offset: number) => {
      const c = await record(agent.session, customerId, 100_000);
      await owner.query(
        `UPDATE savings.collections SET collected_on = current_date + $2::int WHERE id = $1`,
        [c.id, offset],
      );
      return (await approve(b.session, agent.membershipId, [c.id], 100_000)).fee_total_minor as string;
    };
    expect(await at(0)).toBe('100000'); // cycle 1 opens: days 0–30
    expect(await at(30)).toBe('0'); // its last day
    expect(await at(40)).toBe('100000'); // a break, then cycle 2 opens on day 40
    expect(
      (
        await owner.query(
          `SELECT number, ends_on - starts_on AS span FROM savings.cycles WHERE customer_id = $1 ORDER BY number`,
          [customerId],
        )
      ).rows,
    ).toEqual([
      { number: 1, span: 30 },
      { number: 2, span: 30 },
    ]);
  });

  it('refuses a cash total that differs, another agent’s collections, and a collection already approved', async () => {
    const { b, agent, customerId } = await saver();
    const c = await record(agent.session, customerId, 100_000);
    const other = await member(b, 'agent');
    expect((await approve(b.session, agent.membershipId, [c.id], 90_000)).outcome).toBe('cash_mismatch');
    expect((await approve(b.session, other.membershipId, [c.id], 100_000)).outcome).toBe('not_found');
    expect((await approve(b.session, agent.membershipId, [c.id, c.id], 200_000)).outcome).toBe('invalid');
    expect((await approve(b.session, agent.membershipId, [], 1)).outcome).toBe('invalid');
    expect((await approve(b.session, agent.membershipId, [c.id], 100_000)).outcome).toBe('ok');
    // No double credit: a second remittance naming it is refused.
    expect((await approve(b.session, agent.membershipId, [c.id], 100_000)).outcome).toBe('invalid_status');
    expect(await balance(customerId, '2100')).toBe(0); // the first contribution was the fee
    expect(await systemBalance(b, '4100')).toBe(100_000);
  });

  it('BR-3: agents never approve; P8-5: a deactivated customer’s collection is refused, then cancelled', async () => {
    const { b, agent, customerId } = await saver();
    const c = await record(agent.session, customerId, 100_000);
    expect((await approve(agent.session, agent.membershipId, [c.id], 100_000)).outcome).toBe('forbidden');
    await call(`SELECT * FROM customers.set_customer_status($1, $2, 'deactivated')`, [b.session, customerId]);
    expect((await approve(b.session, agent.membershipId, [c.id], 100_000)).outcome).toBe('inactive_customer');
    expect((await cancel(b.session, c.id)).outcome).toBe('ok');
    expect(await balance(agent.membershipId, '1210')).toBe(0);
  });
});

describe('R1 (the gate review): the package that governs a collection', () => {
  /** The customer's only cycle, moved into the past so that it has ended. */
  const endCycle = (customerId: string) =>
    owner.query(
      `UPDATE savings.cycles SET starts_on = current_date - 40, ends_on = current_date - 10 WHERE customer_id = $1`,
      [customerId],
    );

  it('a change waiting for the next cycle governs a recording once the current cycle has ended', async () => {
    const { b, agent, customerId, packageId } = await saver();
    const first = await record(agent.session, customerId, 100_000);
    await approve(b.session, agent.membershipId, [first.id], 100_000);
    const next = (await createPackage(b.session, { amount: 200_000 })).id as string;
    expect((await enrol(b.session, customerId, next)).effective).toBe('next_cycle');
    // While the cycle runs, the current package governs.
    expect(await record(agent.session, customerId, 100_000)).toMatchObject({
      outcome: 'ok',
      package_id: packageId,
    });
    await endCycle(customerId);
    // After it: the next cycle's (₦2,000 a day): ₦1,000 is refused, ₦2,000 recorded under the new package.
    expect((await record(agent.session, customerId, 100_000)).outcome).toBe('invalid_amount');
    const opening = await record(agent.session, customerId, 200_000);
    expect(opening).toMatchObject({ outcome: 'ok', package_id: next, days: 1 });
    expect((await approve(b.session, agent.membershipId, [opening.id], 200_000)).fee_total_minor).toBe(
      '200000',
    );
    expect(
      await one(
        `SELECT number, package_id FROM savings.cycles WHERE customer_id = $1 ORDER BY number DESC LIMIT 1`,
        [customerId],
      ),
    ).toEqual({ number: 2, package_id: next });
  });

  it('a collection recorded under another package than its cycle’s is refused, nothing written; cancelled, then recorded again', async () => {
    const { b, agent, customerId } = await saver();
    const old = await record(agent.session, customerId, 100_000);
    // No cycle runs: the change takes effect at once, and the recorded collection's package is no longer the customer's.
    const next = (await createPackage(b.session, { amount: 200_000 })).id as string;
    expect((await enrol(b.session, customerId, next)).effective).toBe('now');
    const entries = async () =>
      (
        await one(`SELECT count(*)::int AS n FROM ledger.journal_entries WHERE merchant_id = $1`, [
          b.merchantId,
        ])
      ).n;
    const before = await entries();
    expect((await approve(b.session, agent.membershipId, [old.id], 100_000)).outcome).toBe('package_changed');
    expect(await entries()).toBe(before);
    expect(
      (await one(`SELECT count(*)::int AS n FROM savings.cycles WHERE customer_id = $1`, [customerId])).n,
    ).toBe(0);
    expect((await one(`SELECT status FROM savings.collections WHERE id = $1`, [old.id])).status).toBe(
      'recorded',
    );
    expect((await cancel(b.session, old.id)).outcome).toBe('ok');
    const again = await record(agent.session, customerId, 200_000);
    expect((await approve(b.session, agent.membershipId, [again.id], 200_000)).outcome).toBe('ok');
  });

  it('a collection approved late joins the cycle that holds its day, without a second fee', async () => {
    const { b, agent, customerId } = await saver();
    const early = await record(agent.session, customerId, 100_000);
    const later = await record(agent.session, customerId, 100_000);
    await owner.query(`UPDATE savings.collections SET collected_on = current_date - 40 WHERE id = $1`, [
      early.id,
    ]);
    await owner.query(`UPDATE savings.collections SET collected_on = current_date - 30 WHERE id = $1`, [
      later.id,
    ]);
    expect((await approve(b.session, agent.membershipId, [early.id], 100_000)).fee_total_minor).toBe(
      '100000',
    );
    const third = await record(agent.session, customerId, 100_000); // today: after cycle 1's 31 days — cycle 2
    expect((await approve(b.session, agent.membershipId, [third.id], 100_000)).fee_total_minor).toBe(
      '100000',
    );
    // The one left out, collected on day 10 of cycle 1, joins cycle 1 when its cash comes in.
    expect((await approve(b.session, agent.membershipId, [later.id], 100_000)).fee_total_minor).toBe('0');
    expect(
      await one(
        `SELECT y.number FROM savings.collections c JOIN savings.cycles y ON y.id = c.cycle_id WHERE c.id = $1`,
        [later.id],
      ),
    ).toEqual({ number: 1 });
  });
});

describe('R2 (the gate review): the …_locked posting core never waits', () => {
  it('a projection held elsewhere fails the posting at once (lock_not_available), it is not waited for', async () => {
    const { b, customerId } = await saver();
    const ledgerId = (await one(`SELECT id FROM ledger.ledgers WHERE merchant_id = $1`, [b.merchantId])).id;
    const [office, savings] = [
      (
        await one(
          `SELECT id FROM ledger.accounts WHERE ledger_id = $1 AND code = '1200' AND subject_id IS NULL`,
          [ledgerId],
        )
      ).id,
      (await one(`SELECT id FROM ledger.accounts WHERE subject_id = $1 AND code = '2100'`, [customerId])).id,
    ];
    const holder = await connectAs('migrator');
    try {
      await holder.query('BEGIN');
      await holder.query(`SELECT 1 FROM ledger.balance_projection WHERE account_id = $1 FOR NO KEY UPDATE`, [
        savings,
      ]);
      const started = Date.now();
      await expectSqlState(
        owner.query(
          `SELECT * FROM ledger.post_entry_locked($1, $2, 'test', current_date, 'R2', NULL, NULL, $3, NULL, NULL)`,
          [
            ledgerId,
            key(),
            JSON.stringify([
              { accountId: office, side: 'debit', amountMinor: '1' },
              { accountId: savings, side: 'credit', amountMinor: '1' },
            ]),
          ],
        ),
        '55P03',
      );
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      await holder.query('ROLLBACK');
      await holder.end();
    }
  });
});

describe('cancelling a collection recorded by mistake (Q6)', () => {
  it('before approval, with a reason: reversed in the books; after approval, refused', async () => {
    const { b, agent, customerId } = await saver();
    const c = await record(agent.session, customerId, 200_000);
    expect((await cancel(b.session, c.id, '  ')).outcome).toBe('invalid');
    const done = await cancel(b.session, c.id, 'Recorded for the wrong customer');
    expect(done).toMatchObject({
      outcome: 'ok',
      status: 'cancelled',
      cancel_reason: 'Recorded for the wrong customer',
    });
    expect(await balance(agent.membershipId, '1210')).toBe(0);
    expect(await systemBalance(b, '2190')).toBe(0);
    const reversal = await one(
      `SELECT e.reverses_entry_id FROM savings.collections c JOIN ledger.journal_entries e ON e.id = c.cancel_entry_id
        WHERE c.id = $1`,
      [c.id],
    );
    expect(reversal.reverses_entry_id).toBe(
      (await one(`SELECT recorded_entry_id FROM savings.collections WHERE id = $1`, [c.id]))
        .recorded_entry_id,
    );
    expect((await cancel(b.session, c.id)).outcome).toBe('invalid_status');
    const approved = await record(agent.session, customerId, 100_000);
    await approve(b.session, agent.membershipId, [approved.id], 100_000);
    expect((await cancel(b.session, approved.id)).outcome).toBe('invalid_status');
    const reader = await member(b, 'staff', { permissions: ['merchant.savings.read'] });
    expect((await cancel(reader.session, approved.id)).outcome).toBe('forbidden');
  });
});

describe('withdrawals and target savings (BR-7.1–7.4; Q7, Q8, Q9)', () => {
  async function funded() {
    const s = await saver({ kind: 'flexible', amount: 1, rule: 'percentage', bp: 100 });
    const c = await record(s.agent.session, s.customerId, 1_000_000);
    await approve(s.b.session, s.agent.membershipId, [c.id], 1_000_000);
    expect(await balance(s.customerId, '2100')).toBe(990_000);
    return s;
  }

  it('cash from savings: the balance down at once, never above it (BR-7.3, 7.4)', async () => {
    const { b, customerId } = await funded();
    const w = await move(b.session, customerId, 'savings_withdrawal', 400_000);
    expect(w).toMatchObject({ outcome: 'ok', kind: 'savings_withdrawal', amount_minor: '400000' });
    expect(await balance(customerId, '2100')).toBe(590_000);
    expect((await move(b.session, customerId, 'savings_withdrawal', 590_001)).outcome).toBe(
      'insufficient_balance',
    );
    expect(await balance(customerId, '2100')).toBe(590_000);
    expect(
      (await one(`SELECT count(*)::int AS n FROM savings.movements WHERE customer_id = $1`, [customerId])).n,
    ).toBe(1);
  });

  it('Q9: savings moved into target savings, and withdrawn from there at any time; a goal set and cleared', async () => {
    const { b, customerId } = await funded();
    expect((await move(b.session, customerId, 'to_target', 300_000)).outcome).toBe('ok');
    expect(await balance(customerId, '2110')).toBe(300_000);
    expect((await move(b.session, customerId, 'target_withdrawal', 300_001)).outcome).toBe(
      'insufficient_balance',
    );
    expect((await move(b.session, customerId, 'target_withdrawal', 100_000)).outcome).toBe('ok');
    expect(await balance(customerId, '2110')).toBe(200_000);
    const goal = await call(`SELECT * FROM savings.set_target_goal($1, $2, $3, current_date + 90)`, [
      b.session,
      customerId,
      5_000_000,
    ]);
    expect(goal).toMatchObject({ outcome: 'ok', goal_amount_minor: '5000000' });
    const cleared = await call(`SELECT * FROM savings.set_target_goal($1, $2, NULL, NULL)`, [
      b.session,
      customerId,
    ]);
    expect(cleared).toMatchObject({ outcome: 'ok', goal_amount_minor: null, goal_date: null });
    expect(
      (
        await call(`SELECT * FROM savings.set_target_goal($1, $2, NULL, current_date - 1)`, [
          b.session,
          customerId,
        ])
      ).outcome,
    ).toBe('invalid');
  });

  it('a retried request moves money once; the key with another request is refused', async () => {
    const { b, customerId } = await funded();
    const k = key();
    const first = await move(b.session, customerId, 'savings_withdrawal', 10_000, k);
    expect(await move(b.session, customerId, 'savings_withdrawal', 10_000, k)).toMatchObject({
      outcome: 'replayed',
      id: first.id,
    });
    expect((await move(b.session, customerId, 'savings_withdrawal', 20_000, k)).outcome).toBe('key_reused');
    expect(await balance(customerId, '2100')).toBe(980_000);
  });

  it('needs merchant.withdrawals.create, within the actor’s branch; never for a deactivated customer', async () => {
    const { b, customerId } = await funded();
    const reader = await member(b, 'staff', { permissions: ['merchant.savings.read'] });
    expect((await move(reader.session, customerId, 'savings_withdrawal', 1)).outcome).toBe('forbidden');
    const elsewhere = await member(b, 'staff', {
      permissions: ['merchant.withdrawals.create'],
      branchId: b.branchB,
    });
    expect((await move(elsewhere.session, customerId, 'savings_withdrawal', 1)).outcome).toBe('not_found');
    expect((await move(b.session, customerId, 'to_loan', 1)).outcome).toBe('invalid');
    await call(`SELECT * FROM customers.set_customer_status($1, $2, 'deactivated')`, [b.session, customerId]);
    expect((await move(b.session, customerId, 'savings_withdrawal', 1)).outcome).toBe('invalid_status');
  });
});

describe('reads (B1, R19, BR-5.6)', () => {
  it('the business sees a customer’s savings with what awaits confirmation; restricted staff their branch only', async () => {
    const { b, agent, customerId, packageId } = await saver();
    const c1 = await record(agent.session, customerId, 200_000);
    await approve(b.session, agent.membershipId, [c1.id], 200_000);
    await record(agent.session, customerId, 300_000);
    const reader = await member(b, 'staff', { permissions: ['merchant.savings.read'] });
    const summary = await call(`SELECT * FROM savings.customer_savings($1, $2)`, [
      reader.session,
      customerId,
    ]);
    expect(summary).toMatchObject({
      package_id: packageId,
      cycle_number: 1,
      savings_minor: '100000',
      target_minor: '0',
      pending_minor: '300000',
    });
    const elsewhere = await member(b, 'staff', {
      permissions: ['merchant.savings.read'],
      branchId: b.branchB,
    });
    expect(
      (await app.query(`SELECT * FROM savings.customer_savings($1, $2)`, [elsewhere.session, customerId]))
        .rowCount,
    ).toBe(0);
    expect(
      (await app.query(`SELECT * FROM savings.list_collections($1, $2)`, [elsewhere.session, customerId]))
        .rowCount,
    ).toBe(0);
    const page = await app.query(
      `SELECT * FROM savings.list_collections($1, $2, NULL, 'recorded', NULL, 10)`,
      [reader.session, customerId],
    );
    expect(page.rows.map((r) => r.amount_minor)).toEqual(['300000']);
    const remittances = await app.query(`SELECT * FROM savings.list_remittances($1, $2, 10)`, [
      reader.session,
      agent.membershipId,
    ]);
    expect(remittances.rows).toHaveLength(1);
    expect(
      (await app.query(`SELECT * FROM savings.list_remittances($1, NULL, 10)`, [elsewhere.session])).rowCount,
    ).toBe(0);
    // Without merchant.savings.read: nothing.
    expect((await app.query(`SELECT * FROM savings.list_packages($1)`, [agent.session])).rowCount).toBe(0);
    expect((await app.query(`SELECT * FROM savings.list_packages($1)`, [reader.session])).rowCount).toBe(1);
  });

  it('the agent sees what they recorded; the customer their own savings and collections, pending included', async () => {
    const { b, agent, customerId } = await saver();
    await record(agent.session, customerId, 100_000);
    const mine = await app.query(`SELECT * FROM savings.agent_collections($1, NULL, 10)`, [agent.session]);
    expect(mine.rows).toHaveLength(1);
    const other = await member(b, 'agent');
    expect(
      (await app.query(`SELECT * FROM savings.agent_collections($1, NULL, 10)`, [other.session])).rowCount,
    ).toBe(0);
    const identityId = (
      await one(`INSERT INTO identity.identities (email, password_hash) VALUES ($1, $2) RETURNING id`, [
        email('cu'),
        ARGON,
      ])
    ).id as string;
    await owner.query(`UPDATE customers.customers SET identity_id = $2 WHERE id = $1`, [
      customerId,
      identityId,
    ]);
    const own = await session(identityId, 'customer', customerId);
    expect(await call(`SELECT * FROM savings.self_savings($1)`, [own])).toMatchObject({
      customer_id: customerId,
      pending_minor: '100000',
      savings_minor: '0',
    });
    const collections = await app.query(`SELECT * FROM savings.self_collections($1, 10)`, [own]);
    expect(collections.rows.map((r) => r.status)).toEqual(['recorded']);
    expect(collections.rows[0]).not.toHaveProperty('cancel_reason');
  });
});

describe('opening balances: what a customer had saved before (owner only; ledger controls stage 2)', () => {
  type Opening = {
    outcome: string;
    id: string | null;
    entry_id: string | null;
    amount_minor: string | null;
    reversed_at: Date | null;
    replaces_id: string | null;
  };
  const open = (
    s: string,
    customerId: string,
    p: { wallet?: string; amount?: number; reason?: string | null; k?: string } = {},
  ) =>
    call(
      `SELECT * FROM savings.record_opening_balance($1, $2, $3, $4, $5, $6, '203.0.113.9', 'savings-test', 'rq-9')`,
      [
        s,
        customerId,
        p.wallet ?? 'savings',
        p.amount ?? 250_000,
        p.reason === undefined ? 'Balance in the old passbook' : p.reason,
        p.k ?? key(),
      ],
    ) as Promise<Opening>;
  const reverse = (s: string, id: string, reason: string | null = 'Wrong amount') =>
    call(`SELECT * FROM savings.reverse_opening_balance($1, $2, $3)`, [s, id, reason]) as Promise<Opening>;
  const list = async (s: string, customerId: string) =>
    (await app.query(`SELECT * FROM savings.list_opening_balances($1, $2)`, [s, customerId])).rows;
  const written = async (merchantId: string) =>
    one(
      `SELECT (SELECT count(*)::int FROM savings.opening_balances WHERE merchant_id = $1) AS openings,
              (SELECT count(*)::int FROM ledger.journal_entries WHERE merchant_id = $1) AS entries`,
      [merchantId],
    );

  /** The owner’s ordinary journal entry for the cash and bank actually held, against Opening balances. */
  async function enterAsHeld(b: Business, held: Partial<Record<'1000' | '1200', number>>) {
    const own = async (code: string) =>
      (
        await one(
          `SELECT id FROM ledger.accounts WHERE merchant_id = $1 AND code = $2 AND subject_id IS NULL`,
          [b.merchantId, code],
        )
      ).id as string;
    const lines = [];
    let total = 0;
    for (const [code, amount] of Object.entries(held)) {
      lines.push({ accountId: await own(code), side: 'debit', amountMinor: String(amount) });
      total += amount;
    }
    lines.push({ accountId: await own('3200'), side: 'credit', amountMinor: String(total) });
    const k = key();
    const fp = hash();
    await call(`SELECT * FROM util.claim_idempotency($1, 'ledger.manual_entry', $2, $3)`, [b.session, k, fp]);
    const entered = await call(
      `SELECT * FROM ledger.post_manual_entry($1, $2, $3, CURRENT_DATE, 'Held when AlphaKolect started', $4, NULL, NULL, NULL)`,
      [b.session, k, fp, JSON.stringify(lines)],
    );
    expect(entered.outcome).toBe('ok');
  }

  async function held() {
    const b = await business();
    const c = await customer(b, null);
    return { b, c };
  }

  it('posts against Opening balances, claiming no cash or bank, with a reason, and records who', async () => {
    const { b, c } = await held();
    const savings = await open(b.session, c);
    expect(savings).toMatchObject({ outcome: 'ok', wallet: 'savings', amount_minor: '250000' });
    const target = await open(b.session, c, { wallet: 'target_savings', amount: 40_000 });
    expect(target.outcome).toBe('ok');
    expect(await balance(c, '2100')).toBe(250_000);
    expect(await balance(c, '2110')).toBe(40_000);
    expect(await systemBalance(b, '3200')).toBe(-290_000);
    expect(await systemBalance(b, '1200')).toBe(0);
    expect(await systemBalance(b, '1000')).toBe(0);
    expect(
      await one(`SELECT entry_type, source_type, source_id FROM ledger.journal_entries WHERE id = $1`, [
        savings.entry_id,
      ]),
    ).toEqual({
      entry_type: 'savings.opening_balance',
      source_type: 'savings_opening_balance',
      source_id: savings.id,
    });
    const events = await owner.query(
      `SELECT target_id, summary FROM audit.audit_events
        WHERE merchant_id = $1 AND action = 'savings.opening_balance_recorded' ORDER BY occurred_at, id`,
      [b.merchantId],
    );
    expect(events.rows[0]).toEqual({
      target_id: savings.id,
      summary: {
        customerId: c,
        wallet: 'savings',
        amountMinor: '250000',
      },
    });
    expect(await list(b.session, c)).toHaveLength(2);
    expect((await owner.query(`SELECT * FROM ledger.verify_projections()`)).rows).toEqual([]);
  });

  it('is safe to retry, and a wallet takes one standing opening', async () => {
    const { b, c } = await held();
    const k = key();
    const first = await open(b.session, c, { k });
    expect(first.outcome).toBe('ok');
    expect(await open(b.session, c, { k })).toMatchObject({ outcome: 'replayed', id: first.id });
    expect((await open(b.session, c, { k, amount: 250_001 })).outcome).toBe('key_reused');
    expect((await open(b.session, c, { k, wallet: 'target_savings' })).outcome).toBe('key_reused');
    expect((await open(b.session, c)).outcome).toBe('already_recorded');
    expect(await balance(c, '2100')).toBe(250_000);
    expect((await written(b.merchantId)).openings).toBe(1);
  });

  it('refuses what is not an amount, a wallet or a reason, and writes nothing', async () => {
    const { b, c } = await held();
    for (const p of [
      { amount: 0 },
      { amount: 10_000_000_000_001 },
      { wallet: 'loans' },
      { reason: null },
      { reason: '   ' },
      { reason: 'x'.repeat(301) },
      { k: '' },
    ])
      expect((await open(b.session, c, p)).outcome).toBe('invalid');
    expect(await written(b.merchantId)).toEqual({ openings: 0, entries: 0 });
  });

  it('another business’s owner finds neither the customer nor the opening', async () => {
    const { b, c } = await held();
    const mine = await open(b.session, c);
    const other = await business();
    expect((await open(other.session, c)).outcome).toBe('not_found');
    expect((await reverse(other.session, mine.id!)).outcome).toBe('not_found');
    expect(await list(other.session, c)).toEqual([]);
    expect(await written(other.merchantId)).toEqual({ openings: 0, entries: 0 });
    expect(await written(b.merchantId)).toEqual({ openings: 1, entries: 1 });
  });

  it('staff and agents are refused, and no role can be given the permission', async () => {
    const { b, c } = await held();
    const mine = await open(b.session, c);
    const staff = await member(b, 'staff', {
      permissions: ['merchant.savings.read', 'merchant.withdrawals.create', 'merchant.remittances.approve'],
    });
    const agent = await member(b, 'agent');
    for (const s of [staff.session, agent.session]) {
      expect((await open(s, c, { wallet: 'target_savings' })).outcome).toBe('forbidden');
      expect((await reverse(s, mine.id!)).outcome).toBe('forbidden');
      expect(await list(s, c)).toEqual([]);
    }
    const role = (
      await one(`INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, $2) RETURNING id`, [
        b.merchantId,
        unique('Role'),
      ])
    ).id as string;
    const granted = await call(`SELECT outcome FROM tenancy.set_role_permissions($1, $2, $3)`, [
      b.session,
      role,
      ['merchant.savings.opening'],
    ]);
    expect(granted.outcome).not.toBe('ok');
    expect(await written(b.merchantId)).toEqual({ openings: 1, entries: 1 });
  });

  it('only for an active customer', async () => {
    const { b, c } = await held();
    const off = await call(
      `SELECT * FROM customers.set_customer_status($1, $2, 'deactivated', NULL, NULL, $3)`,
      [b.session, c, 'rq-9'],
    );
    expect(off.outcome).toBe('ok');
    expect((await open(b.session, c)).outcome).toBe('invalid_status');
    expect((await written(b.merchantId)).openings).toBe(0);
  });

  it('is reversed once, with a reason, after which the wallet may be opened again', async () => {
    const { b, c } = await held();
    const first = await open(b.session, c);
    expect((await reverse(b.session, first.id!, ' ')).outcome).toBe('invalid');
    const done = await reverse(b.session, first.id!);
    expect(done).toMatchObject({ outcome: 'ok', reversal_reason: 'Wrong amount' });
    expect(done.reversed_at).not.toBeNull();
    expect(await balance(c, '2100')).toBe(0);
    expect(await systemBalance(b, '3200')).toBe(0);
    expect((await reverse(b.session, first.id!)).outcome).toBe('replayed');
    expect((await reverse(b.session, first.id!, 'Another reason')).outcome).toBe('already_reversed');
    expect((await open(b.session, c, { amount: 90_000 })).outcome).toBe('ok');
    expect(await balance(c, '2100')).toBe(90_000);
    expect(
      (
        await one(
          `SELECT count(*)::int AS n FROM audit.audit_events
            WHERE merchant_id = $1 AND action = 'savings.opening_balance_reversed' AND target_id = $2
              AND NOT summary ? 'reason'`,
          [b.merchantId, first.id],
        )
      ).n,
    ).toBe(1);
    expect((await owner.query(`SELECT * FROM ledger.verify_projections()`)).rows).toEqual([]);
  });

  it('is refused on a wallet an old manual entry already filled, so it is not counted twice', async () => {
    const { b, c } = await held();
    const account = async (where: string, params: unknown[]) =>
      (await one(`SELECT id, ledger_id FROM ledger.accounts WHERE ${where}`, params)) as {
        id: string;
        ledger_id: string;
      };
    const wallet = await account(`subject_id = $1 AND code = '2100'`, [c]);
    const cash = await account(`merchant_id = $1 AND code = '1200' AND subject_id IS NULL`, [b.merchantId]);
    // As a journal entry made before customer savings were closed to hand posting would look.
    const old = await one(
      `SELECT outcome FROM ledger.post_entry($1, $2, 'manual', CURRENT_DATE, 'Passbook', NULL, NULL, $3, NULL, NULL)`,
      [
        wallet.ledger_id,
        key(),
        JSON.stringify([
          { accountId: cash.id, side: 'debit', amountMinor: '50000' },
          { accountId: wallet.id, side: 'credit', amountMinor: '50000' },
        ]),
      ],
    );
    expect(old.outcome).toBe('ok');
    expect((await open(b.session, c, { amount: 50_000 })).outcome).toBe('wallet_in_use');
    expect(await balance(c, '2100')).toBe(50_000);
    expect((await written(b.merchantId)).openings).toBe(0);
    // The other wallet has no history.
    expect((await open(b.session, c, { wallet: 'target_savings' })).outcome).toBe('ok');
  });

  it('is refused once a collection has reached the wallet, even one since withdrawn', async () => {
    const { b, agent, customerId } = await saver();
    const recorded = await record(agent.session, customerId, 200_000);
    expect((await approve(b.session, agent.membershipId, [recorded.id], 200_000)).outcome).toBe('ok');
    const saved = await balance(customerId, '2100');
    expect(saved).toBeGreaterThan(0);
    expect((await open(b.session, customerId)).outcome).toBe('wallet_in_use');
    expect(await balance(customerId, '2100')).toBe(saved);
    expect((await move(b.session, customerId, 'savings_withdrawal', saved)).outcome).toBe('ok');
    expect((await open(b.session, customerId)).outcome).toBe('wallet_in_use');
    expect((await written(b.merchantId)).openings).toBe(0);
  });

  it('after a reversal may be recorded again, whatever has happened in the wallet since', async () => {
    const { b, agent, customerId } = await saver();
    const first = await open(b.session, customerId);
    expect(first.outcome).toBe('ok');
    expect((await reverse(b.session, first.id!)).outcome).toBe('ok');
    const recorded = await record(agent.session, customerId, 200_000);
    expect((await approve(b.session, agent.membershipId, [recorded.id], 200_000)).outcome).toBe('ok');
    const saved = await balance(customerId, '2100');
    expect((await open(b.session, customerId, { amount: 90_000 })).outcome).toBe('ok');
    expect(await balance(customerId, '2100')).toBe(saved + 90_000);
  });

  it('the cash and bank held are entered by hand, and the rest stays in Opening balances, not yet explained', async () => {
    const { b, c } = await held();
    const first = await open(b.session, c);
    await enterAsHeld(b, { '1200': 100_000, '1000': 50_000 });
    expect(await systemBalance(b, '1200')).toBe(100_000);
    expect(await systemBalance(b, '1000')).toBe(50_000);
    // Owed 250,000, held 150,000: the difference stays in sight until something explains it.
    expect(await systemBalance(b, '3200')).toBe(-100_000);
    expect(await balance(c, '2100')).toBe(250_000);
    // The opening is reversed without regard to the cash, which was never part of it.
    expect((await reverse(b.session, first.id!)).outcome).toBe('ok');
    expect(await systemBalance(b, '1200')).toBe(100_000);
    expect(await systemBalance(b, '3200')).toBe(150_000);
    expect((await owner.query(`SELECT * FROM ledger.verify_projections()`)).rows).toEqual([]);
  });

  it('reconciles the standing openings with what was posted to Opening balances, reversals included', async () => {
    const { b, c } = await held();
    const differences = async () =>
      (
        await owner.query(
          `SELECT standing_minor::text AS standing, posted_minor::text AS posted
             FROM savings.verify_opening_balances() WHERE merchant_id = $1`,
          [b.merchantId],
        )
      ).rows;
    const first = await open(b.session, c);
    await open(b.session, c, { wallet: 'target_savings', amount: 40_000 });
    // The owner’s own entry against 3200 is not an opening, so it is no difference.
    await enterAsHeld(b, { '1200': 100_000 });
    expect((await reverse(b.session, first.id!)).outcome).toBe('ok');
    expect(await differences()).toEqual([]);
    await owner.query('BEGIN');
    try {
      await owner.query(
        `UPDATE savings.opening_balances SET amount_minor = 1 WHERE customer_id = $1 AND reversed_at IS NULL`,
        [c],
      );
      expect(await differences()).toEqual([{ standing: '1', posted: '40000' }]);
    } finally {
      await owner.query('ROLLBACK');
    }
  });

  it('a replacement links to the reversed one, under its own key, and the activity record holds the chain', async () => {
    const { b, c } = await held();
    const k = key();
    const first = await open(b.session, c, { k });
    expect(first).toMatchObject({ outcome: 'ok', replaces_id: null });
    expect((await reverse(b.session, first.id!)).outcome).toBe('ok');
    // The first request's key answers for the first request only.
    expect(await open(b.session, c, { k })).toMatchObject({ outcome: 'replayed', id: first.id });
    expect((await open(b.session, c, { k, amount: 90_000 })).outcome).toBe('key_reused');
    expect((await open(b.session, c, { amount: 90_000, reason: null })).outcome).toBe('invalid');
    const second = await open(b.session, c, { amount: 90_000, reason: 'Counted again' });
    expect(second).toMatchObject({ outcome: 'ok', replaces_id: first.id });
    // The other wallet has a chain of its own.
    expect(await open(b.session, c, { wallet: 'target_savings' })).toMatchObject({ replaces_id: null });
    expect((await reverse(b.session, second.id!)).outcome).toBe('ok');
    const third = await open(b.session, c, { amount: 80_000 });
    expect(third).toMatchObject({ outcome: 'ok', replaces_id: second.id });

    const summary = async (id: string) =>
      (
        await one(
          `SELECT summary FROM audit.audit_events
            WHERE merchant_id = $1 AND action = 'savings.opening_balance_recorded' AND target_id = $2`,
          [b.merchantId, id],
        )
      ).summary;
    const reversal = (
      await one(`SELECT reversal_entry_id FROM savings.opening_balances WHERE id = $1`, [first.id])
    ).reversal_entry_id as string;
    expect(await summary(first.id!)).toEqual({ customerId: c, wallet: 'savings', amountMinor: '250000' });
    expect(await summary(second.id!)).toEqual({
      customerId: c,
      wallet: 'savings',
      amountMinor: '90000',
      replacesId: first.id,
      replacedAmountMinor: '250000',
      reversalEntryId: reversal,
    });
    expect(
      (await list(b.session, c)).filter((o) => o.wallet === 'savings').map((o) => o.replaces_id),
    ).toEqual([null, first.id, second.id]);
    expect(await balance(c, '2100')).toBe(80_000);
  });

  it('leaves nothing behind when the posting fails', async () => {
    const { b, c } = await held();
    await owner.query(
      `UPDATE ledger.accounts SET status = 'archived', archived_at = now() WHERE merchant_id = $1 AND code = '3200'`,
      [b.merchantId],
    );
    await expect(open(b.session, c)).rejects.toThrow(/was not posted/);
    expect(await written(b.merchantId)).toEqual({ openings: 0, entries: 0 });
    expect(await balance(c, '2100')).toBe(0);
    expect(
      (
        await one(
          `SELECT count(*)::int AS n FROM audit.audit_events
            WHERE merchant_id = $1 AND action = 'savings.opening_balance_recorded'`,
          [b.merchantId],
        )
      ).n,
    ).toBe(0);
  });

  // The clock is set by replacing util.wat_date inside a transaction that is rolled back: the commands run in it,
  // so both see the instant and no other connection does.
  it.each([
    ['00:30 in Lagos, still the day before in UTC', '2026-06-30T23:30:00Z', '2026-07-01'],
    ['00:30 in Lagos on 1 January', '2026-12-31T23:30:00Z', '2027-01-01'],
    ['23:59 in Lagos on 31 December', '2026-12-31T22:59:00Z', '2026-12-31'],
  ])('dates the opening and its reversal by the Lagos day: %s', async (_, instant, day) => {
    const { b, c } = await held();
    await owner.query('BEGIN');
    try {
      await owner.query(
        `CREATE OR REPLACE FUNCTION util.wat_date(p_at timestamptz DEFAULT now()) RETURNS date
         LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, pg_temp
         AS $fn$ SELECT (TIMESTAMPTZ '${instant}' AT TIME ZONE 'Africa/Lagos')::date $fn$`,
      );
      const recorded = await one(
        `SELECT outcome, id, entry_id FROM savings.record_opening_balance($1, $2, 'savings', 1000, 'Passbook', $3)`,
        [b.session, c, key()],
      );
      expect(recorded.outcome).toBe('ok');
      expect(
        (
          await one(`SELECT outcome FROM savings.reverse_opening_balance($1, $2, 'Wrong')`, [
            b.session,
            recorded.id,
          ])
        ).outcome,
      ).toBe('ok');
      const dates = await owner.query(
        `SELECT e.effective_date::text AS day FROM ledger.journal_entries e
          WHERE e.id = $1 OR e.reverses_entry_id = $1`,
        [recorded.entry_id],
      );
      expect(dates.rows).toEqual([{ day }, { day }]);
    } finally {
      await owner.query('ROLLBACK');
    }
  });

  // The rule is that the reversal's entries are valid now. It does not prove the original money was never withdrawn.
  it('is reversed after the money was withdrawn and the wallet filled again', async () => {
    const { b, agent, customerId } = await saver();
    const first = await open(b.session, customerId);
    await enterAsHeld(b, { '1200': 250_000 });
    expect((await move(b.session, customerId, 'savings_withdrawal', 250_000)).outcome).toBe('ok');
    expect((await reverse(b.session, first.id!)).outcome).toBe('insufficient_balance');
    const recorded = await record(agent.session, customerId, 400_000);
    expect((await approve(b.session, agent.membershipId, [recorded.id], 400_000)).outcome).toBe('ok');
    const refilled = await balance(customerId, '2100');
    expect(refilled).toBeGreaterThanOrEqual(250_000);
    expect((await reverse(b.session, first.id!)).outcome).toBe('ok');
    expect(await balance(customerId, '2100')).toBe(refilled - 250_000);
    expect((await owner.query(`SELECT * FROM ledger.verify_projections()`)).rows).toEqual([]);
  });

  it('keeps the reason from the activity record and from reporting, and anonymising the customer clears it', async () => {
    const { b, c } = await held();
    const first = await open(b.session, c, { reason: 'Passbook of Mrs Obi, page 4' });
    expect((await reverse(b.session, first.id!, 'She showed a newer passbook')).outcome).toBe('ok');
    const words = async () =>
      one(
        `SELECT (SELECT count(*)::int FROM audit.audit_events
                  WHERE merchant_id = $1 AND summary::text ILIKE '%passbook%') AS audited,
                (SELECT json_agg(json_build_array(o.reason, o.reversal_reason)) FROM savings.opening_balances o
                  WHERE o.customer_id = $2) AS kept`,
        [b.merchantId, c],
      );
    expect(await words()).toEqual({
      audited: 0,
      kept: [['Passbook of Mrs Obi, page 4', 'She showed a newer passbook']],
    });
    expect(
      await one(
        `SELECT has_column_privilege('alphakolect_readonly', 'savings.opening_balances', 'reason', 'SELECT') AS a,
                  has_column_privilege('alphakolect_readonly', 'savings.opening_balances', 'reversal_reason', 'SELECT') AS b,
                  has_column_privilege('alphakolect_readonly', 'savings.opening_balances', 'amount_minor', 'SELECT') AS c`,
      ),
    ).toEqual({ a: false, b: false, c: true });
    const anonymised = await call(`SELECT outcome FROM customers.anonymise_customer($1, $2)`, [b.session, c]);
    expect(anonymised.outcome).toBe('ok');
    expect(await words()).toEqual({ audited: 0, kept: [[null, null]] });
    expect(await list(b.session, c)).toMatchObject([{ reason: null, reversal_reason: null }]);
  });

  it('is not reversed while the wallet holds less than it, nor through the journal', async () => {
    const { b, c } = await held();
    const first = await open(b.session, c);
    await enterAsHeld(b, { '1200': 250_000 });
    expect((await move(b.session, c, 'savings_withdrawal', 1)).outcome).toBe('ok');
    expect((await reverse(b.session, first.id!)).outcome).toBe('insufficient_balance');
    expect(await balance(c, '2100')).toBe(249_999);
    expect((await list(b.session, c))[0]).toMatchObject({ reversed_at: null });
    const k = key();
    const fp = hash();
    await call(`SELECT * FROM util.claim_idempotency($1, 'ledger.entry_reversal', $2, $3)`, [
      b.session,
      k,
      fp,
    ]);
    const byHand = await call(`SELECT * FROM ledger.reverse_entry($1, $2, $3, $4)`, [
      b.session,
      first.entry_id,
      k,
      fp,
    ]);
    expect(byHand.outcome).toBe('not_reversible');
  });
});

describe('the books and the activity record', () => {
  it('every projection equals its lines, and no event carries a customer’s details (TA-14)', async () => {
    const { b, agent, customerId } = await saver();
    const c = await record(agent.session, customerId, 300_000);
    await approve(b.session, agent.membershipId, [c.id], 300_000);
    await move(b.session, customerId, 'to_target', 100_000);
    expect((await owner.query(`SELECT * FROM ledger.verify_projections()`)).rows).toEqual([]);
    const { rows } = await owner.query(
      `SELECT action, summary::text AS summary FROM audit.audit_events WHERE merchant_id = $1 AND action LIKE 'savings.%'
        ORDER BY occurred_at, id`,
      [b.merchantId],
    );
    expect(rows.map((r) => r.action)).toEqual([
      'savings.package_created',
      'savings.customer_enrolled',
      'savings.collection_recorded',
      'savings.remittance_approved',
      'savings.money_moved',
    ]);
    for (const r of rows) expect(r.summary).not.toMatch(/Ada|Obi|\+234/);
  });
});

// Every financial date is the Lagos business date. The clock is set by replacing util.wat_date inside a transaction
// that is rolled back, so that the commands run in it see the instant and no other connection does.
describe('financial dates are the Lagos day, at the ends of a day and of the year', () => {
  it.each([
    ['00:30 in Lagos, still the day before in UTC', '2026-06-30T23:30:00Z', '2026-07-01', '2026-07-02'],
    ['23:59 in Lagos', '2026-06-30T22:59:00Z', '2026-06-30', '2026-07-01'],
    ['00:30 in Lagos on 1 January', '2026-12-31T23:30:00Z', '2027-01-01', '2027-01-02'],
    ['23:59 in Lagos on 31 December', '2026-12-31T22:59:00Z', '2026-12-31', '2027-01-01'],
  ])('%s', async (_, instant, day, next) => {
    const { b, agent, customerId } = await saver({
      kind: 'flexible',
      amount: 1,
      rule: 'percentage',
      bp: 100,
    });
    const account = async (code: string) =>
      (
        await one(
          `SELECT id FROM ledger.accounts WHERE merchant_id = $1 AND code = $2 AND subject_id IS NULL`,
          [b.merchantId, code],
        )
      ).id as string;
    const lines = JSON.stringify([
      { accountId: await account('1200'), side: 'debit', amountMinor: '500' },
      { accountId: await account('3000'), side: 'credit', amountMinor: '500' },
    ]);
    await owner.query('BEGIN');
    try {
      await owner.query(
        `CREATE OR REPLACE FUNCTION util.wat_date(p_at timestamptz DEFAULT now()) RETURNS date
         LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, pg_temp
         AS $fn$ SELECT (TIMESTAMPTZ '${instant}' AT TIME ZONE 'Africa/Lagos')::date $fn$`,
      );
      const run = async (sql: string, params: unknown[]) => (await owner.query(sql, params)).rows[0];
      const manual = async (date: string) => {
        const k = key();
        const fp = hash();
        await run(`SELECT * FROM util.claim_idempotency($1, 'ledger.manual_entry', $2, $3)`, [
          b.session,
          k,
          fp,
        ]);
        return run(`SELECT * FROM ledger.post_manual_entry($1, $2, $3, $4::date, 'Cash put in', $5)`, [
          b.session,
          k,
          fp,
          date,
          lines,
        ]);
      };
      expect((await manual(next)).outcome).not.toBe('ok');
      const entered = await manual(day);
      expect(entered.outcome).toBe('ok');
      const k = key();
      const fp = hash();
      await run(`SELECT * FROM util.claim_idempotency($1, 'ledger.entry_reversal', $2, $3)`, [
        b.session,
        k,
        fp,
      ]);
      expect(
        (
          await run(`SELECT * FROM ledger.reverse_entry($1, $2, $3, $4)`, [
            b.session,
            entered.entry_id,
            k,
            fp,
          ])
        ).outcome,
      ).toBe('ok');

      const collect = () =>
        run(`SELECT * FROM savings.record_collection($1, $2, 100000, $3)`, [
          agent.session,
          customerId,
          key(),
        ]);
      const first = await collect();
      expect(first).toMatchObject({ outcome: 'ok' });
      expect(
        (await run(`SELECT collected_on::text AS day FROM savings.collections WHERE id = $1`, [first.id]))
          .day,
      ).toBe(day);
      expect(
        (
          await run(`SELECT * FROM savings.approve_remittance($1, $2, $3, 100000)`, [
            b.session,
            agent.membershipId,
            [first.id],
          ])
        ).outcome,
      ).toBe('ok');
      const second = await collect();
      expect(
        (
          await run(`SELECT * FROM savings.cancel_collection($1, $2, 'Recorded twice')`, [
            b.session,
            second.id,
          ])
        ).outcome,
      ).toBe('ok');
      expect(
        (
          await run(`SELECT * FROM savings.move_savings($1, $2, 'savings_withdrawal', 1000, $3)`, [
            b.session,
            customerId,
            key(),
          ])
        ).outcome,
      ).toBe('ok');

      const goal = async (offset: number) =>
        (
          await run(`SELECT * FROM savings.set_target_goal($1, $2, 5000, $3::date + $4::int)`, [
            b.session,
            customerId,
            day,
            offset,
          ])
        ).outcome;
      expect(await goal(-1)).toBe('invalid');
      expect(await goal(0)).toBe('ok');

      // Every entry this transaction wrote: the manual one and its reversal, two collections, the approval and its
      // fee, the cancellation and the withdrawal.
      const dates = await owner.query(
        `SELECT effective_date::text AS day, count(*)::int AS n FROM ledger.journal_entries
          WHERE merchant_id = $1 AND created_at = now() GROUP BY 1`,
        [b.merchantId],
      );
      expect(dates.rows).toEqual([{ day, n: 8 }]);
    } finally {
      await owner.query('ROLLBACK');
    }
  });
});

describe('my branch (savings.read_my_branch): a branch-limited person’s own branch and no other', () => {
  const APPROVES = ['merchant.remittances.approve'];
  const read = async (s: string) =>
    (await app.query(`SELECT * FROM savings.read_my_branch($1)`, [s])).rows as {
      branch_id: string;
      may_list_agents: boolean;
      agent_membership_id: string | null;
    }[];
  const agents = async (s: string) => (await read(s)).map((r) => r.agent_membership_id).filter(Boolean);

  /** An agent in each branch with an enrolled customer and one collection waiting; a cashier limited to branch A. */
  async function world() {
    const b = await business();
    const p = await createPackage(b.session);
    const serving = async (branchId: string) => {
      const agent = await member(b, 'agent');
      const customerId = await customer(b, agent.membershipId, branchId);
      expect((await enrol(b.session, customerId, p.id)).outcome).toBe('ok');
      expect((await record(agent.session, customerId, 100_000)).outcome).toBe('ok');
      return { ...agent, customerId };
    };
    const here = await serving(b.branchA);
    const there = await serving(b.branchB);
    const cashier = await member(b, 'staff', { permissions: APPROVES, branchId: b.branchA });
    return { b, here, there, cashier };
  }
  const limit = (membershipId: string, branchId: string) =>
    owner.query(`UPDATE tenancy.merchant_memberships SET branch_id = $2 WHERE id = $1`, [
      membershipId,
      branchId,
    ]);

  it('lists the branch’s agent only: not another branch’s, nor one with nothing to do with it', async () => {
    const { b, here, cashier } = await world();
    await member(b, 'agent');
    expect(await agents(cashier.session)).toEqual([here.membershipId]);
    expect(await read(here.session)).toEqual([]);
    expect(await read(b.session)).toEqual([]); // the owner is limited to no branch
  });

  it('follows a cashier moved to another branch, and answers nothing once that branch is archived', async () => {
    const { b, there, cashier } = await world();
    await limit(cashier.membershipId, b.branchB);
    expect(await agents(cashier.session)).toEqual([there.membershipId]);
    expect((await read(cashier.session))[0]!.branch_id).toBe(b.branchB);
    await owner.query(`UPDATE tenancy.branches SET status = 'archived', archived_at = now() WHERE id = $1`, [
      b.branchB,
    ]);
    expect(await read(cashier.session)).toEqual([]);
  });

  it('keeps the first agent while their collection waits, after the customer is given to another', async () => {
    const { b, here, cashier } = await world();
    const next = await member(b, 'agent');
    const moved = await call(`SELECT outcome FROM customers.assign_agent($1, $2, $3)`, [
      b.session,
      here.customerId,
      next.membershipId,
    ]);
    expect(moved.outcome).toBe('ok');
    expect((await agents(cashier.session)).sort()).toEqual([here.membershipId, next.membershipId].sort());
  });

  it('lists no agent from the next call once approval is revoked, or the business is restricted', async () => {
    const revoked = await world();
    expect(await agents(revoked.cashier.session)).toHaveLength(1);
    await owner.query(
      `DELETE FROM tenancy.role_permissions WHERE role_id =
         (SELECT role_id FROM tenancy.merchant_memberships WHERE id = $1)`,
      [revoked.cashier.membershipId],
    );
    const restricted = await world();
    // A new business has no subscription yet; a restricted one has a suspended one.
    await owner.query(
      `INSERT INTO billing.subscriptions (merchant_id, status, trial_ends_on, anchor_day, next_invoice_on)
       VALUES ($1, 'suspended', util.wat_date(), 1, util.wat_date())`,
      [restricted.b.merchantId],
    );
    for (const { cashier, b } of [revoked, restricted]) {
      expect(await read(cashier.session)).toMatchObject([
        { branch_id: b.branchA, may_list_agents: false, agent_membership_id: null },
      ]);
    }
  });

  it('never reaches another business’s branch', async () => {
    const mine = await world();
    const theirs = await world();
    await expectSqlState(limit(mine.cashier.membershipId, theirs.b.branchA), SQLSTATE.foreignKeyViolation);
    expect(await agents(mine.cashier.session)).toEqual([mine.here.membershipId]);
  });
});

describe('undoing a withdrawal or an approved collection (Q6; rule 11.1; 20261228100000)', () => {
  const claimed = async (s: string, operation: string) => {
    const k = key();
    const fp = hash();
    await app.query(`SELECT * FROM util.claim_idempotency($1, $2, $3, $4)`, [s, operation, k, fp]);
    return [k, fp] as const;
  };
  const ask = async (s: string, type: 'savings_collection' | 'savings_movement', id: string) =>
    call(`SELECT * FROM savings.request_reversal($1, $2, $3, $4, $5, 'Entered by mistake')`, [
      s,
      type,
      id,
      ...(await claimed(s, 'savings.reversal_request')),
    ]);
  const confirm = async (s: string, confirmationId: string) =>
    (
      await call(`SELECT * FROM savings.confirm_reversal($1, $2, $3, $4)`, [
        s,
        confirmationId,
        ...(await claimed(s, 'savings.reversal_confirm')),
      ])
    ).outcome as string;
  const cashStaff = (b: Business, permission: string, branchId?: string) =>
    member(b, 'staff', { permissions: ['merchant.savings.read', permission], branchId: branchId ?? null });
  const unbalanced = async (b: Business) =>
    Number(
      (
        await one(
          `SELECT coalesce(sum(CASE l.side WHEN 'debit' THEN l.amount_minor ELSE -l.amount_minor END), 0)::text AS d
             FROM ledger.journal_lines l WHERE l.merchant_id = $1`,
          [b.merchantId],
        )
      ).d,
    );

  /** A flexible package taking 1%, one approved collection of 1,000.00. */
  async function funded(
    pkg: Parameters<typeof createPackage>[1] = { kind: 'flexible', amount: 1, rule: 'percentage', bp: 100 },
  ) {
    const s = await saver(pkg);
    const c = await record(s.agent.session, s.customerId, 100_000);
    expect((await approve(s.b.session, s.agent.membershipId, [c.id], 100_000)).outcome).toBe('ok');
    return { ...s, collectionId: c.id as string };
  }

  it('a request is unknown when confirmed or withdrawn as the other type, and nothing changes', async () => {
    const { b, customerId, collectionId } = await funded();
    const cashier = await member(b, 'staff', {
      permissions: ['merchant.savings.read', 'merchant.remittances.approve', 'merchant.withdrawals.create'],
      branchId: null,
    });
    // The owner approved the hand-in, so asking about the collection needs another who could confirm it.
    await cashStaff(b, 'merchant.remittances.approve');
    const m = await move(cashier.session, customerId, 'savings_withdrawal', 10_000);
    expect(m.outcome).toBe('ok');
    const asked = {
      savings_collection: (await ask(cashier.session, 'savings_collection', collectionId)).confirmation_id,
      savings_movement: (await ask(cashier.session, 'savings_movement', m.id)).confirmation_id,
    };
    const state = () =>
      one(
        `SELECT (SELECT count(*) FROM ledger.journal_entries WHERE merchant_id = $1)::int AS entries,
                (SELECT string_agg(status, ',' ORDER BY id) FROM tenancy.confirmation_requests
                  WHERE merchant_id = $1) AS requests,
                (SELECT count(*) FROM audit.audit_events WHERE merchant_id = $1)::int AS events`,
        [b.merchantId],
      );
    // Both were really asked: an id that does not exist would be unknown whatever its type.
    expect(Object.values(asked).every(Boolean)).toBe(true);
    const before = await state();
    for (const [mine, other] of [
      ['savings_collection', 'savings_movement'],
      ['savings_movement', 'savings_collection'],
    ] as const) {
      const [k, fp] = await claimed(b.session, 'savings.reversal_confirm');
      const confirmed = await call(
        `SELECT * FROM savings.confirm_reversal($1, $2, $3, $4, NULL, NULL, NULL, $5)`,
        [b.session, asked[mine], k, fp, other],
      );
      expect(confirmed.outcome).toBe('not_found');
      const withdrawn = await call(
        `SELECT * FROM tenancy.withdraw_confirmation($1, $2, NULL, NULL, NULL, $3)`,
        [cashier.session, asked[mine], other],
      );
      expect(withdrawn.outcome).toBe('not_found');
    }
    expect(await state()).toEqual(before);
    // Each as its own type still does.
    const [k, fp] = await claimed(b.session, 'savings.reversal_confirm');
    const own = await call(`SELECT * FROM savings.confirm_reversal($1, $2, $3, $4, NULL, NULL, NULL, $5)`, [
      b.session,
      asked.savings_movement,
      k,
      fp,
      'savings_movement',
    ]);
    expect(own.outcome).toBe('ok');
    const gone = await call(`SELECT * FROM tenancy.withdraw_confirmation($1, $2, NULL, NULL, NULL, $3)`, [
      cashier.session,
      asked.savings_collection,
      'savings_collection',
    ]);
    expect(gone.outcome).toBe('ok');
  });

  it('an expired request is refused and changes nothing; it can be asked again', async () => {
    const { b, customerId, collectionId } = await funded();
    const cashier = await cashStaff(b, 'merchant.remittances.approve');
    const second = await cashStaff(b, 'merchant.remittances.approve');
    const asked = await ask(cashier.session, 'savings_collection', collectionId);
    expect(asked.outcome).toBe('ok');
    await owner.query(`UPDATE tenancy.confirmation_requests SET expires_at = now() WHERE id = $1`, [
      asked.confirmation_id,
    ]);
    const before = await balance(customerId, '2100');
    expect(await confirm(second.session, asked.confirmation_id)).toBe('expired');
    expect(await balance(customerId, '2100')).toBe(before);
    expect((await ask(cashier.session, 'savings_collection', collectionId)).outcome).toBe('ok');
  });

  it('a withdrawal: two people, its mirror once, dated today, in the activity record', async () => {
    const { b, customerId } = await funded();
    const cashier = await cashStaff(b, 'merchant.withdrawals.create');
    const cash = await systemBalance(b, '1200');
    const m = await move(cashier.session, customerId, 'savings_withdrawal', 40_000);
    expect(m.outcome).toBe('ok');

    const asked = await ask(cashier.session, 'savings_movement', m.id);
    expect(asked.outcome).toBe('ok');
    expect((await ask(b.session, 'savings_movement', m.id)).outcome).toBe('already_waiting');
    // The one who made it asked: they may not confirm it.
    expect(await confirm(cashier.session, asked.confirmation_id)).toBe('second_person_needed');
    expect(await confirm(b.session, asked.confirmation_id)).toBe('ok');

    expect(await balance(customerId, '2100')).toBe(99_000);
    expect(await systemBalance(b, '1200')).toBe(cash);
    expect(await unbalanced(b)).toBe(0);
    expect(await confirm(b.session, asked.confirmation_id)).toBe('decided');
    expect((await ask(b.session, 'savings_movement', m.id)).outcome).toBe('already_reversed');
    const mirror = await one(
      `SELECT e.effective_date = util.wat_date() AS today, x.entry_id <> e.id AS added
         FROM savings.movements x JOIN ledger.journal_entries e ON e.reverses_entry_id = x.entry_id WHERE x.id = $1`,
      [m.id],
    );
    expect(mirror).toEqual({ today: true, added: true });
    const seen = await app.query(`SELECT subject_id FROM savings.reversals_of($1, $2)`, [b.session, [m.id]]);
    expect(seen.rows).toEqual([{ subject_id: m.id }]);
    const event = await one(
      `SELECT summary ->> 'secondPerson' AS second FROM audit.audit_events
        WHERE merchant_id = $1 AND action = 'savings.movement_reversed'`,
      [b.merchantId],
    );
    expect(event.second).toBe('true');
  });

  it('a business with nobody else: the owner alone, and the record says so', async () => {
    const { b, customerId, collectionId } = await funded();
    const m = await move(b.session, customerId, 'savings_withdrawal', 10_000);
    const asked = await ask(b.session, 'savings_movement', m.id);
    expect(await confirm(b.session, asked.confirmation_id)).toBe('ok');
    const collection = await ask(b.session, 'savings_collection', collectionId);
    expect(await confirm(b.session, collection.confirmation_id)).toBe('ok');
    const { rows } = await owner.query(
      `SELECT DISTINCT second_person FROM tenancy.confirmation_requests WHERE merchant_id = $1`,
      [b.merchantId],
    );
    expect(rows).toEqual([{ second_person: false }]);
  });

  it('refused, changing nothing, while the money has gone elsewhere', async () => {
    const { b, customerId, collectionId } = await funded();
    const moved = await move(b.session, customerId, 'to_target', 30_000);
    expect((await move(b.session, customerId, 'target_withdrawal', 30_000)).outcome).toBe('ok');
    const back = await ask(b.session, 'savings_movement', moved.id);
    expect(await confirm(b.session, back.confirmation_id)).toBe('insufficient_balance');
    const collection = await ask(b.session, 'savings_collection', collectionId);
    expect(await confirm(b.session, collection.confirmation_id)).toBe('insufficient_balance');
    expect(await balance(customerId, '2100')).toBe(69_000);
    expect(
      (await one(`SELECT count(*)::int AS n FROM savings.reversals WHERE merchant_id = $1`, [b.merchantId]))
        .n,
    ).toBe(0);
    expect(
      (
        await one(
          `SELECT count(*)::int AS n FROM ledger.journal_entries WHERE merchant_id = $1 AND reverses_entry_id IS NOT NULL`,
          [b.merchantId],
        )
      ).n,
    ).toBe(0);
  });

  it.each([
    ['first contribution', { kind: 'fixed', amount: 100_000, rule: 'first_contribution' }, '4100', 100_000],
    ['percentage', { kind: 'flexible', amount: 1, rule: 'percentage', bp: 100 }, '4110', 1_000],
  ] as const)(
    'a %s package: the opener after the others; nothing left; entered anew, the fee is taken again',
    async (_name, pkg, income, fee) => {
      const { b, agent, customerId, collectionId } = await funded(pkg);
      const later = await record(agent.session, customerId, 200_000);
      expect((await approve(b.session, agent.membershipId, [later.id], 200_000)).outcome).toBe('ok');
      const officeBefore = await systemBalance(b, '1200');

      expect((await ask(b.session, 'savings_collection', collectionId)).outcome).toBe(
        'later_collections_first',
      );
      const second = await ask(b.session, 'savings_collection', later.id);
      expect(await confirm(b.session, second.confirmation_id)).toBe('ok');
      expect(await systemBalance(b, '1200')).toBe(officeBefore - 200_000);
      const first = await ask(b.session, 'savings_collection', collectionId);
      expect(await confirm(b.session, first.confirmation_id)).toBe('ok');

      expect(await balance(customerId, '2100')).toBe(0);
      expect(await systemBalance(b, income)).toBe(0);
      expect(await systemBalance(b, '1200')).toBe(0);
      expect(await systemBalance(b, '2190')).toBe(0);
      expect(await balance(agent.membershipId, '1210')).toBe(0);
      expect(await unbalanced(b)).toBe(0);
      // The status is as it was: a release before this one reads it.
      expect((await one(`SELECT status FROM savings.collections WHERE id = $1`, [collectionId])).status).toBe(
        'approved',
      );

      const anew = await record(agent.session, customerId, 100_000);
      expect((await approve(b.session, agent.membershipId, [anew.id], 100_000)).outcome).toBe('ok');
      expect(await systemBalance(b, income)).toBe(fee);
      const { rows } = await owner.query(
        `SELECT number, voided_at IS NULL AS standing FROM savings.cycles WHERE customer_id = $1 ORDER BY created_at`,
        [customerId],
      );
      expect(rows).toEqual([
        { number: 1, standing: false },
        { number: 1, standing: true },
      ]);
      // Entered again the same day: the same start day as the one set aside, and one fee stands.
      const days = await one(
        `SELECT count(DISTINCT starts_on)::int AS n FROM savings.cycles WHERE customer_id = $1`,
        [customerId],
      );
      expect(days.n).toBe(1);
      // The hand-ins keep what was handed in, and say what was undone of them.
      const handIns = await owner.query(
        `SELECT id, collection_count, cash_minor::int AS cash FROM savings.remittances
          WHERE merchant_id = $1 ORDER BY created_at, id`,
        [b.merchantId],
      );
      const { rows: said } = await app.query(
        `SELECT remittance_id, undone_count, undone_minor::int AS undone FROM savings.remittance_reversals($1, $2)`,
        [b.session, handIns.rows.map((h) => h.id)],
      );
      expect(
        handIns.rows.map((h) => {
          const u = said.find((s) => s.remittance_id === h.id);
          return [h.collection_count, h.cash, u?.undone_count ?? 0, u?.undone ?? 0];
        }),
      ).toEqual([
        [1, 100_000, 1, 100_000],
        [1, 200_000, 1, 200_000],
        [1, 100_000, 0, 0],
      ]);
    },
  );

  it('the opener of an earlier cycle, undone once a later cycle stands: the later one is untouched', async () => {
    const { b, agent, customerId, collectionId } = await funded({
      kind: 'fixed',
      amount: 100_000,
      rule: 'first_contribution',
    });
    await owner.query(
      `UPDATE savings.cycles SET starts_on = current_date - 40, ends_on = current_date - 10 WHERE customer_id = $1`,
      [customerId],
    );
    const next = await record(agent.session, customerId, 100_000);
    expect((await approve(b.session, agent.membershipId, [next.id], 100_000)).outcome).toBe('ok');
    const later = () =>
      one(
        `SELECT y.number, y.starts_on::text AS starts_on, x.fee_minor::int AS fee
           FROM savings.collections x JOIN savings.cycles y ON y.id = x.cycle_id
          WHERE x.id = $1 AND y.voided_at IS NULL`,
        [next.id],
      );
    const before = await later();
    const asked = await ask(b.session, 'savings_collection', collectionId);
    expect(await confirm(b.session, asked.confirmation_id)).toBe('ok');
    expect(await later()).toEqual(before);
    expect(await systemBalance(b, '4100')).toBe(100_000);
  });

  it('two hand-ins that overlap: the one that opened the cycle is known, though the other began first', async () => {
    const { b, agent, customerId } = await saver({
      kind: 'fixed',
      amount: 100_000,
      rule: 'first_contribution',
    });
    const early = await record(agent.session, customerId, 100_000);
    const opener = await record(agent.session, customerId, 100_000);
    const slow = await connectAs('app');
    try {
      // This transaction begins first, so its collection's approval time is the earlier one, and commits last.
      await slow.query('BEGIN');
      expect((await approve(b.session, agent.membershipId, [opener.id], 100_000)).outcome).toBe('ok');
      const late = await slow.query(`SELECT * FROM savings.approve_remittance($1, $2, $3, $4)`, [
        b.session,
        agent.membershipId,
        [early.id],
        100_000,
      ]);
      expect(late.rows[0].outcome).toBe('ok');
      await slow.query('COMMIT');
    } finally {
      await slow.end();
    }
    const times = await one(
      `SELECT (SELECT approved_at FROM savings.collections WHERE id = $1)
              < (SELECT approved_at FROM savings.collections WHERE id = $2) AS overlapped`,
      [early.id, opener.id],
    );
    expect(times.overlapped).toBe(true);

    expect((await ask(b.session, 'savings_collection', opener.id)).outcome).toBe('later_collections_first');
    for (const id of [early.id, opener.id]) {
      const asked = await ask(b.session, 'savings_collection', id);
      expect(asked.outcome).toBe('ok');
      expect(await confirm(b.session, asked.confirmation_id)).toBe('ok');
    }
    expect(await systemBalance(b, '4100')).toBe(0);
    const anew = await record(agent.session, customerId, 100_000);
    expect((await approve(b.session, agent.membershipId, [anew.id], 100_000)).outcome).toBe('ok');
    expect(await systemBalance(b, '4100')).toBe(100_000);
    expect(await unbalanced(b)).toBe(0);
  });

  it('nobody meets a dead end: whoever approved does not leave the only other person to ask', async () => {
    const s = await saver({ kind: 'flexible', amount: 1, rule: 'percentage', bp: 100 });
    const manager = await cashStaff(s.b, 'merchant.remittances.approve');
    const c = await record(s.agent.session, s.customerId, 100_000);
    expect((await approve(manager.session, s.agent.membershipId, [c.id], 100_000)).outcome).toBe('ok');
    // The owner asking would leave nobody to confirm: the manager approved it, so the manager asks.
    expect((await ask(s.b.session, 'savings_collection', c.id)).outcome).toBe('ask_another');
    const asked = await ask(manager.session, 'savings_collection', c.id);
    expect(await confirm(s.b.session, asked.confirmation_id)).toBe('ok');
  });

  it('a deactivated customer is refused until reactivated', async () => {
    const { b, customerId, collectionId } = await funded();
    const status = (to: string) =>
      owner.query(
        `UPDATE customers.customers
            SET status = $2, deactivated_at = CASE WHEN $2 = 'deactivated' THEN now() END WHERE id = $1`,
        [customerId, to],
      );
    await status('deactivated');
    expect((await ask(b.session, 'savings_collection', collectionId)).outcome).toBe('deactivated_customer');
    await status('active');
    expect((await ask(b.session, 'savings_collection', collectionId)).outcome).toBe('ok');
  });

  it('refused for a collection not handed in, a removed customer, another branch and another business', async () => {
    const { b, agent, customerId, collectionId } = await funded();
    const waiting = await record(agent.session, customerId, 5_000);
    expect((await ask(b.session, 'savings_collection', waiting.id)).outcome).toBe('invalid_status');
    const elsewhere = await cashStaff(b, 'merchant.remittances.approve', b.branchB);
    expect((await ask(elsewhere.session, 'savings_collection', collectionId)).outcome).toBe('not_found');
    const other = await business();
    expect((await ask(other.session, 'savings_collection', collectionId)).outcome).toBe('not_found');
    const reader = await member(b, 'staff', { permissions: ['merchant.savings.read'] });
    expect((await ask(reader.session, 'savings_collection', collectionId)).outcome).toBe('forbidden');

    expect((await cancel(b.session, waiting.id)).outcome).toBe('ok');
    const m = await move(b.session, customerId, 'savings_withdrawal', 99_000);
    expect(m.outcome).toBe('ok');
    expect(
      (await call(`SELECT * FROM customers.anonymise_customer($1, $2)`, [b.session, customerId])).outcome,
    ).toBe('ok');
    expect((await ask(b.session, 'savings_movement', m.id)).outcome).toBe('inactive_customer');
  });

  it('removing the customer’s details takes the words given for an undoing', async () => {
    const { b, customerId, collectionId } = await funded();
    const asked = await ask(b.session, 'savings_collection', collectionId);
    expect(await confirm(b.session, asked.confirmation_id)).toBe('ok');
    expect(
      (await call(`SELECT * FROM customers.anonymise_customer($1, $2)`, [b.session, customerId])).outcome,
    ).toBe('ok');
    // The words stand in one place, the request the undoing came from.
    const left = await one(
      `SELECT q.reason FROM savings.reversals r JOIN tenancy.confirmation_requests q ON q.id = r.confirmation_id
        WHERE r.subject_id = $1`,
      [collectionId],
    );
    expect(left.reason).toBe("Removed with the customer's details");
  });
});
