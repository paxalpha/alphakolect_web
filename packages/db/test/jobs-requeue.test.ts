import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectAs } from './support/db.js';
import { claim, clearOutbox, enqueue, hold, resetOutbox, retry, type Claimed } from './support/outbox.js';
import { giveSecondFactor } from './support/second-factor.js';

// A dead event put back in the queue by a platform person: who may, what is recorded, and that it is delivered once.

let owner: pg.Client;
let app: pg.Client;
let platform: pg.Client;
let merchantId: string;
let admin: string;
let without: string;

const ARGON = `$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$x`;
const email = (tag: string) => `${tag}-${randomBytes(6).toString('hex')}@example.test`;
const one = async (sql: string, params: unknown[] = []) => (await owner.query(sql, params)).rows[0];
const session = async (identityId: string, membershipId: string) =>
  (
    await app.query(
      `SELECT * FROM identity.create_session($1, 'platform', $2, 'full', $3, 3600, 43200, NULL, NULL)`,
      [identityId, membershipId, createHash('sha256').update(randomBytes(32)).digest('hex')],
    )
  ).rows[0].session_id as string;

beforeAll(async () => {
  [owner, app, platform] = await Promise.all([
    connectAs('migrator'),
    connectAs('app'),
    connectAs('platform'),
  ]);
  merchantId = (
    await one(`SELECT merchant_id FROM identity.signup_merchant_owner($1, $2, 'Requeue Ltd')`, [
      email('requeue'),
      ARGON,
    ])
  ).merchant_id;
  const identity = (await one(`SELECT identity.bootstrap_super_admin($1, true) AS id`, [email('admin')])).id;
  await giveSecondFactor(identity);
  admin = await session(
    identity,
    (await one(`SELECT id FROM identity.platform_memberships WHERE identity_id = $1`, [identity])).id,
  );
  const support = (
    await one(
      `INSERT INTO identity.identities (email, email_verified_at, password_hash) VALUES ($1, now(), $2) RETURNING id`,
      [email('support'), ARGON],
    )
  ).id;
  const membership = (
    await one(
      `INSERT INTO identity.platform_memberships (identity_id, role) VALUES ($1, 'support') RETURNING id`,
      [support],
    )
  ).id;
  await giveSecondFactor(support);
  without = await session(support, membership);
});
beforeEach(() => resetOutbox(owner));
afterAll(async () => {
  await owner.query(`DELETE FROM notifications.notifications WHERE type = 'harness.requeue'`);
  await clearOutbox(owner);
  await Promise.all([owner, app, platform].map((c) => c.end()));
});

const requeue = async (
  eventId: string,
  reason: string | null = 'the rule is fixed',
  sessionId = admin,
  client = app,
) =>
  (await client.query(`SELECT * FROM jobs.requeue_dead_event($1, $2, $3)`, [sessionId, eventId, reason]))
    .rows[0].outcome as string;
const event = (id: string) => one(`SELECT * FROM jobs.outbox_events WHERE id = $1`, [id]);
const dispatch = async (c: Claimed) =>
  (
    await platform.query(`SELECT jobs.record_event_dispatched($1, $2, $3) AS written`, [
      c.event_id,
      c.lease_token,
      JSON.stringify([
        {
          ruleId: 'harness.requeue',
          permission: 'merchant.audit.read',
          type: 'harness.requeue',
          title: 'A thing',
          body: 'happened',
        },
      ]),
    ])
  ).rows[0].written as number;
const notices = async (eventId: string) =>
  (await one(`SELECT count(*)::int AS n FROM notifications.notifications WHERE event_id = $1`, [eventId])).n;
const records = async (eventId: string) =>
  (await owner.query(`SELECT * FROM audit.audit_events WHERE target_id = $1 ORDER BY occurred_at`, [eventId]))
    .rows;

/** An event that failed its last attempt, and the lease its worker held. */
async function dead() {
  const { event_id } = await enqueue(owner, { merchantId });
  await owner.query(`UPDATE jobs.outbox_events SET attempts = 5`);
  const [held] = await claim(owner);
  expect(await retry(owner, held!, 'render_failed')).toBe('dead');
  return { id: event_id, held: held! };
}

describe('a dead event put back in the queue', () => {
  it('waits again with all its attempts, and the act is recorded with its reason', async () => {
    const { id } = await dead();
    expect(await requeue(id, '  the rule is fixed  ')).toBe('ok');
    expect(await event(id)).toMatchObject({
      state: 'pending',
      attempts: 0,
      error_code: null,
      terminal_at: null,
      lease_token: null,
      dead_reported_at: null,
    });
    const rows = await records(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      action: 'platform.dead_event_requeued',
      outcome: 'success',
      actor_audience: 'platform',
      merchant_id: merchantId,
      target_type: 'outbox_event',
      summary: { reason: 'the rule is fixed', errorCode: 'render_failed' },
    });
  });

  it('is delivered once: not put back after, and never delivered to the old claim', async () => {
    const { id, held } = await dead();
    expect(await requeue(id)).toBe('ok');
    expect(await dispatch(held)).toBe(-1);
    const [c] = await claim(owner);
    expect(await dispatch(held)).toBe(-1);
    expect(await dispatch(c!)).toBe(1);
    expect(await requeue(id)).toBe('not_dead');
    expect(await claim(owner)).toEqual([]);
    expect(await notices(id)).toBe(1);
    expect(await records(id)).toHaveLength(1);
  });

  it('asked for by two at once, moves once', async () => {
    const { id } = await dead();
    const second = await connectAs('app');
    try {
      const outcomes = await Promise.all([requeue(id), requeue(id, 'me too', admin, second)]);
      expect(outcomes.sort()).toEqual(['not_dead', 'ok']);
    } finally {
      await second.end();
    }
    expect(await records(id)).toHaveLength(1);
  });

  it('is refused without the permission, a reason, a dead event or a running relay, and changes nothing', async () => {
    const { id } = await dead();
    const before = await event(id);
    expect(await requeue(id, 'why', without)).toBe('forbidden');
    for (const reason of [null, '   ', 'x'.repeat(201)]) expect(await requeue(id, reason)).toBe('invalid');
    expect(await requeue('01a29f53-ed07-7e58-81c7-000000000000')).toBe('not_found');
    await hold(owner);
    expect(await requeue(id)).toBe('relay_held');
    expect(await event(id)).toEqual(before);
    expect(await records(id)).toEqual([]);
  });

  it('is refused while quarantined, or when notices of it exist', async () => {
    const { id } = await dead();
    await owner.query(`UPDATE jobs.outbox_events SET quarantined_at = now() WHERE id = $1`, [id]);
    expect(await requeue(id)).toBe('quarantined');
    await owner.query(`UPDATE jobs.outbox_events SET quarantined_at = NULL WHERE id = $1`, [id]);
    await owner.query(
      `INSERT INTO notifications.notifications (identity_id, audience, merchant_id, event_id, rule_id, type, title, body)
       SELECT mm.identity_id, 'merchant', mm.merchant_id, $1, 'harness.requeue', 'harness.requeue', 'A thing', 'happened'
         FROM tenancy.merchant_memberships mm WHERE mm.merchant_id = $2`,
      [id, merchantId],
    );
    expect(await requeue(id)).toBe('delivered');
    expect(await records(id)).toEqual([]);
  });
});
