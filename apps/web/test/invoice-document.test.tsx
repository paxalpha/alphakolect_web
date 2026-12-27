// @vitest-environment jsdom
import { createApiClient } from '@alphakolect/contracts/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InvoiceDocument } from '../src/subscription/invoice-document';

vi.mock('../src/session/signed-in', () => ({ useCan: () => true }));

const base = {
  number: 42,
  businessName: 'Synthetic Savings',
  billingOn: '2026-12-01',
  periodEnd: '2026-12-31',
  agentsCounted: 2,
  amount: { amountMinor: '500000', currency: 'NGN' },
  issuedAt: '2026-12-01T09:00:00.000Z',
};
let answer: object;

vi.mock('../src/api/client', () => ({
  api: () =>
    createApiClient({
      baseUrl: 'http://web.test',
      fetch: async (r: Request) =>
        new Response(
          JSON.stringify(new URL(r.url).pathname.endsWith('payment-account') ? { account: null } : answer),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    }),
}));

afterEach(cleanup);

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <InvoiceDocument invoiceId="i-1" />
    </QueryClientProvider>,
  );

describe('an invoice to print', () => {
  it('shows its number, the business, the amount and where to pay while it is owed', async () => {
    answer = { ...base, status: 'issued', lastPayOn: '2026-12-08', receipt: null };
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Invoice 000042' })).toBeTruthy();
    expect(screen.getByText('Synthetic Savings')).toBeTruthy();
    expect(screen.getByText('NGN 5,000.00')).toBeTruthy();
    expect(screen.getByText('2026-12-08')).toBeTruthy();
    expect(await screen.findByRole('heading', { name: 'Where to pay' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Receipt' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Print' })).toBeNull();
  });

  it('is a receipt once paid', async () => {
    answer = {
      ...base,
      status: 'paid',
      lastPayOn: null,
      receipt: { confirmedAt: '2026-12-05T10:00:00.000Z', method: 'bank_transfer', reference: 'REF-9' },
    };
    show();
    expect(await screen.findByRole('heading', { name: 'Receipt' })).toBeTruthy();
    expect(screen.getByText('REF-9')).toBeTruthy();
    // the day our team confirmed it, which is all that is known: not the day it was paid
    expect(screen.getByText('Payment confirmed on')).toBeTruthy();
    expect(screen.queryByText('Paid on')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Where to pay' })).toBeNull();
  });
});
