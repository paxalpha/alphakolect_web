// @vitest-environment jsdom
import { createApiClient } from '@alphakolect/contracts/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CustomerDetail } from '../src/customers/customer-detail';
import { SignedIn } from '../src/session/signed-in';

// Sections of the customer page sit side by side. Two with one key, behind a place that renders nothing, make React
// keep the first on screen when the record changes: old personal details stay there.

const server = vi.hoisted(() => ({
  answer: (_call: string): { status: number; body?: unknown } => ({ status: 403 }),
}));

vi.mock('../src/api/client', () => ({
  api: () =>
    createApiClient({
      baseUrl: 'http://web.test',
      fetch: async (request: Request) => {
        const { status, body } = server.answer(`${request.method} ${new URL(request.url).pathname}`);
        return new Response(JSON.stringify(body ?? { error: { code: 'FORBIDDEN' } }), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    }),
}));

const person = (customerId: string, fullName: string, phone: string) => ({
  customerId,
  fullName,
  phone,
  email: null,
  nickname: null,
  address: `${fullName} Row`,
  branchId: 'b-1',
  agentMembershipId: null,
  status: 'active',
  appAccess: false,
  createdAt: '2026-12-01T09:00:00.000Z',
  updatedAt: '2026-12-01T09:00:00.000Z',
});
const ada = person('c-1', 'Synthetic Ada', '+2348000000001');
const bo = person('c-2', 'Synthetic Bo', '+2348000000002');

/** A person who may change and remove customers, and may not read savings. */
function open() {
  const records: Record<string, object> = { 'c-1': ada, 'c-2': bo };
  server.answer = (call) => {
    if (call === 'GET /v1/merchant/membership')
      return {
        status: 200,
        body: {
          kind: 'owner',
          branchId: null,
          merchant: { name: 'Synthetic A' },
          permissions: [
            'merchant.customers.read',
            'merchant.customers.manage',
            'merchant.customers.anonymise',
          ],
        },
      };
    const [, id, rest] = call.match(/\/customers\/(c-\d)(\/anonymisation)?$/) ?? [];
    if (!id) return { status: 403 };
    if (call.startsWith('PATCH ')) records[id] = { ...records[id], phone: '+2348999999999' };
    if (rest)
      records[id] = {
        ...records[id],
        fullName: 'Removed customer',
        phone: null,
        address: null,
        status: 'anonymised',
      };
    return { status: 200, body: records[id] };
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const at = (customerId: string) => (
    <QueryClientProvider client={client}>
      <SignedIn go={vi.fn()}>
        <CustomerDetail customerId={customerId} />
      </SignedIn>
    </QueryClientProvider>
  );
  const view = render(at('c-1'));
  return { go: (customerId: string) => view.rerender(at(customerId)) };
}

const details = () => screen.getAllByRole('region', { name: 'Customer details' });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const gone = (...words: string[]) => {
  for (const word of words) expect(screen.queryByText(word)).toBeNull();
};

afterEach(cleanup);

describe('the customer page without the savings permission', () => {
  it('shows one set of details after an edit, and the old phone nowhere', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit details' }));
    fireEvent.change(screen.getByLabelText('Phone'), { target: { value: '+2348999999999' } });
    press('Save details');
    await screen.findByText('Customer details saved.');
    expect(details()).toHaveLength(1);
    expect(within(details()[0]!).getByText('+2348999999999')).toBeTruthy();
    gone(ada.phone);
  });

  it('leaves nothing personal on screen after the details are removed', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove personal details' }));
    fireEvent.change(screen.getByLabelText('Type REMOVE to confirm'), { target: { value: 'REMOVE' } });
    press('Permanently remove details');
    await screen.findByText('Personal details removed.');
    expect(details()).toHaveLength(1);
    gone(ada.fullName, ada.phone, ada.address);
  });

  it('shows nothing of one customer on the next', async () => {
    const page = open();
    await screen.findByText(ada.phone);
    page.go('c-2');
    await screen.findByText(bo.phone);
    expect(details()).toHaveLength(1);
    gone(ada.fullName, ada.phone, ada.address);
  });
});
