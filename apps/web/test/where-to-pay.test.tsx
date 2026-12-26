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
const sent: string[] = [];

vi.mock('../src/api/client', () => ({
  api: () =>
    createApiClient({
      baseUrl: 'http://web.test',
      fetch: async (r: Request) => {
        if (r.method === 'PUT') sent.push(await r.text());
        const [status, body] = r.method === 'PUT' ? [204, null] : [200, { account: current }];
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

  it('is saved by the team, with what was typed', async () => {
    current = null;
    show(<PaymentAccountSettings />);
    fireEvent.change(await screen.findByLabelText('Account name'), { target: { value: ' Synthetic ' } });
    fireEvent.change(screen.getByLabelText('Bank'), { target: { value: 'Synthetic Bank' } });
    fireEvent.change(screen.getByLabelText('Account number'), { target: { value: '0123456789' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save the account' }));
    expect(await screen.findByText('Saved. Businesses see this account now.')).toBeTruthy();
    expect(JSON.parse(sent[0]!)).toEqual({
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

  it('shows it without a form to those who may only read', async () => {
    may = false;
    show(<PaymentAccountSettings />);
    expect(await screen.findByText('0123456789')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save the account' })).toBeNull();
  });
});
