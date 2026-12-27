import { expect, type Page } from '@playwright/test';
import { call, section } from '../e2e/support/browser';
import { lagosDay } from '../e2e/support/date';
import { api } from './api';
import { check, step } from './capture';

/**
 * A closed month is reopened: by the owner alone while nobody else may confirm, and by two people once somebody may.
 * Starts and ends with last month closed, except that the last reopening is left standing.
 */
export async function reopenMonth(owner: Page, second: Page, secondRoleId: string) {
  const first = new Date(`${lagosDay().slice(0, 7)}-15T00:00:00Z`);
  first.setUTCMonth(first.getUTCMonth() - 1);
  const month = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    first,
  );
  const asked = (page: Page) => page.getByRole('article', { name: `Reopening of ${month}` });
  const close = (page: Page) => section(page, 'Period close');
  const ask = async (reason: string) => {
    await owner.getByLabel('Why it must be reopened').fill(reason);
    await owner.getByRole('button', { name: 'Review request' }).click();
    await owner.getByRole('button', { name: 'Ask to reopen', exact: true }).click();
    await expect(asked(owner)).toBeVisible();
  };
  const confirm = async (page: Page) => {
    await asked(page).getByRole('button', { name: 'Review reopening' }).click();
    await asked(page).getByRole('button', { name: 'Confirm reopening' }).click();
  };

  let alone = false;
  await step(owner, 'h1-reopen-asked-alone', async () => {
    await owner.goto('/ledger/periods');
    await ask('A receipt of last month was missed');
    await expect(asked(owner)).toContainText('there was no second person');
  });
  await step(owner, 'h2-reopened-alone', async () => {
    await confirm(owner);
    await expect(close(owner)).toContainText(`Next to close: ${month}.`);
    alone = true;
  });
  check('the owner reopens alone when nobody else may confirm, and is told so', alone, month);

  await step(owner, 'h3-closed-again', async () => {
    await owner.getByRole('button', { name: 'Review close' }).click();
    await owner.getByRole('button', { name: `Close ${month}` }).click();
    await expect(close(owner)).toContainText('Closed up to');
  });
  const granted = (await api(owner, 'GET', `/v1/merchant/roles/${secondRoleId}`)).permissions as string[];
  await api(owner, 'PUT', `/v1/merchant/roles/${secondRoleId}/permissions`, {
    permissions: [...granted, 'merchant.periods.reopen.confirm'],
  });

  let withdrawn = false;
  await step(owner, 'h4-reopen-asked-of-another', async () => {
    await owner.goto('/ledger/periods');
    await ask('A fee of last month was entered twice');
    await expect(asked(owner)).toContainText('Someone else must confirm it.');
  });
  const waiting = (await call(owner, 'GET', '/v1/merchant/ledger/period-reopen-requests')).body.items as {
    confirmationId: string;
  }[];
  const own = await call(
    owner,
    'POST',
    `/v1/merchant/ledger/period-reopen-requests/${waiting[0]?.confirmationId}/confirmation`,
    undefined,
    { idempotencyKey: `walk-own-${Date.now()}` },
  );
  check('the one who asked cannot confirm when another may', own.status >= 400, `${own.status}`);
  await step(owner, 'h5-reopen-withdrawn', async () => {
    await asked(owner).getByRole('button', { name: 'Withdraw request' }).click();
    await expect(owner.getByRole('status')).toContainText('The request is withdrawn.');
    await expect(asked(owner)).toHaveCount(0);
    withdrawn = true;
  });
  check('a request to reopen is withdrawn', withdrawn, month);

  await step(owner, 'h6-reopen-asked-again', () => ask('A fee of last month was entered twice'));
  let two = false;
  await step(second, 'h7-second-person-confirms', async () => {
    await second.goto('/ledger/periods');
    await confirm(second);
    await expect(asked(second)).toHaveCount(0);
  });
  await step(owner, 'h8-reopened-by-two', async () => {
    await owner.goto('/ledger/periods');
    await expect(close(owner)).toContainText(`Next to close: ${month}.`);
    two = true;
  });
  check('a second person confirms and the month is open again', two, month);
}
