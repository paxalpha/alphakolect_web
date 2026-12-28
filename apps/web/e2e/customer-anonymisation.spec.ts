import { randomInt, randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { call, heading, section, signIn } from './support/browser';
import { listed, setUp } from './support/business';
import { quote, sql } from './support/database';
import { lagosDay } from './support/date';
import { agentSession, seed } from './support/demo';
import { API, mailedToken, person } from './support/synthetic';

test('anonymisation requires a zero balance, removes personal data and preserves financial history', async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(180_000);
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
  const { entryId, movementId } = withdrawal.body as { entryId: string; movementId: string };
  const journalPath = `/v1/merchant/ledger/entries/${entryId}`;
  const journal = await call(page, 'GET', journalPath);
  expect(journal.status).toBe(200);
  const amount = { amountMinor: '99000', currency: 'NGN' };
  expect(journal.body).toMatchObject({
    entryId,
    source: { type: 'savings_movement', id: movementId },
    lines: [expect.anything(), expect.anything()],
  });
  const { effectiveDate, lines } = journal.body as {
    effectiveDate: string;
    lines: { accountId: string; side: 'debit' | 'credit'; amount: typeof amount }[];
  };
  const savingsLine = lines.find((line) => line.side === 'debit')!;
  expect(savingsLine.amount).toEqual(amount);
  expect(lines.find((line) => line.side === 'credit')?.amount).toEqual(amount);
  const from = new Date(Date.parse(effectiveDate) - 86_400_000).toISOString().slice(0, 10);
  const statementPath = `/v1/merchant/ledger/accounts/${savingsLine.accountId}/statement?from=${from}&to=${effectiveDate}`;
  const statement = await call(page, 'GET', statementPath);
  expect(statement.status).toBe(200);
  expect(statement.body).toMatchObject({
    account: { accountId: savingsLine.accountId, subject: { type: 'customer', id: customerId } },
    openingBalance: { amountMinor: '0', currency: 'NGN' },
    closingBalance: { amountMinor: '0', currency: 'NGN' },
    items: expect.arrayContaining([
      expect.objectContaining({ side: 'credit', amount: { amountMinor: '100000', currency: 'NGN' } }),
      expect.objectContaining({ side: 'debit', amount: { amountMinor: '1000', currency: 'NGN' } }),
      expect.objectContaining({ side: 'debit', amount, entryId }),
    ]),
  });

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
  await expect(
    section(page, 'Collections').getByRole('cell', { name: 'Approved', exact: true }),
  ).toBeVisible();
  await expect(
    section(page, 'Withdrawals and moves').getByRole('row').filter({ hasText: 'Withdrawal from savings' }),
  ).toContainText('NGN 990.00');
  const movements = await call(page, 'GET', `${endpoint}/savings/movements`);
  expect(movements.status).toBe(200);
  expect(movements.body).toMatchObject({
    items: [{ movementId, customerId, entryId, kind: 'savings_withdrawal', amount }],
  });
  expect(await call(page, 'GET', journalPath)).toEqual(journal);
  expect(await call(page, 'GET', statementPath)).toEqual(statement);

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

  // In the same test, so that the owner already signed in is used: the shards are near the sign-in limit.
  await test.step('money a restore brought back is paid to a removed customer', () =>
    restoredMoney(
      { page, request, browser, agent, business: seeded.business },
      { branchId, packageId, agentMembershipId },
    ));
});

/** No sideways scrolling on a phone 390 pixels wide. */
async function fits390(page: Page) {
  expect(page.viewportSize()!.width).toBe(390);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth), { message: page.url() })
    .toBeLessThanOrEqual(390);
}

async function restoredMoney(
  on: {
    page: Page;
    request: APIRequestContext;
    browser: Browser;
    agent: Awaited<ReturnType<typeof agentSession>>;
    business: string;
  },
  ids: Awaited<ReturnType<typeof setUp>>,
) {
  const { page, request, browser, agent } = on;
  const id = person('restored-customer');
  const details = {
    fullName: id.business,
    email: id.email,
    phone: `+23481${randomInt(10_000_000, 99_999_999)}`,
    address: `Address for ${id.business}`,
    nickname: `Nickname for ${id.business}`,
  };
  const created = await call(page, 'POST', '/v1/merchant/customers', {
    branchId: ids.branchId,
    agentMembershipId: ids.agentMembershipId,
    ...details,
  });
  expect(created.status).toBe(201);
  const { customerId } = created.body as { customerId: string };
  const endpoint = `/v1/merchant/customers/${customerId}`;
  expect((await call(page, 'PUT', `${endpoint}/enrolment`, { packageId: ids.packageId })).status).toBe(200);
  const collect = async () => {
    const made = await agent.collect(customerId, '100000', randomUUID());
    expect(made.status).toBe(201);
    return made.collectionId!;
  };
  const handIn = async (collectionId: string) =>
    (
      await call(page, 'POST', '/v1/merchant/remittances', {
        agentMembershipId: ids.agentMembershipId,
        collectionIds: [collectionId],
        cashMinor: '100000',
      })
    ).status;
  expect(await handIn(await collect())).toBe(201);
  const waiting = await collect();
  // What the recovery runs for a customer the off-server record says was removed, over a database restored to before.
  sql(`SELECT customers.repeat_anonymisation(${quote(customerId)});`);

  const posts: string[] = [];
  page.on('request', (sent) => {
    if (sent.method() === 'POST' && sent.url().endsWith(`${endpoint}/settlement/payouts`))
      posts.push(sent.url());
  });
  const movements = () => listed<{ amount: { amountMinor: string } }>(page, `${endpoint}/savings/movements`);
  const owed = section(page, 'Money still owed');
  const shown = async (view: Page) => {
    await expect(heading(view, 'Removed customer')).toBeVisible();
    for (const value of Object.values(details)) await expect(view.getByRole('main')).not.toContainText(value);
  };
  const warned = async () => {
    await expect(owed).toContainText('this money may already have been paid');
    await expect(owed).toContainText('check whether the agent already handed this cash in');
    await shown(page);
  };

  await page.goto(`/customers/${customerId}`);
  await warned();
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await warned();
  await fits390(page);

  const amount = owed.getByLabel('Payout amount (NGN)');
  const alreadyPaid = owed.getByRole('radio', { name: 'Already paid before the restore' });
  const day = owed.getByLabel('Day it was paid (only if already paid)');
  const review = owed.getByRole('button', { name: 'Review payout' });
  const reviewed = owed.getByRole('group', { name: 'Record this payout' });
  const confirm = reviewed.getByRole('button', { name: 'Record this payout' });

  await amount.fill('990');
  await alreadyPaid.check();
  await review.click();
  await expect(owed.getByRole('alert')).toHaveText('Give the day it was paid.');
  await expect(reviewed).toHaveCount(0);

  const paidOn = lagosDay(-3);
  await day.fill(paidOn);
  await review.click();
  await expect(reviewed).toContainText(
    `NGN 990.00 from savings. It was already paid on ${paidOn}: record it, and hand over no cash.`,
  );
  await fits390(page);
  expect(posts).toHaveLength(0);
  expect(await movements()).toHaveLength(0);

  await confirm.dblclick();
  await expect(owed.getByRole('status')).toContainText('Recorded NGN 990.00.');
  await expect(amount).toHaveValue('');
  await expect(alreadyPaid).not.toBeChecked();
  await expect(day).toHaveValue('');
  expect(posts).toHaveLength(1);
  expect(await movements()).toHaveLength(1);

  // Staff who may record withdrawals see who can pay, and have nothing to pay with.
  const clerk = { ...person('cash-desk'), owner: true };
  const role = await call(page, 'POST', '/v1/merchant/roles', { name: 'Synthetic cash desk' });
  expect(role.status).toBe(201);
  const { roleId } = role.body as { roleId: string };
  const permissions = ['merchant.customers.read', 'merchant.savings.read', 'merchant.withdrawals.create'];
  expect((await call(page, 'PUT', `/v1/merchant/roles/${roleId}/permissions`, { permissions })).status).toBe(
    200,
  );
  const invited = await call(page, 'POST', '/v1/merchant/invitations', {
    email: clerk.email,
    kind: 'staff',
    roleId,
  });
  expect(invited.status).toBe(201);
  const setup = await request.post(`${API}/v1/auth/password/setup`, {
    data: { token: await mailedToken(request, clerk.email, 'set-password'), password: clerk.password },
  });
  expect(setup.status()).toBe(204);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const view = await context.newPage();
    // Recording withdrawals needs a second factor, which this first sign-in sets up.
    await signIn(view, clerk, on.business);
    await view.goto(`/customers/${customerId}`);
    const theirs = section(view, 'Money still owed');
    await expect(theirs).toContainText('Only the business owner can pay or approve it.');
    await expect(theirs.getByRole('button')).toHaveCount(0);
    await expect(theirs.getByRole('textbox')).toHaveCount(0);
    await shown(view);
    await fits390(view);
  } finally {
    await context.close();
  }

  // The waiting collection is approved, and what that leaves is paid now: nothing is left, and the section goes.
  expect(await handIn(waiting)).toBe(201);
  await page.reload();
  await warned();
  await amount.fill('990');
  await owed.getByRole('radio', { name: 'Not paid: pay it now' }).check();
  await review.click();
  await expect(reviewed).toContainText(
    'NGN 990.00 from savings. It was not paid before: hand over the cash.',
  );
  await confirm.click();
  await expect(owed).toHaveCount(0);
  expect(posts).toHaveLength(2);
  expect(await movements()).toHaveLength(2);
  expect((await call(page, 'GET', `${endpoint}/savings`)).body).toMatchObject({
    savings: { amountMinor: '0' },
    targetSavings: { amountMinor: '0' },
  });
  await expect(
    section(page, 'Savings')
      .getByText('Savings balance', { exact: true })
      .locator('xpath=following-sibling::dd[1]'),
  ).toHaveText('NGN 0.00');
  await shown(page);
  await fits390(page);
  await page.setViewportSize(desktop);
}
