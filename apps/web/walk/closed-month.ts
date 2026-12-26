import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import { call, section } from '../e2e/support/browser';
import { lagosDay } from '../e2e/support/date';
import { step } from './capture';

// The owner closes last month, then tries to date an entry into it.

export async function closedMonth(owner: Page) {
  // The fifteenth of last month, counted from Lagos's today.
  const first = new Date(`${lagosDay().slice(0, 7)}-15T00:00:00Z`);
  first.setUTCMonth(first.getUTCMonth() - 1);
  const day = first.toISOString().slice(0, 10);
  const month = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    first,
  );

  await step(owner, 'c0-owner-months', async () => {
    await owner.goto('/ledger');
    const accounts = (await call(owner, 'GET', '/v1/merchant/ledger/accounts')).body.items as {
      accountId: string;
      code: string;
    }[];
    const account = (code: string) => accounts.find((a) => a.code === code)!.accountId;
    const posted = await call(
      owner,
      'POST',
      '/v1/merchant/ledger/entries',
      {
        effectiveDate: day,
        narrative: 'Rent of the Head Office stall paid last month',
        lines: [
          { accountId: account('1200'), side: 'debit', amountMinor: '100' },
          { accountId: account('3000'), side: 'credit', amountMinor: '100' },
        ],
      },
      { idempotencyKey: randomUUID() },
    );
    expect(posted.status).toBe(201);
    await owner.getByRole('link', { name: 'Months', exact: true }).click();
    await expect(section(owner, 'Period close')).toContainText(`Next to close: ${month}.`);
  });
  await step(owner, 'c1-owner-month-review', () =>
    owner.getByRole('button', { name: 'Review close' }).click(),
  );
  await step(owner, 'c2-owner-month-closed', async () => {
    await owner.getByRole('button', { name: `Close ${month}` }).click();
    await expect(section(owner, 'Period close')).toContainText('Closed up to');
  });
  await step(owner, 'c3-owner-closed-month-refused', async () => {
    await owner.goto('/ledger');
    await owner.getByRole('link', { name: 'Post journal entry', exact: true }).click();
    await owner.getByLabel('Effective date').fill(day);
    await owner.getByLabel('Narrative', { exact: true }).fill('Too late for last month');
    for (const [line, code] of [
      ['Line 1', '1200 Cash at office'],
      ['Line 2', '3000 Share capital'],
    ] as const) {
      const group = owner.getByRole('group', { name: line });
      await group.getByRole('combobox', { name: 'Account', exact: true }).selectOption({ label: code });
      await group.getByLabel('Amount (NGN)').fill('1.00');
    }
    await owner.getByRole('button', { name: 'Review journal entry' }).click();
    await owner.getByRole('button', { name: 'Confirm posting' }).click();
    await expect(owner.getByRole('alert').filter({ hasText: 'closed' })).toBeVisible();
  });
}
