import { expect } from '@playwright/test';
import { signIn } from '../e2e/support/browser';
import { all, api } from './api';
import { check, note, step } from './capture';
import { readyHandIn, type Business } from './release-setup';

/** An agent is deactivated still holding cash: the branch's cashier can still take it, and sees nothing more. */
export async function deactivatedAgent(b: Business) {
  const customers = [await b.customer(b.agentA), await b.customer(b.agentA), await b.customer(b.agentA)];
  for (const c of customers) await b.collect(b.agentA, c.id, '150000');
  const { context, page } = await b.open('cashier');
  await signIn(page, { ...b.cashier, owner: true }, b.name);
  const words = () => page.locator('body').innerText();
  const personal = (text: string) =>
    customers.flatMap((c) => [c.phone, c.address]).filter((x) => text.includes(x)).length +
    (text.includes('@example.test') ? 1 : 0);

  await page.goto('/remittances');
  await expect(page.getByRole('checkbox').first()).toBeVisible();
  const before = personal(await words());
  await api(b.o, 'POST', `/v1/merchant/members/${b.agentA.membershipId}/deactivate`);

  let approved = false;
  await step(page, 'r1-deactivated-agents-cash-ready', () =>
    readyHandIn(page, b.agentA.membershipId, 450000n),
  );
  const ready = await words();
  const option = await page.getByLabel('Agent').locator('option:checked').innerText();
  await step(page, 'r2-deactivated-agents-cash-approved', async () => {
    await page.getByRole('button', { name: 'Confirm and approve' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Approved:' })).toBeVisible();
    approved = true;
  });
  const made = (await all(b.o, '/v1/merchant/remittances')).filter(
    (r) => r.agentMembershipId === b.agentA.membershipId,
  );
  check(
    'the cash of a deactivated agent is received and approved by the branch cashier',
    approved && made.length === 1 && made[0]!.cash.amountMinor === '450000',
    `${made.length} hand-in, ${made[0]?.cash.amountMinor ?? 'no'} kobo`,
  );
  check(
    'the deactivated agent is named to the cashier, not shown as a code',
    option.includes(b.agentA.name),
    option,
  );
  check(
    'the cashier sees no phone, address or email that was not there before',
    personal(ready) <= before,
    `${before} before, ${personal(ready)} after`,
  );
  const members = await page.evaluate(async () => (await fetch('/v1/merchant/members')).status);
  check('the cashier still cannot read the list of members', members === 403, `${members}`);
  note('day.txt', `deactivated agent shown to the cashier as: ${option}`);
  await context.close();
}
