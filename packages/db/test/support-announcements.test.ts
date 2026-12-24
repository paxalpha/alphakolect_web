import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectAs, expectSqlState, SQLSTATE } from './support/db.js';
import { hold, release } from './support/outbox.js';
import { giveSecondFactor } from './support/second-factor.js';

// Announcements and FAQs (P12 plan §4.6), called as the API and the scheduler call them.

const hash = () => createHash('sha256').update(randomBytes(32)).digest('hex');
const ARGON = `$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$x`;
const email = (tag: string) => `${tag}-${randomBytes(6).toString('hex')}@example.test`;

let owner: pg.Client;
let app: pg.Client;
type Business = { merchantId: string; identityId: string; session: string };
let a: Business;
let b: Business;
let team: string;

const one = async (sql: string, params: unknown[] = []) => (await owner.query(sql, params)).rows[0];

async function business(): Promise<Business> {
  const s = (
    await app.query(`SELECT * FROM identity.signup_merchant_owner($1, $2, 'News Ltd')`, [email('o'), ARGON])
  ).rows[0];
  const token = hash();
  await app.query(`SELECT identity.issue_one_time_token($1, 'email_verification', $2, 3600, NULL)`, [
    s.identity_id,
    token,
  ]);
  await app.query(`SELECT identity.verify_email($1)`, [token]);
  await giveSecondFactor(s.identity_id);
  const m = await one(`SELECT id FROM tenancy.merchant_memberships WHERE identity_id = $1`, [s.identity_id]);
  const session = (
    await app.query(
      `SELECT * FROM identity.create_session($1, 'merchant', $2, 'full', $3, 86400, 1209600, NULL, NULL)`,
      [s.identity_id, m.id, hash()],
    )
  ).rows[0].session_id as string;
  return { merchantId: s.merchant_id, identityId: s.identity_id, session };
}

beforeAll(async () => {
  [owner, app] = await Promise.all([connectAs('migrator'), connectAs('app')]);
  a = await business();
  b = await business();
  const admin = await one(`SELECT identity.bootstrap_super_admin($1, true) AS id`, [email('admin')]);
  await giveSecondFactor(admin.id);
  const pm = await one(`SELECT id FROM identity.platform_memberships WHERE identity_id = $1`, [admin.id]);
  team = (
    await app.query(
      `SELECT * FROM identity.create_session($1, 'platform', $2, 'full', $3, 3600, 43200, NULL, NULL)`,
      [admin.id, pm.id, hash()],
    )
  ).rows[0].session_id as string;
});
const clear = () =>
  owner.query(
    `TRUNCATE notifications.notifications, support.announcement_targets, support.announcements, support.faqs`,
  );
beforeEach(async () => {
  await clear();
  await release(owner);
});
afterAll(async () => {
  await clear();
  await hold(owner);
  await Promise.all([owner.end(), app.end()]);
});

const publish = async (
  over: Partial<{
    session: string;
    title: string;
    targets: string[] | null;
    at: string | null;
    key: string;
  }> = {},
) =>
  (
    await app.query(`SELECT * FROM support.publish_announcement($1, $2, 'The words', $3, $4, NULL, $5)`, [
      over.session ?? team,
      over.title ?? 'News',
      over.targets ?? null,
      over.at ?? null,
      over.key ?? `key-${randomBytes(8).toString('hex')}`,
    ])
  ).rows[0] as { outcome: string; announcement_id: string };
const reads = async (session: string) =>
  (await app.query(`SELECT * FROM support.list_announcements($1)`, [session])).rows.map((r) => r.title);
const fanOut = async (batch = 500) =>
  (await owner.query(`SELECT support.fan_out_announcements($1) AS n`, [batch])).rows[0].n as number;
const told = async () =>
  (
    await owner.query(
      `SELECT identity_id, merchant_id FROM notifications.notifications WHERE type = 'announcement.published'`,
    )
  ).rows;

describe('who reads an announcement', () => {
  it('every business when it is for all; only its targets otherwise; nobody before its time', async () => {
    expect((await publish({ title: 'All' })).outcome).toBe('ok');
    expect((await publish({ title: 'Only A', targets: [a.merchantId] })).outcome).toBe('ok');
    await publish({ title: 'Later', at: new Date(Date.now() + 86_400_000).toISOString() });
    expect((await reads(a.session)).sort()).toEqual(['All', 'Only A']);
    expect(await reads(b.session)).toEqual(['All']);
    expect(await reads(team)).toEqual([]);
  });

  it('refuses a business as author, an unknown target and a reused key, and the application the tables', async () => {
    expect((await publish({ session: a.session })).outcome).toBe('forbidden');
    expect((await publish({ targets: ['01900000-0000-7000-8000-00000000dead'] })).outcome).toBe(
      'invalid_targets',
    );
    const first = await publish({ key: 'once', title: 'One' });
    expect(await publish({ key: 'once', title: 'One' })).toEqual(first);
    expect((await publish({ key: 'once', title: 'Two' })).outcome).toBe('key_reused');
    expect((await one(`SELECT count(*)::int AS n FROM support.announcements`)).n).toBe(1);
    await expectSqlState(app.query(`SELECT * FROM support.announcements`), SQLSTATE.insufficientPrivilege);
    await expectSqlState(
      app.query(`SELECT support.fan_out_announcements(1)`),
      SQLSTATE.insufficientPrivilege,
    );
  });
});

describe('a reused request key', () => {
  const send = async (over: Record<string, unknown>) => {
    const r = { title: 'Same', body: 'The words', targets: [a.merchantId], at: null, until: null, ...over };
    return (
      await app.query(`SELECT * FROM support.publish_announcement($1, $2, $3, $4, $5, $6, 'same-key')`, [
        team,
        r.title,
        r.body,
        r.targets,
        r.at,
        r.until,
      ])
    ).rows[0] as { outcome: string; announcement_id: string | null };
  };
  const later = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

  it('answers key_reused when any part of the request differs', async () => {
    expect((await send({})).outcome).toBe('ok');
    const different = [
      { title: 'Other' },
      { body: 'Other words' },
      { targets: [b.merchantId] },
      { targets: [a.merchantId, b.merchantId] },
      { targets: null },
      { at: later(1) },
      { until: later(2) },
    ];
    for (const over of different) {
      expect((await send(over)).outcome, JSON.stringify(over)).toBe('key_reused');
    }
  });

  it('answers a retry with the first announcement, also after its words were edited', async () => {
    const until = later(2);
    const first = await send({ targets: [a.merchantId, b.merchantId], until });
    await app.query(`SELECT support.update_announcement($1, $2, 'Edited', 'Edited words', NULL)`, [
      team,
      first.announcement_id,
    ]);
    // the same businesses named in another order are the same request
    expect(await send({ targets: [b.merchantId, a.merchantId], until })).toEqual(first);
  });
});

describe('telling the owners, a batch at a time', () => {
  it('tells each targeted owner once, over as many runs as it takes', async () => {
    await publish({ targets: [a.merchantId, b.merchantId] });
    expect(await fanOut(1)).toBe(1);
    expect(await told()).toHaveLength(1);
    expect(await fanOut(1)).toBe(1);
    expect(await fanOut(1)).toBe(0);
    expect(await fanOut(1)).toBe(0);
    expect((await told()).map((t) => t.identity_id).sort()).toEqual([a.identityId, b.identityId].sort());
    // a place put back, as after a lost run: nothing is told twice
    await owner.query(`UPDATE support.announcements SET fan_out_after = NULL, fanned_out_at = NULL`);
    await fanOut();
    expect(await told()).toHaveLength(2);
  });

  it('tells nobody outside the targets, nor before the time', async () => {
    await publish({ targets: [a.merchantId] });
    await publish({ at: new Date(Date.now() + 86_400_000).toISOString() });
    await fanOut();
    await fanOut();
    expect((await told()).map((t) => t.merchant_id)).toEqual([a.merchantId]);
  });
});

describe('while the relay is held', () => {
  const place = () => one(`SELECT fan_out_after, fanned_out_at FROM support.announcements`);
  const notRunning = '55000';

  it('writes no notice and keeps its place; after the release each owner is told once', async () => {
    await publish({ targets: [a.merchantId, b.merchantId] });
    await hold(owner);
    await expectSqlState(fanOut(), notRunning);
    expect(await told()).toEqual([]);
    expect(await place()).toEqual({ fan_out_after: null, fanned_out_at: null });
    await release(owner);
    await fanOut();
    await fanOut();
    expect((await told()).map((t) => t.identity_id).sort()).toEqual([a.identityId, b.identityId].sort());
  });

  it('a hold between two batches stops the second, which goes on from there after the release', async () => {
    await publish({ targets: [a.merchantId, b.merchantId] });
    expect(await fanOut(1)).toBe(1);
    const reached = await place();
    await hold(owner);
    await expectSqlState(fanOut(1), notRunning);
    expect(await told()).toHaveLength(1);
    expect(await place()).toEqual(reached);
    await release(owner);
    expect(await fanOut(1)).toBe(1);
    expect((await told()).map((t) => t.identity_id).sort()).toEqual([a.identityId, b.identityId].sort());
  });

  it('a hold issued during a batch waits for it to finish, and the next batch writes nothing', async () => {
    await publish({ targets: [a.merchantId, b.merchantId] });
    const operator = await connectAs('migrator');
    try {
      await operator.query(`SET lock_timeout = '500ms'`);
      await owner.query('BEGIN');
      expect(await fanOut(1)).toBe(1);
      await expectSqlState(operator.query(`SELECT jobs.relay_hold('during a batch')`), '55P03');
      await owner.query('COMMIT');
      await operator.query(`SELECT jobs.relay_hold('after the batch')`);
      await expectSqlState(fanOut(1), notRunning);
      expect(await told()).toHaveLength(1);
    } finally {
      await owner.query('ROLLBACK');
      await operator.end();
    }
  });
});

describe('FAQs', () => {
  const set = async (
    id: string | null,
    published: boolean,
    session = team,
    key = `key-${randomBytes(8).toString('hex')}`,
    question = 'How?',
  ) =>
    (
      await app.query(`SELECT * FROM support.set_faq($1, $2, $3, 'Like this.', 1, $4, $5)`, [
        session,
        id,
        question,
        published,
        key,
      ])
    ).rows[0] as { outcome: string; faq_id: string };
  const list = async (session: string) =>
    (await app.query(`SELECT * FROM support.list_faqs($1)`, [session])).rows;

  it('a business reads the published ones; the team reads all and writes them', async () => {
    const { faq_id } = await set(null, false);
    expect(await list(a.session)).toEqual([]);
    expect(await list(team)).toHaveLength(1);
    expect((await set(faq_id, true)).outcome).toBe('ok');
    expect(await list(a.session)).toMatchObject([{ question: 'How?', published: true }]);
    expect((await set(faq_id, false, a.session)).outcome).toBe('forbidden');
    expect((await set('01900000-0000-7000-8000-00000000dead', true)).outcome).toBe('not_found');
  });

  it('a retried addition adds nothing, also after a change; the key with other words is refused', async () => {
    const first = await set(null, false, team, 'faq-once');
    expect((await set(first.faq_id, true)).outcome).toBe('ok');
    expect(await set(null, false, team, 'faq-once')).toEqual(first);
    expect((await set(null, false, team, 'faq-once', 'Why?')).outcome).toBe('key_reused');
    expect(await list(team)).toHaveLength(1);
  });
});
