import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { Schemas } from '../src/api/client';
import { call, heading, section, signIn } from './support/browser';
import { enrolledCustomer, listed, setUp } from './support/business';
import { agentSession, seed } from './support/demo';

type Collection = {
  collectionId: string;
  status: string;
  amount: { amountMinor: string };
  cancelReason: string | null;
};

test.use({ actionTimeout: 10_000 });

test('agents safely retry recording and merchants filter and cancel the resulting collection', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(120_000);
  const business = seed();
  await signIn(page, business.owner, business.business);
  const ids = await setUp(page, business.agent.email);
  const first = await enrolledCustomer(page, ids);
  const other = await enrolledCustomer(page, ids);
  const fixture = await agentSession(request, business.agent);
  const prior = await fixture.collect(other.customerId, '85000', randomUUID());
  expect(prior.status).toBe(201);
  const approval = await call(page, 'POST', '/v1/merchant/remittances', {
    agentMembershipId: ids.agentMembershipId,
    collectionIds: [prior.collectionId],
    cashMinor: '85000',
  });
  expect(approval.status).toBe(201);
  const remittanceId = (approval.body as { remittanceId: string }).remittanceId;
  const collectionsOf = (customerId: string) =>
    listed<Collection>(page, `/v1/merchant/collections?customerId=${customerId}`);

  const accounts = await listed<Schemas['LedgerAccount']>(page, '/v1/merchant/ledger/accounts');
  const day = 86_400_000;
  const now = Date.now();
  const from = new Date(now - day).toISOString().slice(0, 10);
  const to = new Date(now + day).toISOString().slice(0, 10);
  const statement = async (code: string) => {
    const account = accounts.find((item) => item.code === code && item.subject === null);
    expect(account, `ledger control account ${code}`).toBeDefined();
    const result = await call(
      page,
      'GET',
      `/v1/merchant/ledger/accounts/${account!.accountId}/statement?from=${from}&to=${to}`,
    );
    expect(result.status).toBe(200);
    return result.body as Schemas['AccountStatement'];
  };
  const cancelCollection = (collectionId: string, reason: string) =>
    call(page, 'POST', `/v1/merchant/collections/${collectionId}/cancellation`, { reason });

  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const agent = await context.newPage();
    const attempts: { key: string | undefined; body: unknown }[] = [];
    await agent.route(/\/v1\/agent\/collections(?:\?.*)?$/, async (route) => {
      const req = route.request();
      if (req.method() !== 'POST') return route.continue();
      attempts.push({ key: req.headers()['idempotency-key'], body: req.postDataJSON() });
      if (attempts.length === 1) {
        const response = await route.fetch();
        expect(response.status()).toBe(201);
        return route.abort();
      }
      return route.continue();
    });

    await agent.goto('/agent');
    await agent.getByLabel('Email').fill(business.agent.email);
    await agent.getByLabel('Password').fill(business.agent.password);
    await agent.getByRole('button', { name: 'Sign in' }).click();
    await expect(agent.getByText(business.business, { exact: true })).toBeVisible();
    const record = section(agent, 'Record a collection');
    await record.getByLabel('Find a customer').fill(first.name);
    await record.getByRole('button', { name: 'Find', exact: true }).click();
    await record.getByRole('radio', { name: new RegExp(first.name) }).check();
    await record.getByLabel('Cash collected (NGN)').fill('1,375.25');
    await record.getByRole('button', { name: 'Review', exact: true }).click();
    await record.getByRole('button', { name: 'Confirm and record' }).click();
    await expect(record.getByRole('alert')).toContainText('The outcome is still unknown');
    await expect(record.getByLabel('Find a customer')).toBeDisabled();
    await expect(record.getByLabel('Cash collected (NGN)')).toBeDisabled();
    await expect(record.getByRole('button', { name: 'Back to entry' })).toHaveCount(0);
    expect(await collectionsOf(first.customerId)).toHaveLength(1);
    await record.getByRole('button', { name: 'Retry this entry' }).click();
    await expect(record.getByRole('status')).toContainText('Recorded NGN 1,375.25');
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toMatchObject({
      key: expect.any(String),
      body: { amountMinor: '137525', customerId: first.customerId },
    });
    expect(attempts[1]).toEqual(attempts[0]);
    expect(await collectionsOf(first.customerId)).toHaveLength(1);

    const agentList = section(agent, 'Your collections');
    const status = agentList.getByRole('combobox', { name: 'Collection status' });
    await status.selectOption('approved');
    await expect(agentList.getByText('NGN 850.00', { exact: true })).toBeVisible();
    await expect(agentList.getByText('NGN 1,375.25', { exact: true })).toHaveCount(0);

    await page.goto('/collections');
    await expect(heading(page, 'Collections')).toBeVisible();
    const pending = () => page.getByRole('row').filter({ hasText: 'NGN 1,375.25' });
    await expect(pending()).toContainText('Awaiting approval');
    await expect(page.getByText('NGN 850.00', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Additional filters', exact: true }).click();
    const filters = section(page, 'Collection filters');
    await filters.getByRole('combobox', { name: 'Customer filter' }).selectOption(first.customerId);
    await filters.getByRole('combobox', { name: 'Agent filter' }).selectOption(ids.agentMembershipId);
    await expect(page.getByText('NGN 850.00', { exact: true })).toHaveCount(0);
    await expect(pending()).toContainText(first.name);
    await page.getByRole('combobox', { name: 'Show', exact: true }).selectOption('recorded');
    await expect(pending()).toHaveCount(1);

    const beforeCancel = await statement('2190');
    const recordedLine = beforeCancel.items.find(
      (line) => line.entryType === 'collection.cash_recorded' && line.amount.amountMinor === '137525',
    );
    expect(recordedLine).toMatchObject({ side: 'credit', balance: { amountMinor: '137525' } });

    const cancel = pending().getByRole('button', { name: 'Cancel entry', exact: true });
    await cancel.click();
    await pending().getByRole('button', { name: 'Keep entry' }).click();
    expect((await collectionsOf(first.customerId))[0]?.status).toBe('recorded');
    await cancel.click();
    const reason = `Synthetic duplicate entry. ${'Reviewed against the collection slip. '.repeat(6)}`.trim();
    expect(reason.length).toBeGreaterThan(200);
    await pending().getByLabel('Reason').fill(reason);
    await pending().getByRole('button', { name: 'Confirm cancellation' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Collection cancelled.' })).toBeVisible();
    await expect(pending()).toHaveCount(0);
    await page.getByRole('combobox', { name: 'Show', exact: true }).selectOption('cancelled');
    await expect(pending()).toContainText(reason);
    const [cancelled] = await collectionsOf(first.customerId);
    expect(cancelled).toMatchObject({ status: 'cancelled', cancelReason: reason });

    const afterCancel = await statement('2190');
    const addedLines = afterCancel.items.filter(
      (line) => !beforeCancel.items.some((previous) => previous.lineId === line.lineId),
    );
    expect(addedLines).toMatchObject([{ side: 'debit', amount: { amountMinor: '137525' } }]);
    expect(afterCancel.closingBalance.amountMinor).toBe('0');
    const reversal = await call(page, 'GET', `/v1/merchant/ledger/entries/${addedLines[0]!.entryId}`);
    expect(reversal.status).toBe(200);
    expect(reversal.body).toMatchObject({ reversesEntryId: recordedLine!.entryId });

    const retry = await cancelCollection(cancelled!.collectionId, reason);
    expect(retry.status).toBe(409);
    expect(retry.body).toMatchObject({ error: { code: 'INVALID_LIFECYCLE_TRANSITION' } });
    expect(await collectionsOf(first.customerId)).toEqual([cancelled]);
    expect(await statement('2190')).toEqual(afterCancel);
    await status.selectOption('cancelled');
    await expect(agentList.getByText('NGN 1,375.25', { exact: true })).toBeVisible();

    await page.goto(`/customers/${first.customerId}`);
    await expect(heading(page, first.name)).toBeVisible();
    await expect(
      section(page, 'Collections').getByRole('row').filter({ hasText: 'NGN 1,375.25' }),
    ).toContainText(`Cancelled: ${reason}`);

    await page.goto('/remittances');
    const handIn = section(page, 'Past remittances').getByRole('row').filter({ hasText: 'NGN 850.00' });
    await handIn.getByRole('link', { name: '1 collection(s)' }).click();
    await expect(page).toHaveURL(new RegExp(`remittanceId=${remittanceId}`));
    await expect(page.getByText('NGN 850.00', { exact: true })).toBeVisible();
    await expect(pending()).toHaveCount(0);
    await expect(page.getByRole('cell', { name: 'Approved', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cancel entry' })).toHaveCount(0);

    const [approved] = await collectionsOf(other.customerId);
    expect(approved).toMatchObject({
      collectionId: prior.collectionId,
      status: 'approved',
      cancelReason: null,
    });
    const savingsPath = `/v1/merchant/customers/${other.customerId}/savings`;
    const savingsBefore = await call(page, 'GET', savingsPath);
    expect(savingsBefore.status).toBe(200);
    expect(savingsBefore.body).toMatchObject({ savings: { amountMinor: '84150', currency: 'NGN' } });
    const books = () => Promise.all(['1200', '1210', '2100', '2190', '4110'].map(statement));
    const booksBefore = await books();
    const refused = await cancelCollection(approved!.collectionId, 'Synthetic correction after approval');
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: { code: 'INVALID_LIFECYCLE_TRANSITION' } });
    expect(await collectionsOf(other.customerId)).toEqual([approved]);
    expect(await listed(page, '/v1/merchant/remittances')).toEqual([approval.body]);
    expect(await call(page, 'GET', savingsPath)).toEqual(savingsBefore);
    expect(await books()).toEqual(booksBefore);
  } finally {
    await context.close();
  }
});
