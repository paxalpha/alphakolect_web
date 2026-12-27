import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import { call, section } from '../e2e/support/browser';
import { check, step } from './capture';

/** A cashier of one branch pays out a withdrawal there, and is refused another branch's customer by direct calls. */
export async function cashier(teller: Page, here: string, elsewhere: string) {
  const moves = () => section(teller, 'Withdrawals and moves');
  await step(teller, 'e5-cashier-withdrawal-review', async () => {
    await teller.goto(`/customers/${here}`);
    await moves().getByLabel('Action').selectOption('savings');
    await moves().getByLabel('Movement amount (NGN)').fill('500');
    await moves().getByRole('button', { name: 'Review movement' }).click();
  });
  await step(teller, 'e6-cashier-withdrawal-recorded', async () => {
    await moves().getByRole('button', { name: 'Confirm withdrawal record' }).click();
    await expect(moves().getByRole('status')).toContainText('Cash withdrawal recorded.');
  });
  for (const [what, method, path, body] of [
    ['reads', 'GET', `/v1/merchant/customers/${elsewhere}/savings`, undefined],
    [
      'pays out from',
      'POST',
      `/v1/merchant/customers/${elsewhere}/withdrawals`,
      { wallet: 'savings', amountMinor: '100' },
    ],
  ] as const) {
    const res = await call(teller, method, path, body, { idempotencyKey: randomUUID() });
    check(
      `a cashier never ${what} another branch's customer`,
      res.status === 403 || res.status === 404,
      `${res.status} ${res.body?.error?.code ?? ''}`,
    );
  }
}
