// @vitest-environment jsdom
import { createApiClient } from '@alphakolect/contracts/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AppQueryClient } from '../src/api/query-client';
import { PlatformBilling } from '../src/platform/billing';

vi.mock('../src/platform/platform-session', () => ({ usePlatformPermission: () => true }));

const invoice = {
  invoiceId: 'i-1',
  merchantId: 'm-1',
  merchantName: 'Synthetic A',
  billingOn: '2026-12-01',
  periodEnd: '2026-12-31',
  agentsCounted: 0,
  amount: { amountMinor: '500000', currency: 'NGN' },
  status: 'issued',
};

const server = vi.hoisted(() => ({ issued: false, releaseFirstList: () => {} }));

vi.mock('../src/api/client', () => ({
  api: () =>
    createApiClient({
      baseUrl: 'http://web.test',
      fetch: async (request: Request) => {
        const path = new URL(request.url).pathname;
        let body: unknown = { items: [], nextCursor: null };
        if (path.endsWith('/invoices/issue')) {
          server.issued = true;
          body = { issued: 1, unbilled: 0 };
        } else if (path.endsWith('/billing/invoices')) {
          body = { items: server.issued ? [invoice] : [], nextCursor: null };
          // Read before the invoice was issued, and answered only after.
          if (!server.issued) await new Promise<void>((resolve) => (server.releaseFirstList = resolve));
        }
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    }),
}));

afterEach(cleanup);

it('an invoice issued while the list was still loading is shown', async () => {
  render(
    <QueryClientProvider client={new AppQueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PlatformBilling />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Issue invoices due' }));
  await screen.findByText(/Invoices issued: 1\./);
  server.releaseFirstList();
  const table = await screen.findByRole('table', { name: 'Platform invoices' });
  expect(within(table).getByText('Synthetic A')).toBeTruthy();
  expect(within(table).getByText('NGN 5,000.00')).toBeTruthy();
});
