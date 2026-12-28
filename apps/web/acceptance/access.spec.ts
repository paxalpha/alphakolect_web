import { expect, test } from '@playwright/test';
import { branchBound, crossBusiness, idsOf } from './support/access-isolation';
import { removal } from './support/access-privacy';
import { restrictedRoles } from './support/access-roles';
import { signInScenarios, type Cast } from './support/access-signin';
import { api, newBusiness, type Json } from './support/business';
import { PROVEN } from './support/access-proven';
import { reconcile } from './support/reconcile';
import { area } from './support/record';

// Access, isolation and privacy. Two businesses of its own; one signs in as people and tries what they may not.

test('access, isolation and privacy', async ({ browser, request, playwright }) => {
  const run = area('access');
  run.file('proven-elsewhere.md', PROVEN);
  const tools = { browser, request, playwright };
  const b = await newBusiness(tools, 'access');
  const agent = await b.join('agent', 'Adaeze Agent', { kind: 'agent' });
  const catalog = (await api(b.page, 'GET', '/v1/merchant/permissions')).items as Json[];
  const everything = catalog.filter((p) => p.grantable).map((p) => p.permission as string);
  const roleId = await b.role('Administrator', everything);
  const admin = await b.join('admin', 'Invented Administrator', { kind: 'staff', roleId });
  admin.owner = true; // holds permissions that ask for a second factor
  const cashierRole = await b.role('Till', [
    'merchant.customers.read',
    'merchant.savings.read',
    'merchant.remittances.approve',
  ]);
  const cashier = await b.join('cashier', 'Invented Cashier', { kind: 'staff', roleId: cashierRole });
  cashier.owner = true;
  const customer = await b.customer(agent);
  await b.handIn(agent, [await b.collect(agent, customer.id, '150000')], '150000');
  await b.collect(agent, customer.id, '50000');
  const cast: Cast = { b, admin, cashier, agent, customer };
  const other = await newBusiness(tools, 'access-other');

  // A part that cannot run is a fault of its own, and does not hide the parts after it.
  const part = async (id: string, title: string, go: () => Promise<void>) => {
    try {
      await go();
    } catch (error) {
      await run.scenario({ id, title, start: 'setting up the part', expected: 'the part runs' }, () => {
        throw error;
      });
    }
  };
  await part('X-signin', 'Sign-in scenarios', () => signInScenarios(run, cast, request));
  await part('X-isolation', 'Isolation scenarios', async () => {
    const ids = await idsOf(cast);
    const words = [
      customer.name,
      customer.phone,
      b.name,
      b.owner.email,
      agent.email,
      `Invented question ${b.id}`,
    ];
    await crossBusiness(run, cast, other, ids, words);
    await restrictedRoles(run, cast, ids);
  });
  await part('X-branch', 'Branch scenarios', () => branchBound(run, cast));
  await part('X-privacy', 'Removal scenarios', () => removal(run, cast));

  await reconcile(run, b, 'Z-01');
  await reconcile(run, other, 'Z-02');
  await b.close();
  await other.close();
  expect(run.faults()).toEqual([]);
});
