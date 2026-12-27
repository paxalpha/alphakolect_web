import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectAs, expectSqlState, SQLSTATE } from './support/db.js';
import { hold } from './support/outbox.js';
import { giveSecondFactor } from './support/second-factor.js';

// What becomes of a finished support ticket (P12 plan §4.6): the two scheduled tasks, at their edges, two at once,
// and beside the person still writing. "Now" is a transaction's start, so an edge is exact inside one transaction.

const hash = () => createHash('sha256').update(randomBytes(32)).digest('hex');
const ARGON = `$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$x`;
const email = (tag: string) => `${tag}-${randomBytes(6).toString('hex')}@example.test`;

let owner: pg.Client;
let second: pg.Client;
let app: pg.Client;
let jobs: pg.Client;
let merchantId: string;
let member: string;
let team: string;

const one = async (sql: string, params: unknown[] = []) => (await owner.query(sql, params)).rows[0];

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

const clear = () =>
  owner.query(
    `TRUNCATE support.messages, support.tickets, jobs.outbox_events, jobs.dedupe_keys, jobs.subject_sequences`,
  );

beforeAll(async () => {
  [owner, second, app, jobs] = await Promise.all([
    connectAs('migrator'),
    connectAs('migrator'),
    connectAs('app'),
    connectAs('core_jobs'),
  ]);
  const s = (
    await app.query(`SELECT * FROM identity.signup_merchant_owner($1, $2, 'Retention Ltd')`, [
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
  merchantId = s.merchant_id;
  member = await session(s.identity_id, 'merchant', m.id);
  const admin = await one(`SELECT identity.bootstrap_super_admin($1, true) AS id`, [email('admin')]);
  await giveSecondFactor(admin.id);
  const pm = await one(`SELECT id FROM identity.platform_memberships WHERE identity_id = $1`, [admin.id]);
  team = await session(admin.id, 'platform', pm.id);
});
beforeEach(clear);
afterAll(async () => {
  await clear();
  await owner.query(`UPDATE jobs.schedules SET next_run_at = now(), lease_until = NULL, lease_token = NULL`);
  await Promise.all([owner, second, app, jobs].map((c) => c.end()));
});

const open = async () =>
  (
    await app.query(`SELECT * FROM support.open_ticket($1, 'account', 'Subject', 'Words', $2)`, [
      member,
      `key-${randomBytes(8).toString('hex')}`,
    ])
  ).rows[0].ticket_id as string;
const reply = async (ticket: string) =>
  (
    await app.query(`SELECT * FROM support.add_message($1, $2, 'More', $3)`, [
      member,
      ticket,
      `key-${randomBytes(8).toString('hex')}`,
    ])
  ).rows[0].outcome as string;
const staffReply = async (ticket: string) =>
  (
    await app.query(`SELECT * FROM support.add_staff_message($1, $2, 'Answer', $3)`, [
      team,
      ticket,
      `key-${randomBytes(8).toString('hex')}`,
    ])
  ).rows[0].outcome as string;
const status = async (ticket: string, to: string) =>
  (await app.query(`SELECT support.set_status($1, $2, $3) AS r`, [team, ticket, to])).rows[0].r as string;

const setHold = async (ticket: string, held: boolean, as = team, client = app) =>
  (await client.query(`SELECT support.set_hold($1, $2, $3, 'A dispute') AS r`, [as, ticket, held])).rows[0]
    .r as string;
const close = async (client = owner, batch = 1000) =>
  (await client.query(`SELECT support.close_resolved($1) AS n`, [batch])).rows[0].n as number;
const purge = async (client = owner, batch = 1000) =>
  (await client.query(`SELECT support.purge_closed($1) AS n`, [batch])).rows[0].n as number;

/** A ticket resolved this long ago. */
async function resolved(ago: string) {
  const id = await open();
  expect(await status(id, 'resolved')).toBe('ok');
  await owner.query(`UPDATE support.tickets SET resolved_at = now() - $2::interval WHERE id = $1`, [id, ago]);
  return id;
}
/** A ticket closed this long ago, with every event of it delivered. */
async function closed(ago: string) {
  const id = await open();
  expect(await status(id, 'resolved')).toBe('ok');
  expect(await status(id, 'closed')).toBe('ok');
  await owner.query(`UPDATE support.tickets SET closed_at = now() - $2::interval WHERE id = $1`, [id, ago]);
  await delivered(id);
  return id;
}
const delivered = (ticket: string) =>
  owner.query(
    `UPDATE jobs.outbox_events SET state = 'dispatched', terminal_at = now() WHERE subject_ref = $1`,
    [`ticket:${ticket}`],
  );
const ticketRow = (id: string) =>
  one(`SELECT state, closed_at IS NOT NULL AS stamped FROM support.tickets WHERE id = $1`, [id]);
const messagesOf = async (id: string) =>
  (await one(`SELECT count(*)::int AS n FROM support.messages WHERE ticket_id = $1`, [id])).n as number;
const auditOf = async (id: string) =>
  (
    await owner.query(
      `SELECT action, merchant_id, actor_identity_id, actor_audience, actor_membership_id
         FROM audit.audit_events WHERE target_id = $1 ORDER BY action`,
      [id],
    )
  ).rows;
const closesOf = async (id: string) =>
  (await auditOf(id)).filter((e) => e.action === 'support.ticket_closed');
const outboxCount = async () => (await one(`SELECT count(*)::int AS n FROM jobs.outbox_events`)).n as number;

/** Run inside one transaction, so every now() is the same instant, and undo it. */
async function atOneInstant<T>(work: () => Promise<T>): Promise<T> {
  await owner.query('BEGIN');
  try {
    return await work();
  } finally {
    await owner.query('ROLLBACK');
  }
}

describe('closing a resolved ticket', () => {
  it('leaves one resolved exactly 14 days ago, and closes it a second later', async () => {
    const id = await resolved('13 days');
    await atOneInstant(async () => {
      await owner.query(`UPDATE support.tickets SET resolved_at = now() - interval '14 days'`);
      expect(await close()).toBe(0);
      await owner.query(`UPDATE support.tickets SET resolved_at = now() - interval '14 days 1 second'`);
      expect(await close()).toBe(1);
      expect(await ticketRow(id)).toEqual({ state: 'closed', stamped: true });
    });
  });

  it('[coverage support.ticket_closed/success] one event with no actor commits with the close, and nothing else is written', async () => {
    const due = await resolved('15 days');
    const recent = await resolved('13 days');
    const waiting = await open();
    const before = await outboxCount();
    expect(await close()).toBe(1);
    expect(await ticketRow(due)).toEqual({ state: 'closed', stamped: true });
    expect(await ticketRow(recent)).toEqual({ state: 'resolved', stamped: false });
    expect(await ticketRow(waiting)).toEqual({ state: 'open', stamped: false });
    expect(await closesOf(due)).toEqual([
      {
        action: 'support.ticket_closed',
        merchant_id: merchantId,
        actor_identity_id: null,
        actor_audience: null,
        actor_membership_id: null,
      },
    ]);
    expect(await outboxCount()).toBe(before);
    expect(await reply(due)).toBe('closed');
    expect(await close()).toBe(0);
  });

  it('[coverage support.ticket_closed/success] with that insert failing, the ticket stays resolved', async () => {
    const id = await resolved('15 days');
    const name = `test_fail_${randomBytes(6).toString('hex')}`;
    await owner.query(
      `CREATE FUNCTION audit.${name}() RETURNS trigger LANGUAGE plpgsql AS $fn$
       BEGIN
         IF NEW.action = 'support.ticket_closed' AND NEW.target_id = '${id}' THEN
           RAISE EXCEPTION 'injected audit storage failure' USING ERRCODE = 'XX000';
         END IF;
         RETURN NEW;
       END $fn$`,
    );
    await owner.query(
      `CREATE TRIGGER ${name} BEFORE INSERT ON audit.audit_events FOR EACH ROW EXECUTE FUNCTION audit.${name}()`,
    );
    try {
      await expectSqlState(close(), 'XX000');
      expect(await ticketRow(id)).toEqual({ state: 'resolved', stamped: false });
      expect(await closesOf(id)).toEqual([]);
    } finally {
      await owner.query(`DROP TRIGGER ${name} ON audit.audit_events`);
      await owner.query(`DROP FUNCTION audit.${name}()`);
    }
  });

  it('skips a ticket a last reply is reopening, though it has just fallen due', async () => {
    const id = await resolved('13 days');
    await owner.query(
      `UPDATE support.tickets SET resolved_at = now() - interval '14 days' + interval '2 seconds'`,
    );
    await app.query('BEGIN');
    try {
      expect(await reply(id)).toBe('ok');
      await owner.query('SELECT pg_sleep(2.5)');
      // still resolved to everyone else, and due by now, but held: skipped without waiting
      expect(await ticketRow(id)).toEqual({ state: 'resolved', stamped: false });
      expect(await close()).toBe(0);
      await app.query('COMMIT');
    } catch (err) {
      await app.query('ROLLBACK');
      throw err;
    }
    expect(await close()).toBe(0);
    expect(await ticketRow(id)).toEqual({ state: 'open', stamped: false });
  });

  it('two runs at once close each ticket once', async () => {
    const older = await resolved('20 days');
    const newer = await resolved('15 days');
    await owner.query('BEGIN');
    try {
      expect(await close(owner, 1)).toBe(1);
      expect(await close(second)).toBe(1);
      await owner.query('COMMIT');
    } catch (err) {
      await owner.query('ROLLBACK');
      throw err;
    }
    expect(await close(second)).toBe(0);
    expect(await closesOf(older)).toHaveLength(1);
    expect(await closesOf(newer)).toHaveLength(1);
  });

  it('a ticket closed by the team records when, and no ticket is closed without it', async () => {
    const id = await resolved('1 day');
    expect(await status(id, 'closed')).toBe('ok');
    expect(await ticketRow(id)).toEqual({ state: 'closed', stamped: true });
    await expectSqlState(
      owner.query(`UPDATE support.tickets SET closed_at = NULL WHERE id = $1`, [id]),
      SQLSTATE.checkViolation,
    );
  });
});

describe('deleting a closed ticket', () => {
  it('leaves one closed exactly 24 months ago, and deletes it a second later', async () => {
    const id = await closed('1 month');
    await atOneInstant(async () => {
      await owner.query(`UPDATE support.tickets SET closed_at = now() - interval '24 months'`);
      expect(await purge()).toBe(0);
      await owner.query(`UPDATE support.tickets SET closed_at = now() - interval '24 months 1 second'`);
      expect(await purge()).toBe(1);
      expect(await ticketRow(id)).toBeUndefined();
    });
  });

  it('is counted beforehand by the platform team, held and waiting ones apart, and by nobody else', async () => {
    const counted = async (session: string) =>
      (await app.query(`SELECT * FROM support.count_purgeable($1)`, [session])).rows;
    const none = { tickets: '0', messages: '0', held: '0', awaiting_delivery: '0' };
    expect(await counted(team)).toEqual([none]);

    const due = [await closed('25 months'), await closed('26 months')];
    await closed('23 months');
    const waiting = await closed('25 months');
    await owner.query(
      `UPDATE jobs.outbox_events SET state = 'pending', terminal_at = NULL WHERE subject_ref = $1`,
      [`ticket:${waiting}`],
    );
    expect(await setHold(await closed('25 months'), true)).toBe('ok');
    const messages = (await messagesOf(due[0]!)) + (await messagesOf(due[1]!));
    expect(await counted(team)).toEqual([
      { tickets: '2', messages: String(messages), held: '1', awaiting_delivery: '1' },
    ]);
    expect(await counted(member)).toEqual([]);
    expect(await purge()).toBe(2);
    expect(await counted(team)).toEqual([{ ...none, held: '1', awaiting_delivery: '1' }]);
  });

  it('takes the ticket and its messages, and leaves its audit events', async () => {
    const old = await closed('25 months');
    const recent = await closed('23 months');
    const oldResolved = await resolved('30 months');
    const audit = await auditOf(old);
    expect(audit.length).toBeGreaterThan(0);
    expect(await messagesOf(old)).toBe(1);

    expect(await purge()).toBe(1);
    expect(await ticketRow(old)).toBeUndefined();
    expect(await messagesOf(old)).toBe(0);
    expect(await auditOf(old)).toEqual(audit);
    expect(await ticketRow(recent)).toMatchObject({ state: 'closed' });
    expect(await ticketRow(oldResolved)).toMatchObject({ state: 'resolved' });
    expect((await app.query(`SELECT * FROM support.get_ticket($1, $2)`, [member, old])).rows).toEqual([]);
  });

  it.each(['pending', 'dead'])('keeps a ticket with a %s event until it is delivered', async (state) => {
    const id = await closed('25 months');
    await owner.query(
      `UPDATE jobs.outbox_events
          SET state = $2, terminal_at = CASE WHEN $2 = 'dead' THEN now() END,
              error_code = CASE WHEN $2 = 'dead' THEN 'provider_down' END
        WHERE id = (SELECT id FROM jobs.outbox_events WHERE subject_ref = $1 LIMIT 1)`,
      [`ticket:${id}`, state],
    );
    expect(await purge()).toBe(0);
    expect(await messagesOf(id)).toBe(1);
    await delivered(id);
    expect(await purge()).toBe(1);
  });

  it('two runs at once delete each ticket once', async () => {
    const older = await closed('30 months');
    const newer = await closed('25 months');
    await owner.query('BEGIN');
    try {
      expect(await purge(owner, 1)).toBe(1);
      expect(await purge(second)).toBe(1);
      await owner.query('COMMIT');
    } catch (err) {
      await owner.query('ROLLBACK');
      throw err;
    }
    expect(await purge(second)).toBe(0);
    expect(await ticketRow(older)).toBeUndefined();
    expect(await ticketRow(newer)).toBeUndefined();
  });
});

/** Until that backend is waiting for a lock. */
describe('a ticket on hold', () => {
  it('is not closed by the automatic close until the hold is lifted', async () => {
    const id = await resolved('30 days');
    expect(await setHold(id, true)).toBe('ok');
    expect(await close()).toBe(0);
    expect(await ticketRow(id)).toMatchObject({ state: 'resolved' });
    expect(await setHold(id, false)).toBe('ok');
    expect(await close()).toBe(1);
  });

  it('keeps its whole conversation past 24 months, and goes once the hold is lifted', async () => {
    const id = await closed('30 months');
    expect(await setHold(id, true)).toBe('ok');
    expect(await purge()).toBe(0);
    expect([await ticketRow(id), await messagesOf(id)]).toEqual([{ state: 'closed', stamped: true }, 1]);
    expect(await setHold(id, false)).toBe('ok');
    expect(await purge()).toBe(1);
  });

  it('records who, why and when for the platform, not for the business, and changes nothing it sees', async () => {
    const id = await closed('25 months');
    const seen = async () => (await app.query(`SELECT * FROM support.get_ticket($1, $2)`, [member, id])).rows;
    const before = await seen();
    const events = await outboxCount();
    expect(await setHold(id, true)).toBe('ok');
    expect(await seen()).toEqual(before);
    expect(await outboxCount()).toBe(events);
    expect(await setHold(id, false)).toBe('ok');
    const { rows } = await owner.query(
      `SELECT action, merchant_id, actor_audience, actor_identity_id IS NOT NULL AS by_someone, summary
         FROM audit.audit_events WHERE target_id = $1 AND action IN
              ('platform.support_ticket_held', 'platform.support_ticket_released') ORDER BY action`,
      [id],
    );
    const by = { merchant_id: null, actor_audience: 'platform', by_someone: true };
    expect(rows).toEqual([
      { action: 'platform.support_ticket_held', ...by, summary: { reason: 'A dispute' } },
      { action: 'platform.support_ticket_released', ...by, summary: { reason: 'A dispute' } },
    ]);
  });

  it('is set only by the platform team, once, with a reason, on a ticket that exists', async () => {
    const id = await closed('25 months');
    expect(await setHold(id, true, member)).toBe('forbidden');
    expect(await setHold(id, false)).toBe('not_allowed');
    expect(await setHold(id, true)).toBe('ok');
    expect(await setHold(id, true)).toBe('not_allowed');
    expect(await setHold('01900000-0000-7000-8000-00000000dead', true)).toBe('not_found');
    await expectSqlState(
      app.query(`SELECT support.set_hold($1, $2, false, '  ')`, [team, id]),
      SQLSTATE.checkViolation,
    );
  });

  it('set while a purge runs waits and finds nothing; a purge meanwhile skips one being held', async () => {
    const purged = await closed('26 months');
    const { pid } = (await app.query(`SELECT pg_backend_pid() AS pid`)).rows[0];
    let held: Promise<string> | undefined;
    await owner.query('BEGIN');
    try {
      expect(await purge()).toBe(1);
      held = setHold(purged, true);
      await blocked(pid);
      await owner.query('COMMIT');
    } catch (err) {
      await owner.query('ROLLBACK');
      throw err;
    }
    expect(await held).toBe('not_found');

    const kept = await closed('25 months');
    await app.query('BEGIN');
    try {
      expect(await setHold(kept, true)).toBe('ok');
      await owner.query(`SET lock_timeout = '2s'`);
      expect(await purge()).toBe(0);
      await app.query('COMMIT');
    } catch (err) {
      await app.query('ROLLBACK');
      throw err;
    } finally {
      await owner.query(`RESET lock_timeout`);
    }
    expect([await purge(), await messagesOf(kept)]).toEqual([0, 1]);
  });
});

async function blocked(pid: number) {
  for (let i = 0; i < 200; i++) {
    const { rowCount } = await second.query(`SELECT 1 FROM pg_locks WHERE pid = $1 AND NOT granted`, [pid]);
    if (rowCount) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('never waited');
}

describe('a ticket being purged, and someone else', () => {
  it.each([
    ['the business', reply],
    ['the team', staffReply],
  ])('a reply by %s waits, then finds nothing and writes nothing', async (_, send) => {
    const id = await closed('25 months');
    const { pid } = (await app.query(`SELECT pg_backend_pid() AS pid`)).rows[0];
    const before = await outboxCount();
    let sent: Promise<string> | undefined;
    await owner.query('BEGIN');
    try {
      expect(await purge()).toBe(1);
      sent = send(id);
      await blocked(pid);
      await owner.query('COMMIT');
    } catch (err) {
      await owner.query('ROLLBACK');
      throw err;
    }
    expect(await sent).toBe('not_found');
    expect(await messagesOf(id)).toBe(0);
    expect(await outboxCount()).toBe(before);
    expect((await auditOf(id)).filter((e) => e.action.endsWith('message_added'))).toEqual([]);
  });

  it('a ticket another transaction holds is skipped, without waiting', async () => {
    const id = await closed('25 months');
    await second.query('BEGIN');
    try {
      await second.query(`SELECT 1 FROM support.tickets WHERE id = $1 FOR NO KEY UPDATE`, [id]);
      await owner.query(`SET lock_timeout = '2s'`);
      expect(await purge()).toBe(0);
    } finally {
      await owner.query(`RESET lock_timeout`);
      await second.query('ROLLBACK');
    }
    expect(await purge()).toBe(1);
  });

  it('a ticket with a message another transaction holds is left whole, without waiting, and goes next time', async () => {
    const [kept, gone] = [await closed('26 months'), await closed('25 months')];
    expect(await messagesOf(kept)).toBe(1);
    await owner.query(
      `INSERT INTO support.messages (merchant_id, ticket_id, author_id, from_platform, body, idem_key)
       SELECT merchant_id, id, opened_by, false, 'A second one', $2 FROM support.tickets WHERE id = $1`,
      [kept, `held-${randomBytes(8).toString('hex')}`],
    );
    await second.query('BEGIN');
    try {
      // one of its two messages: the other is free, and stays with it
      await second.query(`SELECT 1 FROM support.messages WHERE ticket_id = $1 LIMIT 1 FOR UPDATE`, [kept]);
      await owner.query(`SET lock_timeout = '2s'`);
      expect(await purge()).toBe(1);
    } finally {
      await owner.query(`RESET lock_timeout`);
      await second.query('ROLLBACK');
    }
    expect([await ticketRow(kept), await messagesOf(kept)]).toEqual([{ state: 'closed', stamped: true }, 2]);
    expect([await ticketRow(gone), await messagesOf(gone)]).toEqual([undefined, 0]);
    expect(await purge()).toBe(1);
    expect([await ticketRow(kept), await messagesOf(kept)]).toEqual([undefined, 0]);
  });

  it('looks for undelivered events by their index, not through the whole outbox', async () => {
    const fn = await one(
      `SELECT prosrc FROM pg_proc WHERE oid = 'support.purge_closed(integer)'::regprocedure`,
    );
    const search = /FROM \(\s*(SELECT t\.id[\s\S]*?SKIP LOCKED)\) due;/
      .exec(fn.prosrc as string)![1]!
      .replace('p_batch', '100');
    await atOneInstant(async () => {
      // mostly delivered events, and a few not yet
      await owner.query(
        `INSERT INTO jobs.outbox_events
           (event_name, schema_version, subject_ref, sequence, dedupe_key, occurred_on, payload, state, terminal_at,
            created_epoch)
         SELECT 'support.ticket.opened', 1, 'ticket:' || g, 1, 'plan:' || g, current_date, '{}'::jsonb,
                CASE WHEN g % 4000 = 0 THEN 'pending' ELSE 'dispatched' END,
                CASE WHEN g % 4000 = 0 THEN NULL ELSE now() END, 0
           FROM generate_series(1, 20000) g`,
      );
      await owner.query('ANALYZE jobs.outbox_events');
      const { rows } = await owner.query(`EXPLAIN (FORMAT JSON) ${search}`);
      expect(JSON.stringify(rows[0]['QUERY PLAN'])).toContain('outbox_events_undelivered_subject_idx');
    });
  });
});

describe('as scheduled tasks', () => {
  const run = async (task: string, batch: number) => {
    await owner.query(`UPDATE jobs.schedules SET lease_until = NULL, lease_token = NULL,
                              next_run_at = CASE WHEN task = '${task}' THEN now() ELSE now() + interval '1 day' END`);
    const claim = (await jobs.query(`SELECT * FROM jobs.claim_schedule(60)`)).rows[0];
    expect(claim.task).toBe(task);
    return (
      await jobs.query(`SELECT outcome, processed FROM jobs.run_scheduled_task($1, $2, $3)`, [
        task,
        claim.lease_token,
        batch,
      ])
    ).rows[0] as { outcome: string; processed: number };
  };

  const switchPurge = (on: boolean) =>
    owner.query(`UPDATE jobs.task_catalog SET enabled = $1 WHERE task = 'support.purge_closed'`, [on]);

  it('ships with the deletion switched off: only the close is offered, and nothing is deleted', async () => {
    const old = await closed('25 months');
    await owner.query(`UPDATE jobs.schedules SET lease_until = NULL, lease_token = NULL, next_run_at =
      CASE WHEN task IN ('support.close_resolved', 'support.purge_closed') THEN now()
           ELSE now() + interval '1 day' END`);
    const claim = async () => (await jobs.query(`SELECT * FROM jobs.claim_schedule(60)`)).rows[0]?.task;
    expect([await claim(), await claim()]).toEqual(['support.close_resolved', undefined]);
    expect(await ticketRow(old)).toMatchObject({ state: 'closed' });
  });

  it('both run while the relay is held, a batch at a time, the deletion once switched on', async () => {
    await resolved('15 days');
    await resolved('16 days');
    await closed('25 months');
    await hold(owner);
    await switchPurge(true);
    try {
      expect(await run('support.close_resolved', 1)).toEqual({ outcome: 'bound_reached', processed: 1 });
      expect(await run('support.close_resolved', 100)).toEqual({ outcome: 'done', processed: 1 });
      expect(await run('support.purge_closed', 100)).toEqual({ outcome: 'done', processed: 1 });
    } finally {
      await switchPurge(false);
    }
  });

  it.each([0, 1001])('neither takes a batch of %i', async (batch) => {
    await expectSqlState(close(owner, batch), SQLSTATE.checkViolation);
    await expectSqlState(purge(owner, batch), SQLSTATE.checkViolation);
  });
});
