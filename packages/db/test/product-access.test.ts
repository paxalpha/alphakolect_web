import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectAs, expectSqlState, SQLSTATE } from './support/db.js';
import { giveSecondFactor } from './support/second-factor.js';

// The switches for loans and investments: per business, off until the operator switches them on
// (tenancy.set_product_access). Never switched on, nobody of the business holds any permission of the product, its owner
// included; switched off again, nothing new is taken on and what exists is still seen through.

let app: pg.Client;
let op: pg.Client; // the operator (migrator connection)
beforeAll(async () => {
  [app, op] = await Promise.all([connectAs('app'), connectAs('migrator')]);
});
afterAll(async () => {
  await Promise.all([app.end(), op.end()]);
});

const hash = () => createHash('sha256').update(randomBytes(32)).digest('hex');
const ARGON = `$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$x`;
const email = () => `product-${randomBytes(6).toString('hex')}@example.test`;
const one = async (sql: string, params: unknown[] = []) => (await op.query(sql, params)).rows[0];

const set = async (
  merchantId: string,
  product: string,
  enabled: boolean | null,
  reason: string | null,
  by: string | null = 'Ada Operator',
) =>
  (
    await one(`SELECT outcome FROM tenancy.set_product_access($1, $2, $3, $4, $5)`, [
      merchantId,
      product,
      enabled,
      reason,
      by,
    ])
  ).outcome as string;

async function session(identityId: string, membershipId: string) {
  await giveSecondFactor(identityId);
  return (
    await app.query(
      `SELECT session_id FROM identity.create_session($1, 'merchant', $2, 'full', $3, 86400, 1209600, NULL, NULL)`,
      [identityId, membershipId, hash()],
    )
  ).rows[0].session_id as string;
}

/** A business: its owner's session and a staff member whose role may read loans and investments. */
async function business() {
  const {
    rows: [s],
  } = await app.query(`SELECT * FROM identity.signup_merchant_owner($1, $2, 'Switched Ltd')`, [
    email(),
    ARGON,
  ]);
  const verification = hash();
  await app.query(`SELECT identity.issue_one_time_token($1, 'email_verification', $2, 3600, NULL)`, [
    s.identity_id,
    verification,
  ]);
  await app.query(`SELECT identity.verify_email($1)`, [verification]);
  const ownerMembership = (
    await one(`SELECT id FROM tenancy.merchant_memberships WHERE identity_id = $1`, [s.identity_id])
  ).id as string;
  const roleId = (
    await one(`INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, 'Lender') RETURNING id`, [
      s.merchant_id,
    ])
  ).id as string;
  for (const permission of ['merchant.loans.read', 'merchant.investments.read'])
    await op.query(
      `INSERT INTO tenancy.role_permissions (merchant_id, role_id, permission) VALUES ($1, $2, $3)`,
      [s.merchant_id, roleId, permission],
    );
  const staffIdentity = (
    await one(
      `INSERT INTO identity.identities (email, email_verified_at, password_hash) VALUES ($1, now(), $2) RETURNING id`,
      [email(), ARGON],
    )
  ).id as string;
  const staffMembership = (
    await one(
      `INSERT INTO tenancy.merchant_memberships (merchant_id, identity_id, kind, role_id) VALUES ($1, $2, 'staff', $3) RETURNING id`,
      [s.merchant_id, staffIdentity, roleId],
    )
  ).id as string;
  return {
    merchantId: s.merchant_id as string,
    owner: await session(s.identity_id, ownerMembership),
    staff: await session(staffIdentity, staffMembership),
  };
}

const held = async (sessionId: string, product: 'loans' | 'investments') =>
  (
    (await one(`SELECT permissions FROM identity.session_authority($1)`, [sessionId])).permissions as string[]
  ).filter((p) => p.startsWith(`merchant.${product}.`));
const createProduct = async (sessionId: string) =>
  (
    await app.query(
      `SELECT outcome FROM loans.create_product($1, $2, 1000, 'weekly', 4, 0, 1000, 100000000)`,
      [sessionId, `Switch ${randomBytes(4).toString('hex')}`],
    )
  ).rows[0].outcome as string;

describe('the product switches', () => {
  it('are off for a new business: its owner holds no permission of either product and no command runs', async () => {
    const b = await business();
    for (const product of ['loans', 'investments'] as const) {
      expect(await held(b.owner, product)).toEqual([]);
      expect(await held(b.staff, product)).toEqual([]);
    }
    expect(await createProduct(b.owner)).toBe('forbidden');
  });

  it('switch one product of one business on, and off again', async () => {
    const b = await business();
    const other = await business();
    expect(await set(b.merchantId, 'loans', true, 'Pilot')).toBe('ok');
    expect(await held(b.owner, 'loans')).toContain('merchant.loans.manage');
    expect(await held(b.staff, 'loans')).toEqual(['merchant.loans.read']);
    expect(await held(b.owner, 'investments')).toEqual([]);
    expect(await held(other.owner, 'loans')).toEqual([]);
    expect(await createProduct(b.owner)).toBe('ok');
    expect(await createProduct(other.owner)).toBe('forbidden');

    expect(await set(b.merchantId, 'loans', false, 'Pause')).toBe('ok');
    // Nothing new: no product, application, approval or disbursement. What exists is still read.
    for (const permission of ['manage', 'apply', 'approve', 'disburse'])
      expect(await held(b.owner, 'loans')).not.toContain(`merchant.loans.${permission}`);
    expect(await held(b.owner, 'loans')).toContain('merchant.loans.read');
    expect(await held(b.staff, 'loans')).toEqual(['merchant.loans.read']);
    expect(await createProduct(b.owner)).toBe('forbidden');
    // Switched on again, everything is back.
    expect(await set(b.merchantId, 'loans', true, 'Resume')).toBe('ok');
    expect(await createProduct(b.owner)).toBe('ok');
  });

  it('a business never switched on holds nothing, however often the switch is set off', async () => {
    const b = await business();
    expect(await set(b.merchantId, 'loans', false, 'Not yet')).toBe('ok');
    expect(await set(b.merchantId, 'loans', false, 'Still not')).toBe('ok');
    expect(await held(b.owner, 'loans')).toEqual([]);
    expect(await held(b.staff, 'loans')).toEqual([]);
  });

  it('are the operator’s alone, and need a product, a state, a reason and a business', async () => {
    const b = await business();
    await expectSqlState(
      app.query(`SELECT * FROM tenancy.set_product_access($1, 'loans', true, 'Self-service', 'x')`, [
        b.merchantId,
      ]),
      SQLSTATE.insufficientPrivilege,
    );
    await expectSqlState(app.query(`SELECT * FROM tenancy.product_access`), SQLSTATE.insufficientPrivilege);
    expect(await set(b.merchantId, 'savings', true, 'x')).toBe('invalid');
    expect(await set(b.merchantId, 'loans', null, 'x')).toBe('invalid');
    expect(await set(b.merchantId, 'loans', true, '  ')).toBe('invalid');
    expect(await set('00000000-0000-7000-8000-000000000000', 'loans', true, 'x')).toBe('not_found');
    expect(await set(b.merchantId, 'loans', true, 'x', ' ')).toBe('invalid');
    expect(await set(b.merchantId, 'loans', true, 'x', null)).toBe('invalid');
    expect(await held(b.owner, 'loans')).toEqual([]);
  });

  it('record the name the operator gave, with no authenticated actor', async () => {
    const b = await business();
    await set(b.merchantId, 'loans', true, 'Pilot', '  Ada Operator  ');
    const event = await one(
      `SELECT actor_identity_id, summary FROM audit.audit_events
        WHERE action = 'platform.product_access_set' AND target_id = $1`,
      [b.merchantId],
    );
    expect(event.actor_identity_id).toBeNull();
    expect(event.summary).toEqual({
      merchantId: b.merchantId,
      product: 'loans',
      enabled: true,
      reason: 'Pilot',
      by: 'Ada Operator',
    });
  });
});

describe('platform.product_access_set', () => {
  it('[coverage platform.product_access_set/success] one row, operator actor, what was set and why', async () => {
    const b = await business();
    const reason = `pilot ${randomBytes(4).toString('hex')}`;
    expect(await set(b.merchantId, 'investments', true, reason)).toBe('ok');
    const { rows } = await op.query(
      `SELECT merchant_id, actor_identity_id, actor_audience, target_type, target_id, outcome, summary
         FROM audit.audit_events WHERE action = 'platform.product_access_set' AND summary ->> 'reason' = $1`,
      [reason],
    );
    expect(rows).toEqual([
      {
        merchant_id: null,
        actor_identity_id: null,
        actor_audience: null,
        target_type: 'merchant',
        target_id: b.merchantId,
        outcome: 'success',
        summary: {
          merchantId: b.merchantId,
          product: 'investments',
          enabled: true,
          reason,
          by: 'Ada Operator',
        },
      },
    ]);
  });

  it("[coverage platform.product_access_set/success] with that pair's insert failing, the switch is unchanged", async () => {
    const b = await business();
    await op.query('BEGIN');
    try {
      // A test-only trigger, created and dropped inside this transaction.
      await op.query(
        `CREATE FUNCTION audit.test_fail_product_access() RETURNS trigger LANGUAGE plpgsql AS $fn$
         BEGIN
           IF NEW.action = 'platform.product_access_set' THEN
             RAISE EXCEPTION 'injected audit storage failure' USING ERRCODE = 'XX000';
           END IF;
           RETURN NEW;
         END $fn$`,
      );
      await op.query(
        `CREATE TRIGGER test_fail_product_access BEFORE INSERT ON audit.audit_events
           FOR EACH ROW EXECUTE FUNCTION audit.test_fail_product_access()`,
      );
      await op.query('SAVEPOINT switch');
      await expectSqlState(set(b.merchantId, 'loans', true, 'never stored'), 'XX000');
      await op.query('ROLLBACK TO SAVEPOINT switch');
      expect(
        (
          await one(`SELECT count(*)::int AS n FROM tenancy.product_access WHERE merchant_id = $1`, [
            b.merchantId,
          ])
        ).n,
      ).toBe(0);
    } finally {
      await op.query('ROLLBACK');
    }
  });
});
