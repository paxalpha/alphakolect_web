// @vitest-environment jsdom
import { createApiClient } from '@alphakolect/contracts/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SignedIn } from '../src/session/signed-in';
import { Setup } from '../src/setup/setup-page';

type Answer = { status: number; body?: unknown };
const server = vi.hoisted(() => ({
  routes: {} as Record<string, () => Answer>,
  sent: [] as Array<{ call: string; body: unknown }>,
}));

vi.mock('../src/api/client', () => ({
  api: () =>
    createApiClient({
      baseUrl: 'http://web.test',
      fetch: async (request: Request) => {
        const call = `${request.method} ${new URL(request.url).pathname}`;
        const text = await request.text();
        server.sent.push({ call, body: text ? JSON.parse(text) : undefined });
        const answer = server.routes[call]?.() ?? { status: 403, body: { error: { code: 'FORBIDDEN' } } };
        return new Response(answer.body === undefined ? null : JSON.stringify(answer.body), {
          status: answer.status,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    }),
}));

const ok =
  (body: unknown, status = 200) =>
  () => ({ status, body });
const refuse = (status: number, code: string) =>
  ok({ error: { code, message: 'server words', requestId: 'r-1' } }, status);
const page = (items: unknown[]) => ok({ items, nextCursor: null });
const naira = (amountMinor: string) => ({ amountMinor, currency: 'NGN' });

const OWNER = [
  'merchant.branches.read',
  'merchant.branches.manage',
  'merchant.savings.read',
  'merchant.packages.manage',
  'merchant.roles.read',
  'merchant.roles.manage',
  'merchant.invitations.read',
  'merchant.invitations.manage',
];

function show(
  permissions: string[],
  routes: Record<string, () => Answer>,
  under: React.ReactNode = <Setup />,
) {
  server.routes = {
    'GET /v1/merchant/membership': ok({
      kind: 'owner',
      branchId: null,
      merchant: { name: 'Synthetic A' },
      permissions,
    }),
    'GET /v1/merchant/branches': page([]),
    'GET /v1/merchant/packages': page([]),
    'GET /v1/merchant/roles': page([]),
    'GET /v1/merchant/invitations': page([]),
    'GET /v1/merchant/permissions': ok({
      items: [
        { permission: 'merchant.customers.read', description: 'See customers', grantable: true },
        { permission: 'merchant.customers.manage', description: 'Add and change customers', grantable: true },
        { permission: 'merchant.owner.only', description: 'Only an owner', grantable: false },
      ],
    }),
    ...routes,
  };
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SignedIn go={vi.fn()}>{under}</SignedIn>
    </QueryClientProvider>,
  );
}

const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const calls = (call: string) => server.sent.filter((sent) => sent.call === call);

afterEach(() => {
  cleanup();
  server.sent.length = 0;
});

describe('what the set-up page offers', () => {
  it('offers each section and form only to what the person may do', async () => {
    show(['merchant.branches.read'], {});
    await screen.findByRole('heading', { name: 'Set up the business' });
    expect(screen.getByRole('region', { name: 'Branches' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Savings packages' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Roles' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Invitations' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add the branch' })).toBeNull();
  });

  it('is linked from the menu only for whoever may change something on it', async () => {
    show(['merchant.customers.read'], {}, <p>home</p>);
    await screen.findByText('home');
    expect(screen.queryByRole('link', { name: 'Set up' })).toBeNull();
    cleanup();
    show(['merchant.roles.manage'], {}, <p>home</p>);
    expect(await screen.findByRole('link', { name: 'Set up' })).toBeTruthy();
  });
});

describe('branches', () => {
  it('adds one and says so', async () => {
    show(OWNER, {
      'POST /v1/merchant/branches': ok({ branchId: 'b-1', name: 'Ikeja', status: 'active' }, 201),
    });
    await screen.findByText(/No branch yet/);
    type('Name of a new branch', ' Ikeja ');
    press('Add the branch');
    expect(await screen.findByText('Branch Ikeja added.')).toBeTruthy();
    expect(calls('POST /v1/merchant/branches').map((sent) => sent.body)).toEqual([{ name: 'Ikeja' }]);
  });

  it('sends nothing without a name, and says why a name was refused', async () => {
    show(OWNER, { 'POST /v1/merchant/branches': refuse(409, 'NAME_TAKEN') });
    await screen.findByText(/No branch yet/);
    press('Add the branch');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Enter the name/);
    expect(calls('POST /v1/merchant/branches')).toHaveLength(0);
    type('Name of a new branch', 'Ikeja');
    press('Add the branch');
    await vi.waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/already used/));
  });
});

describe('savings packages', () => {
  const made = ok(
    {
      packageId: 'p-1',
      name: 'Daily',
      kind: 'flexible',
      amount: naira('50000'),
      feeRule: 'percentage',
      feeRateBp: 150,
    },
    201,
  );

  it('adds one with a percentage fee chosen from the list', async () => {
    show(OWNER, { 'POST /v1/merchant/packages': made });
    await screen.findByText('No savings packages yet.');
    type('Name of a new package', 'Daily');
    type(/Amount, or minimum/, '500');
    type('The fee is', 'percentage');
    type('Fee rate', '150');
    press('Add the package');
    expect(await screen.findByText(/Package Daily added/)).toBeTruthy();
    expect(calls('POST /v1/merchant/packages').map((sent) => sent.body)).toEqual([
      { name: 'Daily', kind: 'flexible', amountMinor: '50000', feeRule: 'percentage', feeRateBp: 150 },
    ]);
  });

  it('adds one whose fee is the first contribution, with no rate', async () => {
    show(OWNER, {
      'POST /v1/merchant/packages': ok(
        {
          packageId: 'p-2',
          name: 'Weekly',
          kind: 'fixed',
          amount: naira('150050'),
          feeRule: 'first_contribution',
          feeRateBp: null,
        },
        201,
      ),
    });
    await screen.findByText('No savings packages yet.');
    type('Name of a new package', 'Weekly');
    type('Kind', 'fixed');
    type(/Amount, or minimum/, '1,500.50');
    press('Add the package');
    await screen.findByText(/Package Weekly added/);
    expect(calls('POST /v1/merchant/packages').map((sent) => sent.body)).toEqual([
      { name: 'Weekly', kind: 'fixed', amountMinor: '150050', feeRule: 'first_contribution' },
    ]);
  });

  it('sends nothing for an amount it cannot read exactly', async () => {
    show(OWNER, { 'POST /v1/merchant/packages': made });
    await screen.findByText('No savings packages yet.');
    type('Name of a new package', 'Daily');
    type(/Amount, or minimum/, '1.500,50');
    press('Add the package');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Enter an amount/);
    expect(calls('POST /v1/merchant/packages')).toHaveLength(0);
  });

  it('shows the fee of each package in words', async () => {
    show(OWNER, {
      'GET /v1/merchant/packages': page([
        {
          packageId: 'p-1',
          name: 'Daily',
          kind: 'flexible',
          amount: naira('50000'),
          feeRule: 'percentage',
          feeRateBp: 100,
          status: 'active',
        },
        {
          packageId: 'p-2',
          name: 'Old',
          kind: 'fixed',
          amount: naira('100000'),
          feeRule: 'first_contribution',
          feeRateBp: null,
          status: 'archived',
        },
      ]),
    });
    expect(await screen.findByText('1% of each collection')).toBeTruthy();
    expect(screen.getByText('First contribution of each cycle')).toBeTruthy();
    expect(screen.getByText('NGN 500.00 (any amount from the minimum)')).toBeTruthy();
  });
});

describe('roles', () => {
  const role = { roleId: 'r-1', name: 'Clerk', status: 'active', permissions: [] };

  it('creates a role, then sets what it may do, offering only what the server says may be granted', async () => {
    show(OWNER, {
      'POST /v1/merchant/roles': ok(role, 201),
      'PUT /v1/merchant/roles/r-1/permissions': ok(role),
    });
    await screen.findByLabelText('See customers');
    expect(screen.queryByLabelText('Only an owner')).toBeNull();
    type('Name of a new role', 'Clerk');
    fireEvent.click(screen.getByLabelText('See customers'));
    press('Add the role');
    expect(await screen.findByText('Role Clerk added.')).toBeTruthy();
    expect(calls('POST /v1/merchant/roles').map((sent) => sent.body)).toEqual([{ name: 'Clerk' }]);
    expect(calls('PUT /v1/merchant/roles/r-1/permissions').map((sent) => sent.body)).toEqual([
      { permissions: ['merchant.customers.read'] },
    ]);
  });

  it('says that the role exists when its permissions were not saved', async () => {
    show(OWNER, {
      'POST /v1/merchant/roles': ok(role, 201),
      'PUT /v1/merchant/roles/r-1/permissions': refuse(403, 'FORBIDDEN'),
    });
    await screen.findByLabelText('See customers');
    type('Name of a new role', 'Clerk');
    fireEvent.click(screen.getByLabelText('See customers'));
    press('Add the role');
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /created, but what it may do was not saved/,
    );
  });

  it('sends nothing without a name or a permission', async () => {
    show(OWNER, {});
    await screen.findByLabelText('See customers');
    press('Add the role');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Enter the name/);
    type('Name of a new role', 'Clerk');
    press('Add the role');
    await vi.waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/at least one thing/));
    expect(calls('POST /v1/merchant/roles')).toHaveLength(0);
  });
});

describe('invitations', () => {
  const roles = page([{ roleId: 'r-1', name: 'Clerk', status: 'active', permissions: [] }]);
  const invited = ok({ invitationId: 'i-1' }, 201);

  it('invites staff with a role, and says an email was sent', async () => {
    show(OWNER, { 'GET /v1/merchant/roles': roles, 'POST /v1/merchant/invitations': invited });
    await screen.findByRole('option', { name: 'Clerk' });
    type('Name of the person to invite', 'Ada Clerk');
    type('Email address of the person to invite', 'clerk@example.test');
    press('Send the invitation');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Choose the role/);
    type('Role', 'r-1');
    press('Send the invitation');
    expect(await screen.findByText(/An invitation was emailed to clerk@example.test/)).toBeTruthy();
    expect(calls('POST /v1/merchant/invitations').map((sent) => sent.body)).toEqual([
      { email: 'clerk@example.test', displayName: 'Ada Clerk', kind: 'staff', roleId: 'r-1' },
    ]);
  });

  it('invites an agent without a role', async () => {
    show(OWNER, { 'GET /v1/merchant/roles': roles, 'POST /v1/merchant/invitations': invited });
    await screen.findByRole('option', { name: 'Clerk' });
    type('Name of the person to invite', 'Ben Agent');
    type('Email address of the person to invite', 'agent@example.test');
    type('They join as', 'agent');
    expect(screen.queryByLabelText('Role')).toBeNull();
    press('Send the invitation');
    await screen.findByText(/An invitation was emailed to agent@example.test/);
    expect(calls('POST /v1/merchant/invitations').map((sent) => sent.body)).toEqual([
      { email: 'agent@example.test', displayName: 'Ben Agent', kind: 'agent' },
    ]);
  });

  it('lists the invitations with their state', async () => {
    show(OWNER, {
      'GET /v1/merchant/roles': roles,
      'GET /v1/merchant/invitations': page([
        {
          invitationId: 'i-1',
          email: 'a@example.test',
          kind: 'staff',
          roleId: 'r-1',
          branchId: null,
          status: 'pending',
        },
        {
          invitationId: 'i-2',
          email: 'b@example.test',
          kind: 'agent',
          roleId: null,
          branchId: null,
          status: 'accepted',
        },
      ]),
    });
    expect(await screen.findByText('a@example.test')).toBeTruthy();
    expect(screen.getByText('Waiting')).toBeTruthy();
    expect(screen.getByText('Joined')).toBeTruthy();
  });
});
