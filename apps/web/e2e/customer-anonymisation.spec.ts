import { randomInt, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { call, heading, section, signIn } from './support/browser';
import { setUp } from './support/business';
import { agentSession, seed } from './support/demo';
import { person } from './support/synthetic';

test('anonymisation requires a zero balance and removes personal data from customer views', async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const auditFrom = new Date(Date.now() - 60_000).toISOString();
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

  // Settle this synthetic customer's savings through the cash-recording API. No payment provider is used.
  const withdrawal = await call(
    page,
    'POST',
    `${endpoint}/withdrawals`,
    { wallet: 'savings', amountMinor: '99000' },
    { idempotencyKey: randomUUID() },
  );
  expect(withdrawal.status).toBe(201);

  await page.goto('/customers');
  const original = page.getByRole('link', { name: personalDetails.fullName, exact: true });
  await expect(original).toBeVisible();
  await expect(page.getByRole('row').filter({ has: original })).toContainText(personalDetails.phone);
  await original.click();
  const profile = section(page, 'Customer details');
  await expect(profile).toContainText(personalDetails.email);
  await expect(profile).toContainText(personalDetails.address);
  await expect(profile).toContainText(personalDetails.nickname);

  expect((await confirmRemoval()).status()).toBe(200);
  await expect(heading(page, 'Removed customer')).toBeVisible();
  await expect(lifecycle.getByRole('status')).toContainText('Personal details removed.');
  const redacted = {
    customerId,
    status: 'anonymised',
    fullName: 'Removed customer',
    phone: null,
    email: null,
    address: null,
    nickname: null,
  };
  await page.reload();
  await expect(heading(page, 'Removed customer')).toBeVisible();
  for (const value of Object.values(personalDetails))
    await expect(page.getByRole('main')).not.toContainText(value);
  const detail = await call(page, 'GET', endpoint);
  expect(detail.status).toBe(200);
  expect(detail.body).toMatchObject(redacted);

  await page.getByRole('link', { name: 'All customers', exact: true }).click();
  const removed = page.getByRole('link', { name: 'Removed customer', exact: true });
  await expect(removed).toHaveAttribute('href', href);
  await expect(page.getByRole('row').filter({ has: removed })).toContainText('Details removed');
  await expect(page.getByRole('main')).not.toContainText(personalDetails.phone);
  await expect(original).toHaveCount(0);
  const customers = await call(page, 'GET', '/v1/merchant/customers');
  expect(customers.status).toBe(200);
  expect(customers.body).toMatchObject({
    items: expect.arrayContaining([expect.objectContaining(redacted)]),
  });

  await page.getByRole('link', { name: 'Collections', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Removed customer', exact: true })).toHaveAttribute(
    'href',
    href,
  );
  await expect(original).toHaveCount(0);

  const auditWindow = new URLSearchParams({
    from: auditFrom,
    to: new Date(Date.now() + 60_000).toISOString(),
    limit: '100',
  });
  const audit = await call(page, 'GET', `/v1/merchant/audit-events?${auditWindow}`);
  expect(audit.status).toBe(200);
  const target = { type: 'customer', id: customerId };
  expect(audit.body).toMatchObject({
    nextCursor: null,
    items: expect.arrayContaining([
      expect.objectContaining({ event: 'customer.created', outcome: 'success', target }),
      expect.objectContaining({ event: 'customer.anonymised', outcome: 'success', target, summary: {} }),
    ]),
  });
  const auditJson = JSON.stringify(audit.body);
  for (const value of Object.values(personalDetails)) expect(auditJson).not.toContain(value);
});
