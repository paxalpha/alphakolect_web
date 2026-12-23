import type pg from 'pg';

// What the outbox suites share (jobs-outbox.test.ts, jobs-races.test.ts). The producing domains are later slices, so
// these suites stand in for one: event types of their own, and jobs.enqueue_event called on the owner connection, which
// is the only way in (no role has EXECUTE).

export const TENANT_EVENT = 'harness.tenant_thing';
export const PLATFORM_EVENT = 'harness.platform_thing';

const SPEC = {
  note: { type: 'string', required: true, max: 20 },
  count: { type: 'integer' },
  flag: { type: 'boolean' },
  ref: { type: 'uuid' },
  merchantId: { type: 'uuid' },
};

/** Empty the outbox, add the harness event types and set the relay running, as an operator's release would. */
export async function resetOutbox(owner: pg.Client): Promise<void> {
  await owner.query(`TRUNCATE jobs.outbox_events, jobs.dedupe_keys, jobs.subject_sequences`);
  for (const [name, scope] of [
    [TENANT_EVENT, 'tenant'],
    [PLATFORM_EVENT, 'platform'],
  ]) {
    await owner.query(
      `INSERT INTO jobs.event_types (name, schema_version, scope, owner_module, payload_spec)
       VALUES ($1, 1, $2, 'harness', $3) ON CONFLICT (name, schema_version) DO NOTHING`,
      [name, scope, JSON.stringify(SPEC)],
    );
  }
  await release(owner);
}

/** Leave the database as the migration does: no events, no harness types, the relay held. */
export async function clearOutbox(owner: pg.Client): Promise<void> {
  await owner.query(`TRUNCATE jobs.outbox_events, jobs.dedupe_keys, jobs.subject_sequences`);
  await owner.query(`DELETE FROM jobs.event_types WHERE owner_module = 'harness'`);
  await hold(owner);
}

/** The operator's hold and release (their functions are a later slice): a hold raises the epoch, a release keeps it. */
export const hold = (client: pg.Client) =>
  client.query(`UPDATE jobs.relay_state SET state = 'held', epoch = epoch + 1 WHERE id = 1`);
export const release = (client: pg.Client) =>
  client.query(`UPDATE jobs.relay_state SET state = 'running' WHERE id = 1`);

export type Enqueue = {
  name?: string;
  version?: number;
  merchantId: string | null;
  subject?: string;
  sequence?: number;
  key?: string;
  on?: string;
  /** JSON text, so that 1.0 and the order of members reach the database as written. */
  payload?: string;
};

export async function enqueue(client: pg.Client, e: Enqueue) {
  const { rows } = await client.query<{ event_id: string; outcome: string }>(
    `SELECT * FROM jobs.enqueue_event($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
    [
      e.name ?? TENANT_EVENT,
      e.version ?? 1,
      e.merchantId,
      e.subject ?? 'thing:1',
      e.sequence ?? 1,
      e.key ?? 'key-1',
      e.on ?? '2026-12-22',
      e.payload ?? '{"note":"hello"}',
    ],
  );
  return rows[0]!;
}

export type Claimed = { event_id: string; lease_token: string };

export const claim = async (client: pg.Client, limit = 100, lease = 60) =>
  (await client.query<Claimed>(`SELECT * FROM jobs.claim_events($1, $2)`, [limit, lease])).rows;

export const complete = async (client: pg.Client, c: Claimed) =>
  (await client.query(`SELECT jobs.complete_event($1, $2) AS r`, [c.event_id, c.lease_token])).rows[0]
    .r as string;

export const retry = async (client: pg.Client, c: Claimed, code = 'provider_down') =>
  (await client.query(`SELECT jobs.retry_event($1, $2, $3) AS r`, [c.event_id, c.lease_token, code])).rows[0]
    .r as string;
