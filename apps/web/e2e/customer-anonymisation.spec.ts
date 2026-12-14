import { randomInt, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { call, heading, section, signIn } from './support/browser';
import { setUp } from './support/business';
import { agentSession, seed } from './support/demo';
import { person } from './support/synthetic';

test('a customer can be anonymised only after settling their balance', async ({ page, request }) => {
  test.setTimeout(90_000);
  const seeded = seed();
  await signIn(page, seeded.owner, seeded.business);
  const { branchId, packageId, agentMembershipId } = await setUp(page, seeded.agent.email);
  const customer = person('privacy-customer');
  const personalDetails = {
    fullName: customer.business,
    email: customer.email,
    phone: `+23481${randomInt(10_000_000, 99_999_999)}`,
    address: `Address for ${customer.business}`,
    nickname: `Nickname for ${customer.business}`,
  };
  const created = await call(page, 'POST', '/v1/merchant/customers', {
    branchId,
    agentMembershipId,
    ...personalDetails,
  });
  expect(created.status).toBe(201);
  const { customerId } = created.body as { customerId: string };
  const href = `/customers/${customerId}`;
  const endpoint = `/v1/merchant/customers/${customerId}`;
  expect((await call(page, 'PUT', `${endpoint}/enrolment`, { packageId })).status).toBe(200);

  const agent = await agentSession(request, seeded.agent);
  const recorded = await agent.collect(customerId, '100000', randomUUID());
  expect(recorded.status).toBe(201);
  expect(
    (
      await call(page, 'POST', '/v1/merchant/remittances', {
        agentMembershipId,
        collectionIds: [recorded.collectionId],
        cashMinor: '100000',
      })
    ).status,
  ).toBe(201);
  await page.goto(href);
  await expect(section(page, 'Savings').getByText('NGN 990.00', { exact: true })).toBeVisible();
  const lifecycle = section(page, 'Customer lifecycle');
  const confirmRemoval = async () => {
    await lifecycle.getByRole('button', { name: 'Remove personal details', exact: true }).click();
    await lifecycle.getByLabel('Type REMOVE to confirm').fill('REMOVE');
    const [answer] = await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === `${endpoint}/anonymisation`),
      lifecycle.getByRole('button', { name: 'Permanently remove details' }).click(),
    ]);
    return answer;
  };

  const refused = await confirmRemoval();
  expect(refused.status()).toBe(422);
  expect(await refused.json()).toMatchObject({ error: { code: 'BALANCE_NOT_ZERO' } });
  await expect(lifecycle.getByRole('alert')).toContainText('The balance must be zero');
  await expect(heading(page, personalDetails.fullName)).toBeVisible();
  const unchanged = await call(page, 'GET', endpoint);
  expect(unchanged.status).toBe(200);
  expect(unchanged.body).toMatchObject({ customerId, status: 'active', ...personalDetails });
  const savings = await call(page, 'GET', `${endpoint}/savings`);
  expect(savings.status).toBe(200);
  expect(savings.body).toMatchObject({ savings: { amountMinor: '99000', currency: 'NGN' } });
});
