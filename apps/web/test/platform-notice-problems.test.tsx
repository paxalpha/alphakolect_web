// @vitest-environment jsdom
import { createApiClient } from '@alphakolect/contracts/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NoticeProblems } from '../src/platform/notice-problems';

let may = true;
vi.mock('../src/platform/platform-session', () => ({ usePlatformPermission: () => may }));

const problem = (name: string, problem: 'failed' | 'nobody', hasOwner = true) => ({
  invoiceId: `invoice-of-${name}`,
  merchantId: `merchant-${name}`,
  merchantName: `Synthetic ${name}`,
  billingOn: '2026-12-01',
  amount: { amountMinor: '500000', currency: 'NGN' },
  problem,
  attempts: 1,
  hasOwner,
});

const sent: string[] = [];
let listed: object[] = [];
let refuse = false;

vi.mock('../src/api/client', () => ({
  api: () =>
    createApiClient({
      baseUrl: 'http://web.test',
      fetch: async (r: Request) => {
        if (r.method === 'POST') sent.push(new URL(r.url).pathname);
        const [status, body] =
          r.method !== 'POST'
            ? [200, { items: listed, nextCursor: null }]
            : refuse
              ? [409, { error: { code: 'INVALID_LIFECYCLE_TRANSITION', message: 'server words' } }]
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
  listed = [];
  refuse = false;
  may = true;
});

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NoticeProblems />
    </QueryClientProvider>,
  );

describe('billing notices needing attention', () => {
  it('says why, and sends one again', async () => {
    listed = [problem('A', 'failed')];
    show();
    expect(await screen.findByRole('cell', { name: 'The notice failed' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send again' }));
    expect(await screen.findByText('The notice is on its way again.')).toBeTruthy();
    expect(sent).toEqual(['/v1/platform/billing/invoices/invoice-of-A/notice-resends']);
  });

  it('offers nothing to send where there is no owner to send it to', async () => {
    listed = [problem('B', 'nobody', false)];
    show();
    expect(await screen.findByRole('cell', { name: 'Nobody could be told' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: 'No active owner to tell' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
  });

  it('offers nothing to someone who may only read', async () => {
    may = false;
    listed = [problem('C', 'failed')];
    show();
    expect(await screen.findByRole('cell', { name: 'The notice failed' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send again' })).toBeNull();
  });

  it('says to reload when it can no longer be sent, without the server’s words', async () => {
    listed = [problem('D', 'failed')];
    refuse = true;
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Send again' }));
    expect(
      await screen.findByText('This notice cannot be sent now. Reload to see where it stands.'),
    ).toBeTruthy();
    expect(screen.queryByText('server words')).toBeNull();
  });

  it('says when there is nothing to do', async () => {
    show();
    expect(await screen.findByText('No billing notice needs attention.')).toBeTruthy();
  });
});
