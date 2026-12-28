// @vitest-environment jsdom
import { KEPT_WHEN_RESTRICTED, PERMISSIONS } from '@alphakolect/contracts';
import { createApiClient } from '@alphakolect/contracts/client';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppQueryClient } from '../src/api/query-client';
import { CollectionList } from '../src/collections/collection-list';
import { Remittances } from '../src/collections/remittance';
import { CustomerCreate } from '../src/customers/customer-create';
import { CustomerDetail } from '../src/customers/customer-detail';
import { Today } from '../src/dashboard/today';
import { CustomerList } from '../src/customers/customer-list';
import { UndoRequests } from '../src/savings/reversal';
import { Enrolment } from '../src/savings/enrolment';
import { OpeningBalances } from '../src/savings/opening-balances';
import { SavingsMove } from '../src/savings/savings-move';
import { Movements, SavingsSummary } from '../src/savings/savings-view';
import { Settlement } from '../src/savings/settlement';
import { keptWhenRestricted, SignedIn } from '../src/session/signed-in';

type Answer = { status: number; body?: unknown } | 'unreachable' | 'silent';
const server = vi.hoisted(() => ({
  routes: {} as Record<string, (url?: URL) => Answer>,
  sent: [] as Array<{ call: string; body: unknown; key: string | null }>,
}));

vi.mock('../src/api/client', () => ({
  api: () =>
    createApiClient({
      baseUrl: 'http://web.test',
      fetch: async (request: Request) => {
        const call = `${request.method} ${new URL(request.url).pathname}`;
        const text = await request.text();
        const key = request.headers.get('Idempotency-Key');
        server.sent.push({ call, body: text ? JSON.parse(text) : undefined, key });
        const answer = server.routes[call]?.(new URL(request.url)) ?? {
          status: 403,
          body: { error: { code: 'FORBIDDEN' } },
        };
        if (answer === 'unreachable') throw new TypeError('network');
        if (answer === 'silent') return new Promise<Response>(() => undefined);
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
  ok({ error: { code, message: 'server words', requestId: 'req-9' } }, status);
const page = (items: unknown[]) => ok({ items, nextCursor: null });
const naira = (amountMinor: string) => ({ amountMinor, currency: 'NGN' });

const customer = {
  customerId: 'c-1',
  fullName: 'Synthetic Ada',
  phone: '+2348000000001',
  status: 'active',
};

let cache: QueryClient;
function show(under: React.ReactNode, routes: Record<string, (url?: URL) => Answer>) {
  server.routes = {
    'GET /v1/merchant/membership': ok({
      kind: 'owner',
      branchId: null,
      merchant: { name: 'Synthetic A' },
      permissions: [
        'merchant.customers.manage',
        'merchant.remittances.approve',
        'merchant.packages.manage',
        'merchant.savings.read',
      ],
    }),
    'GET /v1/merchant/savings/reversal-requests': ok({ items: [] }),
    ...routes,
  };
  cache = new AppQueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cache}>
      <SignedIn go={vi.fn()}>{under}</SignedIn>
    </QueryClientProvider>,
  );
}

const calls = (call: string) => server.sent.filter((sent) => sent.call === call);
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

afterEach(() => {
  cleanup();
  server.sent.length = 0;
});

describe('a branch-limited person without member or branch permissions', () => {
  const teller = ok({
    kind: 'staff',
    branchId: 'b-1',
    merchant: { name: 'Synthetic A' },
    permissions: ['merchant.savings.read', 'merchant.remittances.approve'],
  });
  const handIn = {
    remittanceId: 'r-1',
    agentMembershipId: 'agent-000001',
    cash: naira('150050'),
    feeTotal: naira('0'),
    collectionCount: 1,
    createdAt: '2026-12-05T10:00:00.000Z',
  };
  const routes = (mine: () => Answer) => ({
    'GET /v1/merchant/membership': teller,
    'GET /v1/merchant/collections': page([]),
    'GET /v1/merchant/remittances': page([handIn]),
    'GET /v1/merchant/my-branch': mine,
  });

  it('names the agents of their own branch', async () => {
    const agent = { membershipId: 'agent-000001', displayName: 'Synthetic Bem', email: 'bem@example.test' };
    show(<Remittances />, routes(ok({ branchId: 'b-1', name: 'North', agents: [agent] })));
    expect(await screen.findByRole('cell', { name: 'Synthetic Bem' })).toBeTruthy();
  });

  it('names nobody once the API refuses it', async () => {
    show(<Remittances />, routes(refuse(403, 'FORBIDDEN')));
    expect(await screen.findByRole('cell', { name: 'Agent …000001' })).toBeTruthy();
  });
});

describe('a long list', () => {
  const owner = (permissions: string[]) =>
    ok({ kind: 'owner', branchId: null, merchant: { name: 'Synthetic A' }, permissions });

  it('is not walked by the dashboard, which asks for one page', async () => {
    show(<Today />, {
      'GET /v1/merchant/membership': owner(['merchant.savings.read']),
      'GET /v1/merchant/collections': ok({ items: Array(100).fill({}), nextCursor: 'more' }),
    });
    expect(await screen.findByRole('link', { name: 'Awaiting approval: 100 or more' })).toBeTruthy();
    expect(calls('GET /v1/merchant/collections')).toHaveLength(1);
  });

  it('offers an agent from past the first page of members when a customer is added', async () => {
    const agent = (membershipId: string, displayName: string) => ({
      membershipId,
      displayName,
      email: `${membershipId}@example.test`,
      kind: 'agent',
      status: 'active',
    });
    show(<CustomerCreate go={vi.fn()} />, {
      'GET /v1/merchant/membership': owner(['merchant.members.read']),
      'GET /v1/merchant/branches': ok({ items: [{ branchId: 'b-1', name: 'North', status: 'active' }] }),
      'GET /v1/merchant/members': (url) => ({
        status: 200,
        body: url?.searchParams.get('cursor')
          ? { items: [agent('a-101', 'Synthetic Last')], nextCursor: null }
          : { items: [agent('a-1', 'Synthetic First')], nextCursor: 'next' },
      }),
    });
    expect(await screen.findByRole('option', { name: 'Synthetic Last' })).toBeTruthy();
  });
});

describe('customers', () => {
  it('lists them', async () => {
    show(<CustomerList />, { 'GET /v1/merchant/customers': page([customer]) });
    expect(await screen.findByRole('link', { name: 'Synthetic Ada' })).toBeTruthy();
  });

  it('says when there are none', async () => {
    show(<CustomerList />, { 'GET /v1/merchant/customers': page([]) });
    expect(await screen.findByText('No customers yet.')).toBeTruthy();
  });

  it('shows a failure with its reference and offers to try again', async () => {
    show(<CustomerList />, { 'GET /v1/merchant/customers': refuse(500, 'INTERNAL_ERROR') });
    expect((await screen.findByRole('alert')).textContent).toMatch(/req-9/);
    expect(screen.queryByText('server words')).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  const branches = {
    'GET /v1/merchant/branches': page([{ branchId: 'b-1', name: 'Main', status: 'active' }]),
  };

  async function fill() {
    await screen.findByLabelText('Full name');
    type('Full name', ' Synthetic Ada ');
    type('Phone', '+2348000000001');
  }

  it('creates one with what was typed and opens it', async () => {
    const go = vi.fn();
    show(<CustomerCreate go={go} />, {
      ...branches,
      'POST /v1/merchant/customers': ok(customer, 201),
    });
    await fill();
    press('Save customer');
    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/customers/c-1'));
    expect(calls('POST /v1/merchant/customers')[0]!.body).toEqual({
      branchId: 'b-1',
      fullName: 'Synthetic Ada',
      phone: '+2348000000001',
    });
  });

  it('sends the email and nickname when given', async () => {
    show(<CustomerCreate go={vi.fn()} />, { ...branches, 'POST /v1/merchant/customers': ok(customer, 201) });
    await fill();
    type('Email (optional)', 'ada@example.test');
    type('Nickname (optional)', 'Ada');
    press('Save customer');
    await vi.waitFor(() => expect(calls('POST /v1/merchant/customers')).toHaveLength(1));
    expect(calls('POST /v1/merchant/customers')[0]!.body).toMatchObject({
      email: 'ada@example.test',
      nickname: 'Ada',
    });
  });

  it('says what to ask for when the branches are refused', async () => {
    show(<CustomerCreate go={vi.fn()} />, { 'GET /v1/merchant/branches': refuse(403, 'FORBIDDEN') });
    expect((await screen.findByRole('alert')).textContent).toMatch(/branch read permission/);
  });

  it('sends nothing while a required field is empty', async () => {
    show(<CustomerCreate go={vi.fn()} />, branches);
    await screen.findByLabelText('Full name');
    press('Save customer');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Enter the name/);
    expect(calls('POST /v1/merchant/customers')).toHaveLength(0);
  });

  it.each([
    [refuse(409, 'PHONE_TAKEN'), /already has this phone number/],
    [refuse(401, 'UNAUTHENTICATED'), /Nothing was saved: your session had run out/],
    [() => 'unreachable' as const, /may or may not have been saved/],
  ])('says why it was not saved', async (answer, words) => {
    show(<CustomerCreate go={vi.fn()} />, { ...branches, 'POST /v1/merchant/customers': answer });
    await fill();
    press('Save customer');
    expect((await screen.findByRole('alert')).textContent).toMatch(words);
  });

  it('says that a branch is needed first', async () => {
    show(<CustomerCreate go={vi.fn()} />, { 'GET /v1/merchant/branches': page([]) });
    expect(await screen.findByText(/No branch exists yet/)).toBeTruthy();
  });
});

describe('savings', () => {
  it('shows the server’s figures apart from each other', async () => {
    show(<SavingsSummary customerId="c-1" />, {
      'GET /v1/merchant/customers/c-1/savings': ok({
        packageId: null,
        nextPackageId: null,
        cycle: null,
        savings: naira('150000'),
        targetSavings: naira('0'),
        awaitingConfirmation: naira('50000'),
      }),
    });
    expect(await screen.findByText('NGN 1,500.00')).toBeTruthy();
    expect(screen.getByText('NGN 500.00')).toBeTruthy();
    expect(screen.getByText('Not enrolled')).toBeTruthy();
  });

  it('enrols on the chosen package and says when it applies', async () => {
    show(<Enrolment customerId="c-1" />, {
      'GET /v1/merchant/packages': ok({
        items: [{ packageId: 'p-1', name: 'Daily', kind: 'fixed', amount: naira('50000'), status: 'active' }],
      }),
      'PUT /v1/merchant/customers/c-1/enrolment': ok({ effective: 'next_cycle' }),
    });
    await screen.findByLabelText('Savings package');
    press('Enrol');
    expect(await screen.findByText(/applies from the next cycle/)).toBeTruthy();
    expect(calls('PUT /v1/merchant/customers/c-1/enrolment')[0]!.body).toEqual({ packageId: 'p-1' });
  });
});

describe('a reload that gets no answer', () => {
  const failing = refuse(500, 'INTERNAL_ERROR');
  const reload = () => act(() => cache.invalidateQueries());
  const outOfDate = () => screen.queryAllByText(/could not be reloaded, so they may be out of date/);
  const savings = ok({
    packageId: null,
    nextPackageId: null,
    cycle: null,
    savings: naira('150000'),
    targetSavings: naira('0'),
    awaitingConfirmation: naira('0'),
  });

  it('keeps the balance and says it may be out of date, until Try again gets it', async () => {
    show(<SavingsSummary customerId="c-1" />, { 'GET /v1/merchant/customers/c-1/savings': savings });
    expect(await screen.findByText('NGN 1,500.00')).toBeTruthy();
    expect(outOfDate()).toHaveLength(0);
    server.routes['GET /v1/merchant/customers/c-1/savings'] = failing;
    await reload();
    await vi.waitFor(() => expect(outOfDate()).toHaveLength(1));
    expect(screen.getByText('NGN 1,500.00')).toBeTruthy();
    server.routes['GET /v1/merchant/customers/c-1/savings'] = savings;
    press('Try again');
    await vi.waitFor(() => expect(outOfDate()).toHaveLength(0));
  });

  it('shows the balance, then the money that moved, and keeps deactivating and removing to the end', async () => {
    show(<CustomerDetail customerId="c-1" />, {
      'GET /v1/merchant/membership': ok({
        kind: 'owner',
        branchId: null,
        merchant: { name: 'Synthetic A' },
        permissions: ['customers.read', 'customers.manage', 'customers.anonymise', 'savings.read'].map(
          (name) => `merchant.${name}`,
        ),
      }),
      'GET /v1/merchant/customers/c-1': ok({
        ...customer,
        address: 'Invented Row',
        email: null,
        branchId: 'b-1',
        agentMembershipId: null,
        createdAt: '2026-12-01T09:00:00.000Z',
        updatedAt: '2026-12-01T09:00:00.000Z',
      }),
      'GET /v1/merchant/customers/c-1/savings': savings,
    });
    await screen.findByRole('heading', { name: 'Customer lifecycle' });
    const order = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
    expect(order.slice(0, 3)).toEqual(['Savings', 'Collections', 'Withdrawals and moves']);
    expect(order.at(-1)).toBe('Customer lifecycle');
  });

  it('keeps an unanswered withdrawal, and retries it under the same key', async () => {
    const post = 'POST /v1/merchant/customers/c-1/withdrawals';
    show(<CustomerDetail customerId="c-1" />, {
      'GET /v1/merchant/membership': ok({
        kind: 'owner',
        branchId: null,
        merchant: { name: 'Synthetic A' },
        permissions: ['merchant.customers.read', 'merchant.savings.read', 'merchant.withdrawals.create'],
      }),
      'GET /v1/merchant/customers/c-1': ok({
        ...customer,
        address: 'Invented Row',
        email: null,
        branchId: 'b-1',
        agentMembershipId: 'agent-000001',
        createdAt: '2026-12-01T09:00:00.000Z',
        updatedAt: '2026-12-01T09:00:00.000Z',
      }),
      'GET /v1/merchant/customers/c-1/savings': savings,
      [post]: failing,
    });
    fireEvent.change(await screen.findByLabelText('Movement amount (NGN)'), { target: { value: '100' } });
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'savings' } });
    await vi.waitFor(() =>
      expect(screen.getByRole('button', { name: 'Review movement' }).closest('fieldset')!.disabled).toBe(
        false,
      ),
    );
    press('Review movement');
    press('Confirm withdrawal record');
    await screen.findByRole('button', { name: 'Retry the same request' });
    server.routes['GET /v1/merchant/customers/c-1'] = failing;
    await reload();
    await vi.waitFor(() => expect(outOfDate().length).toBeGreaterThan(0));
    server.routes[post] = ok({ movementId: 'm-1' }, 201);
    press('Retry the same request');
    await screen.findByText('Cash withdrawal recorded.');
    const [first, again] = calls(post);
    expect(first!.key).toBeTruthy();
    expect(again).toEqual(first);
  });

  const balances = 'GET /v1/merchant/customers/c-1/savings';
  const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
  const fieldsetOf = (name: string) => button(name).closest('fieldset')!;

  it('starts no new withdrawal or move from old balances', async () => {
    show(<SavingsMove customerId="c-1" />, { [balances]: savings });
    for (const action of ['savings', 'transfer']) {
      fireEvent.change(await screen.findByLabelText('Movement amount (NGN)'), { target: { value: '100' } });
      fireEvent.change(screen.getByLabelText('Action'), { target: { value: action } });
      await vi.waitFor(() => expect(fieldsetOf('Review movement').disabled).toBe(false));
      press('Review movement');
      const confirm = () => button(/^Confirm (withdrawal record|transfer)$/);
      server.routes[balances] = failing;
      await reload();
      await vi.waitFor(() => expect(confirm().disabled).toBe(true));
      press('Back');
      expect(fieldsetOf('Review movement').disabled).toBe(true);
      server.routes[balances] = savings;
      await reload();
    }
    expect(server.sent.filter((sent) => sent.call.startsWith('POST '))).toHaveLength(0);
  });

  it('starts no withdrawal before the balances arrive, or while they are reloaded after a change', async () => {
    show(<SavingsMove customerId="c-1" />, { [balances]: () => 'silent' });
    await screen.findByRole('button', { name: 'Review movement' });
    expect(fieldsetOf('Review movement').disabled).toBe(true);
    server.routes[balances] = savings;
    await act(async () => {
      await cache.cancelQueries();
      await cache.refetchQueries();
    });
    await vi.waitFor(() => expect(fieldsetOf('Review movement').disabled).toBe(false));
    server.routes[balances] = () => 'silent';
    await act(async () => void cache.refetchQueries({ queryKey: ['savings', 'c-1'] }));
    expect(fieldsetOf('Review movement').disabled).toBe(false);
    await act(async () => void cache.invalidateQueries({ queryKey: ['savings', 'c-1'] }));
    await vi.waitFor(() => expect(fieldsetOf('Review movement').disabled).toBe(true));
  });

  it('records and reverses no opening balance from old figures', async () => {
    show(<OpeningBalances customerId="c-1" active />, {
      [balances]: savings,
      'GET /v1/merchant/customers/c-1/opening-balances': ok({
        items: [
          {
            openingBalanceId: 'o-1',
            wallet: 'target_savings',
            amount: naira('5000'),
            reason: 'Brought over',
            recordedAt: '2026-12-01T09:00:00.000Z',
            reversedAt: null,
            reversalReason: null,
            replacesOpeningBalanceId: null,
          },
        ],
      }),
    });
    // The list comes from a request of its own, and can still be loading when the form is there.
    await screen.findByRole('button', { name: 'Reverse' });
    fireEvent.change(screen.getByLabelText('Opening amount (NGN)'), { target: { value: '100' } });
    type('Reason (kept in the audit history)', 'Brought over');
    await vi.waitFor(() => expect(fieldsetOf('Review opening balance').disabled).toBe(false));
    press('Review opening balance');
    press('Reverse');
    type('Reason for reversing (kept in the audit history)', 'Wrong');
    server.routes[balances] = failing;
    await reload();
    await vi.waitFor(() => expect(button('Record opening balance').disabled).toBe(true));
    expect(button('Confirm reversal').disabled).toBe(true);
    press('Back');
    expect(fieldsetOf('Review opening balance').disabled).toBe(true);
    press('Keep it');
    expect(button('Reverse').disabled).toBe(true);
  });

  const collections = page([
    {
      collectionId: 'k-1',
      customerId: 'c-1',
      agentMembershipId: 'agent-000001',
      amount: naira('150000'),
      collectedOn: '2026-12-05',
      status: 'recorded',
      fee: null,
      cancelReason: null,
    },
  ]);
  const movements = page([
    { movementId: 'm-1', kind: 'withdrawal_savings', amount: naira('150000'), createdAt: '2026-12-05' },
  ]);

  it.each([
    ['balances', <SavingsSummary key="s" customerId="c-1" />, balances, savings],
    ['collections', <CollectionList key="c" />, 'GET /v1/merchant/collections', collections],
    [
      'withdrawals',
      <Movements key="m" customerId="c-1" />,
      'GET /v1/merchant/customers/c-1/savings/movements',
      movements,
    ],
  ])('keeps the %s through a passing failure only', async (_what, under, route, answer) => {
    for (const [status, code] of [
      [401, 'UNAUTHENTICATED'],
      [403, 'FORBIDDEN'],
      [404, 'NOT_FOUND'],
    ] as const) {
      show(under, { [route]: answer, 'GET /v1/merchant/customers/c-1': ok(customer) });
      const record = () => screen.queryAllByText('NGN 1,500.00');
      await vi.waitFor(() => expect(record().length).toBeGreaterThan(0));
      server.routes[route] = failing;
      await reload();
      await vi.waitFor(() => expect(outOfDate()).toHaveLength(1));
      expect(record().length).toBeGreaterThan(0);
      server.routes[route] = refuse(status, code);
      await reload();
      await vi.waitFor(() => expect(record()).toHaveLength(0));
      expect(outOfDate()).toHaveLength(0);
      expect(screen.queryByRole('button', { name: 'Cancel entry' })).toBeNull();
      // A later failure that says nothing must not bring back what was refused.
      server.routes[route] = failing;
      await reload();
      await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy());
      expect(record()).toHaveLength(0);
      cleanup();
    }
  });

  it('drops an unanswered withdrawal once the balances are refused', async () => {
    const post = 'POST /v1/merchant/customers/c-1/withdrawals';
    show(<SavingsMove customerId="c-1" />, { [balances]: savings, [post]: failing });
    fireEvent.change(await screen.findByLabelText('Movement amount (NGN)'), { target: { value: '100' } });
    fireEvent.change(screen.getByLabelText('Action'), { target: { value: 'savings' } });
    await vi.waitFor(() =>
      expect(screen.getByRole('button', { name: 'Review movement' }).closest('fieldset')!.disabled).toBe(
        false,
      ),
    );
    press('Review movement');
    press('Confirm withdrawal record');
    await screen.findByRole('button', { name: 'Retry the same request' });
    server.routes[balances] = refuse(403, 'FORBIDDEN');
    await reload();
    await vi.waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Retry the same request' })).toBeNull(),
    );
    expect(screen.queryByRole('button', { name: 'Review movement' })).toBeNull();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(calls(post)).toHaveLength(1);
  });

  it('drops an unanswered opening balance once the balances are refused', async () => {
    const post = 'POST /v1/merchant/customers/c-1/opening-balances';
    show(<OpeningBalances customerId="c-1" active />, {
      [balances]: savings,
      'GET /v1/merchant/customers/c-1/opening-balances': page([]),
      [post]: failing,
    });
    fireEvent.change(await screen.findByLabelText('Opening amount (NGN)'), { target: { value: '100' } });
    type('Reason (kept in the audit history)', 'Brought over');
    await vi.waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Review opening balance' }).closest('fieldset')!.disabled,
      ).toBe(false),
    );
    press('Review opening balance');
    press('Record opening balance');
    await screen.findByRole('button', { name: 'Retry the same request' });
    server.routes[balances] = refuse(403, 'FORBIDDEN');
    await reload();
    await vi.waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Retry the same request' })).toBeNull(),
    );
    expect(screen.queryByRole('button', { name: 'Review opening balance' })).toBeNull();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(calls(post)).toHaveLength(1);
  });

  it('starts no new payout from old figures, and still retries the one already sent', async () => {
    const state = 'GET /v1/merchant/customers/c-1/settlement';
    const post = 'POST /v1/merchant/customers/c-1/settlement/payouts';
    show(<Settlement customerId="c-1" owner />, { [state]: ok({ open: true }), [post]: failing });
    const review = async () => {
      fireEvent.change(await screen.findByLabelText('Payout amount (NGN)'), { target: { value: '100' } });
      fireEvent.click(screen.getByLabelText(/Not paid: pay it now/));
      press('Review payout');
    };
    await review();
    const confirm = () =>
      screen.getByRole('button', { name: /Record this payout|Retry the same request/ }) as HTMLButtonElement;
    // Reviewed but not yet sent: it may not be sent now.
    server.routes[state] = failing;
    await reload();
    await vi.waitFor(() => expect(confirm().disabled).toBe(true));
    server.routes[state] = ok({ open: true });
    await reload();
    await vi.waitFor(() => expect(confirm().disabled).toBe(false));
    press('Record this payout');
    await screen.findByRole('button', { name: 'Retry the same request' });
    server.routes[state] = failing;
    await reload();
    await vi.waitFor(() => expect(outOfDate()).toHaveLength(1));
    expect(confirm().disabled).toBe(false);
    press('Retry the same request');
    await vi.waitFor(() => expect(calls(post)).toHaveLength(2));
    expect(calls(post)[1]).toEqual(calls(post)[0]);
  });
});

describe('cancelling a mistaken collection', () => {
  const routes = {
    'GET /v1/merchant/collections': page([
      {
        collectionId: 'k-1',
        customerId: 'c-1',
        agentMembershipId: 'agent-000001',
        amount: naira('50000'),
        collectedOn: '2026-12-05',
        status: 'recorded',
        fee: null,
        cancelReason: null,
      },
    ]),
    'GET /v1/merchant/customers/c-1': ok(customer),
    'POST /v1/merchant/collections/k-1/cancellation': ok({ collectionId: 'k-1', status: 'cancelled' }),
  };

  it('needs a reason, and sends it', async () => {
    show(<CollectionList />, routes);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel entry' }));
    press('Confirm cancellation');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Give the reason/);
    expect(calls('POST /v1/merchant/collections/k-1/cancellation')).toHaveLength(0);
    type('Reason', ' Entered twice ');
    press('Confirm cancellation');
    await vi.waitFor(() =>
      expect(calls('POST /v1/merchant/collections/k-1/cancellation').map((sent) => sent.body)).toEqual([
        { reason: 'Entered twice' },
      ]),
    );
  });
});

describe('remittance', () => {
  const routes = (create: () => Answer) => ({
    'GET /v1/merchant/collections': page([
      {
        collectionId: 'k-1',
        customerId: 'c-1',
        agentMembershipId: 'agent-000001',
        amount: naira('150050'),
        collectedOn: '2026-12-05',
        status: 'recorded',
      },
    ]),
    'GET /v1/merchant/remittances': page([]),
    'GET /v1/merchant/customers/c-1': ok(customer),
    'POST /v1/merchant/remittances': create,
  });

  it('offers every waiting collection of an agent, past the first page, and never their total', async () => {
    const waiting = (collectionId: string, agentMembershipId: string) => ({
      collectionId,
      customerId: 'c-1',
      agentMembershipId,
      amount: naira('10000'),
      collectedOn: '2026-12-05',
      status: 'recorded',
    });
    const all = [
      waiting('k-1', 'agent-000001'),
      waiting('k-2', 'agent-000001'),
      waiting('k-3', 'agent-000002'),
    ];
    show(<Remittances />, {
      ...routes(refuse(500, 'INTERNAL_ERROR')),
      // One collection to a page.
      'GET /v1/merchant/collections': (url) => {
        const agent = url?.searchParams.get('agentMembershipId');
        const items = all.filter((item) => !agent || item.agentMembershipId === agent);
        const at = Number(url?.searchParams.get('cursor') ?? 0);
        const nextCursor = at + 1 < items.length ? String(at + 1) : null;
        return { status: 200, body: { items: items.slice(at, at + 1), nextCursor } };
      },
    });
    expect(await screen.findByText(/0 of 2 ticked/)).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Agent' }).querySelectorAll('option')).toHaveLength(2);
    press('Select all');
    expect(screen.getByText(/2 of 2 ticked/)).toBeTruthy();
    expect(screen.queryByText(/200\.00/)).toBeNull();
  });

  async function review(cash: string) {
    fireEvent.click(await screen.findByRole('checkbox'));
    type(/Cash counted/, cash);
    press('Review approval');
  }

  it('approves only after a confirmation, once, with the cash that was typed', async () => {
    show(
      <Remittances />,
      routes(ok({ cash: naira('150050'), collectionCount: 1, feeTotal: naira('0') }, 201)),
    );
    await review('1,500.50');
    expect(await screen.findByRole('group', { name: 'Confirm approval' })).toBeTruthy();
    expect(calls('POST /v1/merchant/remittances')).toHaveLength(0);
    const confirm = screen.getByRole('button', { name: 'Confirm and approve' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(await screen.findByText(/Approved: 1 collection/)).toBeTruthy();
    expect(calls('POST /v1/merchant/remittances').map((sent) => sent.body)).toEqual([
      { agentMembershipId: 'agent-000001', collectionIds: ['k-1'], cashMinor: '150050' },
    ]);
  });

  it('withdraws the confirmation when the cash is changed', async () => {
    show(<Remittances />, routes(refuse(500, 'INTERNAL_ERROR')));
    await review('1500');
    type(/Cash counted/, '1501');
    expect(screen.queryByRole('button', { name: 'Confirm and approve' })).toBeNull();
  });

  it('refuses cash it cannot read exactly', async () => {
    show(<Remittances />, routes(refuse(500, 'INTERNAL_ERROR')));
    await review('1.500,50');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Enter the cash counted/);
    expect(screen.queryByRole('button', { name: 'Confirm and approve' })).toBeNull();
  });

  it('keeps the refusal in view when the reload shows nothing left to approve', async () => {
    let approvedElsewhere = false;
    const before = routes(() => {
      approvedElsewhere = true;
      return refuse(409, 'INVALID_LIFECYCLE_TRANSITION')();
    });
    show(<Remittances />, {
      ...before,
      'GET /v1/merchant/collections': () =>
        approvedElsewhere ? page([])() : before['GET /v1/merchant/collections'](),
    });
    await review('1,500.50');
    press('Confirm and approve');
    expect(await screen.findByText('No collections are awaiting approval.')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/changed in the meantime/);
  });

  it('says that nothing was approved when the cash does not match', async () => {
    show(<Remittances />, routes(refuse(409, 'CASH_MISMATCH')));
    await review('1');
    press('Confirm and approve');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Nothing was approved/);
  });
});

describe('a business restricted for an overdue invoice', () => {
  const restricted = (permissions: string[]) => ({
    'GET /v1/merchant/membership': ok({
      kind: 'owner',
      branchId: null,
      merchant: { name: 'Synthetic A' },
      permissions,
      restricted: true,
    }),
    'GET /v1/merchant/subscription': ok({
      subscription: {
        status: 'suspended',
        trialEndsOn: '2026-01-01',
        nextInvoiceOn: '2099-01-01',
        owed: naira('500000'),
      },
    }),
  });

  it('is told so on every screen, with what it owes and where to report it', async () => {
    show(<p>Any screen</p>, restricted(['merchant.subscription.read', 'merchant.subscription.pay']));
    const notice = await screen.findByRole('region', { name: 'Payment overdue' });
    expect(notice.textContent).toMatch(/records/);
    await vi.waitFor(() => expect(notice.textContent).toMatch(/5,000\.00/));
    expect(screen.getByRole('link', { name: 'Go to your subscription' }).getAttribute('href')).toBe(
      '/subscription',
    );
    expect(screen.getByRole('link', { name: 'Contact us' }).getAttribute('href')).toBe('/contact');
  });

  it('sends a member who cannot see the subscription to the owner, and asks for no amount', async () => {
    show(<p>Any screen</p>, restricted([]));
    const notice = await screen.findByRole('region', { name: 'Payment overdue' });
    expect(notice.textContent).toMatch(/Ask the business owner/);
    expect(calls('GET /v1/merchant/subscription')).toHaveLength(0);
  });

  it('offers only what the contract says a restricted business keeps', () => {
    expect(PERMISSIONS.filter((p) => p.startsWith('merchant.') && keptWhenRestricted(p))).toEqual([
      ...KEPT_WHEN_RESTRICTED,
    ]);
  });

  it('says nothing to a business that is not restricted', async () => {
    show(<p>Any screen</p>, {});
    await screen.findByText('Any screen');
    expect(screen.queryByRole('region', { name: 'Payment overdue' })).toBeNull();
  });
});

describe('a waiting request to undo', () => {
  const staff = ok({
    kind: 'staff',
    branchId: null,
    merchant: { name: 'Synthetic A' },
    permissions: ['merchant.savings.read', 'merchant.remittances.approve'],
  });
  const waiting = (mine: boolean) =>
    ok({
      items: [
        {
          confirmationId: 'q-1',
          recordType: 'collection',
          recordId: 'k-1',
          customerId: 'c-1',
          amount: naira('100000'),
          reason: 'Entered by mistake',
          requestedByMembershipId: 'm-1',
          requestedAt: '2026-12-05T10:00:00.000Z',
          expiresAt: '2026-12-12T10:00:00.000Z',
          mine,
          mayConfirm: !mine,
          wouldBeAlone: false,
        },
      ],
    });
  const open = async (routes: Record<string, () => Answer>) => {
    show(<UndoRequests recordType="collection" />, routes);
    await screen.findByText(/Asked to undo/);
    return {
      withdraw: screen.queryByRole('button', { name: 'Withdraw request' }),
      review: screen.queryByRole('button', { name: 'Review undo' }),
    };
  };

  it('offers the one who asked to withdraw it, and not to confirm it', async () => {
    const seen = await open({
      'GET /v1/merchant/membership': staff,
      'GET /v1/merchant/savings/reversal-requests': waiting(true),
    });
    expect(seen.withdraw).not.toBeNull();
    expect(seen.review).toBeNull();
  });

  it('offers a second person to confirm it, and not to withdraw it', async () => {
    const seen = await open({
      'GET /v1/merchant/membership': staff,
      'GET /v1/merchant/savings/reversal-requests': waiting(false),
    });
    expect(seen.review).not.toBeNull();
    expect(seen.withdraw).toBeNull();
  });

  it('says before confirming that the books change and no cash moves', async () => {
    await open({ 'GET /v1/merchant/savings/reversal-requests': waiting(false) });
    press('Review undo');
    expect(screen.getByText('This corrects the books. It moves no cash.')).toBeDefined();
    expect(screen.getByRole('group', { name: 'Confirm undo' }).textContent).toContain(
      'only if the cash was never received, or has been returned to the customer',
    );
  });

  const confirmation = 'POST /v1/merchant/savings/collection-reversal-requests/q-1/confirmation';
  const list = 'GET /v1/merchant/savings/reversal-requests';
  const held = 'GET /v1/merchant/customers/c-1/savings';
  const figures = ok({
    packageId: null,
    nextPackageId: null,
    cycle: null,
    savings: naira('150000'),
    targetSavings: naira('0'),
    awaitingConfirmation: naira('0'),
  });
  const reload = () => act(() => cache.invalidateQueries());
  const confirmButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Confirm undo' });
  const review = async () => {
    await open({ [list]: waiting(false), [held]: figures });
    press('Review undo');
    await vi.waitFor(() => expect(confirmButton().disabled).toBe(false));
  };

  it('keeps the request through a reload that gets no answer, and starts no first confirm from it', async () => {
    await review();
    server.routes[list] = refuse(500, 'INTERNAL_ERROR');
    await reload();
    expect(await screen.findByText(/may be out of date/)).toBeDefined();
    expect(screen.getByText(/Asked to undo/)).toBeDefined();
    expect(confirmButton().disabled).toBe(true);
  });

  it('takes the request and its buttons away when the reload is refused', async () => {
    await review();
    server.routes[list] = refuse(403, 'FORBIDDEN');
    await reload();
    await vi.waitFor(() => expect(screen.queryByText(/Asked to undo/)).toBeNull());
    expect(screen.queryByRole('button', { name: 'Confirm undo' })).toBeNull();
    // Nor does a later reload that succeeds bring the one under review back.
    server.routes[list] = ok({ items: [] });
    press('Try again');
    await vi.waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(screen.queryByText(/Asked to undo/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Confirm undo' })).toBeNull();
  });

  it('retries an unanswered confirm under its key, though the request is no longer listed', async () => {
    await review();
    server.routes[confirmation] = () => 'unreachable';
    press('Confirm undo');
    await screen.findByText(/The outcome is unknown/);
    server.routes[list] = ok({ items: [] });
    await reload();
    server.routes[confirmation] = ok({ confirmationId: 'q-1' });
    press('Retry the same request');
    await screen.findByText(/is undone\./);
    const sent = calls(confirmation);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.key).toBe(sent[0]!.key);
  });

  it('drops the kept request once a retry is refused, and a later reload does not bring it back', async () => {
    await review();
    server.routes[confirmation] = () => 'unreachable';
    press('Confirm undo');
    await screen.findByText(/The outcome is unknown/);
    server.routes[list] = ok({ items: [] });
    await reload();
    expect(screen.getByText(/Asked to undo/)).toBeDefined();
    server.routes[confirmation] = refuse(409, 'CONFIRMATION_DECIDED');
    press('Retry the same request');
    await vi.waitFor(() => expect(screen.queryByText(/Asked to undo/)).toBeNull());
    expect(screen.getByRole('alert')).toBeDefined();
    await reload();
    expect(screen.queryByText(/Asked to undo/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Confirm undo|Retry the same request/ })).toBeNull();
  });

  it('starts no confirm before the balance has arrived, nor while it is reloaded after a change', async () => {
    await open({ [list]: waiting(false), [held]: () => 'silent' });
    press('Review undo');
    expect(confirmButton().disabled).toBe(true);
    server.routes[held] = figures;
    await act(async () => {
      await cache.cancelQueries({ queryKey: ['savings', 'c-1'] });
      await cache.refetchQueries({ queryKey: ['savings', 'c-1'] });
    });
    await vi.waitFor(() => expect(confirmButton().disabled).toBe(false));
    // An ordinary refresh holds nothing.
    server.routes[held] = () => 'silent';
    await act(async () => void cache.refetchQueries({ queryKey: ['savings', 'c-1'] }));
    expect(confirmButton().disabled).toBe(false);
    await act(async () => void cache.invalidateQueries({ queryKey: ['savings', 'c-1'] }));
    await vi.waitFor(() => expect(confirmButton().disabled).toBe(true));
  });

  it('asks nothing new from records that could not be reloaded', async () => {
    const records = 'GET /v1/merchant/collections';
    show(<CollectionList />, {
      [held]: figures,
      [records]: page([
        {
          collectionId: 'k-1',
          customerId: 'c-1',
          agentMembershipId: 'agent-000001',
          amount: naira('100000'),
          fee: null,
          collectedOn: '2026-12-05',
          status: 'approved',
          reversedAt: null,
        },
      ]),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    type('Why it must be undone', 'Entered by mistake');
    press('Review');
    const ask = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Ask to undo' });
    await vi.waitFor(() => expect(ask().disabled).toBe(false));
    server.routes[records] = refuse(500, 'INTERNAL_ERROR');
    await reload();
    await screen.findByText(/may be out of date/);
    expect(ask().disabled).toBe(true);
  });

  it('offers the owner both on another person’s request', async () => {
    const seen = await open({ 'GET /v1/merchant/savings/reversal-requests': waiting(false) });
    expect(seen.review).not.toBeNull();
    expect(seen.withdraw).not.toBeNull();
  });
});
