import { expect, type Page } from '@playwright/test';
import { signIn } from '../e2e/support/browser';
import { all, api } from './api';
import { check, note, step } from './capture';
import { readyHandIn, type Business } from './release-setup';

/** A right is taken away while the page is open: the next action is refused, nothing is written, the screen says so. */
export async function withdrawn(b: Business) {
  const customers = [await b.customer(b.agentB), await b.customer(b.agentB)];
  for (const c of customers) await b.collect(b.agentB, c.id, '200000');
  const { context, page } = await b.open('cashier-withdrawn');
  await signIn(page, { ...b.cashier, owner: true }, b.name);
  const role = `/v1/merchant/roles/${b.cashierRole}/permissions`;
  const assign = (roleId: string, branchId: string) =>
    api(b.o, 'POST', `/v1/merchant/members/${b.cashier.membershipId}/assignment`, { roleId, branchId });
  const written = async () =>
    (await all(b.o, '/v1/merchant/remittances')).filter((r) => r.agentMembershipId === b.agentB.membershipId)
      .length;

  const cases = [
    [
      'permission',
      () => api(b.o, 'PUT', role, { permissions: ['merchant.customers.read', 'merchant.savings.read'] }),
      () => api(b.o, 'PUT', role, { permissions: b.CASHIER }),
    ],
    ['role', () => assign(b.lookerRole, b.here), () => assign(b.cashierRole, b.here)],
    ['branch', () => assign(b.cashierRole, b.there), () => assign(b.cashierRole, b.here)],
  ] as const;
  for (const [what, take, give] of cases) {
    await step(page, `r3-${what}-before`, () => readyHandIn(page, b.agentB.membershipId, 400000n));
    await take();
    const answers: number[] = [];
    const seen = (r: import('@playwright/test').Response) => {
      if (r.request().method() === 'POST' && r.url().endsWith('/v1/merchant/remittances'))
        answers.push(r.status());
    };
    page.on('response', seen);
    await step(page, `r4-${what}-refused`, async () => {
      await page.getByRole('button', { name: 'Confirm and approve' }).click();
      await page.waitForTimeout(3000);
    });
    page.off('response', seen);
    const said = await alerts(page);
    check(
      `after the ${what} is changed the open page's approval is refused and nothing is written`,
      answers.length === 1 && answers[0]! >= 400 && (await written()) === 0,
      `answered ${answers.join(',') || 'nothing sent'}, ${await written()} hand-ins`,
    );
    check(
      `after the ${what} is changed the screen says the approval was refused`,
      said !== '',
      said || 'no message',
    );
    note('day.txt', `after the ${what} change the screen said: ${said || '(nothing)'}`);
    await give();
  }
  await readyHandIn(page, b.agentB.membershipId, 400000n);
  await page.getByRole('button', { name: 'Confirm and approve' }).click();
  await expect.poll(written).toBe(1);
  check(
    'with the rights back the same hand-in is approved once',
    (await written()) === 1,
    `${await written()} hand-in`,
  );
  await context.close();
}

const alerts = async (page: Page) =>
  (await page.getByRole('main').getByRole('alert').allInnerTexts()).join(' / ').replace(/\s+/g, ' ').trim();
