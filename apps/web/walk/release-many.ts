import { expect } from '@playwright/test';
import { signIn } from '../e2e/support/browser';
import { all } from './api';
import { check, note, step } from './capture';
import { readyHandIn, type Business } from './release-setup';

const waitingPath = (agentId: string) =>
  `/v1/merchant/collections?status=recorded&agentMembershipId=${agentId}`;

/** More than two hundred collections over several hand-ins: none missing, none twice, the cash equal. */
export async function manyCollections(b: Business) {
  const customers = [];
  for (let i = 0; i < 5; i += 1) customers.push(await b.customer(b.agentB));
  const mine = new Map<string, bigint>();
  const record = async (count: number) => {
    for (let i = 0; i < count; i += 1) {
      const amount = 50000n + BigInt(mine.size) * 100n;
      mine.set(await b.collect(b.agentB, customers[i % 5]!.id, `${amount}`), amount);
    }
  };
  await record(230);
  const { context, page } = await b.open('cashier-many');
  await signIn(page, b.cashier, b.name);
  const handIn = async (n: number) => {
    const waiting = await all(b.o, waitingPath(b.agentB.membershipId));
    const first = waiting.slice(0, 200);
    const cash = first.reduce((sum, c) => sum + BigInt(c.amount.amountMinor), 0n);
    await step(page, `r9-hand-in-${n}-of-${waiting.length}-waiting`, () =>
      readyHandIn(page, b.agentB.membershipId, cash),
    );
    await page.getByRole('button', { name: 'Confirm and approve' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Approved:' })).toBeVisible({ timeout: 60_000 });
    note('day.txt', `hand-in ${n}: ${first.length} of ${waiting.length} waiting, ${cash} kobo`);
  };
  await handIn(1);
  await record(20);
  await handIn(2);
  await record(3);
  await handIn(3);

  const listed = await all(b.o, `/v1/merchant/collections?agentMembershipId=${b.agentB.membershipId}`);
  const ours = listed.filter((c) => mine.has(c.collectionId));
  check(
    'every one of the collections is listed once',
    ours.length === mine.size && new Set(ours.map((c) => c.collectionId)).size === mine.size,
    `${mine.size} recorded, ${ours.length} listed, ${new Set(ours.map((c) => c.collectionId)).size} distinct`,
  );
  const approved = ours.filter((c) => c.status === 'approved' && c.remittanceId);
  check(
    'every one is approved under one hand-in',
    approved.length === mine.size,
    `${approved.length} of ${mine.size}`,
  );
  const ids = new Set(approved.map((c) => c.remittanceId));
  const remittances = (await all(b.o, '/v1/merchant/remittances')).filter((r) => ids.has(r.remittanceId));
  const cash = remittances.reduce((sum, r) => sum + BigInt(r.cash.amountMinor), 0n);
  const count = remittances.reduce((sum, r) => sum + r.collectionCount, 0);
  const expected = [...mine.values()].reduce((sum, a) => sum + a, 0n);
  check(
    'the hand-ins cover them once each and their cash is the sum of them to the kobo',
    remittances.length === 3 && count === mine.size && cash === expected,
    `${remittances.length} hand-ins, ${count} covered, ${cash} kobo of ${expected}`,
  );
  await context.close();
}
