import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createTestApp } from '../support/app.js';
import { expectError, tenancyFixtures } from '../support/tenancy.js';

// /v1/notifications over HTTP (P12): a person's own notices, and the refusals around them. Which people are told of an
// event is the database's choice (packages/db/test/jobs-dispatch.test.ts); here rows are planted for named people.

const { app, auth } = await createTestApp();
const { owner, business, member, platformAdmin, call } = tenancyFixtures(app, auth);

type Person = { identityId: string; token: string };

const tell = async (who: Person, merchantId: string | null, title: string) =>
  (
    await owner.query(
      `INSERT INTO notifications.notifications (identity_id, audience, merchant_id, event_id, rule_id, type, title, body)
       VALUES ($1, $2, $3, $4, 'r', 'harness.thing', $5, 'words') RETURNING id`,
      [who.identityId, merchantId ? 'merchant' : 'platform', merchantId, randomUUID(), title],
    )
  ).rows[0].id as string;
const titles = (res: request.Response) => (res.body.items as { title: string }[]).map((n) => n.title);
const unread = async (who: Person) =>
  (await call(who.token, 'get', '/v1/notifications/unread-count')).body.unread as number;

describe('a person’s own notices', () => {
  it('are listed in pages, counted and marked read', async () => {
    const a = await business('Notices A');
    const ids = [];
    for (const title of ['one', 'two', 'three']) ids.push(await tell(a.owner, a.merchantId, title));

    const first = await call(a.owner.token, 'get', '/v1/notifications?limit=2');
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(titles(first)).toEqual(['three', 'two']);
    const next = await call(
      a.owner.token,
      'get',
      `/v1/notifications?limit=2&cursor=${first.body.nextCursor}`,
    );
    expect(titles(next)).toEqual(['one']);
    expect(next.body.nextCursor).toBeNull();
    expect(await unread(a.owner)).toBe(3);

    expect((await call(a.owner.token, 'post', `/v1/notifications/${ids[0]}/read`)).status).toBe(204);
    expect(titles(await call(a.owner.token, 'get', '/v1/notifications?unread=true'))).toEqual([
      'three',
      'two',
    ]);
    expect((await call(a.owner.token, 'post', '/v1/notifications/read-all')).status).toBe(204);
    expect(await unread(a.owner)).toBe(0);
  });

  it('platform staff read theirs the same way', async () => {
    const admin = await platformAdmin();
    await tell(admin, null, 'for-the-team');
    expect(titles(await call(admin.token, 'get', '/v1/notifications'))).toEqual(['for-the-team']);
    expect(await unread(admin)).toBe(1);
  });
});

describe('refusals', () => {
  it('another business sees nothing and cannot mark it', async () => {
    const a = await business('Notices A');
    const b = await business('Notices B');
    const id = await tell(a.owner, a.merchantId, 'for-a');
    expect(titles(await call(b.owner.token, 'get', '/v1/notifications'))).toEqual([]);
    expect(await unread(b.owner)).toBe(0);
    expectError(await call(b.owner.token, 'post', `/v1/notifications/${id}/read`), 404, 'NOT_FOUND');
    await call(b.owner.token, 'post', '/v1/notifications/read-all');
    expect(await unread(a.owner)).toBe(1);
  });

  it('a colleague sees only their own, not the owner’s', async () => {
    const a = await business('Notices A');
    const colleague = await member(a, 'staff');
    const id = await tell(a.owner, a.merchantId, 'owner-only');
    expect(titles(await call(colleague.token, 'get', '/v1/notifications'))).toEqual([]);
    expectError(await call(colleague.token, 'post', `/v1/notifications/${id}/read`), 404, 'NOT_FOUND');
  });

  it('needs a session, and the CSRF header to change anything', async () => {
    const a = await business('Notices A');
    expectError(await request(app).get('/v1/notifications'), 401, 'UNAUTHENTICATED');
    const res = await request(app)
      .post('/v1/notifications/read-all')
      .set('Cookie', `ak_access=${a.owner.token}`);
    expect(res.status).toBeGreaterThanOrEqual(401);
    expect(res.status).toBeLessThan(404);
  });

  it('a cursor belongs to the person and the filter it was made for', async () => {
    const a = await business('Notices A');
    await tell(a.owner, a.merchantId, 'one');
    await tell(a.owner, a.merchantId, 'two');
    const { nextCursor } = (await call(a.owner.token, 'get', '/v1/notifications?limit=1')).body;
    const b = await business('Notices B');
    expectError(
      await call(b.owner.token, 'get', `/v1/notifications?cursor=${nextCursor}`),
      400,
      'INVALID_CURSOR',
    );
    expectError(
      await call(a.owner.token, 'get', `/v1/notifications?unread=true&cursor=${nextCursor}`),
      400,
      'INVALID_CURSOR',
    );
  });
});
