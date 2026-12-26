// @vitest-environment jsdom
import { createApiClient } from '@alphakolect/contracts/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PriceOutlook } from '../src/subscription/price-outlook';

const money = (amountMinor: string) => ({ amountMinor, currency: 'NGN' });
const prices = [{ minAgents: 1, maxAgents: 3, price: money('500000'), effectiveFrom: '2026-01-01' }];
let next: object | null;

vi.mock('../src/api/client', () => ({
  api: () =>
    createApiClient({
      baseUrl: 'http://web.test',
      fetch: async () =>
        new Response(JSON.stringify({ nextCharge: next, prices }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    }),
}));

afterEach(cleanup);

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PriceOutlook />
    </QueryClientProvider>,
  );

describe('what a business will be charged', () => {
  it('says the expected amount, the agents and the date, and lists the prices', async () => {
    next = { billingOn: '2027-01-15', agents: 2, expected: money('500000') };
    show();
    expect(
      await screen.findByText(
        'With your 2 active agents today, the bill on 2027-01-15 would be NGN 5,000.00.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('cell', { name: '1 to 3' })).toBeTruthy();
    expect(screen.getByText('For 21 or more agents the price is agreed with your business.')).toBeTruthy();
  });

  it('says when a price has still to be agreed', async () => {
    next = { billingOn: '2027-01-15', agents: 25, expected: null };
    show();
    expect(
      await screen.findByText(
        'With your 25 active agents today, a price has still to be agreed with AlphaKolect.',
      ),
    ).toBeTruthy();
  });
});
