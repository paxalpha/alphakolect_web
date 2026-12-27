import { expect, type Page } from '@playwright/test';
import { api } from './api';
import { check, note, step } from './capture';
import { removalRecord } from './release-removal-record';
import type { Business } from './release-setup';

/** A customer cannot be removed with cash waiting or money held; afterwards nothing personal is on any screen. */
export async function removal(b: Business) {
  const { o } = b;
  const remove = async (id: string, name: string) => {
    await o.goto(`/customers/${id}`);
    await o.getByRole('button', { name: 'Remove personal details' }).click();
    await o.getByLabel('Type REMOVE to confirm').fill('REMOVE');
    await step(o, name, async () => {
      await o.getByRole('button', { name: 'Permanently remove details' }).click();
      await o.waitForTimeout(3000);
    });
    const said = await o.getByRole('main').getByRole('alert').allInnerTexts();
    const status = (await api(o, 'GET', `/v1/merchant/customers/${id}`)).status as string;
    return { said: said.join(' / '), status };
  };
  const refused = (when: string, r: { said: string; status: string }) => {
    check(`removal is refused ${when}`, r.status !== 'anonymised', `customer is ${r.status}`);
    check(
      `the refusal ${when} gives its reason in words`,
      r.said !== '' && !r.said.startsWith('The request could not be completed'),
      r.said || 'no message',
    );
  };

  // Cash recorded and not yet handed in, nothing else held. The collection is cancelled afterwards either way, so
  // that it cannot get into a later part's hand-in.
  const owing = await b.customer(b.agentB);
  const waiting = await b.collect(b.agentB, owing.id, '100000');
  refused('with cash waiting', await remove(owing.id, 'r10-remove-with-waiting-cash'));
  await api(o, 'POST', `/v1/merchant/collections/${waiting}/cancellation`, {
    reason: 'returned to the customer',
  });
  const cleared = await remove(owing.id, 'r10b-remove-after-cancelling');
  check(
    'removal is allowed once the waiting collection is cancelled',
    cleared.status === 'anonymised',
    cleared.said || cleared.status,
  );

  const c = await b.customer(b.agentB);
  const typed = `typed by mistake for ${c.name} of ${c.address}`;
  const mistaken = await b.collect(b.agentB, c.id, '60000');
  await api(o, 'POST', `/v1/merchant/collections/${mistaken}/cancellation`, { reason: typed });
  await api(o, 'POST', '/v1/merchant/remittances', {
    agentMembershipId: b.agentB.membershipId,
    collectionIds: [await b.collect(b.agentB, c.id, '100000')],
    cashMinor: '100000',
  });
  refused('with a balance', await remove(c.id, 'r11-remove-with-a-balance'));
  const held = (await api(o, 'GET', `/v1/merchant/customers/${c.id}/savings`)).savings.amountMinor as string;
  await api(o, 'POST', `/v1/merchant/customers/${c.id}/withdrawals`, {
    wallet: 'savings',
    amountMinor: held,
  });
  const after = await remove(c.id, 'r12-remove-allowed');
  check(
    'removal is allowed once nothing waits and nothing is held',
    after.status === 'anonymised',
    after.said || after.status,
  );
  expect(after.status, 'the screens after removal need the removal').toBe('anonymised');
  await removalRecord(o, c.id);
  await nowhere(o, c.id, [c.name, c.phone, c.address, typed]);
  note('day.txt', `removed customer: ${c.name}, after paying out ${held} kobo`);
}

/** Every screen an owner can reach that might still hold the person's details. */
async function nowhere(o: Page, customerId: string, words: string[]) {
  const screens = [
    ['customers', '/customers'],
    ['customer', `/customers/${customerId}`],
    ['collections', '/collections'],
    ['remittances', '/remittances'],
    ['dashboard', '/dashboard'],
    ['audit', '/audit'],
    ['notifications', '/notifications'],
    ['ledger', '/ledger'],
    ['reports', '/reports'],
  ] as const;
  const found: string[] = [];
  const look = async (name: string) => {
    const text = await o.locator('body').innerText();
    for (const w of words) if (text.includes(w)) found.push(`${name}: ${w}`);
  };
  for (const [name, path] of screens) {
    await step(o, `r13-after-removal-${name}`, async () => {
      await o.goto(path);
      await o.waitForLoadState('networkidle');
    });
    await look(name);
  }
  await o.goto('/customers');
  const search = o.getByRole('searchbox').first();
  if (await search.count()) {
    await search.fill(words[0]!);
    await search.press('Enter');
    await o.waitForTimeout(2000);
    const rows = await o.getByRole('main').getByRole('link', { name: words[0]! }).count();
    check('a search for the removed name finds nobody', rows === 0, `${rows} found`);
  }
  check(
    'the removed details and the typed words are on no screen',
    found.length === 0,
    found.join('; ') || 'none of them',
  );
}
