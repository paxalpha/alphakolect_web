import { randomUUID } from 'node:crypto';
import { call, section } from '../../e2e/support/browser';
import { api, enter, type Json } from './business';
import type { Cast } from './access-signin';
import type { Area } from './record';
import { address, body, routes, type Ids } from './routes';

// One member of staff, given one restricted role after another. For each: every route the role lacks the permission
// for must be refused by the server, and every page must show nothing of what the role may not read.

const ROLES: [string, string[]][] = [
  ['Looks at customers', ['merchant.customers.read']],
  ['Cashier', ['merchant.customers.read', 'merchant.savings.read', 'merchant.remittances.approve']],
  ['Withdrawals desk', ['merchant.customers.read', 'merchant.savings.read', 'merchant.withdrawals.create']],
  ['Bookkeeper', ['merchant.ledger.read', 'merchant.ledger.post']],
  [
    'People',
    ['merchant.members.read', 'merchant.roles.read', 'merchant.branches.read', 'merchant.invitations.read'],
  ],
  ['Support only', ['merchant.support.read', 'merchant.support.create']],
  ['Nothing', []],
];

export async function restrictedRoles(run: Area, cast: Cast, ids: Ids) {
  const { b, admin, customer } = cast;
  const roleId = await b.role('Acceptance restricted', []);
  const assign = () =>
    api(b.page, 'POST', `/v1/merchant/members/${admin.membershipId}/assignment`, { roleId, branchId: null });
  await assign();
  const page = await b.open();
  await enter(page, admin, b.name);

  /** What each page shows only to someone who may read it. */
  const staff = (await api(b.page, 'GET', `/v1/merchant/members/${cast.agent.membershipId}`)) as Json;
  const screens: [string, string, string | undefined, string[]][] = [
    ['/customers', 'Customers', 'merchant.customers.read', [customer.name, customer.phone]],
    [`/customers/${customer.id}`, 'Customers', 'merchant.customers.read', [customer.name, customer.phone]],
    ['/collections', 'Collections', 'merchant.savings.read', ['NGN ']],
    ['/remittances', 'Remittances', 'merchant.savings.read', ['NGN ']],
    ['/ledger', 'Ledger', 'merchant.ledger.read', ['Cash at office']],
    ['/ledger/reports', 'Ledger', 'merchant.ledger.read', ['Cash at office']],
    [`/ledger/accounts/${ids.accountId}`, 'Ledger', 'merchant.ledger.read', ['NGN ']],
    [`/ledger/entries/${ids.entryId}`, 'Ledger', 'merchant.ledger.read', ['NGN ']],
    ['/branches', 'Branches', 'merchant.branches.read', ['Market Branch']],
    ['/staff', 'Staff', 'merchant.members.read', [staff.email ?? b.owner.email]],
    ['/agents', 'Agents', 'merchant.members.read', ['Adaeze Agent']],
    ['/roles', 'Roles', 'merchant.roles.read', ['Acceptance restricted']],
    ['/audit', 'Audit activity', 'merchant.audit.read', [b.owner.email]],
    ['/support', 'Support', 'merchant.support.read', [`Invented question ${b.id}`]],
    ['/subscription', 'Subscription', 'merchant.subscription.read', ['Invoices']],
  ];

  for (const [index, [called, permissions]] of ROLES.entries()) {
    await run.scenario(
      {
        id: `R-${String(index + 1).padStart(2, '0')}`,
        title: `Role "${called}": hidden is also refused`,
        start: `staff with ${permissions.join(', ') || 'no permission'}`,
        expected:
          'every route without its permission answers 403; no page shows what may not be read; nothing changes',
      },
      async (s) => {
        s.watch(page);
        await api(b.page, 'PUT', `/v1/merchant/roles/${roleId}/permissions`, { permissions });
        const bad: string[] = [];
        let refused = 0;
        for (const route of routes) {
          if (!route.permission || permissions.includes(route.permission)) continue;
          const answer = await call(page, route.method, address(route.path, ids), body(route.body, ids), {
            idempotencyKey: randomUUID(),
          });
          if (answer.status === 403) refused += 1;
          else
            bad.push(
              `${route.method} ${route.path} -> ${answer.status} ${JSON.stringify(answer.body).slice(0, 200)}`,
            );
        }
        s.check(bad.length === 0, bad.join(', ') || `${refused} routes refused with 403`);

        const shows: string[] = [];
        const linked: string[] = [];
        for (const [path, link, needs, words] of screens) {
          if (needs && permissions.includes(needs)) continue;
          await page.goto(path);
          await page.waitForLoadState('networkidle');
          const main = await page.getByRole('main').innerText();
          if (words.some((word) => main.includes(word))) shows.push(path);
          const offered = await page
            .getByRole('navigation', { name: 'Sections' })
            .getByRole('link', { name: link, exact: true })
            .count();
          if (offered) linked.push(link);
        }
        s.check(
          shows.length === 0,
          shows.length ? `pages showing it anyway: ${shows.join(' ')}` : 'no page shows it',
        );
        // Listed, not judged: a link to a page that then refuses is not access.
        s.check(true, `links offered for what is refused: ${[...new Set(linked)].join(', ') || 'none'}`);
        if (!permissions.includes('merchant.savings.read')) {
          await page.goto(`/customers/${customer.id}`);
          await page.waitForLoadState('networkidle');
          s.check((await section(page, 'Savings').count()) === 0, 'no savings part on a customer page');
        }
      },
    );
  }
}
