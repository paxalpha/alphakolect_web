import { Invitation, Member, MemberList, PlatformStaffMember } from '@alphakolect/contracts';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createTestApp, TEST_WEB_APP_URL } from '../support/app.js';
import { expectError, tenancyFixtures, uniqueEmail } from '../support/tenancy.js';

// Names for members (P14 walk, finding 15) through the real app and database: given when inviting, carried to the
// membership, changed by whoever may manage members, and kept out of the activity record, which holds no personal data.

const { app, auth, email } = await createTestApp();
const fx = tenancyFixtures(app, auth);
const { owner, call } = fx;

const rename = (token: string, id: string, displayName: string | null) =>
  call(token, 'put', `/v1/merchant/members/${id}/name`, { displayName });
const members = async (token: string) =>
  MemberList.parse((await call(token, 'get', '/v1/merchant/members?limit=100')).body).items;
/** How many activity records or outgoing events mention the text anywhere. */
const mentions = async (text: string) =>
  (
    await owner.query<{ n: number }>(
      `SELECT ((SELECT count(*) FROM audit.audit_events a WHERE strpos(a::text, $1) > 0)
             + (SELECT count(*) FROM jobs.outbox_events o WHERE strpos(o::text, $1) > 0))::int AS n`,
      [text],
    )
  ).rows[0]!.n;

describe('a member’s name', () => {
  it('is given with the invitation and becomes the membership’s when the invitation is accepted', async () => {
    const b = await fx.business();
    const address = uniqueEmail('named');
    const name = `Ngozi ${address.slice(0, 12)}`;
    const invited = await call(b.owner.token, 'post', '/v1/merchant/invitations', {
      email: address,
      kind: 'agent',
      displayName: `  ${name}  `,
    });
    expect(invited.status, JSON.stringify(invited.body)).toBe(201);
    expect(Invitation.parse(invited.body).displayName).toBe(name);

    const link = new RegExp(`^${TEST_WEB_APP_URL}/set-password#token=([A-Za-z0-9_-]{43})$`, 'm');
    await vi.waitFor(() => expect(email.to(address).length).toBeGreaterThanOrEqual(1));
    const setup = await request(app)
      .post('/v1/auth/password/setup')
      .send({ token: link.exec(email.to(address).at(-1)!.text)![1], password: 'another long passphrase' });
    expect(setup.status).toBe(204);

    const joined = (await members(b.owner.token)).find((member) => member.email === address);
    expect(joined).toMatchObject({ kind: 'agent', displayName: name });
    expect(await mentions(name)).toBe(0);
  });

  it('is null for someone invited or added without one, and can be set and removed later', async () => {
    const b = await fx.business();
    const staff = await fx.member(b, 'staff');
    expect((await members(b.owner.token)).map((member) => member.displayName)).toEqual([null, null]);

    const name = `Bola ${staff.membershipId.slice(-8)}`;
    const set = await rename(b.owner.token, staff.membershipId, name);
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(Member.parse(set.body).displayName).toBe(name);
    expect(await fx.auditFor(set)).toMatchObject([
      { action: 'merchant.member_renamed', outcome: 'success', target_id: staff.membershipId, summary: {} },
    ]);
    expect(await mentions(name)).toBe(0);
    const one = await call(b.owner.token, 'get', `/v1/merchant/members/${staff.membershipId}`);
    expect(one.body.displayName).toBe(name);

    const cleared = await rename(b.owner.token, staff.membershipId, null);
    expect(cleared.body.displayName).toBeNull();
  });

  it('is refused to anyone who may not manage members, and for another business’s member', async () => {
    const b = await fx.business();
    const other = await fx.business();
    const staff = await fx.member(b, 'staff');
    const theirs = await fx.member(other, 'staff');
    expectError(await rename(staff.token, staff.membershipId, 'Me'), 403, 'FORBIDDEN');
    expectError(await rename(b.owner.token, theirs.membershipId, 'Not mine'), 404, 'NOT_FOUND');
    for (const bad of ['', '   ', 'x'.repeat(101), 'two\nlines', 'bell\u0007']) {
      expectError(await rename(b.owner.token, staff.membershipId, bad), 400, 'VALIDATION_ERROR');
    }
    const untouched = await owner.query(
      `SELECT display_name FROM tenancy.merchant_memberships WHERE id = ANY ($1)`,
      [[staff.membershipId, theirs.membershipId]],
    );
    expect(untouched.rows).toEqual([{ display_name: null }, { display_name: null }]);
  });
});

describe('a platform staff member’s name', () => {
  it('is given when adding them, shown to the business lists’ readers, and changed by a super admin', async () => {
    const admin = await fx.platformAdmin();
    const address = uniqueEmail('named-staff');
    const name = `Chidi ${address.slice(0, 12)}`;
    const added = await call(admin.token, 'post', '/v1/platform/staff', {
      email: address,
      role: 'support',
      displayName: name,
    });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const staff = PlatformStaffMember.parse(added.body);
    expect(staff.displayName).toBe(name);

    const path = `/v1/platform/staff/${staff.platformMembershipId}/name`;
    const renamed = await call(admin.token, 'put', path, { displayName: `${name} Obi` });
    expect(renamed.body.displayName).toBe(`${name} Obi`);
    expect(await mentions(name)).toBe(0);

    const support = await fx.platformAdmin('support');
    expectError(await call(support.token, 'put', path, { displayName: 'No' }), 403, 'FORBIDDEN');
    expectError(
      await call(admin.token, 'put', `/v1/platform/staff/${admin.membershipId}/name`, { displayName: 'No' }),
      404,
      'NOT_FOUND',
    );
  });

  it('appears in the platform’s view of a business’s members', async () => {
    const admin = await fx.platformAdmin();
    const b = await fx.business();
    const staff = await fx.member(b, 'staff');
    await rename(b.owner.token, staff.membershipId, 'Seen By Support');
    const listed = await call(admin.token, 'get', `/v1/platform/merchants/${b.merchantId}/members`);
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    expect(
      (listed.body.items as { membershipId: string; displayName: string | null }[]).find(
        (member) => member.membershipId === staff.membershipId,
      )?.displayName,
    ).toBe('Seen By Support');
  });
});
