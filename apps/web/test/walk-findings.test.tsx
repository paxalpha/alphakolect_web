// @vitest-environment jsdom
import { createApiClient } from '@alphakolect/contracts/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PeriodReopen } from '../src/ledger/period-reopen';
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
