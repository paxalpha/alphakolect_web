import { randomBytes, randomUUID } from 'node:crypto';
import {
  expect,
  type APIRequestContext,
  type Browser,
  type Page,
  type PlaywrightWorkerArgs,
} from '@playwright/test';
import { signIn, type SignInAs } from '../e2e/support/browser';
import { agentSession } from '../e2e/support/demo';
import { API, mailedToken } from '../e2e/support/synthetic';
import { api, type Json } from './api';
import { watch } from './capture';

// A small business of its own for the release checks: two branches, two agents, one cashier of the first branch.
// Everything here is invented.

export type Person = SignInAs & { membershipId: string; name: string };
export type Customer = { id: string; name: string; phone: string; address: string };

export async function business(
  browser: Browser,
  request: APIRequestContext,
  playwright: PlaywrightWorkerArgs['playwright'],
) {
  const id = randomBytes(4).toString('hex');
  const email = (who: string) => `${who}-${id}@example.test`;
  const password = () => `synthetic ${randomBytes(12).toString('hex')}`;
  const name = `Release checks ${id} Cooperative`;
  const owner: SignInAs = { email: email('owner'), password: password(), owner: true };
  expect(
    (
      await request.post(`${API}/v1/auth/signup`, {
        data: { email: owner.email, password: owner.password, businessName: name },
      })
    ).status(),
  ).toBe(202);
  const verify = await mailedToken(request, owner.email, 'verify-email');
  expect((await request.post(`${API}/v1/auth/email/verify`, { data: { token: verify } })).status()).toBe(204);

  const open = async (who: string, options: Parameters<Browser['newContext']>[0] = {}) => {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    watch(page, who);
    return { context, page };
  };
  const { context: ownerContext, page: o } = await open('owner');
  await signIn(o, owner, name);

  const branch = async (label: string) =>
    (await api(o, 'POST', '/v1/merchant/branches', { name: label })).branchId as string;
  const here = await branch('Mile 12 Market Branch');
  const there = await branch('Alaba Branch');
  const packageId = (
    await api(o, 'POST', '/v1/merchant/packages', {
      name: 'Daily market savings',
      kind: 'flexible',
      amountMinor: '50000',
      feeRule: 'percentage',
      feeRateBp: 100,
    })
  ).packageId as string;
  const role = async (label: string, permissions: string[]) => {
    const roleId = (await api(o, 'POST', '/v1/merchant/roles', { name: label })).roleId as string;
    await api(o, 'PUT', `/v1/merchant/roles/${roleId}/permissions`, { permissions });
    return roleId;
  };
  const CASHIER = ['merchant.customers.read', 'merchant.savings.read', 'merchant.remittances.approve'];
  const cashierRole = await role('Branch cashier', CASHIER);
  const lookerRole = await role('Looks only', ['merchant.customers.read', 'merchant.savings.read']);

  const join = async (who: string, displayName: string, data: Json): Promise<Person> => {
    const person = { email: email(who), password: password() };
    await api(o, 'POST', '/v1/merchant/invitations', { email: person.email, displayName, ...data });
    const token = await mailedToken(request, person.email, 'set-password');
    const set = await request.post(`${API}/v1/auth/password/setup`, {
      data: { token, password: person.password },
    });
    expect(set.status()).toBe(204);
    const members = (await api(o, 'GET', '/v1/merchant/members?limit=100')).items as Json[];
    const membershipId = members.find((m) => m.email === person.email)!.membershipId as string;
    return { ...person, membershipId, name: displayName };
  };
  const cashier = await join('cashier', 'Funmilayo Cashier', {
    kind: 'staff',
    roleId: cashierRole,
    branchId: here,
  });
  // Approving cash needs a second factor; the one set up at the first sign-in is kept on this object.
  cashier.owner = true;
  const agentA = await join('agent-a', 'Adaeze First Agent', { kind: 'agent' });
  const agentB = await join('agent-b', 'Bashir Second Agent', { kind: 'agent' });

  let made = 0;
  const customer = async (agent: Person, branchId = here): Promise<Customer> => {
    made += 1;
    const c = {
      name: `Kemi Customer ${made}`,
      phone: `+23480355${String(made).padStart(5, '0')}`,
      address: `Stall ${made}, Hidden Row ${id}`,
    };
    const created = await api(o, 'POST', '/v1/merchant/customers', {
      branchId,
      agentMembershipId: agent.membershipId,
      fullName: c.name,
      phone: c.phone,
      address: c.address,
    });
    await api(o, 'PUT', `/v1/merchant/customers/${created.customerId}/enrolment`, { packageId });
    return { ...c, id: created.customerId as string };
  };

  const sessions = new Map<string, Awaited<ReturnType<typeof agentSession>>>();
  const collect = async (agent: Person, customerId: string, amountMinor: string) => {
    let session = sessions.get(agent.membershipId);
    if (!session) {
      session = await agentSession(await playwright.request.newContext(), agent);
      sessions.set(agent.membershipId, session);
    }
    const res = await session.collect(customerId, amountMinor, randomUUID());
    expect(res.collectionId, `collect: ${res.status} ${res.code}`).toBeTruthy();
    return res.collectionId!;
  };

  return {
    name,
    o,
    ownerContext,
    owner,
    open,
    here,
    there,
    packageId,
    cashierRole,
    lookerRole,
    cashier,
    agentA,
    agentB,
    CASHIER,
    customer,
    collect,
    role,
    join,
  };
}
export type Business = Awaited<ReturnType<typeof business>>;

export const naira = (minor: bigint) => `${minor / 100n}.${String(minor % 100n).padStart(2, '0')}`;

/** The hand-in screen up to the confirmation: this agent, every waiting collection, the cash they come to. */
export async function readyHandIn(page: Page, agentId: string, cashMinor: bigint) {
  await page.goto('/remittances');
  await page.getByLabel('Agent').selectOption(agentId);
  await expect(page.getByRole('checkbox').first()).toBeVisible();
  await page.getByRole('button', { name: /^Select (all|first)/ }).click();
  await page.getByLabel(/Cash counted/).fill(naira(cashMinor));
  await page.getByRole('button', { name: 'Review approval' }).click();
  await expect(page.getByRole('button', { name: 'Confirm and approve' })).toBeVisible();
}
