import { afterAll, describe, expect, it } from 'vitest';
import { createTestApp } from '../support/app.js';
import { expectError, tenancyFixtures } from '../support/tenancy.js';

// Failed background work over HTTP: what the platform team gets, and who is refused.

const { app, auth } = await createTestApp();
const { owner, business, platformAdmin, call } = tenancyFixtures(app, auth);

const EVENTS = '/v1/platform/jobs/dead-events';
const TASKS = '/v1/platform/jobs/scheduled-tasks';

/** A dead event of a business, put there as the database would leave it. */
async function deadEvent(merchantId: string) {
  const {
    rows: [row],
  } = await owner.query(
    `INSERT INTO jobs.outbox_events (event_name, schema_version, merchant_id, subject_ref, sequence, dedupe_key,
                                     occurred_on, payload, state, attempts, error_code, terminal_at, created_epoch)
     SELECT name, schema_version, $1::uuid, 'private-subject', 1, 'private-key-' || $1::text, '2026-12-23',
            '{"note": "private-words"}', 'dead', 6, 'render_failed', now(), 1
       FROM jobs.event_types WHERE scope = 'tenant' ORDER BY name LIMIT 1
     RETURNING id, event_name`,
    [merchantId],
  );
  return row as { id: string; event_name: string };
}

// The database is shared with other suites: leave no dead event behind.
afterAll(() => owner.query(`DELETE FROM jobs.outbox_events WHERE dedupe_key LIKE 'private-key-%'`));

describe('failed background work', () => {
  it('lists a dead event with its business and nothing of its content', async () => {
    const a = await business('Failed Work Ltd');
    const admin = await platformAdmin();
    const dead = await deadEvent(a.merchantId);
    const res = await call(admin.token, 'get', `${EVENTS}?limit=100`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const item = res.body.items.find((e: { id: string }) => e.id === dead.id);
    expect(item).toMatchObject({
      eventName: dead.event_name,
      merchantId: a.merchantId,
      merchantName: 'Failed Work Ltd',
      errorCode: 'render_failed',
      attempts: 6,
    });
    expect(JSON.stringify(res.body)).not.toContain('private-');
  });

  it('lists every scheduled task', async () => {
    const admin = await platformAdmin();
    const res = await call(admin.token, 'get', TASKS);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.items.map((t: { task: string }) => t.task)).toContain('jobs.purge_terminal');
  });

  it('refuses platform staff without the permission, and a business', async () => {
    const a = await business('Failed Work Ltd');
    const support = await platformAdmin('support');
    for (const path of [EVENTS, TASKS]) {
      expectError(await call(support.token, 'get', path), 403, 'FORBIDDEN');
      expectError(await call(a.owner.token, 'get', path), 403, 'WRONG_AUDIENCE');
    }
  });
});

describe('putting a dead event back', () => {
  const requeue = (token: string, id: string, reason?: string) =>
    call(token, 'post', `${EVENTS}/${id}/requeue`).send(reason === undefined ? {} : { reason });

  it('waits again once, and says so the second time', async () => {
    await owner.query(`SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state))`);
    const a = await business('Failed Work Ltd');
    const admin = await platformAdmin();
    const dead = await deadEvent(a.merchantId);
    expect((await requeue(admin.token, dead.id, 'The rule is fixed')).status).toBe(204);
    expectError(await requeue(admin.token, dead.id, 'Again'), 409, 'INVALID_LIFECYCLE_TRANSITION');
    const listed = await call(admin.token, 'get', `${EVENTS}?limit=100`);
    expect(listed.body.items.map((e: { id: string }) => e.id)).not.toContain(dead.id);
  });

  it('needs a reason, an event that exists, and the permission', async () => {
    const a = await business('Failed Work Ltd');
    const admin = await platformAdmin();
    const support = await platformAdmin('support');
    const dead = await deadEvent(a.merchantId);
    expectError(await requeue(admin.token, dead.id), 400, 'VALIDATION_ERROR');
    expectError(await requeue(admin.token, dead.id, '   '), 400, 'VALIDATION_ERROR');
    expectError(await requeue(admin.token, '01a29f53-ed07-7e58-81c7-000000000000', 'why'), 404, 'NOT_FOUND');
    expectError(await requeue(support.token, dead.id, 'why'), 403, 'FORBIDDEN');
    expectError(await requeue(a.owner.token, dead.id, 'why'), 403, 'WRONG_AUDIENCE');
  });
});
