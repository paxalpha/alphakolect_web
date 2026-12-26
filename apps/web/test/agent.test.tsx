// @vitest-environment jsdom
import { createApiClient } from '@alphakolect/contracts/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentApp } from '../src/agent/agent-app';

type Answer = { status: number; body?: unknown } | 'unreachable';
const server = vi.hoisted(() => ({
  routes: {} as Record<string, (url?: URL) => Answer>,
  sent: [] as Array<{ call: string; authorization: string | null; key: string | null; body: unknown }>,
  left: [] as string[],
}));

vi.mock('../src/agent/agent-client', () => ({
  agentApi: (token: string | undefined) =>
    createApiClient({
      baseUrl: 'http://web.test',
      fetch: async (request: Request) => {
        if (token) request.headers.set('Authorization', `Bearer ${token}`);
        const call = `${request.method} ${new URL(request.url).pathname}`;
        const text = await request.text();
        server.sent.push({
          call,
          authorization: request.headers.get('Authorization'),
          key: request.headers.get('idempotency-key'),
          body: text ? JSON.parse(text) : undefined,
        });
        const answer = server.routes[call]?.(new URL(request.url)) ?? { status: 500 };
        if (answer === 'unreachable') throw new TypeError('network');
        return new Response(answer.body === undefined ? null : JSON.stringify(answer.body), {
          status: answer.status,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    }),
}));
vi.mock('../src/ui/visit', () => ({ visit: (path: string) => server.left.push(path) }));

const ok =
  (body: unknown, status = 200) =>
  () => ({ status, body });
const refuse = (status: number, code: string) =>
  ok({ error: { code, message: 'server words', requestId: 'r-1' } }, status);
const naira = (amountMinor: string) => ({ amountMinor, currency: 'NGN' });
const page = (items: unknown[]) => ok({ items, nextCursor: null });
const ada = { customerId: 'c-1', fullName: 'Synthetic Ada', phone: '+2348000000001', status: 'active' };
const recorded = {
  collectionId: 'k-1',
  customerId: 'c-1',
  amount: naira('150050'),
  collectedOn: '2026-12-06',
  status: 'recorded',
};

const desk = (extra: Record<string, (url?: URL) => Answer> = {}) => {
  server.routes = {
    'POST /v1/auth/agent/login': ok({ status: 'authenticated', accessToken: 'tok-1', session: {} }),
    'GET /v1/agent/membership': ok({ merchant: { name: 'Synthetic A' }, permissions: [] }),
    'GET /v1/agent/customers': page([ada]),
    'GET /v1/agent/collections': page([]),
    'POST /v1/auth/logout': () => ({ status: 204 }),
    ...extra,
  };
};
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const calls = (call: string) => server.sent.filter((sent) => sent.call === call);

function show() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AgentApp />
    </QueryClientProvider>,
  );
}

async function signIn() {
  show();
  type('Email', 'agent@example.test');
  type('Password', 'synthetic password');
  press('Sign in');
  await screen.findByText('Synthetic A');
}

async function reviewEntry(amount: string) {
  type('Find a customer', 'Ada');
  press('Find');
  fireEvent.click(await screen.findByRole('radio', { name: /Synthetic Ada/ }));
  type(/Cash collected/, amount);
  press('Review');
}

afterEach(() => {
  cleanup();
  server.sent.length = 0;
  server.left.length = 0;
});

describe('the agent’s page', () => {
  it('totals today and what awaits approval from every page', async () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());
    const item = (collectionId: string, collectedOn: string, status: string, amountMinor: string) => ({
      ...recorded,
      collectionId,
      collectedOn,
      status,
      amount: naira(amountMinor),
    });
    desk({
      // Two pages, told apart by the cursor, whoever asks.
      'GET /v1/agent/collections': (url) => ({
        status: 200,
        body: url?.searchParams.get('cursor')
          ? {
              items: [
                item('k-2', today, 'recorded', '2500'),
                item('k-3', today, 'cancelled', '99900'),
                item('k-4', today, 'approved', '100'),
              ],
              nextCursor: null,
            }
          : { items: [item('k-1', '2020-01-01', 'recorded', '10000')], nextCursor: 'next' },
      }),
    });
    await signIn();
    expect(await screen.findByText('NGN 26.00 (2)')).toBeTruthy();
    expect(screen.getByText('NGN 125.00 (2)')).toBeTruthy();
  });

  it('says that the session ends on reload, signs in, and keeps the token in memory only', async () => {
    desk();
    show();
    expect(screen.getByText(/only until you reload it/)).toBeTruthy();
    type('Email', 'agent@example.test');
    type('Password', 'synthetic password');
    press('Sign in');
    expect(await screen.findByText('Synthetic A')).toBeTruthy();
    expect(calls('POST /v1/auth/agent/login')[0]!.body).toEqual({
      email: 'agent@example.test',
      password: 'synthetic password',
    });
    expect(calls('POST /v1/auth/agent/login')[0]!.authorization).toBeNull();
    expect(calls('GET /v1/agent/membership')[0]!.authorization).toBe('Bearer tok-1');
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
    expect(document.cookie).toBe('');
    expect(window.location.href).not.toContain('tok-1');
  });

  it('records only after a confirmation, once, with a key that makes a repeat the same entry', async () => {
    desk({ 'POST /v1/agent/collections': ok(recorded, 201) });
    await signIn();
    await reviewEntry('1,500.50');
    expect(calls('POST /v1/agent/collections')).toHaveLength(0);
    const confirm = screen.getByRole('button', { name: 'Confirm and record' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect((await screen.findByRole('status')).textContent).toMatch(
      /Recorded NGN 1,500.50 from Synthetic Ada/,
    );
    const sent = calls('POST /v1/agent/collections');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toEqual({ customerId: 'c-1', amountMinor: '150050' });
    expect(sent[0]!.key).toMatch(/^[!-~]{8,200}$/);
    expect(sent[0]!.authorization).toBe('Bearer tok-1');
  });

  it('repeats the same entry under the same key when no answer came', async () => {
    desk({ 'POST /v1/agent/collections': () => 'unreachable' });
    await signIn();
    await reviewEntry('1500');
    press('Confirm and record');
    expect((await screen.findByRole('alert')).textContent).toMatch(/outcome is still unknown/);
    expect((screen.getByLabelText(/Cash collected/) as HTMLInputElement).matches(':disabled')).toBe(true);
    desk({ 'POST /v1/agent/collections': ok(recorded, 201) });
    press('Retry this entry');
    await screen.findByRole('status');
    const keys = calls('POST /v1/agent/collections').map((sent) => sent.key);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it('uses a new key for another amount after the original request is refused', async () => {
    desk({ 'POST /v1/agent/collections': refuse(422, 'INVALID_AMOUNT') });
    await signIn();
    await reviewEntry('1500');
    press('Confirm and record');
    await screen.findByRole('alert');
    desk({ 'POST /v1/agent/collections': ok({ ...recorded, amount: naira('160000') }, 201) });
    type(/Cash collected/, '1600');
    press('Review');
    press('Confirm and record');
    await vi.waitFor(() => expect(calls('POST /v1/agent/collections')).toHaveLength(2));
    const [first, second] = calls('POST /v1/agent/collections');
    expect(first!.key).not.toBe(second!.key);
  });

  it('refuses an amount it cannot read exactly, or zero, without sending anything', async () => {
    desk();
    await signIn();
    await reviewEntry('0');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Enter the cash collected/);
    type(/Cash collected/, '1.500,50');
    press('Review');
    expect(screen.queryByRole('button', { name: 'Confirm and record' })).toBeNull();
    expect(calls('POST /v1/agent/collections')).toHaveLength(0);
  });

  it('says why a record was refused, and does not offer to repeat it', async () => {
    desk({ 'POST /v1/agent/collections': refuse(422, 'NOT_ENROLLED') });
    await signIn();
    await reviewEntry('1500');
    press('Confirm and record');
    expect((await screen.findByRole('alert')).textContent).toMatch(/not on a savings package/);
    expect(screen.queryByRole('button', { name: 'Confirm and record' })).toBeNull();
  });

  it('goes back to sign-in, saying so, when the session has ended', async () => {
    desk();
    await signIn();
    desk({ 'GET /v1/agent/customers': refuse(401, 'UNAUTHENTICATED') });
    type('Find a customer', 'Ada');
    press('Find');
    expect((await screen.findByText('Your session has ended. Sign in again.')).tagName).toBe('P');
    expect(screen.getByLabelText('Password')).toBeTruthy();
  });

  const twoBusinesses = ok({
    status: 'membership_selection_required',
    selectionToken: 'choose-1',
    memberships: [
      { selectionId: 'm-a', merchantName: 'Synthetic A' },
      { selectionId: 'm-b', merchantName: 'Synthetic B' },
    ],
  });

  it('lets an agent of two businesses choose one, then holds that session', async () => {
    desk({
      'POST /v1/auth/agent/login': twoBusinesses,
      'POST /v1/auth/agent/login/select': ok({ accessToken: 'tok-b' }),
    });
    show();
    type('Email', 'agent@example.test');
    type('Password', 'synthetic password');
    press('Sign in');
    fireEvent.click(await screen.findByRole('button', { name: 'Synthetic B' }));
    await screen.findByRole('button', { name: 'Sign out' });
    expect(calls('POST /v1/auth/agent/login/select')[0]!.body).toEqual({
      selectionToken: 'choose-1',
      selectionId: 'm-b',
    });
    expect(calls('GET /v1/agent/membership')[0]!.authorization).toBe('Bearer tok-b');
  });

  it('goes back to the password when the choice has expired', async () => {
    desk({
      'POST /v1/auth/agent/login': twoBusinesses,
      'POST /v1/auth/agent/login/select': refuse(401, 'INVALID_OR_EXPIRED_TOKEN'),
    });
    show();
    type('Email', 'agent@example.test');
    type('Password', 'synthetic password');
    press('Sign in');
    fireEvent.click(await screen.findByRole('button', { name: 'Synthetic A' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Sign in again/);
    expect(screen.getByLabelText('Password')).toBeTruthy();
  });

  it('signs out through the server and reloads the page', async () => {
    desk();
    await signIn();
    press('Sign out');
    await vi.waitFor(() => expect(server.left).toEqual(['/agent']));
    expect(calls('POST /v1/auth/logout')[0]!.authorization).toBe('Bearer tok-1');
  });

  it('stays, and says so, when sign-out failed', async () => {
    desk({ 'POST /v1/auth/logout': refuse(500, 'INTERNAL_ERROR') });
    await signIn();
    press('Sign out');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Sign-out did not complete/);
    expect(server.left).toEqual([]);
  });
});
