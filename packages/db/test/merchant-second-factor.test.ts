import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectAs, expectSqlState, SQLSTATE } from './support/db.js';
import { giveSecondFactor } from './support/second-factor.js';

// The merchant second factor (docs/mvp/MERCHANT_MFA.md): who must have one, no full session of such a membership
// without it, and the sign-in's next step decided by the database. Called as the API calls it (alphakolect_app);
// fixtures and effects as the table owner.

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
const one = async (sql: string, params: unknown[]) => (await owner.query(sql, params)).rows[0];

async function business() {
  const {
    rows: [s],
  } = await app.query(`SELECT * FROM identity.signup_merchant_owner($1, $2, 'Second Factor Ltd')`, [
    email('owner'),
    ARGON,
  ]);
  const verification = hash();
  await app.query(`SELECT identity.issue_one_time_token($1, 'email_verification', $2, 3600, NULL)`, [
    s.identity_id,
    verification,
  ]);
  await app.query(`SELECT identity.verify_email($1)`, [verification]);
  const membership = await one(`SELECT id FROM tenancy.merchant_memberships WHERE identity_id = $1`, [
    s.identity_id,
  ]);
  return {
    merchantId: s.merchant_id as string,
    identityId: s.identity_id as string,
    membershipId: membership.id as string,
  };
}

/** A staff member (or agent) of a business, with a role holding the given permissions. */
async function member(merchantId: string, permissions: string[], kind: 'staff' | 'agent' = 'staff') {
  const identity = await one(
    `INSERT INTO identity.identities (email, email_verified_at, password_hash) VALUES ($1, now(), $2) RETURNING id`,
    [email(kind), ARGON],
  );
  let roleId: string | null = null;
  if (kind === 'staff') {
    const role = await one(`INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, $2) RETURNING id`, [
      merchantId,
      `Role ${hash().slice(0, 8)}`,
    ]);
    roleId = role.id as string;
    for (const p of permissions) await grant(merchantId, roleId, p);
  }
  const membership = await one(
    `INSERT INTO tenancy.merchant_memberships (merchant_id, identity_id, kind, role_id) VALUES ($1, $2, $3, $4)
     RETURNING id`,
    [merchantId, identity.id, kind, roleId],
  );
  return { identityId: identity.id as string, membershipId: membership.id as string, roleId };
}

const grant = (merchantId: string, roleId: string, permission: string) =>
  owner.query(`INSERT INTO tenancy.role_permissions (merchant_id, role_id, permission) VALUES ($1, $2, $3)`, [
    merchantId,
    roleId,
    permission,
  ]);

type Who = { identityId: string; membershipId: string };
const create = (who: Who, scope: 'full' | 'mfa_enrollment' = 'full', audience = 'merchant') => {
  const [idle, absolute] =
    scope === 'mfa_enrollment' ? [900, 900] : audience === 'agent' ? [2592000, 7776000] : [86400, 1209600];
  return app.query(`SELECT * FROM identity.create_session($1, $2, $3, $4, $5, $6, $7, NULL, NULL)`, [
    who.identityId,
    audience,
    who.membershipId,
    scope,
    hash(),
    idle,
    absolute,
  ]);
};
const sessionOf = async (who: Who, scope: 'full' | 'mfa_enrollment' = 'full') =>
  (await create(who, scope)).rows[0].session_id as string;
const valid = async (sessionId: string) =>
  (await app.query(`SELECT * FROM identity.validate_session($1)`, [sessionId])).rows;
const begin = async (who: Who, token = hash()) =>
  (
    await app.query(`SELECT identity.begin_merchant_second_factor($1, $2, $3) AS step`, [
      who.identityId,
      who.membershipId,
      token,
    ])
  ).rows[0].step as string;
const take = async (token: string) =>
  (await app.query(`SELECT * FROM identity.take_second_factor_challenge($1)`, [token])).rows;
const dropFactor = (identityId: string) =>
  owner.query(`DELETE FROM identity.totp_credentials WHERE identity_id = $1`, [identityId]);

describe('who must have a second factor', () => {
  it('an owner without one gets no full session: only an enrolment-only session, which holds no permission', async () => {
    const b = await business();
    await expectSqlState(create(b), SQLSTATE.checkViolation);
    expect(await begin(b)).toBe('enrol');
    const enrolment = await sessionOf(b, 'mfa_enrollment');
    const { rows } = await app.query(`SELECT * FROM identity.session_authority($1)`, [enrolment]);
    expect(rows[0]).toMatchObject({ scope: 'mfa_enrollment', permissions: [] });
    // 15 minutes at most, as the platform's (D8)
    await expectSqlState(
      app.query(
        `SELECT * FROM identity.create_session($1, 'merchant', $2, 'mfa_enrollment', $3, 901, 901, NULL, NULL)`,
        [b.identityId, b.membershipId, hash()],
      ),
      SQLSTATE.checkViolation,
    );
    await giveSecondFactor(b.identityId);
    expect(await valid(await sessionOf(b))).toHaveLength(1);
  });

  it('a full session ends when the owner has no confirmed factor (a session made before the rule)', async () => {
    const b = await business();
    await giveSecondFactor(b.identityId);
    const session = await sessionOf(b);
    expect(await valid(session)).toHaveLength(1);
    await dropFactor(b.identityId);
    expect(await valid(session)).toHaveLength(0);
  });

  it('staff without an administrative permission need none; a promotion applies on the next request', async () => {
    const b = await business();
    const clerk = await member(b.merchantId, ['merchant.customers.read']);
    expect(await begin(clerk)).toBe('none');
    const session = await sessionOf(clerk);
    expect(await valid(session)).toHaveLength(1);
    await grant(b.merchantId, clerk.roleId!, 'merchant.remittances.approve');
    expect(await valid(session)).toHaveLength(0);
    await expectSqlState(create(clerk), SQLSTATE.checkViolation);
    expect(await begin(clerk)).toBe('enrol');
  });

  it('agents are unchanged', async () => {
    const b = await business();
    const agent = await member(b.merchantId, [], 'agent');
    const { rows } = await create(agent, 'full', 'agent');
    expect(await valid(rows[0].session_id)).toHaveLength(1);
  });
});

describe('the merchant challenge', () => {
  it('an enrolled identity is challenged, for that membership only, at most 5 times and once', async () => {
    const b = await business();
    await giveSecondFactor(b.identityId);
    const token = hash();
    expect(await begin(b, token)).toBe('challenge');
    for (let i = 0; i < 5; i++) {
      expect(await take(token)).toEqual([
        { identity_id: b.identityId, audience: 'merchant', membership_id: b.membershipId },
      ]);
    }
    expect(await take(token)).toEqual([]);

    const second = hash();
    await begin(b, second);
    expect((await app.query(`SELECT identity.consume_mfa_challenge($1) AS ok`, [second])).rows[0].ok).toBe(
      true,
    );
    expect(await take(second)).toEqual([]);
  });

  it('an enrolled clerk who need not have one is challenged too', async () => {
    const b = await business();
    const clerk = await member(b.merchantId, ['merchant.customers.read']);
    await giveSecondFactor(clerk.identityId);
    expect(await begin(clerk)).toBe('challenge');
  });

  it('nobody can be challenged for another person’s membership', async () => {
    const b = await business();
    const other = await business();
    await giveSecondFactor(b.identityId);
    await expectSqlState(
      app.query(`SELECT identity.begin_merchant_second_factor($1, $2, $3)`, [
        b.identityId,
        other.membershipId,
        hash(),
      ]),
      SQLSTATE.checkViolation,
    );
  });

  it('a deactivated membership’s challenge is worth nothing, and the platform-only function never answers it', async () => {
    const b = await business();
    const clerk = await member(b.merchantId, ['merchant.customers.read']);
    await giveSecondFactor(clerk.identityId);
    const token = hash();
    await begin(clerk, token);
    expect((await app.query(`SELECT * FROM identity.take_mfa_challenge_attempt($1)`, [token])).rows).toEqual(
      [],
    );
    await owner.query(
      `UPDATE tenancy.merchant_memberships SET status = 'deactivated', deactivated_at = now() WHERE id = $1`,
      [clerk.membershipId],
    );
    expect(await take(token)).toEqual([]);
  });

  it('an expired challenge is worth nothing', async () => {
    const b = await business();
    await giveSecondFactor(b.identityId);
    const token = hash();
    await begin(b, token);
    await owner.query(
      `UPDATE identity.mfa_challenges SET created_at = now() - interval '10 minutes',
              expires_at = now() - interval '1 second' WHERE token_hash = $1`,
      [token],
    );
    expect(await take(token)).toEqual([]);
  });

  it('the app cannot ask the inner questions itself', async () => {
    const b = await business();
    await expectSqlState(
      app.query(`SELECT identity.second_factor_required('merchant', $1)`, [b.membershipId]),
      SQLSTATE.insufficientPrivilege,
    );
    await expectSqlState(
      app.query(`SELECT identity.second_factor_confirmed($1)`, [b.identityId]),
      SQLSTATE.insufficientPrivilege,
    );
  });
});

/** Merchant permissions that, alone, do not make a second factor compulsory (docs/mvp/MERCHANT_MFA.md section 11).
 * A new merchant permission must be put here or in the forcing list of identity.second_factor_required. */
const DOES_NOT_FORCE = [
  'merchant.audit.read',
  'merchant.branches.read',
  'merchant.customers.assign',
  'merchant.customers.manage',
  'merchant.customers.read',
  'merchant.invitations.read',
  'merchant.ledger.read',
  'merchant.members.read',
  'merchant.packages.manage',
  'merchant.profile.read',
  'merchant.roles.read',
  'merchant.savings.read',
  // P11: no loan step moves money yet; handing a loan over will be a forcing permission of its own
  // P11: no investment step moves money yet; funding one will be a forcing permission
  'merchant.investments.apply',
  'merchant.investments.approve',
  'merchant.investments.manage',
  'merchant.investments.read',
  'merchant.loans.apply',
  'merchant.loans.approve',
  'merchant.loans.manage',
  'merchant.loans.read',
  // reporting a payment changes nothing until a different person confirms it (P10)
  'merchant.subscription.pay',
  'merchant.subscription.read',
  // P12: asking AlphaKolect for help moves no money and changes no one's access
  'merchant.support.create',
  'merchant.support.read',
  'merchant.wallet.read',
];

describe('every merchant permission is decided', () => {
  it('is in the forcing list of second_factor_required or in the does-not-force list, never both or neither', async () => {
    const fn = await one(
      `SELECT prosrc FROM pg_proc WHERE oid = 'identity.second_factor_required(text, uuid)'::regprocedure`,
      [],
    );
    const forcing = [...(fn.prosrc as string).matchAll(/'(merchant\.[a-z_.]+)'/g)].map((m) => m[1] as string);
    const { rows } = await owner.query(
      `SELECT identifier FROM identity.permission_catalog WHERE scope = 'merchant'`,
    );
    // sorted and compared whole: a missing, doubled or misspelt name is a difference
    expect([...forcing, ...DOES_NOT_FORCE].sort()).toEqual(rows.map((r) => r.identifier as string).sort());
  });
});
