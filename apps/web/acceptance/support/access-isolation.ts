import { expect, type Page } from '@playwright/test';
import { call, heading, section } from '../../e2e/support/browser';
import { quote, sql } from '../../e2e/support/database';
import { all, api, enter, type Json } from './business';
import type { Cast } from './access-signin';
import type { Area } from './record';
import { address, body, routes, type Ids, type Route } from './routes';

/** Everything of a business that a change by an outsider would disturb. */
export async function snapshot(page: Page) {
  const lists = [
    '/v1/merchant/customers',
    '/v1/merchant/collections',
    '/v1/merchant/remittances',
    '/v1/merchant/members',
    '/v1/merchant/branches',
    '/v1/merchant/roles',
    '/v1/merchant/packages',
    '/v1/merchant/invitations',
    '/v1/merchant/support/tickets',
  ];
  const state: Json = {};
  // Not every list takes a page size; what is here is far less than a page.
  for (const path of lists) state[path] = (await api(page, 'GET', path)).items;
  state.accounts = (await api(page, 'GET', '/v1/merchant/ledger/accounts?includeSubaccounts=true')).items;
  return JSON.stringify(state);
}

/** One id of each kind of record the business holds. */
export async function idsOf(cast: Cast): Promise<Ids> {
  const { b, admin, customer } = cast;
  const first = async (path: string) => (await all(b.page, path))[0] ?? {};
  const accounts = (await api(b.page, 'GET', '/v1/merchant/ledger/accounts?includeSubaccounts=true'))
    .items as Json[];
  const cash = accounts.find((a) => a.code === '1200')!;
  const statement = await api(
    b.page,
    'GET',
    `/v1/merchant/ledger/accounts/${cash.accountId}/statement?from=2020-01-01&to=2099-12-31`,
  );
  const ticket = await api(b.page, 'POST', '/v1/merchant/support/tickets', {
    category: 'other',
    subject: `Invented question ${b.id}`,
    message: `About ${customer.name}`,
  });
  const invitation = await first('/v1/merchant/invitations?status=all');
  return {
    customerId: customer.id,
    membershipId: admin.membershipId,
    agentMembershipId: cast.agent.membershipId,
    branchId: b.here,
    packageId: b.packageId,
    roleId: (await first('/v1/merchant/roles')).roleId,
    accountId: cash.accountId,
    entryId: statement.items[0].entryId,
    ticketId: ticket.id ?? ticket.ticketId,
    invitationId: invitation.invitationId ?? invitation.id,
    collectionId: (await first('/v1/merchant/collections')).collectionId,
    remittanceId: (await first('/v1/merchant/remittances')).remittanceId,
  };
}

/** The page address of each record, as a person would type or be sent it. */
const pages = (ids: Ids) => [
  `/customers/${ids.customerId}`,
  `/agents/${ids.agentMembershipId}`,
  `/branches/${ids.branchId}`,
  `/roles/${ids.roleId}`,
  `/ledger/accounts/${ids.accountId}`,
  `/ledger/entries/${ids.entryId}`,
  `/support/${ids.ticketId}`,
];

const send = (page: Page, route: Route, ids: Ids) =>
  call(page, route.method, address(route.path, ids), body(route.body, ids), {
    idempotencyKey: `acceptance-${Math.random().toString(36).slice(2)}-${Date.now()}`,
  });

export async function crossBusiness(run: Area, cast: Cast, other: Cast['b'], ids: Ids, words: string[]) {
  await run.scenario(
    {
      id: 'I-01',
      title: 'Another business opens this one’s page addresses',
      start: 'the owner of a second business with the first one’s ids',
      expected: 'each page says nothing was found and shows nothing of the first business',
    },
    async (s) => {
      s.watch(other.page);
      for (const path of pages(ids)) {
        await other.page.goto(path);
        await other.page.waitForLoadState('networkidle');
        // A statement is asked for before it is read.
        const view = other.page.getByRole('button', { name: 'View statement' });
        if (await view.count()) {
          await other.page.getByLabel('From').fill('2020-01-01');
          await other.page.getByLabel('To').fill('2030-01-01');
          await view.click();
          await other.page.waitForTimeout(2000);
        }
        const text = await other.page.getByRole('main').innerText();
        const leaked = words.filter((word) => text.includes(word));
        s.check(
          leaked.length === 0 && /not found/i.test(text),
          `${path.replace(/[0-9a-f-]{36}/, '{id}')}: ${leaked.length ? `shows ${leaked.join()}` : text.replace(/\s+/g, ' ').slice(0, 80)}`,
        );
      }
      await s.shot(other.page, 'last-address');
    },
  );

  await run.scenario(
    {
      id: 'I-02',
      title: 'Another business sends this one’s ids to every route that takes one',
      start: 'the second owner, signed in',
      expected: 'no success, nothing of the first business in any answer, the first business unchanged',
    },
    async (s) => {
      const before = await snapshot(cast.b.page);
      const bad: string[] = [];
      const kinds = new Map<number, number>();
      const tried = routes.filter(
        (r) => /\{|POST|PUT|PATCH/.test(`${r.method} ${r.path}`) && /\{/.test(r.path),
      );
      for (const route of tried) {
        const answer = await send(other.page, route, ids);
        kinds.set(answer.status, (kinds.get(answer.status) ?? 0) + 1);
        const text = JSON.stringify(answer.body);
        if (answer.status < 300 || answer.status >= 500 || words.some((w) => text.includes(w)))
          bad.push(`${route.method} ${route.path} -> ${answer.status}`);
      }
      s.check(
        bad.length === 0,
        bad.join(', ') ||
          `${tried.length} requests refused: ${[...kinds].map(([k, n]) => `${n}×${k}`).join(' ')}`,
      );
      s.check((await snapshot(cast.b.page)) === before, 'the first business is unchanged');
    },
  );
}

export async function branchBound(run: Area, cast: Cast) {
  const { b, agent } = cast;
  const there = await b.branch('Second Branch');
  const near = await b.customer(agent);
  const far = await b.customer(agent, there);
  const nearCash = await b.collect(agent, near.id, '100000');
  const farCash = await b.collect(agent, far.id, '200000');
  const roleId = await b.role('Branch cashier with withdrawals', [
    'merchant.customers.read',
    'merchant.savings.read',
    'merchant.remittances.approve',
    'merchant.withdrawals.create',
  ]);
  const clerk = await b.join('branch-clerk', 'Invented Branch Clerk', {
    kind: 'staff',
    roleId,
    branchId: b.here,
  });
  clerk.owner = true; // approving and paying ask for a second factor
  const page = await b.open();
  await enter(page, clerk, b.name);
  const words = [far.name, far.phone, far.address];

  await run.scenario(
    {
      id: 'I-03',
      title: 'A branch member sees nothing of the other branch',
      start: 'a cashier of the first branch; a customer with waiting cash in the second, same agent',
      expected: 'not found by address, search or lists, on screen or by direct request',
    },
    async (s) => {
      s.watch(page);
      await page.goto(`/customers/${far.id}`);
      await expect(heading(page, 'Customer not found')).toBeVisible();
      s.check(true, 'by address: customer not found');
      await page.goto('/customers');
      await page.getByLabel('Search').fill(far.name);
      await page.getByRole('button', { name: 'Find' }).click();
      await expect(page.getByText('No customer matches this search.')).toBeVisible();
      s.check(true, 'by search: nobody');
      for (const path of ['/customers', '/collections', '/remittances', '/dashboard', '/notifications']) {
        await page.goto(path);
        await page.waitForLoadState('networkidle');
        const text = await page.locator('body').innerText();
        s.check(!words.some((w) => text.includes(w)), `${path} shows nothing of them`);
      }
      for (const route of routes.filter((r) => r.path.includes('{customerId}'))) {
        const answer = await send(page, route, { customerId: far.id });
        if (answer.status < 400 || answer.status >= 500)
          s.check(false, `${route.method} ${route.path} -> ${answer.status}`);
      }
      const cancel = await call(page, 'POST', `/v1/merchant/collections/${farCash}/cancellation`, {
        reason: 'Synthetic',
      });
      s.check(cancel.status >= 400, `cancelling their collection: ${cancel.status}`);
      s.check(true, 'every customer route with their id was tried');
    },
  );

  await run.scenario(
    {
      id: 'I-04',
      title: 'A branch member’s hand-in takes their own branch only',
      start: 'one agent with cash waiting in both branches',
      expected:
        'only the own-branch collection is listed and approved; the other is refused by direct request',
    },
    async (s) => {
      s.watch(page);
      const recorded = async () =>
        (
          await all(
            b.page,
            `/v1/merchant/collections?status=recorded&agentMembershipId=${agent.membershipId}`,
          )
        ).map((c) => c.collectionId as string);
      const direct = await call(
        page,
        'POST',
        '/v1/merchant/remittances',
        { agentMembershipId: agent.membershipId, collectionIds: [farCash], cashMinor: '200000' },
        { idempotencyKey: `acceptance-far-${Date.now()}` },
      );
      s.check(direct.status >= 400 && (await recorded()).includes(farCash), `direct: ${direct.status}`);
      await page.goto('/remittances');
      await page.getByLabel('Agent').selectOption(agent.membershipId);
      await expect(page.getByRole('checkbox').first()).toBeVisible();
      const listed = await page.getByRole('main').innerText();
      s.check(
        !words.some((w) => listed.includes(w)) && !listed.includes('2,000.00'),
        'their collection is not listed',
      );
      await page.getByRole('button', { name: /^Select (all|first)/ }).click();
      const mine = (await recorded()).filter((id) => id !== farCash);
      const total = (
        await all(b.page, `/v1/merchant/collections?status=recorded&agentMembershipId=${agent.membershipId}`)
      )
        .filter((c) => c.collectionId !== farCash)
        .reduce((sum, c) => sum + BigInt(c.amount.amountMinor), 0n);
      await page.getByLabel(/Cash counted/).fill(`${total / 100n}.${String(total % 100n).padStart(2, '0')}`);
      await page.getByRole('button', { name: 'Review approval' }).click();
      await page.getByRole('button', { name: 'Confirm and approve' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'Approved:' })).toBeVisible();
      await s.shot(page, 'approved');
      const left = await recorded();
      s.check(
        !left.includes(nearCash) && left.includes(farCash),
        `${mine.length} own collections approved, the other branch’s still waits`,
      );
      s.money('cash approved', '0', total);
    },
  );

  await run.scenario(
    {
      id: 'I-05',
      title: 'The other branch’s removed customer who is still owed money',
      start:
        'removal repeated by the recovery function over money still there (a restore cannot be made on screen)',
      expected: 'the branch member sees no such customer and can pay nothing; the owner sees the money owed',
    },
    async (s) => {
      s.watch(page);
      sql(`SELECT customers.repeat_anonymisation(${quote(far.id)});`);
      await page.goto(`/customers/${far.id}`);
      await expect(heading(page, 'Customer not found')).toBeVisible();
      const paid = await call(
        page,
        'POST',
        `/v1/merchant/customers/${far.id}/settlement/payouts`,
        { wallet: 'savings', amountMinor: '100', payment: 'paid_now' },
        { idempotencyKey: `acceptance-pay-${Date.now()}` },
      );
      s.check(paid.status === 404, `payout by the other branch: ${paid.status}`);
      const ask = await call(page, 'GET', `/v1/merchant/customers/${far.id}/settlement`);
      s.check(ask.status === 404, `asking what is owed: ${ask.status}`);
      await b.page.goto(`/customers/${far.id}`);
      await expect(section(b.page, 'Money still owed')).toBeVisible();
      s.check(true, 'the owner sees it');
      // Settled by the owner on screen, so that nothing is left owed at the end.
      await b.page.goto('/remittances');
      await b.page.getByLabel('Agent').selectOption(agent.membershipId);
      await b.page.getByRole('button', { name: /^Select (all|first)/ }).click();
      await b.page.getByLabel(/Cash counted/).fill('2000');
      await b.page.getByRole('button', { name: 'Review approval' }).click();
      await b.page.getByRole('button', { name: 'Confirm and approve' }).click();
      await expect(b.page.getByRole('status').filter({ hasText: 'Approved:' })).toBeVisible();
      await b.page.goto(`/customers/${far.id}`);
      const owed = section(b.page, 'Money still owed');
      await owed.getByLabel('Payout amount (NGN)').fill('1980');
      await owed.getByRole('radio', { name: 'Not paid: pay it now' }).check();
      await owed.getByRole('button', { name: 'Review payout' }).click();
      await owed
        .getByRole('group', { name: 'Record this payout' })
        .getByRole('button', { name: 'Record this payout' })
        .click();
      await expect(owed).toHaveCount(0);
      s.money('owed to the removed customer', '198000', '0');
      s.check(true, 'the owner approved and paid it on screen');
    },
  );
}
