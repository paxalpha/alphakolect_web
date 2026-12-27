import { expect } from '@playwright/test';
import { signIn } from '../e2e/support/browser';
import { all, api, type Json } from './api';
import { check, note, step } from './capture';
import { readyHandIn, type Business } from './release-setup';

/** An agent is deactivated still holding cash: the branch's cashier can still take it, and sees nothing more. */
export async function deactivatedAgent(b: Business) {
  const customers = [await b.customer(b.agentA), await b.customer(b.agentA), await b.customer(b.agentA)];
  const collected: string[] = [];
  for (const c of customers) collected.push(await b.collect(b.agentA, c.id, '150000'));
  const owed = async () => {
    const accounts = (await api(b.o, 'GET', '/v1/merchant/ledger/accounts?includeSubaccounts=true'))
      .items as Json[];
    const mine = accounts.find((a) => a.code === '1210' && a.subject?.id === b.agentA.membershipId);
    return mine?.balance.amountMinor as string | undefined;
  };
  const owedBefore = await owed();
  const { context, page } = await b.open('cashier');
  await signIn(page, b.cashier, b.name);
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
  // Only the hand-ins of the cash collected here: this agent may have handed in before.
  const covering = new Set(
    (await all(b.o, '/v1/merchant/collections'))
      .filter((c) => collected.includes(c.collectionId))
      .map((c) => c.remittanceId),
  );
  const made = (await all(b.o, '/v1/merchant/remittances')).filter((r) => covering.has(r.remittanceId));
  check(
    'the cash of a deactivated agent is received and approved by the branch cashier',
    approved && made.length === 1 && made[0]!.cash.amountMinor === '450000',
    `${made.length} hand-in, ${made[0]?.cash.amountMinor ?? 'no'} kobo`,
  );
  // Listed as a known limit of this release, not a fault: the owner can see who the agent is.
  note(
    'release.txt',
    `${option.includes(b.agentA.name) ? 'PASS' : 'LOW'} the cashier sees the deactivated agent as: ${option}`,
  );
  const theirs = (await all(b.o, '/v1/merchant/collections')).filter((c) =>
    collected.includes(c.collectionId),
  );
  check(
    'the collections and the hand-in stay against the deactivated agent',
    theirs.length === 3 &&
      theirs.every(
        (c) => c.agentMembershipId === b.agentA.membershipId && c.remittanceId === made[0]?.remittanceId,
      ),
    `${theirs.length} collections, agent and hand-in ${theirs.every((c) => c.agentMembershipId === b.agentA.membershipId) ? 'unchanged' : 'changed'}`,
  );
  const owedAfter = await owed();
  check(
    'the ledger moves the cash off that agent’s own account',
    owedBefore === '450000' && owedAfter === '0',
    `${owedBefore} before, ${owedAfter} after`,
  );
  await step(b.o, 'r2b-owner-sees-the-hand-in', () => b.o.goto('/remittances'));
  const row = await b.o.getByRole('row').filter({ hasText: '4,500.00' }).innerText();
  check(
    'the owner reads the agent’s name against the hand-in',
    row.includes(b.agentA.name),
    row.replace(/\s+/g, ' '),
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
