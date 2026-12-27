import { expect } from '@playwright/test';
import { all, api } from './api';
import { check, note, step } from './capture';
import { naira, type Business, type Customer } from './release-setup';

/** A deactivated customer's waiting cash refuses a hand-in that holds it: the owner has two ways out on screen. */
export async function deactivatedCustomer(b: Business) {
  const { o } = b;
  const stuck = await b.customer(b.agentB);
  const other = await b.customer(b.agentB);
  const held = await b.collect(b.agentB, stuck.id, '90000');
  const free = await b.collect(b.agentB, other.id, '110000');
  await api(o, 'POST', `/v1/merchant/customers/${stuck.id}/deactivate`);
  const status = async (id: string) =>
    (await all(o, `/v1/merchant/collections?agentMembershipId=${b.agentB.membershipId}`)).find(
      (c) => c.collectionId === id,
    )!.status as string;
  const waiting = () =>
    all(o, `/v1/merchant/collections?status=recorded&agentMembershipId=${b.agentB.membershipId}`);
  const total = (items: { amount: { amountMinor: string } }[]) =>
    items.reduce((sum, c) => sum + BigInt(c.amount.amountMinor), 0n);

  const handIn = async (without: Customer[], cash: bigint) => {
    await o.goto('/remittances');
    await o.getByLabel('Agent').selectOption(b.agentB.membershipId);
    await expect(o.getByRole('checkbox').first()).toBeVisible();
    await o.getByRole('button', { name: /^Select (all|first)/ }).click();
    for (const c of without) await o.getByRole('checkbox', { name: new RegExp(`${c.name}$`) }).uncheck();
    await o.getByLabel(/Cash counted/).fill(naira(cash));
    await o.getByRole('button', { name: 'Review approval' }).click();
    await o.getByRole('button', { name: 'Confirm and approve' }).click();
    await o.waitForTimeout(3000);
  };
  const all_ = total(await waiting());
  await step(o, 'r19-hand-in-with-a-deactivated-customer', () => handIn([], all_));
  const said = (await o.getByRole('main').getByRole('alert').allInnerTexts()).join(' / ');
  check(
    'a hand-in holding a deactivated customer’s cash is refused and writes nothing',
    (await status(held)) === 'recorded' && (await status(free)) === 'recorded',
    said || 'no message',
  );
  note(
    'release.txt',
    `${said.includes(stuck.name) ? 'PASS' : 'LOW'} the refusal names the deactivated customer: ${said || 'no message'}`,
  );

  await step(o, 'r20-hand-in-without-them', () => handIn([stuck], all_ - 90000n));
  check(
    'the others are handed in without the deactivated customer’s collection',
    (await status(free)) === 'approved' && (await status(held)) === 'recorded',
    `the other ${await status(free)}, theirs ${await status(held)}`,
  );

  const change = async (button: string, confirm: string) => {
    await o.goto(`/customers/${stuck.id}`);
    await o.getByRole('button', { name: button }).click();
    await o.getByRole('button', { name: confirm }).click();
    await expect(o.getByRole('status').filter({ hasText: /Customer (re|de)activated/ })).toBeVisible();
  };
  await step(o, 'r21-reactivated', () => change('Reactivate customer', 'Confirm reactivation'));
  await step(o, 'r22-their-cash-approved', () => handIn([], 90000n));
  await step(o, 'r23-deactivated-again', () => change('Deactivate customer', 'Confirm deactivation'));
  const customer = (await api(o, 'GET', `/v1/merchant/customers/${stuck.id}`)).status as string;
  check(
    'reactivate, approve, deactivate again works on screen',
    (await status(held)) === 'approved' && customer === 'deactivated' && (await waiting()).length === 0,
    `collection ${await status(held)}, customer ${customer}`,
  );
}
