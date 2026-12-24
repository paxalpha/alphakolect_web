// @vitest-environment jsdom
import { createApiClient } from '@alphakolect/contracts/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlatformBilling } from '../src/platform/billing';

vi.mock('../src/platform/platform-session', () => ({ usePlatformPermission: () => true }));

const payment = {
  paymentId: 'p-1',
  merchantName: 'Synthetic A',
  invoiceId: 'i-1',
  billingOn: '2026-12-01',
  amount: { amountMinor: '500000', currency: 'NGN' },
  method: 'cash',
  reference: 'RECEIPT 1',
  status: 'pending',
  rejectionReason: null,
  submittedByYou: false,
};

vi.mock('../src/api/client', () => ({
  api: () =>
    createApiClient({
      baseUrl: 'http://web.test',
      fetch: async (request: Request) => {
        const path = new URL(request.url).pathname;
        const [status, body] =
          request.method === 'POST'
            ? [409, { error: { code: 'ALREADY_EXISTS', message: 'server words', requestId: 'req-9' } }]
            : [200, { items: path.endsWith('/payments') ? [payment] : [], nextCursor: null }];
        return new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    }),
}));

afterEach(cleanup);

describe('confirming a payment whose reference already paid an invoice', () => {
  it('tells the team to reject it and have it reported again with a distinct reference', async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <PlatformBilling />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    expect(
      await screen.findByText(
        'That reference already paid another invoice, so this payment cannot be confirmed. Reject it with a reason, and have it reported again with a distinct reference.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText('server words')).toBeNull();
  });
});
