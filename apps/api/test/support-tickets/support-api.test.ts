import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createTestApp } from '../support/app.js';
import { expectError, tenancyFixtures } from '../support/tenancy.js';

// Support tickets over HTTP (P12 §4.6): the journey between a business and the platform team, and who is refused.

const { app, auth } = await createTestApp();
const { owner, business, member, platformAdmin, call: request_ } = tenancyFixtures(app, auth);
/** A request with a fresh idempotency key, as the web app sends one; `.set` again to repeat a key. */
const call = (...args: Parameters<typeof request_>) =>
  request_(...args).set('Idempotency-Key', `test-${randomBytes(8).toString('hex')}`);

const MERCHANT = '/v1/merchant/support/tickets';
const PLATFORM = '/v1/platform/support/tickets';
const question = { category: 'wallet', subject: 'Money not showing', message: 'Where is it?' };

describe('a ticket', () => {
  it('is opened, answered, moved and answered back, and each side reads it', async () => {
    const a = await business('Support A');
    const admin = await platformAdmin();
    const opened = await call(a.owner.token, 'post', MERCHANT, question);
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const id = opened.body.id as string;

    const queue = await call(admin.token, 'get', `${PLATFORM}?state=open&limit=100`);
    expect(queue.status).toBe(200);
    expect(queue.body.items.map((t: { id: string }) => t.id)).toContain(id);

    expect(
      (await call(admin.token, 'post', `${PLATFORM}/${id}/messages`, { message: 'Looking.' })).status,
    ).toBe(204);
    expect(
      (await call(admin.token, 'post', `${PLATFORM}/${id}/status`, { status: 'waiting_on_business' })).status,
    ).toBe(204);

    const seen = await call(a.owner.token, 'get', `${MERCHANT}/${id}`);
    expect(seen.body.state).toBe('waiting_on_business');
    expect(
      seen.body.messages.map((m: { fromPlatform: boolean; body: string }) => [m.fromPlatform, m.body]),
    ).toEqual([
      [false, 'Where is it?'],
      [true, 'Looking.'],
    ]);
    expect(
      (await call(a.owner.token, 'post', `${MERCHANT}/${id}/messages`, { message: 'Still.' })).status,
    ).toBe(204);
    expect((await call(admin.token, 'get', `${PLATFORM}/${id}`)).body).toMatchObject({
      state: 'open',
      merchantName: 'Support A',
    });
    expect((await call(a.owner.token, 'get', MERCHANT)).body.items).toHaveLength(1);
  });

  it('refuses another business, a colleague without the permission and the wrong side', async () => {
    const a = await business('Support A');
    const b = await business('Support B');
    const colleague = await member(a, 'staff');
    const id = (await call(a.owner.token, 'post', MERCHANT, question)).body.id as string;

    expectError(await call(b.owner.token, 'get', `${MERCHANT}/${id}`), 404, 'NOT_FOUND');
    expectError(
      await call(b.owner.token, 'post', `${MERCHANT}/${id}/messages`, { message: 'x' }),
      404,
      'NOT_FOUND',
    );
    expectError(await call(colleague.token, 'get', MERCHANT), 403, 'FORBIDDEN');
    expectError(await call(colleague.token, 'post', MERCHANT, question), 403, 'FORBIDDEN');
    expectError(await call(a.owner.token, 'get', PLATFORM), 403, 'WRONG_AUDIENCE');
  });

  it('gives the platform team two counts of what the purge would delete, and nobody else', async () => {
    const a = await business('Support A');
    const admin = await platformAdmin();
    const path = '/v1/platform/support/retention';
    const seen = await call(admin.token, 'get', path);
    expect(seen.status, JSON.stringify(seen.body)).toBe(200);
    expect(seen.body).toEqual({ tickets: 0, messages: 0, held: 0, awaitingDelivery: 0 });
    expectError(await call(a.owner.token, 'get', path), 403, 'WRONG_AUDIENCE');
    expectError(await call((await platformAdmin('support')).token, 'get', path), 403, 'FORBIDDEN');
  });

  it('is held and released by the platform team with a reason, and by nobody else', async () => {
    const a = await business('Support A');
    const admin = await platformAdmin();
    const id = (await call(a.owner.token, 'post', MERCHANT, question)).body.id as string;
    const hold = (token: string, body: object) => call(token, 'post', `${PLATFORM}/${id}/hold`, body);
    const reason = 'A dispute';

    expectError(await hold(a.owner.token, { held: true, reason }), 403, 'WRONG_AUDIENCE');
    expectError(await hold((await platformAdmin('support')).token, { held: true, reason }), 403, 'FORBIDDEN');
    expectError(await hold(admin.token, { held: true, reason: '  ' }), 400, 'VALIDATION_ERROR');
    expect((await hold(admin.token, { held: true, reason })).status).toBe(204);
    expectError(await hold(admin.token, { held: true, reason }), 409, 'SUPPORT_STATE_NOT_ALLOWED');
    expect((await hold(admin.token, { held: false, reason: 'Settled' })).status).toBe(204);
  });

  it('refuses text that is not plain, and a move that is not allowed', async () => {
    const a = await business('Support A');
    const admin = await platformAdmin();
    expectError(
      await call(a.owner.token, 'post', MERCHANT, { ...question, subject: 'two\nlines' }),
      400,
      'VALIDATION_ERROR',
    );
    const id = (await call(a.owner.token, 'post', MERCHANT, question)).body.id as string;
    expectError(
      await call(admin.token, 'post', `${PLATFORM}/${id}/status`, { status: 'closed' }),
      409,
      'SUPPORT_STATE_NOT_ALLOWED',
    );
  });

  it('a repeated request with its key makes one ticket and one reply', async () => {
    const a = await business('Support A');
    const open = () =>
      call(a.owner.token, 'post', MERCHANT, question).set('Idempotency-Key', 'same-open-key');
    const [first, again] = [await open(), await open()];
    expect([first.status, again.status]).toEqual([201, 201]);
    expect(again.body.id).toBe(first.body.id);
    const reply = () =>
      call(a.owner.token, 'post', `${MERCHANT}/${first.body.id}/messages`, { message: 'Once' }).set(
        'Idempotency-Key',
        'same-reply-key',
      );
    expect([(await reply()).status, (await reply()).status]).toEqual([204, 204]);
    expect((await call(a.owner.token, 'get', `${MERCHANT}/${first.body.id}`)).body.messages).toHaveLength(2);
    expect((await call(a.owner.token, 'get', MERCHANT)).body.items).toHaveLength(1);
    expectError(
      await call(a.owner.token, 'post', MERCHANT, { ...question, subject: 'Other' }).set(
        'Idempotency-Key',
        'same-open-key',
      ),
      409,
      'IDEMPOTENCY_KEY_REUSED',
    );
  });

  it('the server refuses each operation to a caller without its permission, called directly', async () => {
    const a = await business('Support A');
    const id = (await call(a.owner.token, 'post', MERCHANT, question)).body.id as string;
    const grant = (permission: string) =>
      owner.query(
        `INSERT INTO tenancy.role_permissions (merchant_id, role_id, permission) VALUES ($1, $2, $3)`,
        [a.merchantId, a.roleId, permission],
      );
    const reader = await member(a, 'staff');
    await grant('merchant.support.read');
    expect((await call(reader.token, 'get', `${MERCHANT}/${id}`)).status).toBe(200);
    expectError(await call(reader.token, 'post', MERCHANT, question), 403, 'FORBIDDEN');
    expectError(
      await call(reader.token, 'post', `${MERCHANT}/${id}/messages`, { message: 'x' }),
      403,
      'FORBIDDEN',
    );

    // platform staff with no grant, then with the reading one only
    const staff = await platformAdmin('support');
    const answer = () => call(staff.token, 'post', `${PLATFORM}/${id}/messages`, { message: 'x' });
    const move = () => call(staff.token, 'post', `${PLATFORM}/${id}/status`, { status: 'resolved' });
    for (const refused of [
      await call(staff.token, 'get', PLATFORM),
      await call(staff.token, 'get', `${PLATFORM}/${id}`),
      await answer(),
      await move(),
    ]) {
      expectError(refused, 403, 'FORBIDDEN');
    }
    await owner.query(
      `INSERT INTO identity.platform_membership_grants (platform_membership_id, permission) VALUES ($1, 'platform.support.read')`,
      [staff.membershipId],
    );
    expect((await call(staff.token, 'get', `${PLATFORM}/${id}`)).status).toBe(200);
    expectError(await answer(), 403, 'FORBIDDEN');
    expectError(await move(), 403, 'FORBIDDEN');
    // nothing was changed by any of it
    const seen = await call(a.owner.token, 'get', `${MERCHANT}/${id}`);
    expect([seen.body.state, seen.body.messages.length]).toEqual(['open', 1]);
  });
});

describe('a member limited to a branch', () => {
  it('lists, reads and answers only their branch’s tickets over HTTP; another’s is not found', async () => {
    const a = await business('Branches Ltd');
    await owner.query(
      `INSERT INTO tenancy.role_permissions (merchant_id, role_id, permission)
       VALUES ($1, $2, 'merchant.support.read'), ($1, $2, 'merchant.support.create') ON CONFLICT DO NOTHING`,
      [a.merchantId, a.roleId],
    );
    const limited = async (name: string) => {
      const {
        rows: [b],
      } = await owner.query(`INSERT INTO tenancy.branches (merchant_id, name) VALUES ($1, $2) RETURNING id`, [
        a.merchantId,
        name,
      ]);
      const who = await member(a, 'staff');
      await owner.query(`UPDATE tenancy.merchant_memberships SET branch_id = $2 WHERE id = $1`, [
        who.membershipId,
        b.id,
      ]);
      return who;
    };
    const [north, south] = [await limited('North'), await limited('South')];
    const open = async (token: string, subject: string) => {
      const made = await call(token, 'post', '/v1/merchant/support/tickets', {
        category: 'other',
        subject,
        message: 'Words',
      }).set('Idempotency-Key', `branch-${randomBytes(8).toString('hex')}`);
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      return made.body.id as string;
    };
    const northern = await open(north.token, 'North');
    const southern = await open(south.token, 'South');
    const whole = await open(a.owner.token, 'Whole');
    const list = async (token: string) =>
      (await call(token, 'get', '/v1/merchant/support/tickets')).body.items
        .map((t: { subject: string }) => t.subject)
        .sort();

    expect(await list(a.owner.token)).toEqual(['North', 'South', 'Whole']);
    expect(await list(north.token)).toEqual(['North']);
    const own = await call(north.token, 'get', `/v1/merchant/support/tickets/${northern}`);
    expect(own.body.messages).toHaveLength(1);
    for (const hidden of [southern, whole]) {
      expectError(await call(north.token, 'get', `/v1/merchant/support/tickets/${hidden}`), 404, 'NOT_FOUND');
      expectError(
        await call(north.token, 'post', `/v1/merchant/support/tickets/${hidden}/messages`, {
          message: 'x',
        }).set('Idempotency-Key', `branch-${randomBytes(8).toString('hex')}`),
        404,
        'NOT_FOUND',
      );
    }
  });
});

describe('a repeated open', () => {
  const key = () => `repeat-${randomBytes(8).toString('hex')}`;
  const grant = (merchantId: string, roleId: string) =>
    owner.query(
      `INSERT INTO tenancy.role_permissions (merchant_id, role_id, permission)
       VALUES ($1, $2, 'merchant.support.create') ON CONFLICT DO NOTHING`,
      [merchantId, roleId],
    );

  it('gives one who may open but not read the stored receipt: its state and times, and no messages', async () => {
    const a = await business('Receipt Ltd');
    await grant(a.merchantId, a.roleId);
    const who = await member(a, 'staff');
    const admin = await platformAdmin();
    const k = key();
    const open = () => call(who.token, 'post', MERCHANT, question).set('Idempotency-Key', k);
    const first = await open();
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expectError(await call(who.token, 'get', `${MERCHANT}/${first.body.id}`), 403, 'FORBIDDEN');

    for (const state of ['resolved', 'closed']) {
      const moved = await call(admin.token, 'post', `${PLATFORM}/${first.body.id}/status`, { status: state });
      expect(moved.status, JSON.stringify(moved.body)).toBe(204);
      const [again, once] = [await open(), await open()];
      expect(again.status).toBe(201);
      expect(again.body).toEqual({ ...first.body, state, updatedAt: expect.any(String) });
      expect(once.body).toEqual(again.body);
    }
  });

  it('is not found, the same request or a changed one, once the ticket is out of the caller’s branch', async () => {
    const a = await business('Moved Ltd');
    await grant(a.merchantId, a.roleId);
    const branch = async (name: string) =>
      (
        await owner.query(`INSERT INTO tenancy.branches (merchant_id, name) VALUES ($1, $2) RETURNING id`, [
          a.merchantId,
          name,
        ])
      ).rows[0].id as string;
    const who = await member(a, 'staff');
    const moveTo = (branchId: string) =>
      owner.query(`UPDATE tenancy.merchant_memberships SET branch_id = $2 WHERE id = $1`, [
        who.membershipId,
        branchId,
      ]);
    await moveTo(await branch('Here'));
    const k = key();
    const open = (message: string) =>
      call(who.token, 'post', MERCHANT, { ...question, message }).set('Idempotency-Key', k);
    expect((await open('Words')).status).toBe(201);
    await moveTo(await branch('There'));
    expectError(await open('Words'), 404, 'NOT_FOUND');
    expectError(await open('Other words'), 404, 'NOT_FOUND');
  });
});

describe('a member whose branch is closed', () => {
  it('is told plainly why no ticket can be opened, and nothing is written', async () => {
    const a = await business('Closed Ltd');
    await owner.query(
      `INSERT INTO tenancy.role_permissions (merchant_id, role_id, permission)
       VALUES ($1, $2, 'merchant.support.create') ON CONFLICT DO NOTHING`,
      [a.merchantId, a.roleId],
    );
    const {
      rows: [branch],
    } = await owner.query(
      `INSERT INTO tenancy.branches (merchant_id, name, status, archived_at)
       VALUES ($1, 'Closed', 'archived', now()) RETURNING id`,
      [a.merchantId],
    );
    const who = await member(a, 'staff');
    await owner.query(`UPDATE tenancy.merchant_memberships SET branch_id = $2 WHERE id = $1`, [
      who.membershipId,
      branch.id,
    ]);
    const res = await call(who.token, 'post', '/v1/merchant/support/tickets', {
      category: 'other',
      subject: 'Closed',
      message: 'Words',
    }).set('Idempotency-Key', `closed-${randomBytes(8).toString('hex')}`);
    expectError(res, 409, 'SUPPORT_BRANCH_CLOSED');
    expect(res.body.error.message).toBe(
      'Your branch is closed, so you cannot open a ticket. Ask the business owner to move you to an open branch.',
    );
    const {
      rows: [written],
    } = await owner.query(
      `SELECT (SELECT count(*)::int FROM support.tickets WHERE merchant_id = $1) AS tickets,
              (SELECT count(*)::int FROM audit.audit_events
                WHERE merchant_id = $1 AND action = 'support.ticket_opened') AS events`,
      [a.merchantId],
    );
    expect(written).toEqual({ tickets: 0, events: 0 });
  });
});
