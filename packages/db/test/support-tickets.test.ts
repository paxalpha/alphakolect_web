import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectAs, expectSqlState, SQLSTATE } from './support/db.js';
import { giveSecondFactor } from './support/second-factor.js';

// Support tickets (P12 plan §4.6), called as the API calls them: by a session. What a business, another business, a
// colleague without the permission and the platform team each get, and what is written beside every change.

const hash = () => createHash('sha256').update(randomBytes(32)).digest('hex');
const ARGON = `$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$x`;
const email = (tag: string) => `${tag}-${randomBytes(6).toString('hex')}@example.test`;

let owner: pg.Client;
let app: pg.Client;
type Business = { merchantId: string; session: string };
let a: Business;
let b: Business;
let team: string;

const one = async (sql: string, params: unknown[]) => (await owner.query(sql, params)).rows[0];

const session = async (identityId: string, audience: 'merchant' | 'platform', membershipId: string) =>
  (
    await app.query(`SELECT * FROM identity.create_session($1, $2, $3, 'full', $4, $5, $6, NULL, NULL)`, [
      identityId,
      audience,
      membershipId,
      hash(),
      audience === 'platform' ? 3600 : 86400,
      audience === 'platform' ? 43200 : 1209600,
    ])
  ).rows[0].session_id as string;

async function business(): Promise<Business> {
  const s = (
    await app.query(`SELECT * FROM identity.signup_merchant_owner($1, $2, 'Support Ltd')`, [
      email('o'),
      ARGON,
    ])
  ).rows[0];
  const token = hash();
  await app.query(`SELECT identity.issue_one_time_token($1, 'email_verification', $2, 3600, NULL)`, [
    s.identity_id,
    token,
  ]);
  await app.query(`SELECT identity.verify_email($1)`, [token]);
  await giveSecondFactor(s.identity_id);
  const m = await one(`SELECT id FROM tenancy.merchant_memberships WHERE identity_id = $1`, [s.identity_id]);
  return { merchantId: s.merchant_id, session: await session(s.identity_id, 'merchant', m.id) };
}

async function staffWithout(merchantId: string): Promise<string> {
  const identity = await one(
    `INSERT INTO identity.identities (email, email_verified_at, password_hash) VALUES ($1, now(), $2) RETURNING id`,
    [email('s'), ARGON],
  );
  const role = await one(`INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, $2) RETURNING id`, [
    merchantId,
    email('r'),
  ]);
  const m = await one(
    `INSERT INTO tenancy.merchant_memberships (merchant_id, identity_id, kind, role_id) VALUES ($1, $2, 'staff', $3) RETURNING id`,
    [merchantId, identity.id, role.id],
  );
  return session(identity.id, 'merchant', m.id);
}

beforeAll(async () => {
  [owner, app] = await Promise.all([connectAs('migrator'), connectAs('app')]);
  a = await business();
  b = await business();
  const admin = await one(`SELECT identity.bootstrap_super_admin($1, true) AS id`, [email('admin')]);
  await giveSecondFactor(admin.id);
  const pm = await one(`SELECT id FROM identity.platform_memberships WHERE identity_id = $1`, [admin.id]);
  team = await session(admin.id, 'platform', pm.id);
});
beforeEach(async () => {
  await owner.query(`TRUNCATE support.messages, support.tickets`);
  await owner.query(`TRUNCATE jobs.outbox_events, jobs.dedupe_keys, jobs.subject_sequences`);
});
afterAll(async () => {
  await owner.query(`TRUNCATE support.messages, support.tickets`);
  await owner.query(`TRUNCATE jobs.outbox_events, jobs.dedupe_keys, jobs.subject_sequences`);
  await Promise.all([owner.end(), app.end()]);
});

/** A member limited to one branch of this business, with both support permissions: their session and membership. */
async function branchMember(merchantId: string, branchId: string) {
  const identity = await one(
    `INSERT INTO identity.identities (email, email_verified_at, password_hash) VALUES ($1, now(), $2) RETURNING id`,
    [email('b'), ARGON],
  );
  const role = await one(`INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, $2) RETURNING id`, [
    merchantId,
    email('r'),
  ]);
  await owner.query(
    `INSERT INTO tenancy.role_permissions (merchant_id, role_id, permission)
     VALUES ($1, $2, 'merchant.support.read'), ($1, $2, 'merchant.support.create')`,
    [merchantId, role.id],
  );
  const m = await one(
    `INSERT INTO tenancy.merchant_memberships (merchant_id, identity_id, kind, role_id, branch_id)
     VALUES ($1, $2, 'staff', $3, $4) RETURNING id`,
    [merchantId, identity.id, role.id, branchId],
  );
  await giveSecondFactor(identity.id);
  return { session: await session(identity.id, 'merchant', m.id), membershipId: m.id as string };
}
const branchOf = async (merchantId: string) =>
  (
    await one(`INSERT INTO tenancy.branches (merchant_id, name) VALUES ($1, $2) RETURNING id`, [
      merchantId,
      email('branch'),
    ])
  ).id as string;

const key = () => `key-${randomBytes(8).toString('hex')}`;
const open = async (s: string, subject = 'Cannot sign in', body = 'My secret-words are here', k = key()) =>
  (await app.query(`SELECT * FROM support.open_ticket($1, 'account', $2, $3, $4)`, [s, subject, body, k]))
    .rows[0] as {
    outcome: string;
    ticket_id: string;
    ticket_state: string;
    ticket_created_at: Date;
    ticket_updated_at: Date;
  };
const reply = async (s: string, ticket: string, body = 'More', k = key()) =>
  (await app.query(`SELECT * FROM support.add_message($1, $2, $3, $4)`, [s, ticket, body, k])).rows[0]
    .outcome as string;
const staffReply = async (ticket: string, body = 'We are looking', k = key()) =>
  (await app.query(`SELECT * FROM support.add_staff_message($1, $2, $3, $4)`, [team, ticket, body, k]))
    .rows[0].outcome as string;
const status = async (ticket: string, to: string, s = team) =>
  (await app.query(`SELECT support.set_status($1, $2, $3) AS r`, [s, ticket, to])).rows[0].r as string;
const mine = async (s: string) =>
  (await app.query(`SELECT * FROM support.list_tickets($1, NULL, NULL, 50)`, [s])).rows;
const ticket = async (s: string, id: string) =>
  (await app.query(`SELECT * FROM support.get_ticket($1, $2)`, [s, id])).rows[0];
const events = async () =>
  (
    await owner.query(
      `SELECT event_name, merchant_id, sequence, payload FROM jobs.outbox_events ORDER BY created_at, id`,
    )
  ).rows;

describe('a ticket from open to resolved', () => {
  it('each step writes its event, with the ticket’s id and none of its text', async () => {
    const { outcome, ticket_id } = await open(a.session);
    expect(outcome).toBe('ok');
    expect(await staffReply(ticket_id)).toBe('ok');
    expect(await status(ticket_id, 'waiting_on_business')).toBe('ok');
    expect(await reply(a.session, ticket_id)).toBe('ok');
    expect((await ticket(a.session, ticket_id)).state).toBe('open');
    expect(await status(ticket_id, 'resolved')).toBe('ok');

    const written = await events();
    expect(written.map((e) => [e.event_name, e.merchant_id, e.sequence])).toEqual([
      ['support.ticket.opened', null, 1],
      ['support.message.added', a.merchantId, 1],
      ['support.ticket.status_changed', a.merchantId, 2],
      ['support.request.replied', null, 2],
      ['support.ticket.status_changed', a.merchantId, 3],
    ]);
    for (const e of written) expect(e.payload).toEqual({ ticketId: ticket_id });
    const { rows } = await owner.query(
      `SELECT string_agg(to_jsonb(e)::text, ' ') AS all FROM audit.audit_events e WHERE target_id = $1`,
      [ticket_id],
    );
    expect(rows[0].all).not.toContain('secret-words');
    expect(rows[0].all).not.toContain('Cannot sign in');
  });

  it('a refused change writes no event', async () => {
    const { ticket_id } = await open(a.session);
    expect(await status(ticket_id, 'closed')).toBe('not_allowed');
    expect(await status(ticket_id, 'resolved')).toBe('ok');
    expect(await status(ticket_id, 'closed')).toBe('ok');
    const before = (await events()).length;
    expect(await reply(a.session, ticket_id)).toBe('closed');
    expect(await staffReply(ticket_id)).toBe('closed');
    expect(await status(ticket_id, 'in_progress')).toBe('not_allowed');
    expect((await events()).length).toBe(before);
  });

  it('a resolved ticket takes a reply for 14 days only', async () => {
    const { ticket_id } = await open(a.session);
    await status(ticket_id, 'resolved');
    await owner.query(`UPDATE support.tickets SET resolved_at = now() - interval '14 days 1 hour'`);
    expect(await reply(a.session, ticket_id)).toBe('closed');
    await owner.query(`UPDATE support.tickets SET resolved_at = now() - interval '13 days'`);
    expect(await reply(a.session, ticket_id)).toBe('ok');
  });

  it('a business has at most five tickets open at once', async () => {
    for (let i = 0; i < 5; i++) expect((await open(a.session)).outcome).toBe('ok');
    expect((await open(a.session)).outcome).toBe('too_many_open');
    expect((await open(b.session)).outcome).toBe('ok');
  });

  it('text with control characters, or empty, is refused', async () => {
    await expectSqlState(open(a.session, 'two\nlines'), SQLSTATE.checkViolation);
    await expectSqlState(open(a.session, 'ok', '   '), SQLSTATE.checkViolation);
    expect((await events()).length).toBe(0);
  });
});

describe('a repeated request (the same key)', () => {
  const written = async () =>
    (
      await owner.query(
        `SELECT (SELECT count(*)::int FROM support.tickets) AS tickets,
                (SELECT count(*)::int FROM support.messages) AS messages,
                (SELECT count(*)::int FROM jobs.outbox_events) AS events`,
      )
    ).rows[0];

  it('makes one ticket and one event, however often it is sent, and answers with that ticket', async () => {
    const first = await open(a.session, 'Once', 'Words', 'retry-open');
    for (let i = 0; i < 3; i++) expect(await open(a.session, 'Once', 'Words', 'retry-open')).toEqual(first);
    expect(await written()).toEqual({ tickets: 1, messages: 1, events: 1 });
  });

  it('makes one reply and one event, for the business and for the team', async () => {
    const { ticket_id } = await open(a.session);
    for (let i = 0; i < 3; i++) expect(await reply(a.session, ticket_id, 'Again', 'retry-reply')).toBe('ok');
    for (let i = 0; i < 3; i++) expect(await staffReply(ticket_id, 'Answer', 'retry-staff')).toBe('ok');
    expect(await written()).toEqual({ tickets: 1, messages: 3, events: 3 });
  });

  it('answers a repeated open with the ticket as it is stored, after it was resolved and after it closed', async () => {
    const first = await open(a.session, 'Once', 'Words', 'later-open');
    for (const state of ['resolved', 'closed']) {
      expect(await status(first.ticket_id, state)).toBe('ok');
      const stored = await one(`SELECT state, created_at, updated_at FROM support.tickets WHERE id = $1`, [
        first.ticket_id,
      ]);
      for (let i = 0; i < 2; i++) {
        expect(await open(a.session, 'Once', 'Words', 'later-open')).toEqual({
          outcome: 'ok',
          ticket_id: first.ticket_id,
          ticket_state: state,
          ticket_created_at: first.ticket_created_at,
          ticket_updated_at: stored.updated_at,
        });
      }
      expect(stored.created_at).toEqual(first.ticket_created_at);
    }
  });

  it('answers a repeated reply even after the ticket has since closed', async () => {
    const { ticket_id } = await open(a.session);
    expect(await reply(a.session, ticket_id, 'Last', 'late-retry')).toBe('ok');
    await status(ticket_id, 'resolved');
    await status(ticket_id, 'closed');
    expect(await reply(a.session, ticket_id, 'Last', 'late-retry')).toBe('ok');
  });

  it('refuses the key with another request, and writes nothing', async () => {
    const { ticket_id } = await open(a.session, 'Once', 'Words', 'used-open');
    await reply(a.session, ticket_id, 'Said', 'used-reply');
    const before = await written();
    expect((await open(a.session, 'Once', 'Other words', 'used-open')).outcome).toBe('key_reused');
    expect((await open(a.session, 'Twice', 'Words', 'used-open')).outcome).toBe('key_reused');
    expect(await reply(a.session, ticket_id, 'Different', 'used-reply')).toBe('key_reused');
    expect(await written()).toEqual(before);
  });

  it('two copies of one request at the same moment make one ticket', async () => {
    const second = await connectAs('app');
    try {
      const pid = (await second.query(`SELECT pg_backend_pid() AS pid`)).rows[0].pid as number;
      await app.query('BEGIN');
      const first = await open(a.session, 'Race', 'Words', 'raced-key');
      const pending = second.query(
        `SELECT * FROM support.open_ticket($1, 'account', 'Race', 'Words', 'raced-key')`,
        [a.session],
      );
      // the copy waits on the business's row until the first commits
      for (let i = 0; i < 400; i++) {
        if ((await owner.query(`SELECT 1 FROM pg_locks WHERE pid = $1 AND NOT granted`, [pid])).rowCount)
          break;
        await new Promise((r) => setTimeout(r, 10));
      }
      await app.query('COMMIT');
      expect((await pending).rows[0]).toEqual(first);
      expect(await written()).toEqual({ tickets: 1, messages: 1, events: 1 });
    } finally {
      await second.end();
    }
  });

  it('still answers the opener when someone else has since used the same key on the ticket', async () => {
    const first = await open(a.session, 'Once', 'Words', 'shared-by-two');
    expect(await staffReply(first.ticket_id, 'Words', 'shared-by-two')).toBe('ok');
    const before = await written();
    expect(await open(a.session, 'Once', 'Words', 'shared-by-two')).toEqual(first);
    expect(await written()).toEqual(before);
  });

  it('gives another business its own ticket for the same key', async () => {
    const one = await open(a.session, 'Same', 'Words', 'shared-key');
    const two = await open(b.session, 'Same', 'Words', 'shared-key');
    expect(two.outcome).toBe('ok');
    expect(two.ticket_id).not.toBe(one.ticket_id);
  });
});

describe('who gets nothing', () => {
  it('another business sees, replies to and lists nothing of it', async () => {
    const { ticket_id } = await open(a.session);
    expect(await mine(b.session)).toEqual([]);
    expect(await ticket(b.session, ticket_id)).toBeUndefined();
    expect(await reply(b.session, ticket_id)).toBe('not_found');
  });

  it('a colleague without the permission neither opens nor reads', async () => {
    const { ticket_id } = await open(a.session);
    const colleague = await staffWithout(a.merchantId);
    expect((await open(colleague)).outcome).toBe('forbidden');
    expect(await reply(colleague, ticket_id)).toBe('forbidden');
    expect(await mine(colleague)).toEqual([]);
    expect(await ticket(colleague, ticket_id)).toBeUndefined();
  });

  it('a business cannot use the platform’s functions, nor the application its tables', async () => {
    const { ticket_id } = await open(a.session);
    expect(await status(ticket_id, 'resolved', a.session)).toBe('forbidden');
    const { rows } = await app.query(
      `SELECT outcome FROM support.list_staff_tickets($1, NULL, NULL, NULL, 10)`,
      [a.session],
    );
    expect(rows).toEqual([{ outcome: 'forbidden' }]);
    await expectSqlState(app.query(`SELECT * FROM support.messages`), SQLSTATE.insufficientPrivilege);
  });
});

describe('the platform team', () => {
  it('sees every business’s queue and ticket, and each look is recorded', async () => {
    const first = await open(a.session);
    await open(b.session);
    const { rows } = await app.query(`SELECT * FROM support.list_staff_tickets($1, 'open', NULL, NULL, 10)`, [
      team,
    ]);
    expect(rows.map((r) => r.merchant_id).sort()).toEqual([a.merchantId, b.merchantId].sort());
    const seen = await app.query(`SELECT * FROM support.get_staff_ticket($1, $2)`, [team, first.ticket_id]);
    expect(seen.rows[0].messages).toHaveLength(1);
    const { rows: recorded } = await owner.query(
      `SELECT action FROM audit.audit_events WHERE action IN ('platform.support_queue_read', 'platform.support_ticket_read')`,
    );
    expect(recorded.map((r) => r.action)).toEqual(
      expect.arrayContaining(['platform.support_queue_read', 'platform.support_ticket_read']),
    );
  });
});

describe('a member limited to a branch', () => {
  const titles = async (s: string) => (await mine(s)).map((t) => t.subject).sort();

  it('lists, reads and answers only their branch’s tickets; a member of all branches sees every one', async () => {
    const [north, south] = [await branchOf(a.merchantId), await branchOf(a.merchantId)];
    const inNorth = await branchMember(a.merchantId, north);
    const inSouth = await branchMember(a.merchantId, south);
    const northern = (await open(inNorth.session, 'North')).ticket_id;
    const southern = (await open(inSouth.session, 'South')).ticket_id;
    const whole = (await open(a.session, 'Whole')).ticket_id;

    expect(await titles(a.session)).toEqual(['North', 'South', 'Whole']);
    expect(await titles(inNorth.session)).toEqual(['North']);
    expect(await ticket(inNorth.session, northern)).toBeDefined();
    for (const hidden of [southern, whole]) {
      expect(await ticket(inNorth.session, hidden)).toBeUndefined();
      expect(await reply(inNorth.session, hidden)).toBe('not_found');
    }
    expect(await reply(inNorth.session, northern)).toBe('ok');
    expect(await reply(a.session, southern)).toBe('ok');
  });

  it('keeps nothing of a branch they left, not even a repeat, and sees nothing while it is archived', async () => {
    const [north, south] = [await branchOf(a.merchantId), await branchOf(a.merchantId)];
    const member = await branchMember(a.merchantId, north);
    const northern = (await open(member.session, 'North')).ticket_id;
    expect(await reply(member.session, northern, 'Once', 'moved-key')).toBe('ok');
    await owner.query(`UPDATE tenancy.merchant_memberships SET branch_id = $2 WHERE id = $1`, [
      member.membershipId,
      south,
    ]);
    expect(await titles(member.session)).toEqual([]);
    expect(await reply(member.session, northern, 'Once', 'moved-key')).toBe('not_found');
    // the ticket kept its branch
    expect((await one(`SELECT branch_id FROM support.tickets WHERE id = $1`, [northern])).branch_id).toBe(
      north,
    );

    await owner.query(`UPDATE tenancy.merchant_memberships SET branch_id = $2 WHERE id = $1`, [
      member.membershipId,
      north,
    ]);
    await owner.query(`UPDATE tenancy.branches SET status = 'archived', archived_at = now() WHERE id = $1`, [
      north,
    ]);
    expect(await titles(member.session)).toEqual([]);
    expect(await ticket(member.session, northern)).toBeUndefined();
    expect(await reply(member.session, northern)).toBe('not_found');
    expect((await open(member.session, 'Archived')).outcome).toBe('branch_closed');
  });

  const counted = async () =>
    one(
      `SELECT (SELECT count(*)::int FROM support.tickets) AS tickets,
              (SELECT count(*)::int FROM jobs.outbox_events) AS events`,
      [],
    );
  const moveTo = (membershipId: string, branchId: string) =>
    owner.query(`UPDATE tenancy.merchant_memberships SET branch_id = $2 WHERE id = $1`, [
      membershipId,
      branchId,
    ]);
  const archive = (branchId: string) =>
    owner.query(`UPDATE tenancy.branches SET status = 'archived', archived_at = now() WHERE id = $1`, [
      branchId,
    ]);

  /** The same request again, and a changed one with the same key: neither says anything of the hidden ticket. */
  const repeatedToNothing = async (s: string, k: string) => {
    const before = await counted();
    for (const body of ['Words', 'Other words']) {
      expect(await open(s, 'Once', body, k), body).toEqual({
        outcome: 'not_found',
        ticket_id: null,
        ticket_state: null,
        ticket_created_at: null,
        ticket_updated_at: null,
      });
    }
    expect(await counted()).toEqual(before);
  };

  it.each([
    ['moved to another branch', async (m: string, _from: string, to: string) => void (await moveTo(m, to))],
    ['left in a branch since archived', async (_m: string, from: string) => void (await archive(from))],
  ])('tells a member %s nothing of the ticket a repeated open made', async (_case, change) => {
    const [north, south] = [await branchOf(a.merchantId), await branchOf(a.merchantId)];
    const member = await branchMember(a.merchantId, north);
    expect((await open(member.session, 'Once', 'Words', 'hidden-open')).outcome).toBe('ok');
    await change(member.membershipId, north, south);
    await repeatedToNothing(member.session, 'hidden-open');
  });

  it('tells a member narrowed from all branches to one nothing of what they opened before', async () => {
    const north = await branchOf(a.merchantId);
    const member = await branchMember(a.merchantId, north);
    await owner.query(`UPDATE tenancy.merchant_memberships SET branch_id = NULL WHERE id = $1`, [
      member.membershipId,
    ]);
    expect((await open(member.session, 'Once', 'Words', 'wide-open')).outcome).toBe('ok');
    await moveTo(member.membershipId, north);
    await repeatedToNothing(member.session, 'wide-open');
  });

  it('answers a permitted repeat with the same ticket, and makes no second one', async () => {
    const [north, south] = [await branchOf(a.merchantId), await branchOf(a.merchantId)];
    const member = await branchMember(a.merchantId, north);
    const first = await open(member.session, 'Once', 'Words', 'kept-open');
    await moveTo(member.membershipId, south);
    await moveTo(member.membershipId, north);
    expect(await open(member.session, 'Once', 'Words', 'kept-open')).toEqual(first);
    expect(await counted()).toEqual({ tickets: 1, events: 1 });
  });

  const counted = async () =>
    one(
      `SELECT (SELECT count(*)::int FROM support.tickets) AS tickets,
              (SELECT count(*)::int FROM jobs.outbox_events) AS events`,
      [],
    );
  const moveTo = (membershipId: string, branchId: string) =>
    owner.query(`UPDATE tenancy.merchant_memberships SET branch_id = $2 WHERE id = $1`, [
      membershipId,
      branchId,
    ]);
  const archive = (branchId: string) =>
    owner.query(`UPDATE tenancy.branches SET status = 'archived', archived_at = now() WHERE id = $1`, [
      branchId,
    ]);

  /** The same request again, and a changed one with the same key: neither says anything of the hidden ticket. */
  const repeatedToNothing = async (s: string, k: string) => {
    const before = await counted();
    for (const body of ['Words', 'Other words']) {
      expect(await open(s, 'Once', body, k), body).toMatchObject({ outcome: 'not_found', ticket_id: null });
    }
    expect(await counted()).toEqual(before);
  };

  it.each([
    ['moved to another branch', async (m: string, _from: string, to: string) => void (await moveTo(m, to))],
    ['left in a branch since archived', async (_m: string, from: string) => void (await archive(from))],
  ])('tells a member %s nothing of the ticket a repeated open made', async (_case, change) => {
    const [north, south] = [await branchOf(a.merchantId), await branchOf(a.merchantId)];
    const member = await branchMember(a.merchantId, north);
    expect((await open(member.session, 'Once', 'Words', 'hidden-open')).outcome).toBe('ok');
    await change(member.membershipId, north, south);
    await repeatedToNothing(member.session, 'hidden-open');
  });

  it('tells a member narrowed from all branches to one nothing of what they opened before', async () => {
    const north = await branchOf(a.merchantId);
    const member = await branchMember(a.merchantId, north);
    await owner.query(`UPDATE tenancy.merchant_memberships SET branch_id = NULL WHERE id = $1`, [
      member.membershipId,
    ]);
    expect((await open(member.session, 'Once', 'Words', 'wide-open')).outcome).toBe('ok');
    await moveTo(member.membershipId, north);
    await repeatedToNothing(member.session, 'wide-open');
  });

  it('answers a permitted repeat with the same ticket, and makes no second one', async () => {
    const [north, south] = [await branchOf(a.merchantId), await branchOf(a.merchantId)];
    const member = await branchMember(a.merchantId, north);
    const first = await open(member.session, 'Once', 'Words', 'kept-open');
    await moveTo(member.membershipId, south);
    await moveTo(member.membershipId, north);
    expect(await open(member.session, 'Once', 'Words', 'kept-open')).toEqual(first);
    expect(await counted()).toEqual({ tickets: 1, events: 1 });
  });

  it('puts the ticket’s branch, and nothing else new, into the business’s events', async () => {
    const north = await branchOf(a.merchantId);
    const member = await branchMember(a.merchantId, north);
    const northern = (await open(member.session)).ticket_id;
    const whole = (await open(a.session)).ticket_id;
    await staffReply(northern);
    await staffReply(whole);
    const tenant = (await events()).filter((e) => e.event_name === 'support.message.added');
    expect(tenant.map((e) => e.payload)).toEqual([
      { ticketId: northern, branchId: north },
      { ticketId: whole },
    ]);
  });
});
