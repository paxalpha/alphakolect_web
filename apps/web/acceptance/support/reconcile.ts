import { expect } from '@playwright/test';
import { section } from '../../e2e/support/browser';
import { all, api, type Business, type Json } from './business';
import type { Area } from './record';

const kobo = (money: Json | undefined | null) => BigInt(money?.amountMinor ?? 0);
const shown = (text: string) => BigInt(text.replace(/[^0-9-]/g, ''));

/**
 * The end of an area, for each business it made: every customer's balance as their page shows it equals their own
 * ledger account, and the trial balance has the same total on both sides. The business's owner must still be signed in
 * on `b.page`.
 */
export async function reconcile(run: Area, b: Business, id: string) {
  await run.scenario(
    {
      id,
      title: 'Reconciliation at the end of the run',
      start: `everything the area did in ${b.name}`,
      expected: 'each customer page shows the ledger balance; trial balance debits equal credits',
    },
    async (s) => {
      s.watch(b.page);
      const accounts = (await api(b.page, 'GET', '/v1/merchant/ledger/accounts?includeSubaccounts=true'))
        .items as Json[];
      const own = (code: string, subject: string) =>
        kobo(accounts.find((a) => a.code === code && a.subject?.id === subject)?.balance);
      const listed = await all(b.page, '/v1/merchant/customers');
      const ids = new Set([...listed.map((c) => c.customerId as string), ...b.customers.map((c) => c.id)]);
      const differing: string[] = [];
      for (const customerId of ids) {
        await b.page.goto(`/customers/${customerId}`);
        const savings = section(b.page, 'Savings');
        const read = async (label: string) => {
          const value = savings.getByText(label, { exact: true }).locator('xpath=following-sibling::dd[1]');
          await expect(value).toBeVisible();
          return shown(await value.innerText());
        };
        const onScreen = [await read('Savings balance'), await read('Target savings balance')];
        const inLedger = [own('2100', customerId), own('2110', customerId)];
        if (onScreen[0] !== inLedger[0] || onScreen[1] !== inLedger[1])
          differing.push(`${customerId} screen ${onScreen.join('/')} ledger ${inLedger.join('/')}`);
      }
      s.check(
        differing.length === 0,
        `${ids.size} customers compared, ${differing.length} differ ${differing.join(', ')}`,
      );
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());
      const trial = (await api(b.page, 'GET', `/v1/merchant/reports/trial-balance?asOf=${day}`))
        .items as Json[];
      const debit = trial.reduce((sum, i) => sum + kobo(i.debit), 0n);
      const credit = trial.reduce((sum, i) => sum + kobo(i.credit), 0n);
      s.check(debit === credit, `trial balance debit ${debit} kobo, credit ${credit} kobo`);
    },
  );
}
