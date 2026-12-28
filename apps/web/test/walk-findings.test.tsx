// @vitest-environment jsdom
import { createApiClient } from '@alphakolect/contracts/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PeriodReopen } from '../src/ledger/period-reopen';
import InvestmentsPage from '../src/app/(staff)/investments/page';
import LoansPage from '../src/app/(staff)/loans/page';
import { BusinessMembers } from '../src/platform/merchants';
import { Members } from '../src/staff/members';
import { SavingsHistory } from '../src/savings/savings-history';
import { SignedIn } from '../src/session/signed-in';

// Small faults the browser walk of the first release candidate found.

const server = vi.hoisted(() => ({ routes: {} as Record<string, unknown> }));

vi.mock('../src/api/client', () => ({
  api: () =>
    createApiClient({
      baseUrl: 'http://web.test',
      fetch: async (request: Request) => {
        const body = server.routes[`${request.method} ${new URL(request.url).pathname}`];
        return new Response(JSON.stringify(body ?? { error: { code: 'FORBIDDEN' } }), {
          status: body === undefined ? 403 : 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    }),
}));

function show(under: React.ReactNode, permissions: string[], routes: Record<string, unknown>) {
  server.routes = {
    'GET /v1/merchant/membership': {
      kind: 'staff',
      branchId: null,
      merchant: { name: 'Synthetic A' },
      permissions,
    },
    ...routes,
  };
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SignedIn go={vi.fn()}>{under}</SignedIn>
    </QueryClientProvider>,
  );
}

afterEach(cleanup);

describe('the second person of a reopening', () => {
  it('is told that the month is reopened', async () => {
    const request = {
      confirmationId: 'r-1',
      month: '2026-05',
      reason: 'Synthetic receipt missed',
      mayConfirm: true,
      mine: false,
      wouldBeAlone: false,
    };
    show(<PeriodReopen latestClosed="2026-05" />, ['merchant.periods.reopen.confirm'], {
      'GET /v1/merchant/ledger/period-reopen-requests': { items: [request] },
      'POST /v1/merchant/ledger/period-reopen-requests/r-1/confirmation': {},
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Review reopening' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm reopening' }));
    expect(await screen.findByText(/May 2026 is reopened\./)).toBeTruthy();
  });
});

const page = (items: unknown[]) => ({ items, nextCursor: null });

describe('the platform’s list of a business’s members', () => {
  it('says their kind and status in words, with the name where there is one', async () => {
    const member = {
      membershipId: 'm-1',
      email: 'bem@example.test',
      displayName: 'Synthetic Bem',
      kind: 'agent',
      status: 'active',
    };
    show(<BusinessMembers merchantId="b-1" />, [], {
      'GET /v1/platform/merchants/b-1/members': page([member]),
    });
    expect(await screen.findByRole('cell', { name: 'Agent' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: 'Active' })).toBeTruthy();
    expect(screen.getByText('Synthetic Bem')).toBeTruthy();
  });
});

describe('the staff page without permission to read roles', () => {
  it('says nothing about another’s role', async () => {
    const member = {
      membershipId: 'm-2',
      email: 'clerk@example.test',
      displayName: null,
      kind: 'staff',
      status: 'active',
      roleId: 'role-1',
      branchId: null,
    };
    show(<Members />, ['merchant.members.read'], { 'GET /v1/merchant/members': page([member]) });
    expect(await screen.findByText('clerk@example.test')).toBeTruthy();
    expect(screen.queryByText('Role unavailable')).toBeNull();
  });
});

describe('a customer’s history links', () => {
  it('name the wallets in words, without ledger codes', async () => {
    const account = (accountId: string, code: string, name: string) => ({ accountId, code, name });
    show(<SavingsHistory customerId="c-1" since="2026-12-01T09:00:00.000Z" />, [], {
      'GET /v1/merchant/ledger/accounts': {
        items: [
          account('a-1', '1300', 'Customer loans'),
          account('a-2', '2100', 'Customer savings'),
          account('a-3', '2110', 'Customer target savings'),
        ],
      },
    });
    const links = await screen.findByRole('list', { name: 'Savings history' });
    expect(links.textContent).toBe('SavingsTarget savings');
  });
});

describe('a page the account may not view', () => {
  it.each([
    ['Loans', <LoansPage key="loans" />],
    ['Investments', <InvestmentsPage key="investments" />],
  ])('still says which page it is: %s', async (name, under) => {
    show(under, [], {});
    expect(await screen.findByRole('heading', { level: 1, name })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('not allowed to view');
  });
});

describe('the menu', () => {
  it('puts daily work first, then running the business, then the account', async () => {
    const everything = [
      'savings.read',
      'loans.read',
      'investments.read',
      'ledger.read',
      'support.create',
      'branches.read',
      'members.read',
      'roles.read',
      'roles.manage',
      'subscription.read',
      'profile.read',
    ].map((name) => `merchant.${name}`);
    show(<p>page</p>, everything, {});
    const menu = await screen.findByRole('navigation', { name: 'Sections' });
    const groups = [...menu.children].map((group) =>
      [...group.children].map((item) => item.textContent).join(', '),
    );
    expect(groups).toEqual([
      'Dashboard, Customers, Collections, Remittances, Loans, Investments, Ledger, Notifications, Support',
      'Branches, Staff, Agents, Roles, Set up, Subscription, Settings',
      'Password, Second factor, Sign out',
    ]);
  });
});
