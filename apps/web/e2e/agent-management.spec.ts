import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { call, heading, section, signIn } from './support/browser';
import { enrolledCustomer, listed, setUp } from './support/business';
import { agentSession, seed } from './support/demo';
import { API, mailedToken, person } from './support/synthetic';

type Member = { email: string; membershipId: string; kind: string };

test.use({ actionTimeout: 10_000 });

test('the agent directory pages memberships, isolates activity and manages agent access', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(120_000);
  const seeded = seed();
  const nextAgent = person('second-agent');
  await signIn(page, seeded.owner, seeded.business);
  const ids = await setUp(page, seeded.agent.email);

  expect(
    (await call(page, 'POST', '/v1/merchant/invitations', { email: nextAgent.email, kind: 'agent' })).status,
  ).toBe(201);
  const join = async (who: ReturnType<typeof person>) => {
    const setup = await request.post(`${API}/v1/auth/password/setup`, {
      data: { token: await mailedToken(request, who.email, 'set-password'), password: who.password },
    });
    expect(setup.status()).toBe(204);
  };
  await join(nextAgent);
  const roster = await listed<Member>(page, '/v1/merchant/members');
  const next = roster.find((member) => member.email === nextAgent.email)!;
  const owner = roster.find((member) => member.kind === 'owner')!;
  const firstCustomer = await enrolledCustomer(page, ids);
  const secondCustomer = await enrolledCustomer(page, { ...ids, agentMembershipId: next.membershipId });

  const agent = await agentSession(request, seeded.agent);
  const other = await agentSession(request, nextAgent);
  const approved = await agent.collect(firstCustomer.customerId, '100000', randomUUID());
  const pending = await agent.collect(firstCustomer.customerId, '135000', randomUUID());
  const otherApproved = await other.collect(secondCustomer.customerId, '275000', randomUUID());
  for (const result of [approved, pending, otherApproved]) expect(result.status).toBe(201);

  for (const [agentMembershipId, collectionId, cashMinor] of [
    [ids.agentMembershipId, approved.collectionId, '100000'],
    [next.membershipId, otherApproved.collectionId, '275000'],
  ]) {
    expect(
      (
        await call(page, 'POST', '/v1/merchant/remittances', {
          agentMembershipId,
          collectionIds: [collectionId],
          cashMinor,
        })
      ).status,
    ).toBe(201);
  }

  // Exercise real membership cursors with a page containing only the owner first.
  await page.route(/\/v1\/merchant\/members(?:\?.*)?$/, async (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set('limit', '1');
    await route.continue({ url: url.toString() });
  });
  await page.getByRole('link', { name: 'Agents', exact: true }).click();
  await expect(heading(page, 'Agents')).toBeVisible();
  await expect(page.getByText('No agents on the pages loaded.')).toBeVisible();
  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(page.getByRole('link', { name: seeded.agent.email, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(page.getByRole('link', { name: nextAgent.email, exact: true })).toBeVisible();
  await expect(page.getByText(owner.email, { exact: true })).toHaveCount(0);

  const agentUrl = `/agents/${ids.agentMembershipId}`;
  await page.getByRole('link', { name: seeded.agent.email, exact: true }).click();
  await expect(heading(page, seeded.agent.email)).toBeVisible();
  const collections = section(page, 'Agent collections');
  const remittances = section(page, 'Agent remittances');
  await expect(collections.getByRole('link', { name: firstCustomer.name, exact: true })).toHaveCount(2);
  await expect(collections.getByRole('row').filter({ hasText: 'NGN 1,000.00' })).toContainText('Approved');
  await expect(collections.getByRole('row').filter({ hasText: 'NGN 1,350.00' })).toContainText(
    'Awaiting approval',
  );
  await expect(collections.getByText('NGN 2,750.00', { exact: true })).toHaveCount(0);
  await expect(remittances.getByText('NGN 1,000.00', { exact: true })).toBeVisible();
  await expect(remittances.getByText('NGN 2,750.00', { exact: true })).toHaveCount(0);
  await collections.getByRole('combobox', { name: 'Show collections' }).selectOption('recorded');
  await expect(collections.getByText('NGN 1,000.00', { exact: true })).toHaveCount(0);
  await expect(collections.getByText('NGN 1,350.00', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Deactivate', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm deactivation' }).click();
  await expect(section(page, 'Agent membership').getByText('Deactivated', { exact: true })).toHaveText(
    'Deactivated',
  );
  expect((await agent.membership()).status()).toBe(401);
  expect((await other.membership()).status()).toBe(200);
  await expect(remittances.getByText('NGN 1,000.00', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Reactivate', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm reactivation' }).click();
  await expect(page.getByRole('button', { name: 'Deactivate', exact: true })).toBeVisible();
  expect((await agent.membership()).status()).toBe(401);
  const newAgentSession = await agentSession(request, seeded.agent);
  expect((await newAgentSession.membership()).status()).toBe(200);
  await expect(remittances.getByText('NGN 1,000.00', { exact: true })).toBeVisible();

  await page.goto(`/agents/${next.membershipId}`);
  await expect(heading(page, nextAgent.email)).toBeVisible();
  await expect(collections.getByRole('link', { name: secondCustomer.name, exact: true })).toHaveCount(1);
  await expect(collections.getByText('NGN 2,750.00', { exact: true })).toBeVisible();
  await expect(collections.getByRole('link', { name: firstCustomer.name, exact: true })).toHaveCount(0);
  await expect(remittances.getByText('NGN 2,750.00', { exact: true })).toBeVisible();
  await expect(remittances.getByText('NGN 1,000.00', { exact: true })).toHaveCount(0);

  await page.goto(`/agents/${owner.membershipId}`);
  await expect(page.getByText('Agent not found.', { exact: true })).toBeVisible();
  await expect(section(page, 'Agent activity')).toHaveCount(0);

  const viewer = person('agent-viewer');
  const role = await call(page, 'POST', '/v1/merchant/roles', { name: 'Agent directory reader' });
  expect(role.status).toBe(201);
  const roleId = (role.body as { roleId: string }).roleId;
  const grant = async (permissions: string[]) =>
    expect(
      (await call(page, 'PUT', `/v1/merchant/roles/${roleId}/permissions`, { permissions })).status,
    ).toBe(200);
  await grant(['merchant.members.read']);
  expect(
    (await call(page, 'POST', '/v1/merchant/invitations', { email: viewer.email, roleId, kind: 'staff' }))
      .status,
  ).toBe(201);
  await join(viewer);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const view = await context.newPage();
    await signIn(view, viewer, seeded.business);
    await view.goto(agentUrl);
    await expect(heading(view, seeded.agent.email)).toBeVisible();
    await expect(section(view, 'Agent activity')).toContainText('requires savings read access');
    await expect(section(view, 'Agent collections')).toHaveCount(0);
    await expect(view.getByRole('button', { name: /Deactivate|Reactivate/ })).toHaveCount(0);

    await grant(['merchant.customers.read']);
    await view.goto(agentUrl);
    await expect(view.getByRole('main').getByRole('alert')).toContainText('not allowed to view agents');
    await expect(heading(view, seeded.agent.email)).toHaveCount(0);
  } finally {
    await context.close();
  }
});
