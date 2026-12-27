import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectAs, expectSqlState, SQLSTATE } from './support/db.js';
import {
  claim,
  clearOutbox,
  enqueue,
  hold,
  PLATFORM_EVENT,
  release,
  resetOutbox,
  type Claimed,
} from './support/outbox.js';

// Dispatch of a claimed event into in-app notices (P12 plan §4.1, §4.2; J-03). The relay connects as
// alphakolect_platform and names only a permission: the database picks the recipients, inside the event's own business.

const ARGON = `$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$x`;
const email = (tag: string) => `${tag}-${randomBytes(6).toString('hex')}@example.test`;

let owner: pg.Client;
let platform: pg.Client;
let app: pg.Client;
let worker: pg.Client;
let coreJobs: pg.Client;

type Person = { identityId: string };
type Business = { merchantId: string; owner: Person; reader: Person; other: Person; gone: Person };
let a: Business;
let b: Business;
let admin: Person;

const one = async (sql: string, params: unknown[]) => (await owner.query(sql, params)).rows[0];

async function staff(merchantId: string, permission: string): Promise<Person> {
  const identity = await one(
    `INSERT INTO identity.identities (email, email_verified_at, password_hash) VALUES ($1, now(), $2) RETURNING id`,
    [email('staff'), ARGON],
  );
  const role = await one(`INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, $2) RETURNING id`, [
    merchantId,
    email('role'),
  ]);
  await owner.query(
    `INSERT INTO tenancy.role_permissions (merchant_id, role_id, permission) VALUES ($1, $2, $3)`,
    [merchantId, role.id, permission],
  );
  await owner.query(
    `INSERT INTO tenancy.merchant_memberships (merchant_id, identity_id, kind, role_id) VALUES ($1, $2, 'staff', $3)`,
    [merchantId, identity.id, role.id],
  );
  return { identityId: identity.id as string };
}

async function business(): Promise<Business> {
  const s = await one(`SELECT * FROM identity.signup_merchant_owner($1, $2, 'Dispatch Ltd')`, [
    email('o'),
    ARGON,
  ]);
  const merchantId = s.merchant_id as string;
  const gone = await staff(merchantId, 'merchant.savings.read');
  await owner.query(
    `UPDATE tenancy.merchant_memberships SET status = 'deactivated', deactivated_at = now() WHERE identity_id = $1`,
    [gone.identityId],
  );
  return {
    merchantId,
    owner: { identityId: s.identity_id as string },
    reader: await staff(merchantId, 'merchant.savings.read'),
    other: await staff(merchantId, 'merchant.branches.read'),
    gone,
  };
}

beforeAll(async () => {
  [owner, platform, app, worker, coreJobs] = await Promise.all([
    connectAs('migrator'),
    connectAs('platform'),
    connectAs('app'),
    connectAs('worker'),
    connectAs('core_jobs'),
  ]);
  a = await business();
  b = await business();
  const created = await one(`SELECT identity.bootstrap_super_admin($1, true) AS id`, [email('admin')]);
  admin = { identityId: created.id as string };
});
beforeEach(async () => {
  await owner.query(`TRUNCATE notifications.notifications`);
  await resetOutbox(owner);
});
afterAll(async () => {
  await owner.query(`TRUNCATE notifications.notifications`);
  await clearOutbox(owner);
  await Promise.all([owner, platform, app, worker, coreJobs].map((c) => c.end()));
});

const notice = (permission: string, ruleId = 'team') => ({
  ruleId,
  permission,
  type: 'harness.tenant_thing',
  title: 'Something happened',
  body: 'A thing happened in your business.',
});

const dispatch = async (c: Claimed, notices: object[]) =>
  (
    await platform.query(`SELECT jobs.record_event_dispatched($1, $2, $3::jsonb) AS n`, [
      c.event_id,
      c.lease_token,
      JSON.stringify(notices),
    ])
  ).rows[0].n as number;

const claimOne = async (merchantId: string | null) => {
  await enqueue(owner, merchantId ? { merchantId } : { merchantId, name: PLATFORM_EVENT });
  return (await claim(platform, 1))[0]!;
};

const recipients = async () =>
  (
    await owner.query<{ identity_id: string; merchant_id: string | null; audience: string }>(
      `SELECT identity_id, merchant_id, audience FROM notifications.notifications ORDER BY identity_id`,
    )
  ).rows;
const ids = (...people: Person[]) => people.map((p) => p.identityId).sort();

describe('who is told', () => {
  it('the active members of the event’s own business who hold the permission, and no one else', async () => {
    const c = await claimOne(a.merchantId);
    expect(await dispatch(c, [notice('merchant.savings.read')])).toBe(2);
    const rows = await recipients();
    expect(rows.map((r) => r.identity_id)).toEqual(ids(a.owner, a.reader));
    expect(new Set(rows.map((r) => `${r.audience}:${r.merchant_id}`))).toEqual(
      new Set([`merchant:${a.merchantId}`]),
    );
  });

  it('a platform event reaches platform staff only', async () => {
    const c = await claimOne(null);
    expect(await dispatch(c, [notice('platform.audit.read')])).toBeGreaterThanOrEqual(1);
    const rows = await recipients();
    expect(rows.map((r) => r.identity_id)).toContain(admin.identityId);
    expect(rows.every((r) => r.audience === 'platform' && r.merchant_id === null)).toBe(true);
    for (const p of [a.owner, b.owner]) expect(rows.map((r) => r.identity_id)).not.toContain(p.identityId);
  });

  it('a person matched by two rules gets one notice for each, and a repeat adds nothing', async () => {
    const c = await claimOne(a.merchantId);
    expect(
      await dispatch(c, [notice('merchant.savings.read'), notice('merchant.branches.read', 'branches')]),
    ).toBe(4);
    await expect(dispatch(c, [notice('merchant.savings.read')])).resolves.toBe(-1);
    expect(await recipients()).toHaveLength(4);
  });

  it('refuses a permission of the other scope, an unknown one and free fields', async () => {
    const c = await claimOne(a.merchantId);
    for (const bad of [
      notice('platform.audit.read'),
      notice('merchant.not.a.permission'),
      { ...notice('merchant.savings.read'), identityId: b.owner.identityId },
      { ...notice('merchant.savings.read'), title: 'x'.repeat(121) },
    ]) {
      await expectSqlState(dispatch(c, [bad]), SQLSTATE.checkViolation);
    }
    expect(await recipients()).toEqual([]);
    expect(await dispatch(c, [notice('merchant.savings.read')])).toBe(2);
  });

  it('a stale claim writes nothing, and a held relay takes nothing', async () => {
    const c = await claimOne(a.merchantId);
    await hold(owner);
    await expectSqlState(dispatch(c, [notice('merchant.savings.read')]), '55000');
    await release(owner);
    expect(await dispatch(c, [notice('merchant.savings.read')])).toBe(-1);
    expect(await recipients()).toEqual([]);
  });
});

describe('a notice about one branch (the branch rule of ADR-15)', () => {
  const branch = async (merchantId: string) =>
    (
      await one(`INSERT INTO tenancy.branches (merchant_id, name) VALUES ($1, $2) RETURNING id`, [
        merchantId,
        email('branch'),
      ])
    ).id as string;
  const limitTo = (person: Person, branchId: string) =>
    owner.query(`UPDATE tenancy.merchant_memberships SET branch_id = $2 WHERE identity_id = $1`, [
      person.identityId,
      branchId,
    ]);

  it('reaches that branch’s staff and business-wide members, not another branch’s', async () => {
    const [here, there] = [await branch(a.merchantId), await branch(a.merchantId)];
    const local = await staff(a.merchantId, 'merchant.savings.read');
    const elsewhere = await staff(a.merchantId, 'merchant.savings.read');
    await limitTo(local, here);
    await limitTo(elsewhere, there);
    const c = await claimOne(a.merchantId);
    await dispatch(c, [{ ...notice('merchant.savings.read'), branchId: here }]);
    const told = (await recipients()).map((r) => r.identity_id);
    expect(told).toEqual(ids(a.owner, a.reader, local));
    expect(told).not.toContain(elsewhere.identityId);
  });

  it('reaches no member limited to the branch once it is archived', async () => {
    const closed = await branch(a.merchantId);
    const local = await staff(a.merchantId, 'merchant.savings.read');
    await limitTo(local, closed);
    await owner.query(`UPDATE tenancy.branches SET status = 'archived', archived_at = now() WHERE id = $1`, [
      closed,
    ]);
    const c = await claimOne(a.merchantId);
    await dispatch(c, [{ ...notice('merchant.savings.read'), branchId: closed }]);
    expect((await recipients()).map((r) => r.identity_id)).not.toContain(local.identityId);
  });

  /** Who each rule told, by rule. */
  const toldByRule = async () => {
    const { rows } = await owner.query<{ rule_id: string; identity_id: string }>(
      `SELECT rule_id, identity_id FROM notifications.notifications ORDER BY rule_id, identity_id`,
    );
    const by: Record<string, string[]> = {};
    for (const r of rows) (by[r.rule_id] ??= []).push(r.identity_id);
    return by;
  };

  // #64 added allBranchesOnly to the function every producer's notices pass through: without it, or with it false, a
  // notice that names no branch reaches who it did before
  it('a notice with no branch reaches members limited to one, open or archived, unless it asks otherwise', async () => {
    const shop = await business();
    const [here, closed] = [await branch(shop.merchantId), await branch(shop.merchantId)];
    const local = await staff(shop.merchantId, 'merchant.savings.read');
    const stranded = await staff(shop.merchantId, 'merchant.savings.read');
    await limitTo(local, here);
    await limitTo(stranded, closed);
    await owner.query(`UPDATE tenancy.branches SET status = 'archived', archived_at = now() WHERE id = $1`, [
      closed,
    ]);
    const c = await claimOne(shop.merchantId);
    await dispatch(c, [
      notice('merchant.savings.read', 'plain'),
      { ...notice('merchant.savings.read', 'off'), allBranchesOnly: false },
      { ...notice('merchant.savings.read', 'on'), allBranchesOnly: true },
    ]);
    const everyone = ids(shop.owner, shop.reader, local, stranded);
    expect(await toldByRule()).toEqual({
      plain: everyone,
      off: everyone,
      on: ids(shop.owner, shop.reader),
    });
  });

  it('a platform event tells the same staff whether or not a notice asks for all branches', async () => {
    const c = await claimOne(null);
    await dispatch(c, [
      notice('platform.audit.read', 'plain'),
      { ...notice('platform.audit.read', 'on'), allBranchesOnly: true },
    ]);
    const told = await toldByRule();
    expect(told.plain).toContain(admin.identityId);
    expect(told.on).toEqual(told.plain);
  });

  it('refuses another business’s branch, and a branch on a platform event', async () => {
    const theirs = await branch(b.merchantId);
    const c = await claimOne(a.merchantId);
    await expectSqlState(
      dispatch(c, [{ ...notice('merchant.savings.read'), branchId: theirs }]),
      SQLSTATE.checkViolation,
    );
    const p = await claimOne(null);
    await expectSqlState(
      dispatch(p, [{ ...notice('platform.audit.read'), branchId: theirs }]),
      SQLSTATE.checkViolation,
    );
    expect(await recipients()).toEqual([]);
  });
});

describe('the relay’s role (§20.6)', () => {
  it('claims, records and retries, and reaches nothing else', async () => {
    const { rows } = await owner.query(
      `SELECT n.nspname || '.' || p.proname AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE EXISTS (SELECT 1 FROM aclexplode(p.proacl) x WHERE x.grantee = 'alphakolect_platform'::regrole)
        ORDER BY 1`,
    );
    expect(rows.map((r) => r.fn)).toEqual([
      'jobs.claim_events',
      'jobs.record_event_dispatched',
      'jobs.report_dead_events',
      'jobs.retry_event',
    ]);
    for (const sql of [
      `SELECT * FROM notifications.notifications`,
      `SELECT * FROM jobs.outbox_events`,
      `SELECT * FROM identity.identities`,
      `SELECT * FROM jobs.claim_schedule(1)`,
      `SELECT jobs.complete_event(NULL, NULL)`,
    ]) {
      await expectSqlState(platform.query(sql), SQLSTATE.insufficientPrivilege);
    }
  });

  it('no other role can dispatch, and the application reads no notice directly', async () => {
    for (const client of [app, worker, coreJobs]) {
      await expectSqlState(
        client.query(`SELECT jobs.record_event_dispatched(NULL, NULL, '[]')`),
        SQLSTATE.insufficientPrivilege,
      );
      await expectSqlState(
        client.query(`SELECT * FROM notifications.notifications`),
        SQLSTATE.insufficientPrivilege,
      );
    }
  });
});
