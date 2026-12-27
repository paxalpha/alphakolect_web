import { expect, type Route } from '@playwright/test';
import { signIn } from '../e2e/support/browser';
import { all } from './api';
import { check, note, step } from './capture';
import { readyHandIn, type Business } from './release-setup';

/** The connection drops, or the button is pressed twice, during an approval: one record only. */
export async function lostAndDouble(b: Business) {
  const { context, page } = await b.open('cashier-lost');
  await signIn(page, b.cashier, b.name);
  const url = '**/v1/merchant/remittances';
  const fresh = async () => {
    const c = await b.customer(b.agentB);
    return b.collect(b.agentB, c.id, '70000');
  };
  const covering = async (id: string) => {
    const made = (await all(b.o, '/v1/merchant/collections')).find((c) => c.collectionId === id)!;
    const listed = (await all(b.o, '/v1/merchant/remittances')).filter(
      (r) => r.remittanceId === made.remittanceId,
    );
    return listed.length;
  };
  const drop = (arrives: boolean) => async (route: Route) => {
    if (route.request().method() !== 'POST') return route.continue();
    if (arrives) await route.fetch();
    await route.abort('connectionreset');
  };
  const count = async () => (await all(b.o, '/v1/merchant/remittances')).length;

  for (const arrives of [true, false]) {
    const what = arrives ? 'answer is lost' : 'request is lost';
    const id = await fresh();
    const before = await count();
    await readyHandIn(page, b.agentB.membershipId, 70000n);
    await page.route(url, drop(arrives));
    await step(page, `r14-${arrives ? 'answer' : 'request'}-lost`, async () => {
      await page.getByRole('button', { name: 'Confirm and approve' }).click();
      await expect(page.getByRole('button', { name: 'Check submitted hand-in' })).toBeVisible();
    });
    await page.unroute(url);
    await step(page, `r15-${arrives ? 'answer' : 'request'}-lost-checked`, async () => {
      await page.getByRole('button', { name: 'Check submitted hand-in' }).click();
      if (!arrives) await page.getByRole('button', { name: 'Resubmit the same hand-in' }).click();
      // A hand-in that did arrive is opened for reconciliation; one sent again says it was approved.
      await expect(
        arrives
          ? page.getByRole('heading', { name: 'Hand-in reconciliation' })
          : page.getByRole('status').filter({ hasText: 'Approved:' }),
      ).toBeVisible();
    });
    await expect.poll(() => covering(id)).toBe(1);
    check(
      `when the ${what} there is one hand-in`,
      (await count()) === before + 1,
      `${(await count()) - before} added`,
    );
  }

  const id = await fresh();
  const before = await count();
  await readyHandIn(page, b.agentB.membershipId, 70000n);
  const answers: number[] = [];
  page.on('response', (r) => {
    if (r.request().method() === 'POST' && r.url().endsWith('/v1/merchant/remittances'))
      answers.push(r.status());
  });
  await step(page, 'r16-double-press', async () => {
    await page.getByRole('button', { name: 'Confirm and approve' }).dblclick();
    await page.waitForTimeout(3000);
  });
  check(
    'a double press makes one hand-in',
    (await count()) === before + 1 && (await covering(id)) === 1,
    `${(await count()) - before} added`,
  );
  note('day.txt', `double press: ${answers.length} request(s), answered ${answers.join(',')}`);

  // Two requests that really are sent at once, as two devices would.
  const twice = await fresh();
  const start = await count();
  const both = await page.evaluate(
    async ([agentMembershipId, collectionId]) => {
      const token = /__Secure-ak_csrf=([^;]+)/.exec(document.cookie)?.[1] ?? '';
      const send = () =>
        fetch('/v1/merchant/remittances', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
          body: JSON.stringify({ agentMembershipId, collectionIds: [collectionId], cashMinor: '70000' }),
        }).then((r) => r.status);
      return Promise.all([send(), send()]);
    },
    [b.agentB.membershipId, twice] as const,
  );
  check(
    'the same hand-in sent twice at once is written once',
    (await count()) === start + 1,
    `answered ${both.join(',')}`,
  );
  await context.close();
}
