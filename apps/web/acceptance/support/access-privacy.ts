import { randomInt } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import { heading, section } from '../../e2e/support/browser';
import { all, api, type Json } from './business';
import { signInAgent, type Cast } from './access-signin';
import type { Area } from './record';
import { said } from './signin';

/** Removing a customer's details: refused while money is involved; afterwards nothing personal is anywhere. */
export async function removal(run: Area, cast: Cast) {
  const { b, agent } = cast;
  const tag = `Removable ${b.id}`;
  const person = {
    fullName: `${tag} Person`,
    phone: `+23481${randomInt(10_000_000, 99_999_999)}`,
    email: `removable-${b.id}@example.test`,
    address: `3 ${tag} Close`,
    nickname: `${tag} Nick`,
  };
  const typed = `typed words about ${tag}`;
  const words = [tag, person.phone, person.phone.slice(-10), person.email];
  const created = await api(b.page, 'POST', '/v1/merchant/customers', {
    branchId: b.here,
    agentMembershipId: agent.membershipId,
    ...person,
  });
  const id = created.customerId as string;
  await api(b.page, 'PUT', `/v1/merchant/customers/${id}/enrolment`, { packageId: b.packageId });
  const status = async () => (await api(b.page, 'GET', `/v1/merchant/customers/${id}`)).status as string;
  const remove = async (page: Page) => {
    await page.goto(`/customers/${id}`);
    await page.getByRole('button', { name: 'Remove personal details' }).click();
    await page.getByLabel('Type REMOVE to confirm').fill('REMOVE');
    await page.getByRole('button', { name: 'Permanently remove details' }).click();
    await page.waitForTimeout(3000);
  };

  await run.scenario(
    {
      id: 'P-01',
      title: 'Removal with a collection waiting',
      start: 'NGN 600.00 collected and not handed in; nothing else held',
      expected: 'refused with the reason; the customer stays',
    },
    async (s) => {
      s.watch(b.page);
      const waiting = await b.collect(agent, id, '60000');
      await remove(b.page);
      await s.shot(b.page, 'refused');
      s.check((await status()) === 'active', `customer is ${await status()}`);
      s.check((await said(b.page)).includes('waiting collections'), `the page says: ${await said(b.page)}`);
      await api(b.page, 'POST', `/v1/merchant/collections/${waiting}/cancellation`, { reason: typed });
    },
  );

  await run.scenario(
    {
      id: 'P-02',
      title: 'Removal with a balance above zero',
      start: 'NGN 1,000.00 collected and approved',
      expected: 'refused with the reason; after the money is paid out on screen, allowed',
    },
    async (s) => {
      s.watch(b.page);
      await b.handIn(agent, [await b.collect(agent, id, '100000')], '100000');
      await remove(b.page);
      s.check((await status()) === 'active', `customer is ${await status()}`);
      s.check((await said(b.page)).includes('balance must be zero'), `the page says: ${await said(b.page)}`);
      await b.page.goto(`/customers/${id}`);
      await b.page.getByLabel('Action').selectOption({ label: 'Record a cash withdrawal from savings' });
      await b.page.getByLabel('Movement amount (NGN)').fill('990');
      await b.page.getByRole('button', { name: 'Review movement' }).click();
      await b.page.getByRole('button', { name: 'Confirm withdrawal record' }).click();
      await expect(section(b.page, 'Savings')).toContainText('Savings balanceNGN 0.00');
      s.money('customer savings', '99000', '0');
      await remove(b.page);
      s.check((await status()) === 'anonymised', `customer is ${await status()}`);
      await expect(heading(b.page, 'Removed customer')).toBeVisible();
      await s.shot(b.page, 'removed');
    },
  );

  await run.scenario(
    {
      id: 'P-03',
      title: 'After removal nothing personal is on any page',
      start: 'the removed customer, with a collection, a hand-in, a withdrawal and typed words behind them',
      expected:
        'no page, list or search shows name, phone, email, address, nickname or the typed words; money remains',
    },
    async (s) => {
      s.watch(b.page);
      expect(await status(), 'needs the removal of P-02').toBe('anonymised');
      const accounts = (await api(b.page, 'GET', '/v1/merchant/ledger/accounts?includeSubaccounts=true'))
        .items as Json[];
      const own = accounts.filter((a) => a.subject?.id === id);
      const statements: string[] = [];
      for (const account of own) statements.push(`/ledger/accounts/${account.accountId}`);
      const found: string[] = [];
      const look = async (page: Page, where: string) => {
        await page.waitForLoadState('networkidle');
        const text = await page.locator('body').innerText();
        for (const word of words) if (text.includes(word)) found.push(`${where}: ${word}`);
      };
      const screens = [
        '/customers',
        `/customers/${id}`,
        '/collections',
        '/remittances',
        '/dashboard',
        '/notifications',
        '/audit',
        '/ledger',
        '/ledger/reports',
        `/agents/${agent.membershipId}`,
        '/support',
        ...statements,
      ];
      for (const path of screens) {
        await b.page.goto(path);
        await look(b.page, path.replace(/[0-9a-f-]{36}/, '{id}'));
      }
      await b.page.goto('/remittances');
      await section(b.page, 'Past remittances')
        .getByRole('button', { name: 'Review hand-in' })
        .first()
        .click();
      await expect(section(b.page, 'Hand-in reconciliation')).toBeVisible();
      await look(b.page, 'hand-in review');
      for (const term of [person.fullName, person.phone, person.email, person.nickname]) {
        await b.page.goto('/customers');
        await b.page.getByLabel('Search').fill(term);
        await b.page.getByRole('button', { name: 'Find' }).click();
        await b.page.waitForLoadState('networkidle');
        const rows = await b.page
          .getByRole('main')
          .getByRole('row')
          .filter({ hasText: 'Removed customer' })
          .count();
        if (rows) found.push(`searching "${term}" finds the removed customer`);
      }
      const phone = await b.open({ viewport: { width: 390, height: 844 } });
      s.watch(phone);
      await signInAgent(phone, agent);
      await phone.getByLabel('Find a customer').fill(tag);
      await phone.getByRole('button', { name: 'Find' }).click();
      await phone.waitForTimeout(2000);
      const agentText = await phone.locator('body').innerText();
      const shown = [person.phone, person.email].filter((w) => agentText.includes(w));
      if (shown.length || agentText.includes(person.fullName)) found.push('the agent page');
      s.check(
        found.length === 0,
        found.join('; ') || `${screens.length + 2} pages and 4 searches: nothing personal`,
      );
      const entries = (await all(b.page, '/v1/merchant/collections')).filter((c) => c.customerId === id);
      s.check(entries.length === 2, `their collections remain on the books: ${entries.length}`);
      s.check(own.length > 0, `their ledger accounts remain: ${own.length}`);
    },
  );
}
