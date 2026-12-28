import { expect, test } from '@playwright/test';
import { heading } from '../e2e/support/browser';
import { api, newBusiness } from './support/business';
import { reconcile } from './support/reconcile';
import { area } from './support/record';

// The harness proving itself, and the pattern for an area: one test, one business of its own, scenarios in turn, the
// business reconciled at the end.

test('harness', async ({ browser, request, playwright }) => {
  const run = area('harness');
  const b = await newBusiness({ browser, request, playwright }, 'harness');

  await run.scenario(
    {
      id: 'H-01',
      title: 'Cash collected and handed in reaches the customer',
      start: 'a new business, one agent, one customer on a 1% package',
      expected: 'NGN 1,000.00 collected and approved leaves NGN 990.00 saved',
    },
    async (s) => {
      s.watch(b.page);
      const agent = await b.join('agent', 'Harness Agent', { kind: 'agent' });
      const c = await b.customer(agent);
      const held = async () =>
        (await api(b.page, 'GET', `/v1/merchant/customers/${c.id}/savings`)).savings.amountMinor as string;
      const before = await held();
      await b.handIn(agent, [await b.collect(agent, c.id, '100000')], '100000');
      const after = await held();
      s.money('customer savings', before, after);
      await b.page.goto(`/customers/${c.id}`);
      await expect(heading(b.page, c.name)).toBeVisible();
      await s.shot(b.page, 'customer');
      s.check(after === '99000', `savings ${after} kobo`);
    },
  );

  await reconcile(run, b, 'H-99');
  await b.close();
  expect(run.faults()).toEqual([]);
});
