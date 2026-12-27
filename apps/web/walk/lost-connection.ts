import { expect, type Page } from '@playwright/test';
import { all } from './api';
import { check, note, step } from './capture';

/**
 * The connection is lost in the middle of an approval: the server has done it, the answer never arrives. Whatever the
 * person does next, the hand-in must exist once.
 */
export async function lostConnection(approver: Page, agentId: string) {
  const waiting = async () =>
    (await all(approver, '/v1/merchant/collections?status=recorded')).filter(
      (c) => c.agentMembershipId === agentId,
    );
  const handIns = async () =>
    (await all(approver, '/v1/merchant/remittances')).filter((r) => r.agentMembershipId === agentId);
  const before = (await handIns()).length;
  const mine = await waiting();
  const cash = mine.reduce((sum, c) => sum + BigInt(c.amount.amountMinor), 0n);
  const keys: string[] = [];
  const confirm = approver.getByRole('button', { name: 'Confirm and approve' });
  await step(approver, 'f0-hand-in-before-connection-lost', async () => {
    await approver.goto('/remittances');
    await approver.getByLabel('Agent').selectOption(agentId);
    const more = approver.locator('form').getByRole('button', { name: 'Show more' });
    for (let page = 0; page < 20 && (await more.isVisible()); page += 1) {
      await more.click();
      await approver.waitForTimeout(500);
    }
    const boxes = approver.getByRole('checkbox');
    // The agent's own list is read after the agent is chosen: ticking before it arrives ticks nothing.
    await expect(boxes.first()).toBeVisible();
    for (let i = 0; i < (await boxes.count()); i += 1) await boxes.nth(i).check();
    await approver.getByLabel(/Cash counted/).fill(`${cash / 100n}.${String(cash % 100n).padStart(2, '0')}`);
    await approver.getByRole('button', { name: 'Review approval' }).click();
    await expect(confirm).toBeVisible();
  });
  await approver.route('**/v1/merchant/remittances', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    keys.push(route.request().headers()['idempotency-key'] ?? '');
    if (keys.length > 1) return route.continue();
    await route.fetch();
    await route.abort('failed');
  });
  await step(approver, 'f1-hand-in-connection-lost', async () => {
    await confirm.click();
    await approver.waitForTimeout(3000);
  });
  await step(approver, 'f2-hand-in-tried-again', async () => {
    const again = approver.getByRole('button', { name: 'Check submitted hand-in' });
    await expect(again).toBeVisible();
    await again.click();
    await approver.waitForTimeout(3000);
  });
  await approver.unroute('**/v1/merchant/remittances');
  await step(approver, 'f3-hand-in-after-reload', () => approver.goto('/remittances'));
  const made = (await handIns()).length - before;
  note('day.txt', `connection lost: ${mine.length} collections, ${keys.length} requests, ${made} hand-ins`);
  check(
    'a connection lost in the middle of an approval leaves one hand-in',
    made === 1 && (await waiting()).length === 0,
    `${made} hand-ins, ${(await waiting()).length} still waiting, ${new Set(keys).size} idempotency keys`,
  );
}
