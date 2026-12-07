import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectAs, expectSqlState, SQLSTATE } from './support/db.js';
import { giveSecondFactor } from './support/second-factor.js';

// The pilot's locked-out reset (docs/operations/SECOND_FACTOR_RESET.md). The operator's script file itself is run, on
// the owner connection the operator uses; only its psql variables are filled in here.

let app: pg.Client;
let owner: pg.Client;
beforeAll(async () => {
  [app, owner] = await Promise.all([connectAs('app'), connectAs('migrator')]);
});
afterAll(async () => {
  await Promise.all([app.end(), owner.end()]);
});

const SCRIPT = readFileSync(
  new URL('../../../docs/operations/second-factor-reset.sql', import.meta.url),
  'utf8',
);

const hash = () => createHash('sha256').update(randomBytes(32)).digest('hex');
const ARGON = `$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$x`;
const email = (tag: string) => `${tag}-${process.pid}-${randomBytes(4).toString('hex')}@example.test`;

type Values = { email: string; operator: string; second_person: string; reason: string };
const values = (address: string, over: Partial<Values> = {}): Values => ({
  email: address,
  operator: 'Op One',
  second_person: 'Op Two',
  reason: 'SUPPORT-1 identity checked by phone',
  ...over,
});

/** Runs the script as `psql -f` would: one transaction, stopping at the first error. */
async function runScript(v: Values): Promise<string> {
  const sql = SCRIPT.split('\n')
    .filter((line) => !line.startsWith('\\'))
    .join('\n')
    .replace(/:'(\w+)'/g, (_, name: keyof Values) => owner.escapeLiteral(v[name]));
  try {
    const results = (await owner.query(sql)) as unknown as pg.QueryResult[];
    return results.flatMap((r) => r.rows)[0].reset_identity_id as string;
  } catch (error) {
    await owner.query('ROLLBACK');
    throw error;
  }
}

/** A verified owner who is enrolled, with a recovery code, two full sessions and a sign-in waiting for its code. */
async function lockedOutOwner() {
  const address = email('locked');
  const {
    rows: [s],
  } = await app.query(`SELECT * FROM identity.signup_merchant_owner($1, $2, 'Locked Out Ltd')`, [
    address,
    ARGON,
  ]);
  const verification = hash();
  await app.query(`SELECT identity.issue_one_time_token($1, 'email_verification', $2, 3600, NULL)`, [
    s.identity_id,
    verification,
  ]);
  await app.query(`SELECT identity.verify_email($1)`, [verification]);
  const {
    rows: [membership],
  } = await owner.query(`SELECT id FROM tenancy.merchant_memberships WHERE identity_id = $1`, [
    s.identity_id,
  ]);
  await giveSecondFactor(s.identity_id);
  await owner.query(`INSERT INTO identity.recovery_codes (identity_id, code_hash) VALUES ($1, $2)`, [
    s.identity_id,
    hash(),
  ]);
  for (let i = 0; i < 2; i++) {
    await app.query(
      `SELECT * FROM identity.create_session($1, 'merchant', $2, 'full', $3, 86400, 1209600, NULL, NULL)`,
      [s.identity_id, membership.id, hash()],
    );
  }
  const identityId = s.identity_id as string;
  const membershipId = membership.id as string;
  expect(await nextStep(identityId, membershipId)).toBe('challenge');
  return { address, identityId, membershipId };
}

const nextStep = async (identityId: string, membershipId: string) =>
  (
    await app.query(`SELECT identity.begin_merchant_second_factor($1, $2, $3) AS step`, [
      identityId,
      membershipId,
      hash(),
    ])
  ).rows[0].step as string;

async function stateOf(identityId: string) {
  const {
    rows: [state],
  } = await owner.query(
    `SELECT (SELECT count(*)::int FROM identity.totp_credentials WHERE identity_id = $1) AS factors,
            (SELECT count(*)::int FROM identity.recovery_codes WHERE identity_id = $1) AS codes,
            (SELECT count(*)::int FROM identity.sessions WHERE identity_id = $1 AND revoked_at IS NULL) AS sessions,
            (SELECT count(*)::int FROM identity.mfa_challenges WHERE identity_id = $1 AND consumed_at IS NULL) AS open,
            (SELECT count(*)::int FROM audit.audit_events
              WHERE action = 'platform.second_factor_reset' AND target_id = $1::text) AS events`,
    [identityId],
  );
  return state as { factors: number; codes: number; sessions: number; open: number; events: number };
}

const UNTOUCHED = { factors: 1, codes: 1, sessions: 2, open: 1, events: 0 };

describe("the operator's second-factor reset", () => {
  it('[coverage platform.second_factor_reset/success] the script removes the factor, ends every session and writes one row naming both people', async () => {
    const who = await lockedOutOwner();
    expect(await stateOf(who.identityId)).toEqual(UNTOUCHED);

    // the address as an operator might type it
    expect(await runScript(values(`  ${who.address.toUpperCase()} `))).toBe(who.identityId);

    expect(await stateOf(who.identityId)).toEqual({ factors: 0, codes: 0, sessions: 0, open: 0, events: 1 });
    const { rows } = await owner.query(
      `SELECT merchant_id, actor_identity_id, actor_audience, actor_membership_id, outcome, target_type, summary
         FROM audit.audit_events WHERE action = 'platform.second_factor_reset' AND target_id = $1`,
      [who.identityId],
    );
    expect(rows).toEqual([
      {
        merchant_id: null,
        actor_identity_id: null,
        actor_audience: 'platform',
        actor_membership_id: null,
        outcome: 'success',
        target_type: 'identity',
        summary: {
          reason: 'SUPPORT-1 identity checked by phone',
          operator: 'Op One',
          secondPerson: 'Op Two',
        },
      },
    ]);
    // the owner's next sign-in is made to enrol again
    expect(await nextStep(who.identityId, who.membershipId)).toBe('enrol');
  });

  it("[coverage platform.second_factor_reset/success] with that pair's insert failing, the script changes nothing", async () => {
    const who = await lockedOutOwner();
    // A test-only trigger, committed because the script commits for itself, and dropped afterwards (the database tests
    // run one file at a time).
    await owner.query(
      `CREATE FUNCTION audit.test_fail_reset() RETURNS trigger LANGUAGE plpgsql AS $fn$
       BEGIN
         IF NEW.action = 'platform.second_factor_reset' THEN
           RAISE EXCEPTION 'injected audit storage failure' USING ERRCODE = 'XX000';
         END IF;
         RETURN NEW;
       END $fn$`,
    );
    try {
      await owner.query(
        `CREATE TRIGGER test_fail_reset BEFORE INSERT ON audit.audit_events FOR EACH ROW EXECUTE FUNCTION audit.test_fail_reset()`,
      );
      await expectSqlState(runScript(values(who.address)), 'XX000');
      expect(await stateOf(who.identityId)).toEqual(UNTOUCHED);
    } finally {
      await owner.query(`DROP FUNCTION audit.test_fail_reset() CASCADE`);
    }
  });

  it('refuses one person acting alone, a missing name or reason, and changes nothing', async () => {
    const who = await lockedOutOwner();
    for (const over of [
      { second_person: ' op one ' },
      { second_person: '' },
      { operator: '  ' },
      { reason: ' ' },
    ]) {
      await expectSqlState(runScript(values(who.address, over)), SQLSTATE.checkViolation);
    }
    expect(await stateOf(who.identityId)).toEqual(UNTOUCHED);
  });

  it('refuses an unknown address, a platform account, a non-business account and an account with no factor', async () => {
    await expectSqlState(runScript(values(email('nobody'))), SQLSTATE.checkViolation);

    const platform = email('platform');
    const {
      rows: [admin],
    } = await owner.query(`SELECT identity.bootstrap_super_admin($1, true) AS id`, [platform]);
    await giveSecondFactor(admin.id);
    await expectSqlState(runScript(values(platform)), SQLSTATE.checkViolation);
    expect((await stateOf(admin.id)).factors).toBe(1);

    const outsider = email('outsider');
    const {
      rows: [identity],
    } = await owner.query(
      `INSERT INTO identity.identities (email, email_verified_at, password_hash) VALUES ($1, now(), $2) RETURNING id`,
      [outsider, ARGON],
    );
    await giveSecondFactor(identity.id);
    await expectSqlState(runScript(values(outsider)), SQLSTATE.checkViolation);
    expect((await stateOf(identity.id)).factors).toBe(1);

    const who = await lockedOutOwner();
    await runScript(values(who.address));
    await expectSqlState(runScript(values(who.address)), SQLSTATE.checkViolation);
    expect((await stateOf(who.identityId)).events).toBe(1);
  });

  it('the application cannot execute it', async () => {
    const who = await lockedOutOwner();
    await expectSqlState(
      app.query(`SELECT identity.reset_second_factor($1, 'Op One', 'Op Two', 'no')`, [who.address]),
      SQLSTATE.insufficientPrivilege,
    );
    expect(await stateOf(who.identityId)).toEqual(UNTOUCHED);
  });
});
