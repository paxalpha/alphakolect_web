// @vitest-environment jsdom
import { createApiClient } from '@alphakolect/contracts/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Cancellations, CancelInvoiceForm } from '../src/platform/cancellations';

vi.mock('../src/platform/platform-session', () => ({ usePlatformPermission: () => true }));

const request = (cancellationId: string, requestedByYou: boolean, invoiceStatus = 'issued') => ({
  invoiceStatus,
  cancellationId,
  invoiceId: `invoice-of-${cancellationId}`,
  merchantId: 'm-1',
  merchantName: `Synthetic ${cancellationId}`,
  billingOn: '2026-12-01',
  amount: { amountMinor: '500000', currency: 'NGN' },
  reason: 'Issued twice',
  status: 'requested',
  requestedByYou,
  requestedAt: '2026-12-02T09:00:00.000Z',
});

const sent: { path: string; body: string }[] = [];
let refuse = false;
let listed: object[] | null = null;

vi.mock('../src/api/client', () => ({
  api: () =>
    createApiClient({
      baseUrl: 'http://web.test',
      fetch: async (r: Request) => {
        const path = new URL(r.url).pathname;
        if (r.method === 'POST') sent.push({ path, body: await r.text() });
        const [status, body] =
          r.method !== 'POST'
            ? [200, { items: listed ?? [request('A', false), request('B', true)], nextCursor: null }]
            : refuse
              ? [409, { error: { code: 'INVALID_LIFECYCLE_TRANSITION', message: 'server words' } }]
              : path.endsWith('/cancellations')
                ? [201, { cancellationId: 'c-new' }]
                : [204, null];
        return new Response(body === null ? null : JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    }),
}));

afterEach(() => {
  cleanup();
  sent.length = 0;
  refuse = false;
  listed = null;
});

const show = (node: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {node}
    </QueryClientProvider>,
  );
const blocked =
  'This invoice cannot be cancelled now. If a payment for it is waiting, decide that first; otherwise reload the page.';

describe('cancelling an invoice issued by mistake', () => {
  it('asks with a reason', async () => {
    show(<CancelInvoiceForm invoiceId="i-9" label="Cancel the invoice of Synthetic A" />);
    fireEvent.change(screen.getByLabelText('Why cancel'), { target: { value: ' Issued twice ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask to cancel' }));
    expect(await screen.findByText('Asked. Somebody else must confirm it.')).toBeTruthy();
    expect(sent).toEqual([
      { path: '/v1/platform/billing/invoices/i-9/cancellations', body: '{"reason":"Issued twice"}' },
    ]);
  });

  it('lets somebody else confirm, and whoever asked only withdraw', async () => {
    show(<Cancellations />);
    expect(await screen.findByRole('button', { name: 'Confirm the cancellation' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Confirm the cancellation' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }));
    expect(await screen.findByText('The invoice stays to be paid.')).toBeTruthy();
    expect(sent.map((s) => s.path)).toEqual(['/v1/platform/billing/cancellations/B/decline']);
  });

  it('offers no confirmation once the invoice is paid, and says it can only be declined', async () => {
    listed = [request('C', false, 'paid')];
    show(<Cancellations />);
    expect(await screen.findByText('Paid since it was asked for: it can only be declined.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm the cancellation' })).toBeNull();
    expect(screen.getByRole('cell', { name: 'Paid' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    expect(await screen.findByText('The invoice stays to be paid.')).toBeTruthy();
    expect(sent.map((s) => s.path)).toEqual(['/v1/platform/billing/cancellations/C/decline']);
  });

  it('says what to do when a payment is waiting, without the server’s words', async () => {
    refuse = true;
    show(<Cancellations />);
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm the cancellation' }));
    expect(await screen.findByText(blocked)).toBeTruthy();
    expect(screen.queryByText('server words')).toBeNull();
  });
});
