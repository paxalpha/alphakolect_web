import { MyBranch } from '@alphakolect/contracts';
import { describe, expect, it } from 'vitest';
import { createTestApp } from '../support/app.js';
import { billingResources } from '../support/billing.js';
import { savingsResources } from '../support/savings.js';
import { expectError, tenancyFixtures } from '../support/tenancy.js';

// A branch-limited person's own branch (P14 walk, finding 24) through the real app and database: its name, and for
// those who approve hand-ins the agents they can receive cash from — never anything of another branch or business.

const { app, auth } = await createTestApp();
const fx = tenancyFixtures(app, auth);
const { owner, call } = fx;

type Business = Awaited<ReturnType<typeof fx.business>>;
const read = (token: string) => call(token, 'get', '/v1/merchant/my-branch');
const agentIds = async (token: string) => {
  const res = await read(token);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return MyBranch.parse(res.body).agents?.map((agent) => agent.membershipId) ?? null;
};
const addBranch = async (b: Business, name: string) =>
  (
    await owner.query<{ id: string }>(
      `INSERT INTO tenancy.branches (merchant_id, name) VALUES ($1, $2) RETURNING id`,
      [b.merchantId, name],
    )
  ).rows[0]!.id;
const limit = (membershipId: string, branchId: string | null) =>
  owner.query(`UPDATE tenancy.merchant_memberships SET branch_id = $2 WHERE id = $1`, [
    membershipId,
    branchId,
  ]);
const approves = (b: Business) =>
  owner.query(`SELECT tenancy.set_role_permissions($1, $2, ARRAY['merchant.remittances.approve'])`, [
    b.owner.sessionId,
    b.roleId,
  ]);
/** An agent with a customer of the branch and two collections not yet handed in. */
const agentOf = async (b: Business, branchId: string) =>
  savingsResources(owner, b.merchantId, branchId, b.owner.sessionId);

/** A business with two branches, an agent in each, and a cashier limited to the first. */
async function world() {
  const b = await fx.business();
  const otherBranch = await addBranch(b, 'Second street');
  const here = await agentOf(b, b.branchId);
  const there = await agentOf(b, otherBranch);
  const cashier = await fx.member(b, 'staff');
  await approves(b);
  await limit(cashier.membershipId, b.branchId);
  return { b, otherBranch, here, there, cashier };
}

describe('my branch', () => {
  it('names the caller’s branch and only its agents', async () => {
    const { b, here, cashier } = await world();
    const elsewhere = await fx.business();
    await agentOf(elsewhere, elsewhere.branchId);
    await fx.member(b, 'agent'); // serves nobody: belongs to no branch

    const res = await read(cashier.token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(MyBranch.parse(res.body)).toEqual({
      branchId: b.branchId,
      name: 'Head office',
      agents: [
        {
          membershipId: here.agentMembershipId,
          displayName: null,
          email: expect.stringContaining('@'),
        },
      ],
    });
  });

  it('keeps an agent who still holds the branch’s cash, and drops one who holds none and serves nobody', async () => {
    const { b, here, cashier } = await world();
    const unassigned = await call(b.owner.token, 'put', `/v1/merchant/customers/${here.customerId}/agent`, {
      agentMembershipId: null,
    });
    expect(unassigned.status, JSON.stringify(unassigned.body)).toBe(200);
    expect(await agentIds(cashier.token)).toEqual([here.agentMembershipId]);

    for (const id of [here.collectionId, here.remittedId]) {
      const cancelled = await call(b.owner.token, 'post', `/v1/merchant/collections/${id}/cancellation`, {
        reason: 'Recorded by mistake',
      });
      expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    }
    expect(await agentIds(cashier.token)).toEqual([]);
  });

  it('gives no agents to a role that does not approve hand-ins', async () => {
    const { b, cashier } = await world();
    await owner.query(`SELECT tenancy.set_role_permissions($1, $2, ARRAY['merchant.customers.read'])`, [
      b.owner.sessionId,
      b.roleId,
    ]);
    expect(await agentIds(cashier.token)).toBeNull();
  });

  it('follows a branch moved during the session, and answers nothing once it is archived or lifted', async () => {
    const { b, otherBranch, there, cashier } = await world();
    await limit(cashier.membershipId, otherBranch);
    expect((await read(cashier.token)).body).toMatchObject({ branchId: otherBranch, name: 'Second street' });
    expect(await agentIds(cashier.token)).toEqual([there.agentMembershipId]);

    const archived = await call(b.owner.token, 'patch', `/v1/merchant/branches/${otherBranch}`, {
      status: 'archived',
    });
    expect(archived.status, JSON.stringify(archived.body)).toBe(200);
    expectError(await read(cashier.token), 404, 'NOT_FOUND');

    await limit(cashier.membershipId, null);
    expectError(await read(cashier.token), 404, 'NOT_FOUND');
    expectError(await read(b.owner.token), 404, 'NOT_FOUND');
  });

  it('drops the agents on the next request once the approval permission is revoked', async () => {
    const { b, here, cashier } = await world();
    expect(await agentIds(cashier.token)).toEqual([here.agentMembershipId]);
    await owner.query(`SELECT tenancy.set_role_permissions($1, $2, ARRAY[]::text[])`, [
      b.owner.sessionId,
      b.roleId,
    ]);
    const res = await read(cashier.token); // the same session
    expect(res.body).toMatchObject({ branchId: b.branchId, agents: null });
  });

  it('keeps the first agent while their collections wait, after the customer is given to another', async () => {
    const { b, here, cashier } = await world();
    const next = await fx.member(b, 'agent');
    const moved = await call(b.owner.token, 'put', `/v1/merchant/customers/${here.customerId}/agent`, {
      agentMembershipId: next.membershipId,
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect((await agentIds(cashier.token))?.sort()).toEqual(
      [here.agentMembershipId, next.membershipId].sort(),
    );
  });

  it('gives a restricted business its branch’s name and no agents', async () => {
    const { b, cashier } = await world();
    await billingResources(owner, b.merchantId); // gives the business its subscription
    await owner.query(`UPDATE billing.subscriptions SET status = 'suspended' WHERE merchant_id = $1`, [
      b.merchantId,
    ]);
    const res = await read(cashier.token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ branchId: b.branchId, agents: null });
  });

  it('never reaches another business’s branch', async () => {
    const mine = await world();
    const theirs = await world();
    await expect(limit(mine.cashier.membershipId, theirs.b.branchId)).rejects.toMatchObject({
      code: '23503',
    });
    expect((await read(mine.cashier.token)).body).toMatchObject({ branchId: mine.b.branchId });
    expect(await agentIds(mine.cashier.token)).toEqual([mine.here.agentMembershipId]);
    expect(await agentIds(theirs.cashier.token)).toEqual([theirs.here.agentMembershipId]);
  });

  it('is not for an agent’s session', async () => {
    const { b } = await world();
    const agent = await fx.member(b, 'agent');
    expectError(await read(agent.token), 401, 'UNAUTHENTICATED'); // an agent's session is no web session
  });
});
