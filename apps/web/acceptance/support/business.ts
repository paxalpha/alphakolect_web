import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  expect,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
  type PlaywrightWorkerArgs,
} from '@playwright/test';
import { call, signIn, type SignInAs } from '../../e2e/support/browser';
import { agentSession } from '../../e2e/support/demo';
import { API, mailedToken } from '../../e2e/support/synthetic';
import { secret } from './record';

// A business of an area's own, signed up with a unique name: nothing here reads or changes any other business, so it
// can run against a preview that holds the owner's. Everything is invented. No database access.

// Answers are read by name in scenarios; the contract's own types are the API tests' business.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = Record<string, any>;
export type Member = SignInAs & { membershipId: string; name: string };
export type Customer = { id: string; name: string; phone: string; address: string };

/** The server limits sign-ups and sign-ins per address. A refusal for that reason is waited out, not worked around. */
export async function patiently<T>(
  act: () => Promise<T>,
  limited: () => Promise<boolean> | boolean,
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await act();
    } catch (error) {
      if (attempt >= 20 || !(await limited())) throw error;
      process.stdout.write('the server is limiting attempts from this address: waiting a minute\n');
      await new Promise((resolve) => setTimeout(resolve, 60_000));
    }
  }
}

/** A signed-in page's request. Anything but success is an error naming what was refused. */
export async function api(
  page: Page,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  path: string,
  body?: unknown,
) {
  const res = await call(page, method, path, body, { idempotencyKey: randomUUID() });
  if (res.status >= 300) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as Json;
}

export async function all(page: Page, path: string) {
  const items: Json[] = [];
  let cursor: string | null = null;
  do {
    const sep = path.includes('?') ? '&' : '?';
    const res: Json = await api(page, 'GET', `${path}${sep}limit=100${cursor ? `&cursor=${cursor}` : ''}`);
    items.push(...res.items);
    cursor = res.nextCursor;
  } while (cursor);
  return items;
}

/** Signs in on the page, setting up the second factor the first time an owner does. */
export async function enter(page: Page, who: SignInAs, business: string) {
  secret(who.password);
  await patiently(
    () => signIn(page, who, business),
    () => page.getByText('Too many attempts').first().isVisible(),
  );
  secret(who.factor?.secret, ...(who.factor?.recoveryCodes ?? []));
}

export async function mailed(request: APIRequestContext, to: string, page: string) {
  const token = await mailedToken(request, to, page);
  secret(token);
  return token;
}

export type Tools = {
  browser: Browser;
  request: APIRequestContext;
  playwright: PlaywrightWorkerArgs['playwright'];
};

export async function newBusiness({ browser, request, playwright }: Tools, label: string) {
  const id = randomBytes(4).toString('hex');
  const email = (who: string) => `${who}-${id}@example.test`;
  const password = () => {
    const made = `synthetic ${randomBytes(12).toString('hex')}`;
    secret(made);
    return made;
  };
  const name = `Acceptance ${label} ${id}`;
  const owner: SignInAs = { email: email('owner'), password: password(), owner: true };

  let status = 0;
  await patiently(
    async () => {
      const res = await request.post(`${API}/v1/auth/signup`, {
        data: { email: owner.email, password: owner.password, businessName: name },
      });
      status = res.status();
      expect(status, 'sign-up').toBe(202);
    },
    () => status === 429,
  );
  const verify = await mailed(request, owner.email, 'verify-email');
  expect((await request.post(`${API}/v1/auth/email/verify`, { data: { token: verify } })).status()).toBe(204);

  const contexts: BrowserContext[] = [];
  /** A browser of its own for one person. */
  const open = async (options: Parameters<Browser['newContext']>[0] = {}) => {
    const context = await browser.newContext(options);
    contexts.push(context);
    return context.newPage();
  };
  const page = await open();
  await enter(page, owner, name);

  const branch = async (called: string) =>
    (await api(page, 'POST', '/v1/merchant/branches', { name: called })).branchId as string;
  const here = await branch('Market Branch');
  const packageId = (
    await api(page, 'POST', '/v1/merchant/packages', {
      name: 'Daily market savings',
      kind: 'flexible',
      amountMinor: '50000',
      feeRule: 'percentage',
      feeRateBp: 100,
    })
  ).packageId as string;

  const role = async (called: string, permissions: string[]) => {
    const roleId = (await api(page, 'POST', '/v1/merchant/roles', { name: called })).roleId as string;
    await api(page, 'PUT', `/v1/merchant/roles/${roleId}/permissions`, { permissions });
    return roleId;
  };

  /** Invited by the owner, then the password set from the mail. `data` is the invitation: kind, roleId, branchId. */
  const join = async (who: string, displayName: string, data: Json): Promise<Member> => {
    const person = { email: email(who), password: password() };
    await api(page, 'POST', '/v1/merchant/invitations', { email: person.email, displayName, ...data });
    const token = await mailed(request, person.email, 'set-password');
    const set = await request.post(`${API}/v1/auth/password/setup`, {
      data: { token, password: person.password },
    });
    expect(set.status()).toBe(204);
    const members = await all(page, '/v1/merchant/members');
    const membershipId = members.find((m) => m.email === person.email)!.membershipId as string;
    return { ...person, membershipId, name: displayName };
  };

  const customers: Customer[] = [];
  const customer = async (agent: Member, branchId = here): Promise<Customer> => {
    const n = customers.length + 1;
    const made = {
      name: `Invented Customer ${n} ${id}`,
      phone: `+23481${randomInt(10_000_000, 99_999_999)}`,
      address: `Stall ${n}, Invented Row ${id}`,
    };
    const created = await api(page, 'POST', '/v1/merchant/customers', {
      branchId,
      agentMembershipId: agent.membershipId,
      fullName: made.name,
      phone: made.phone,
      address: made.address,
    });
    await api(page, 'PUT', `/v1/merchant/customers/${created.customerId}/enrolment`, { packageId });
    const full = { ...made, id: created.customerId as string };
    customers.push(full);
    return full;
  };

  const sessions = new Map<string, Awaited<ReturnType<typeof agentSession>>>();
  const collect = async (
    agent: Member,
    customerId: string,
    amountMinor: string,
  ): Promise<string> => {
    let session = sessions.get(agent.membershipId);
    if (!session) {
      const context = await playwright.request.newContext();
      let limited = false;
      session = await patiently(
        async () => {
          try {
            return await agentSession(context, agent);
          } catch (error) {
            limited = String(error).includes('429');
            throw error;
          }
        },
        () => limited,
      );
      sessions.set(agent.membershipId, session);
    }
    const res = await session.collect(customerId, amountMinor, randomUUID());
    // A scenario may have ended this agent's sessions (deactivation, password reset): sign in afresh and ask again.
    if (res.status === 401) {
      sessions.delete(agent.membershipId);
      return collect(agent, customerId, amountMinor);
    }
    expect(res.collectionId, `collect: ${res.status} ${res.code}`).toBeTruthy();
    return res.collectionId!;
  };

  /** The owner's approval of collections against the cash they come to. */
  const handIn = async (agent: Member, collectionIds: string[], cashMinor: string) =>
    api(page, 'POST', '/v1/merchant/remittances', {
      agentMembershipId: agent.membershipId,
      collectionIds,
      cashMinor,
    });

  return {
    id,
    name,
    owner,
    page,
    open,
    here,
    packageId,
    customers,
    branch,
    role,
    join,
    customer,
    collect,
    handIn,
    close: () => Promise.all(contexts.map((context) => context.close())),
  };
}
export type Business = Awaited<ReturnType<typeof newBusiness>>;
