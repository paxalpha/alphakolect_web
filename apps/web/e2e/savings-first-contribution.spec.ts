import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { call, inSight, section, signIn } from './support/browser';
import { enrolledCustomer, listed, setUp } from './support/business';
import { agentSession, seed } from './support/demo';

const cases = [
  {
    kind: 'fixed',
    packageAmount: '1000',
    hint: 'one day’s contribution from the first collection',
    first: { cash: '500000', fee: '100000', balance: '400000' },
    later: { cash: '100000', fee: '0', balance: '500000' },
    finalBalance: 'NGN 5,000.00',
  },
  {
    kind: 'flexible',
    packageAmount: '500',
    hint: 'the entire first contribution',
    first: { cash: '70000', fee: '70000', balance: '0' },
    later: { cash: '80000', fee: '0', balance: '80000' },
    finalBalance: 'NGN 800.00',
  },
] as const;

test.use({ actionTimeout: 10_000 });

test('fixed and flexible packages charge the right fee only on the first contribution', async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const business = seed();
  await signIn(page, business.owner, business.business);
  const ids = await setUp(page, business.agent.email);
  const agent = await agentSession(request, business.agent);

  for (const { kind, packageAmount, hint, first, later, finalBalance } of cases) {
    await test.step(`Verify a ${kind} package in one cycle`, async () => {
      await page.goto('/setup');
      const name = `First contribution (${kind})`;
      const form = section(page, 'Add a savings package');
      await form.getByLabel('Name of a new package').fill(name);
      await form.getByRole('combobox', { name: 'Kind', exact: true }).selectOption(kind);
      await form.getByLabel('Amount, or minimum (NGN)').fill(packageAmount);
      await form
        .getByRole('combobox', { name: 'The fee is', exact: true })
        .selectOption('first_contribution');
      await expect(form).toContainText(hint);
      await expect(form.getByRole('combobox', { name: 'Fee rate', exact: true })).toHaveCount(0);
      const [created] = await Promise.all([
        page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/v1/merchant/packages' &&
            response.request().method() === 'POST',
        ),
        form.getByRole('button', { name: 'Add the package' }).click(),
      ]);
      expect(created.status()).toBe(201);
      const pkg = (await created.json()) as { packageId: string };
      expect(pkg).toMatchObject({ name, kind, feeRule: 'first_contribution', feeRateBp: null });
      await expect(
        section(page, 'Savings packages').getByRole('row').filter({ hasText: name }),
      ).toContainText('First contribution of each cycle');

      const { customerId } = await enrolledCustomer(page, { ...ids, packageId: pkg.packageId });
      const approvedIds: string[] = [];
      for (const { cash, fee, balance } of [first, later]) {
        const collected = await agent.collect(customerId, cash, randomUUID());
        expect(collected.status).toBe(201);
        expect(collected.collectionId).toEqual(expect.any(String));
        approvedIds.push(collected.collectionId!);
        const remittance = await call(page, 'POST', '/v1/merchant/remittances', {
          agentMembershipId: ids.agentMembershipId,
          collectionIds: [collected.collectionId],
          cashMinor: cash,
        });
        expect(remittance.status).toBe(201);
        expect(remittance.body).toMatchObject({
          cash: { amountMinor: cash },
          feeTotal: { amountMinor: fee },
          collectionCount: 1,
        });
        const savings = await call(page, 'GET', `/v1/merchant/customers/${customerId}/savings`);
        expect(savings.status).toBe(200);
        expect(savings.body).toMatchObject({ packageId: pkg.packageId, savings: { amountMinor: balance } });
      }
      const collections = await listed<{ collectionId: string; cycleId: string | null }>(
        page,
        `/v1/merchant/collections?customerId=${customerId}`,
      );
      expect(collections).toHaveLength(2);
      const firstApproved = collections.find((item) => item.collectionId === approvedIds[0]);
      const laterApproved = collections.find((item) => item.collectionId === approvedIds[1]);
      expect(firstApproved).toMatchObject({
        status: 'approved',
        fee: { amountMinor: first.fee },
        cycleId: expect.any(String),
      });
      expect(laterApproved).toMatchObject({
        status: 'approved',
        fee: { amountMinor: '0' },
        cycleId: firstApproved?.cycleId,
      });

      await page.goto(`/customers/${customerId}`);
      await expect(section(page, 'Savings')).toContainText(`Savings balance${finalBalance}`);
    });
    if (kind !== 'flexible') continue;

    // Undoing, on a phone. The business has nobody else who may confirm, so the owner does both and is told so.
    await test.step('Undo the later collection; the one that started the cycle waits for it', async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      const row = (amount: string) => page.getByRole('row').filter({ hasText: amount });
      const ask = async (amount: string) => {
        await row(amount).getByRole('button', { name: 'Undo', exact: true }).click();
        await row(amount).getByLabel('Why it must be undone').fill('Recorded for the wrong customer');
        await row(amount).getByRole('button', { name: 'Review', exact: true }).click();
        await row(amount).getByRole('button', { name: 'Ask to undo' }).click();
      };

      // At 320px the whole step is read without swiping the table: the words, the reason, both buttons, a refusal.
      await page.setViewportSize({ width: 320, height: 720 });
      const older = row('NGN 700.00');
      const words = older.getByText('This corrects the books. It moves no cash.');
      const back = older.getByRole('button', { name: 'Back' });
      await older.getByRole('button', { name: 'Undo', exact: true }).click();
      const reason = older.getByLabel('Why it must be undone');
      await inSight(page, reason, older.getByRole('button', { name: 'Review', exact: true }), back);
      await reason.fill('Recorded for the wrong customer');
      await older.getByRole('button', { name: 'Review', exact: true }).click();
      const send = older.getByRole('button', { name: 'Ask to undo' });
      await inSight(page, words, send, back, older.getByText('NGN 700.00', { exact: false }).first());
      await send.click();
      await expect(older.getByRole('alert')).toContainText('started its cycle');
      await inSight(page, older.getByRole('alert'), words, send, back);
      await back.click();
      await page.setViewportSize({ width: 390, height: 844 });

      await ask('NGN 800.00');
      await expect(row('NGN 800.00')).toContainText('Waiting to be confirmed');
      const request = page.getByRole('article', { name: 'Undo NGN 800.00 collection' });
      await expect(request).toContainText('Recorded for the wrong customer');
      await expect(request).toContainText('there was no second person');
      await request.getByRole('button', { name: 'Review undo' }).click();
      await request.getByRole('button', { name: 'Confirm undo' }).click();

      await expect(row('NGN 800.00')).toContainText('Undone on');
      await expect(section(page, 'Savings')).toContainText('Savings balanceNGN 0.00');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await page.setViewportSize({ width: 1280, height: 720 });
    });
  }
});
