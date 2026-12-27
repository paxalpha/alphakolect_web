import { Invitation, Member, MemberList, PlatformStaffMember } from '@alphakolect/contracts';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createTestApp, TEST_WEB_APP_URL } from '../support/app.js';
import { expectError, TEST_PASSWORD, tenancyFixtures, uniqueEmail } from '../support/tenancy.js';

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

const NEW_PASSWORD = 'another long passphrase';
const invite = (token: string, address: string, displayName: string) =>
  call(token, 'post', '/v1/merchant/invitations', { email: address, kind: 'agent', displayName });
/** The token of the newest mail of that kind to the address, once there are at least `count` of them. */
async function mailed(address: string, template: string, path: string, count = 1): Promise<string> {
  const of = () => email.to(address).filter((m) => m.template === template);
  await vi.waitFor(() => expect(of().length).toBeGreaterThanOrEqual(count));
  const link = new RegExp(`^${TEST_WEB_APP_URL}/${path}#token=([A-Za-z0-9_-]{43})$`, 'm');
  return link.exec(of().at(-1)!.text)![1]!;
}

describe('a name through the ways a membership comes and changes', () => {
  it('takes the reissued invitation’s name, not the replaced one’s', async () => {
    const b = await fx.business();
    const address = uniqueEmail('reissued');
    expect((await invite(b.owner.token, address, 'First Spelling')).status).toBe(201);
    await mailed(address, 'invitation_setup', 'set-password');
    expect((await invite(b.owner.token, address, 'Second Spelling')).status).toBe(201);
    const token = await mailed(address, 'invitation_setup', 'set-password', 2);
    const setup = await request(app).post('/v1/auth/password/setup').send({ token, password: NEW_PASSWORD });
    expect(setup.status, JSON.stringify(setup.body)).toBe(204);

    const joined = (await members(b.owner.token)).filter((member) => member.email === address);
    expect(joined.map((member) => member.displayName)).toEqual(['Second Spelling']);
    expect(await mentions('Spelling')).toBe(0);
  });

  it('gives a person with an account the reissued invitation’s name, in this business only', async () => {
    const first = await fx.business();
    const second = await fx.business();
    const person = first.owner;
    const name = `Twice ${person.membershipId.slice(-8)}`;
    expect((await invite(second.owner.token, person.email, 'Replaced Name')).status).toBe(201);
    await mailed(person.email, 'invitation_accept', 'accept-invitation');
    expect((await invite(second.owner.token, person.email, name)).status).toBe(201);
    const token = await mailed(person.email, 'invitation_accept', 'accept-invitation', 2);
    const accepted = await request(app)
      .post('/v1/auth/invitations/accept')
      .send({ token, email: person.email, password: TEST_PASSWORD });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(204);

    const there = (await members(second.owner.token)).find((member) => member.email === person.email);
    expect(there?.displayName).toBe(name);
    const own = (await members(first.owner.token)).find((member) => member.email === person.email);
    expect(own?.displayName).toBeNull();
    expect(await mentions(name)).toBe(0);
    expect(await mentions('Replaced Name')).toBe(0);
  });

  it('stays with the person when their role and branch change, and when ownership moves', async () => {
    const b = await fx.business();
    const staff = await fx.member(b, 'staff');
    expect((await rename(b.owner.token, staff.membershipId, 'Upgraded Person')).status).toBe(200);
    expect((await rename(b.owner.token, b.owner.membershipId, 'Founding Person')).status).toBe(200);
    const role = (
      await owner.query<{ id: string }>(
        `INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, 'Supervisor') RETURNING id`,
        [b.merchantId],
      )
    ).rows[0]!.id;
    const assigned = await call(
      b.owner.token,
      'post',
      `/v1/merchant/members/${staff.membershipId}/assignment`,
      {
        roleId: role,
        branchId: b.branchId,
      },
    );
    expect(assigned.body.displayName).toBe('Upgraded Person');

    const admin = await fx.platformAdmin();
    const moved = await call(
      admin.token,
      'post',
      `/v1/platform/merchants/${b.merchantId}/transfer-ownership`,
      {
        newOwnerMembershipId: staff.membershipId,
        formerOwnerRoleId: b.roleId,
        deactivateFormerOwner: false,
      },
    );
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const { rows } = await owner.query(
      `SELECT id, kind, display_name FROM tenancy.merchant_memberships WHERE id = ANY ($1) ORDER BY display_name`,
      [[staff.membershipId, b.owner.membershipId]],
    );
    expect(rows).toEqual([
      { id: b.owner.membershipId, kind: 'staff', display_name: 'Founding Person' },
      { id: staff.membershipId, kind: 'owner', display_name: 'Upgraded Person' },
    ]);
  });

  it('cannot be changed by a member limited to a branch: not another branch’s member, not the owner', async () => {
    const b = await fx.business();
    const away = (
      await owner.query<{ id: string }>(
        `INSERT INTO tenancy.branches (merchant_id, name) VALUES ($1, 'Away') RETURNING id`,
        [b.merchantId],
      )
    ).rows[0]!.id;
    const here = await fx.member(b, 'staff');
    const there = await fx.member(b, 'staff');
    for (const [member, branch] of [
      [here, b.branchId],
      [there, away],
    ] as const) {
      await owner.query(`UPDATE tenancy.merchant_memberships SET branch_id = $2 WHERE id = $1`, [
        member.membershipId,
        branch,
      ]);
    }
    expectError(await rename(here.token, there.membershipId, 'Changed'), 403, 'FORBIDDEN');
    expectError(await rename(here.token, b.owner.membershipId, 'Changed'), 403, 'FORBIDDEN');
    // the owner's membership also keeps its role: no one assigns it
    expectError(
      await call(b.owner.token, 'post', `/v1/merchant/members/${b.owner.membershipId}/assignment`, {
        roleId: b.roleId,
        branchId: null,
      }),
      403,
      'FORBIDDEN',
    );
    const { rows } = await owner.query(
      `SELECT count(*)::int AS named FROM tenancy.merchant_memberships
        WHERE merchant_id = $1 AND display_name IS NOT NULL`,
      [b.merchantId],
    );
    expect(rows).toEqual([{ named: 0 }]);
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
