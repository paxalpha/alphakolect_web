import { expect, test, type Page } from '@playwright/test';
import { call, heading, section, signIn } from './support/browser';
import { newBusiness } from './support/synthetic';
import { lagosDay } from './support/date';

async function createAccount(page: Page, code: string, name: string, type: string) {
  await page.getByRole('button', { name: 'Add account', exact: true }).click();
  await page.getByLabel('Code', { exact: true }).fill(code);
  await page.getByRole('combobox', { name: 'Account type', exact: true }).selectOption(type);
  await page.getByLabel('Account name', { exact: true }).fill(name);
  await page.getByRole('button', { name: 'Save account' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Saved ${code} ${name} (active)` })).toBeVisible();
}

async function dropFirstSuccess(page: Page, path: string) {
  const attempts: Array<{ key: string | undefined; body: unknown }> = [];
  await page.route(path, async (route) => {
    const request = route.request();
    attempts.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() });
    if (attempts.length === 1) {
      const committed = await route.fetch();
      expect(committed.status()).toBe(201);
      await route.abort(); // The server committed, but the browser did not receive the response.
    } else {
      await route.continue();
    }
  });
  return attempts;
}

function expectSameRetry(attempts: Awaited<ReturnType<typeof dropFirstSuccess>>) {
  expect(attempts).toHaveLength(2);
  expect(attempts[0]?.key).toBeTruthy();
  expect(attempts[1]).toEqual(attempts[0]);
}

test('manages accounts and safely retries a journal post and reversal', async ({ page, request }) => {
  test.setTimeout(90_000);
  const owner = await newBusiness(request, 'books');
  await signIn(page, owner, owner.business);
  await page.getByRole('link', { name: 'Ledger', exact: true }).click();
  const chart = page.getByRole('table', { name: 'Chart of accounts' });
  await expect(chart.getByRole('row').filter({ hasText: 'Customer savings' })).toBeVisible();
  await expect(
    chart.getByRole('row').filter({ hasText: 'Customer savings' }).getByRole('button'),
  ).toHaveCount(0);
  await createAccount(page, '6911', 'Synthetic expense', 'expense');
  await createAccount(page, '3911', 'Synthetic capital', 'equity');

  await page.getByRole('button', { name: 'Edit 6911 Synthetic expense' }).click();
  await page.getByLabel('Account name').fill('Synthetic office expense');
  await page.getByRole('button', { name: 'Save account' }).click();
  await expect(chart.getByRole('row').filter({ hasText: '6911' })).toContainText('Synthetic office expense');

  await page.getByRole('link', { name: 'Post journal entry', exact: true }).click();
  await page.getByLabel('Effective date').fill(lagosDay(-1));
  await page.getByLabel('Narrative', { exact: true }).fill('Synthetic ledger entry');
  const debit = page.getByRole('group', { name: 'Line 1', exact: true });
  const credit = page.getByRole('group', { name: 'Line 2', exact: true });
  await debit
    .getByRole('combobox', { name: 'Account', exact: true })
    .selectOption({ label: '6911 Synthetic office expense' });
  await credit
    .getByRole('combobox', { name: 'Account', exact: true })
    .selectOption({ label: '3911 Synthetic capital' });
  await debit.getByLabel('Amount (NGN)').fill('25.00');
  await credit.getByLabel('Amount (NGN)').fill('24.00');
  await page.getByRole('button', { name: 'Review journal entry' }).click();
  await page.getByRole('button', { name: 'Confirm posting' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'equal debits and credits' })).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await credit.getByLabel('Amount (NGN)').fill('25.00');
  await page.getByRole('button', { name: 'Review journal entry' }).click();

  const attempts = await dropFirstSuccess(page, '**/v1/merchant/ledger/entries');

  await page.getByRole('button', { name: 'Confirm posting' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'The outcome is unknown' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Retry the same request' }).click();
  await page.getByRole('link', { name: 'View posted entry' }).click();
  expectSameRetry(attempts);
  await expect(section(page, 'Journal entry details')).toContainText('Synthetic ledger entry');
  const original = page.url();

  await page.getByRole('link', { name: 'Chart of accounts', exact: true }).click();
  const expense = chart.getByRole('row').filter({ hasText: '6911' });
  await expect(expense).toContainText('NGN 25.00');
  await page.getByRole('button', { name: 'Edit 6911 Synthetic office expense' }).click();
  await page.getByRole('combobox', { name: 'Account status' }).selectOption('archived');
  await page.getByRole('button', { name: 'Save account' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'zero balance' })).toBeVisible();

  await page.goto(original);
  await page.getByLabel('Reversal narrative (optional)').fill('Synthetic correction');
  await page.getByRole('button', { name: 'Review reversal' }).click();
  const reversals = await dropFirstSuccess(page, '**/v1/merchant/ledger/entries/*/reversal');
  await page.getByRole('button', { name: 'Confirm reversal' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'The outcome is unknown' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Retry the same request' }).click();
  await page.getByRole('link', { name: 'Reversal entry', exact: true }).click();
  expectSameRetry(reversals);
  await expect(heading(page, 'Journal entry')).toBeVisible();
  const reversal = section(page, 'Journal entry details');
  await expect(reversal).toContainText('Synthetic correction');
  await expect(reversal.getByRole('row').filter({ hasText: '6911' })).toContainText('credit');
  await expect(reversal.getByRole('link', { name: 'Original entry' })).toBeVisible();
  await expect(section(page, 'Reverse journal entry')).toHaveCount(0);

  await page.getByRole('link', { name: 'Chart of accounts', exact: true }).click();
  await expect(expense).toContainText('NGN 0.00');
  await page.getByRole('button', { name: 'Edit 6911 Synthetic office expense' }).click();
  await page.getByRole('combobox', { name: 'Account status' }).selectOption('archived');
  await page.getByRole('button', { name: 'Save account' }).click();
  await expect(expense).toContainText('archived');
  await page.getByRole('button', { name: 'Edit 6911 Synthetic office expense' }).click();
  await page.getByRole('combobox', { name: 'Account status' }).selectOption('active');
  await page.getByRole('button', { name: 'Save account' }).click();
  await expect(expense).toContainText('active');

  // Period close, in the same signed-in business: an entry dated last month makes it the month to close.
  const now = new Date(Date.now() + 3_600_000); // Lagos is UTC+1.
  const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const month = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    lastMonth,
  );
  const accounts = (await call(page, 'GET', '/v1/merchant/ledger/accounts')).body.items as Array<{
    accountId: string;
    code: string;
  }>;
  const account = (code: string) => accounts.find((a) => a.code === code)!.accountId;
  const posted = await call(
    page,
    'POST',
    '/v1/merchant/ledger/entries',
    {
      effectiveDate: lastMonth.toISOString().slice(0, 10),
      narrative: 'Synthetic entry of last month',
      lines: [
        { accountId: account('6911'), side: 'debit', amountMinor: '100' },
        { accountId: account('3911'), side: 'credit', amountMinor: '100' },
      ],
    },
    { idempotencyKey: `e2e-period-${lastMonth.getTime()}-${Date.now()}` },
  );
  expect(posted.status).toBe(201);

  await page.getByRole('link', { name: 'Months', exact: true }).click();
  const close = section(page, 'Period close');
  await expect(close).toContainText(`Next to close: ${month}.`);
  await page.getByRole('button', { name: 'Review close' }).click();
  await page.getByRole('button', { name: `Close ${month}` }).click();
  await expect(page.getByRole('status').filter({ hasText: `${month} is closed.` })).toBeVisible();
  await expect(close).toContainText('Closed up to');
  await expect(close).toContainText('It can be closed once it has ended.');

  await page.goto(`/ledger/entries/${posted.body.entryId as string}`);
  await page.getByRole('button', { name: 'Review reversal' }).click();
  await page.getByRole('button', { name: 'Confirm reversal' }).click();
  await page.getByRole('link', { name: 'Reversal entry', exact: true }).click();
  await expect(section(page, 'Journal entry details')).toContainText(month);

  await page.getByRole('link', { name: 'Chart of accounts', exact: true }).click();
  await page.getByRole('link', { name: 'Post journal entry', exact: true }).click();
  await page.getByLabel('Effective date').fill(lastMonth.toISOString().slice(0, 10));
  await page.getByLabel('Narrative', { exact: true }).fill('Too late for last month');
  await debit
    .getByRole('combobox', { name: 'Account', exact: true })
    .selectOption({ label: '6911 Synthetic office expense' });
  await credit
    .getByRole('combobox', { name: 'Account', exact: true })
    .selectOption({ label: '3911 Synthetic capital' });
  await debit.getByLabel('Amount (NGN)').fill('1.00');
  await credit.getByLabel('Amount (NGN)').fill('1.00');
  await page.getByRole('button', { name: 'Review journal entry' }).click();
  await page.getByRole('button', { name: 'Confirm posting' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'The month of that date is closed' })).toBeVisible();

  // Reopening takes a second person. This business has nobody else, so the owner confirms, and is told so.
  await page.goto('/ledger/periods');
  await page.getByLabel('Why it must be reopened').fill('Synthetic receipt missed');
  await page.getByRole('button', { name: 'Review request' }).click();
  await page.getByRole('button', { name: 'Ask to reopen', exact: true }).click();
  const asked = page.getByRole('article', { name: `Reopening of ${month}` });
  await expect(asked).toContainText('there was no second person');
  await asked.getByRole('button', { name: 'Review reopening' }).click();
  await asked.getByRole('button', { name: 'Confirm reopening' }).click();
  await expect(page.getByRole('status').filter({ hasText: `${month} is reopened.` })).toBeVisible();
  await expect(close).toContainText(`Next to close: ${month}.`);
  await expect(asked).toHaveCount(0);
});
