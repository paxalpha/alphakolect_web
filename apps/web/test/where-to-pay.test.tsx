// @vitest-environment jsdom
import { createApiClient } from '@alphakolect/contracts/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PaymentAccountSettings } from '../src/platform/payment-account';
import { WhereToPay } from '../src/subscription/where-to-pay';

let may = true;
vi.mock('../src/platform/platform-session', () => ({ usePlatformPermission: () => may }));

const account = {
  accountName: 'Synthetic AlphaKolect',
  bankName: 'Synthetic Bank',
  accountNumber: '0123456789',
  instructions: 'Quote your business name.',
};
let current: object | null = account;
let updating = false;
let proposal: object | null = null;
const sent: { path: string; body: string }[] = [];

vi.mock('../src/api/client', () => ({
  api: () =>
    createApiClient({
      baseUrl: 'http://web.test',
      fetch: async (r: Request) => {
        const path = new URL(r.url).pathname;
        if (r.method === 'POST') sent.push({ path, body: await r.text() });
        const [status, body] =
          r.method !== 'POST'
            ? [200, { account: current, updating, proposal }]
            : path.endsWith('/proposals')
              ? [201, { changeId: 'c-new' }]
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
  current = account;
  updating = false;
  proposal = null;
  may = true;
});

const show = (node: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {node}
    </QueryClientProvider>,
  );

describe('where to pay', () => {
  it('shows a business the account and the instructions', async () => {
    show(<WhereToPay />);
    expect(await screen.findByText('0123456789')).toBeTruthy();
    expect(screen.getByText('Synthetic Bank')).toBeTruthy();
    expect(screen.getByText('Synthetic AlphaKolect')).toBeTruthy();
    expect(screen.getByText('Quote your business name.')).toBeTruthy();
  });

  it('says plainly when no account is set', async () => {
    current = null;
    show(<WhereToPay />);
    // the words run across a link, so the paragraph is matched whole
    expect(
      await screen.findByText(
        (_, el) =>
          el?.tagName === 'P' &&
          el.textContent === 'AlphaKolect has not set a payment account yet. Contact us before you pay.',
      ),
    ).toBeTruthy();
  });

  it('says the details are being updated when the team has hidden them', async () => {
    current = null;
    updating = true;
    show(<WhereToPay />);
    expect(
      await screen.findByText(
        'AlphaKolect is updating its payment details. Do not pay until they appear here.',
      ),
    ).toBeTruthy();
  });

  it('is proposed by the team, and waits for somebody else', async () => {
    current = null;
    show(<PaymentAccountSettings />);
    fireEvent.change(await screen.findByLabelText('Account name'), { target: { value: ' Synthetic ' } });
    fireEvent.change(screen.getByLabelText('Bank'), { target: { value: 'Synthetic Bank' } });
    fireEvent.change(screen.getByLabelText('Account number'), { target: { value: '0123456789' } });
    fireEvent.click(screen.getByRole('button', { name: 'Propose this account' }));
    expect(await screen.findByText('Proposed. Somebody else must confirm it.')).toBeTruthy();
    expect(sent[0]!.path).toBe('/v1/platform/billing/payment-account/proposals');
    expect(JSON.parse(sent[0]!.body)).toEqual({
      accountName: 'Synthetic',
      bankName: 'Synthetic Bank',
      accountNumber: '0123456789',
      instructions: '',
    });
  });

  it('refuses a number that is not ten digits before sending it', async () => {
    current = null;
    show(<PaymentAccountSettings />);
    fireEvent.change(await screen.findByLabelText('Account name'), { target: { value: 'Synthetic' } });
    fireEvent.change(screen.getByLabelText('Bank'), { target: { value: 'Synthetic Bank' } });
    fireEvent.change(screen.getByLabelText('Account number'), { target: { value: '12345' } });
    fireEvent.submit(screen.getByRole('form', { name: 'Payment account' }));
    expect(await screen.findByText('The account number has ten digits.')).toBeTruthy();
    expect(sent).toEqual([]);
  });

  it('is confirmed by a second person, not by whoever proposed it', async () => {
    proposal = { changeId: 'c-1', account, proposedAt: '2026-12-26T10:00:00.000Z', proposedByYou: true };
    current = null;
    show(<PaymentAccountSettings />);
    expect(await screen.findByText('You proposed it: somebody else must confirm it.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm this account' })).toBeNull();
    cleanup();
    proposal = { changeId: 'c-1', account, proposedAt: '2026-12-26T10:00:00.000Z', proposedByYou: false };
    show(<PaymentAccountSettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm this account' }));
    expect(await screen.findByText('Confirmed. Businesses see this account now.')).toBeTruthy();
    expect(sent.map((s) => s.path)).toEqual(['/v1/platform/billing/payment-account/proposals/c-1/confirm']);
  });

  it('is hidden by one person at once', async () => {
    show(<PaymentAccountSettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Hide the account now' }));
    expect(await screen.findByText('Hidden. Businesses are told it is being updated.')).toBeTruthy();
    expect(sent.map((s) => s.path)).toEqual(['/v1/platform/billing/payment-account/hide']);
  });

  it('offers to hide only when there is an account or a waiting proposal', async () => {
    current = null;
    proposal = null;
    show(<PaymentAccountSettings />);
    expect(await screen.findByText('No account is shown: businesses are told none is set.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Hide the account now' })).toBeNull();
    cleanup();
    proposal = { changeId: 'c-1', account, proposedAt: '2026-12-26T10:00:00.000Z', proposedByYou: true };
    show(<PaymentAccountSettings />);
    expect(await screen.findByRole('button', { name: 'Hide the account now' })).toBeTruthy();
  });

  it('shows it without any action to those who may only read', async () => {
    may = false;
    show(<PaymentAccountSettings />);
    expect(await screen.findByText('0123456789')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
