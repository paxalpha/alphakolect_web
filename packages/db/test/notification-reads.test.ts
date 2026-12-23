import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectAs } from './support/db.js';
import { giveSecondFactor } from './support/second-factor.js';

// A person's own notices (P12 manifest N-01 to N-04), read as the API reads them: by the session, and nothing else.

const hash = () => createHash('sha256').update(randomBytes(32)).digest('hex');
const ARGON = `$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$x`;

let owner: pg.Client;
let app: pg.Client;
type Who = { identityId: string; merchantId: string; session: string };
let a: Who;
let b: Who;

async function ownerOfABusiness(): Promise<Who> {
  const {
    rows: [s],
  } = await app.query(`SELECT * FROM identity.signup_merchant_owner($1, $2, 'Reads Ltd')`, [
    `reads-${randomBytes(6).toString('hex')}@example.test`,
    ARGON,
  ]);
  const token = hash();
  await app.query(`SELECT identity.issue_one_time_token($1, 'email_verification', $2, 3600, NULL)`, [
    s.identity_id,
    token,
  ]);
  await app.query(`SELECT identity.verify_email($1)`, [token]);
  await giveSecondFactor(s.identity_id);
  const {
    rows: [membership],
  } = await owner.query(`SELECT id FROM tenancy.merchant_memberships WHERE identity_id = $1`, [
    s.identity_id,
  ]);
  const {
    rows: [session],
  } = await app.query(
    `SELECT * FROM identity.create_session($1, 'merchant', $2, 'full', $3, 86400, 1209600, NULL, NULL)`,
    [s.identity_id, membership.id, hash()],
  );
  return { identityId: s.identity_id, merchantId: s.merchant_id, session: session.session_id };
}

beforeAll(async () => {
  [owner, app] = await Promise.all([connectAs('migrator'), connectAs('app')]);
  a = await ownerOfABusiness();
  b = await ownerOfABusiness();
});
beforeEach(() => owner.query(`TRUNCATE notifications.notifications`));
afterAll(async () => {
  await owner.query(`TRUNCATE notifications.notifications`);
  await Promise.all([owner.end(), app.end()]);
});

const tell = async (who: Who, title: string, merchantId = who.merchantId) =>
  (
    await owner.query(
      `INSERT INTO notifications.notifications (identity_id, audience, merchant_id, event_id, rule_id, type, title, body)
       VALUES ($1, 'merchant', $2, util.uuid_v7(), 'r', 't', $3, 'b') RETURNING id`,
      [who.identityId, merchantId, title],
    )
  ).rows[0].id as string;
const list = async (who: Who, unread = false, limit = 50) =>
  (
    await app.query(`SELECT * FROM notifications.list_notifications($1, $2, NULL, NULL, $3)`, [
      who.session,
      unread,
      limit,
    ])
  ).rows.map((r) => r.title as string);
const unread = async (who: Who) =>
  (await app.query(`SELECT notifications.unread_count($1) AS n`, [who.session])).rows[0].n as number;
const mark = async (who: Who, id: string) =>
  (await app.query(`SELECT notifications.mark_read($1, $2) AS r`, [who.session, id])).rows[0].r as string;

describe('a person’s own notices', () => {
  it('are listed newest first, one more than the page, and counted', async () => {
    for (const title of ['one', 'two', 'three']) await tell(a, title);
    expect(await list(a)).toEqual(['three', 'two', 'one']);
    expect(await list(a, false, 1)).toEqual(['three', 'two']);
    expect(await unread(a)).toBe(3);
  });

  it('are not another business’s to see, count or mark', async () => {
    const id = await tell(a, 'for-a');
    expect(await list(b)).toEqual([]);
    expect(await unread(b)).toBe(0);
    expect(await mark(b, id)).toBe('not_found');
    await app.query(`SELECT notifications.mark_all_read($1)`, [b.session]);
    expect(await unread(a)).toBe(1);
  });

  it('a session of one business never shows the same person’s notices of another', async () => {
    await tell(a, 'elsewhere', b.merchantId);
    expect(await list(a)).toEqual([]);
  });

  it('are marked read once, one or all', async () => {
    const id = await tell(a, 'one');
    await tell(a, 'two');
    expect(await mark(a, id)).toBe('read');
    expect(await mark(a, id)).toBe('read');
    expect(await list(a, true)).toEqual(['two']);
    expect((await app.query(`SELECT notifications.mark_all_read($1) AS n`, [a.session])).rows[0].n).toBe(1);
    expect(await unread(a)).toBe(0);
  });

  it('are not shown to, counted for or marked by a session that may only enrol a second factor', async () => {
    const {
      rows: [s],
    } = await app.query(`SELECT * FROM identity.signup_merchant_owner($1, $2, 'Enrolling Ltd')`, [
      `enrol-${randomBytes(6).toString('hex')}@example.test`,
      ARGON,
    ]);
    const token = hash();
    await app.query(`SELECT identity.issue_one_time_token($1, 'email_verification', $2, 3600, NULL)`, [
      s.identity_id,
      token,
    ]);
    await app.query(`SELECT identity.verify_email($1)`, [token]);
    const {
      rows: [membership],
    } = await owner.query(`SELECT id FROM tenancy.merchant_memberships WHERE identity_id = $1`, [
      s.identity_id,
    ]);
    const {
      rows: [session],
    } = await app.query(
      `SELECT * FROM identity.create_session($1, 'merchant', $2, 'mfa_enrollment', $3, 900, 900, NULL, NULL)`,
      [s.identity_id, membership.id, hash()],
    );
    const who = { identityId: s.identity_id, merchantId: s.merchant_id, session: session.session_id };
    const id = await tell(who, 'private');
    expect(await list(who)).toEqual([]);
    expect(await unread(who)).toBe(0);
    expect(await mark(who, id)).toBe('not_found');
    expect((await app.query(`SELECT notifications.mark_all_read($1) AS n`, [who.session])).rows[0].n).toBe(0);
    const { rows } = await owner.query(`SELECT read_at FROM notifications.notifications WHERE id = $1`, [id]);
    expect(rows).toEqual([{ read_at: null }]);
  });

  it('end with the session', async () => {
    await tell(b, 'for-b');
    await owner.query(
      `UPDATE identity.sessions SET revoked_at = now(), revoke_reason = 'test' WHERE id = $1`,
      [b.session],
    );
    expect(await list(b)).toEqual([]);
    expect(await unread(b)).toBe(0);
  });
});
