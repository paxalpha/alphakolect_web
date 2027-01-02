// @vitest-environment jsdom
import { createApiClient } from '@alphakolect/contracts/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Desk } from '../src/agent/desk';
import { AppQueryClient } from '../src/api/query-client';
import { PlatformSession } from '../src/platform/platform-session';
import { BusinessChoice } from '../src/auth/business-choice';
import { SignInForm } from '../src/auth/sign-in-form';
import { SignedIn } from '../src/session/signed-in';

type Answer = { status: number; body?: unknown };
const server = vi.hoisted(() => ({
  answer: (_path: string): Answer => ({ status: 500 }),
  seen: [] as string[],
}));

// The agent's requests go the same way as everyone else's here.
vi.mock('../src/agent/agent-client', async () => ({
  agentApi: (await import('../src/api/client')).api,
}));

vi.mock('../src/api/client', () => ({
  api: () =>
    createApiClient({
      baseUrl: 'http://web.test',
      fetch: async (request: Request) => {
        const path = new URL(request.url).pathname;
        server.seen.push(`${request.method} ${path}`);
        const { status, body } = server.answer(path);
        return new Response(body === undefined ? null : JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    }),
}));

const refusal = (status: number, code: string): Answer => ({
  status,
  body: { error: { code, message: 'server words', requestId: 'req-1' } },
});

const show = (screenUnderTest: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {screenUnderTest}
    </QueryClientProvider>,
  );

afterEach(() => {
  cleanup();
  server.seen.length = 0;
});

describe('sign in', () => {
  const submit = () => {
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'a@example.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'synthetic words' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  };

  it.each([
    [refusal(401, 'INVALID_CREDENTIALS'), /email or password is not right/],
    [refusal(403, 'EMAIL_VERIFICATION_REQUIRED'), /Confirm your email/],
    [refusal(429, 'RATE_LIMITED'), /Too many attempts/],
  ])('shows why it was refused', async (answer, words) => {
    server.answer = () => answer;
    const go = vi.fn();
    show(<SignInForm go={go} />);
    submit();
    expect((await screen.findByRole('alert')).textContent).toMatch(words);
    expect(go).not.toHaveBeenCalled();
  });

  it.each(['INTERNAL_ERROR', 'SOMETHING_NEW', 'constructor'])(
    "shows nothing of the server's words for the code %s",
    async (code) => {
      server.answer = () => refusal(500, code);
      show(<SignInForm go={vi.fn()} />);
      submit();
      expect((await screen.findByRole('alert')).textContent).toBe('The request could not be completed.');
    },
  );

  it.each([
    ['mfa_required', '/login/code'],
    ['mfa_enrollment_required', '/login/enrol'],
  ])('goes to the second factor, not in, when the answer is %s', async (status, path) => {
    server.answer = () => ({ status: 200, body: { status } });
    const go = vi.fn();
    show(<SignInForm go={go} />);
    submit();
    await vi.waitFor(() => expect(go).toHaveBeenCalledWith(path));
    expect(go).not.toHaveBeenCalledWith('/dashboard');
  });

  it.each([
    [{ status: 200, body: { status: 'authenticated', session: {} } }, '/dashboard'],
    [refusal(409, 'MEMBERSHIP_SELECTION_REQUIRED'), '/login/select'],
  ])('goes on to the right place', async (answer, path) => {
    server.answer = () => answer;
    const go = vi.fn();
    show(<SignInForm go={go} />);
    submit();
    await vi.waitFor(() => expect(go).toHaveBeenCalledWith(path));
  });
});

describe('choosing a business', () => {
  it('lists the businesses and opens the chosen one', async () => {
    server.answer = (path) =>
      path.endsWith('memberships')
        ? {
            status: 200,
            body: { memberships: [{ selectionId: 's-1', merchantName: 'Synthetic A', kind: 'owner' }] },
          }
        : { status: 200, body: { status: 'authenticated', session: {} } };
    const go = vi.fn();
    show(<BusinessChoice go={go} />);
    expect(screen.getByRole('status').textContent).toMatch(/Loading/);
    fireEvent.click(await screen.findByRole('button', { name: /Synthetic A/ }));
    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/dashboard'));
    expect(server.seen).toContain('POST /v1/auth/login/select');
  });

  it('sends a person whose challenge has expired back to sign in', async () => {
    server.answer = () => refusal(401, 'INVALID_OR_EXPIRED_TOKEN');
    show(<BusinessChoice go={vi.fn()} />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Sign in again/);
    expect(screen.getByRole('link', { name: 'Back to sign in' })).toBeTruthy();
  });

  it('says so when there is nothing to choose', async () => {
    server.answer = () => ({ status: 200, body: { memberships: [] } });
    show(<BusinessChoice go={vi.fn()} />);
    expect(await screen.findByText(/No business is available/)).toBeTruthy();
  });
});

describe('behind sign-in', () => {
  it('shows nothing of a business without a session, and goes to sign in', async () => {
    server.answer = () => refusal(401, 'UNAUTHENTICATED');
    const go = vi.fn();
    show(
      <SignedIn go={go}>
        <p>private</p>
      </SignedIn>,
    );
    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/login'));
    expect(screen.queryByText('private')).toBeNull();
  });

  it('says on the way to sign in that a session which was there has ended', async () => {
    const cookie = vi.spyOn(document, 'cookie', 'get').mockReturnValue('__Secure-ak_csrf=synthetic');
    server.answer = () => refusal(401, 'UNAUTHENTICATED');
    const go = vi.fn();
    show(
      <SignedIn go={go}>
        <p>private</p>
      </SignedIn>,
    );
    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/login?ended'));
    cookie.mockRestore();
  });

  it('names the business the server answered with', async () => {
    server.answer = () => ({
      status: 200,
      body: { kind: 'owner', merchant: { name: 'Synthetic A' }, permissions: [] },
    });
    show(
      <SignedIn go={vi.fn()}>
        <p>private</p>
      </SignedIn>,
    );
    expect(await screen.findByText('Synthetic A')).toBeTruthy();
    expect(screen.getByText('private')).toBeTruthy();
  });

  const signedIn: Answer = {
    status: 200,
    body: { kind: 'owner', merchant: { name: 'Synthetic A' }, permissions: [] },
  };

  async function pressSignOut(logout: Answer) {
    server.answer = (path) => (path.endsWith('logout') ? logout : signedIn);
    const go = vi.fn();
    show(
      <SignedIn go={go}>
        <p>private</p>
      </SignedIn>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    return go;
  }

  it.each([{ status: 204 }, refusal(401, 'UNAUTHENTICATED')])(
    'goes to sign in once the session has ended',
    async (answer) => {
      const go = await pressSignOut(answer);
      await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/login'));
    },
  );

  it.each([refusal(500, 'INTERNAL_ERROR'), refusal(429, 'RATE_LIMITED'), refusal(403, 'CSRF_FAILED')])(
    'says that sign-out failed and stays, so it can be tried again',
    async (answer) => {
      const go = await pressSignOut(answer);
      expect((await screen.findByRole('alert')).textContent).toMatch(/may still be signed in/);
      expect(go).not.toHaveBeenCalled();
      expect((screen.getByRole('button', { name: 'Sign out' }) as HTMLButtonElement).disabled).toBe(false);
    },
  );

  it.each([
    [refusal(500, 'INTERNAL_ERROR'), true],
    [refusal(429, 'RATE_LIMITED'), true],
    [refusal(401, 'UNAUTHENTICATED'), false],
    [refusal(403, 'FORBIDDEN'), false],
    [refusal(404, 'NOT_FOUND'), false],
  ])('keeps the page when a reload fails only for the moment', async (answer, kept) => {
    server.answer = () => signedIn;
    const cache = new AppQueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={cache}>
        <SignedIn go={vi.fn()}>
          <p>unfinished</p>
        </SignedIn>
      </QueryClientProvider>,
    );
    expect(await screen.findByText('unfinished')).toBeTruthy();
    // Noted as it happens: an ended session empties the cache at once, and the failure is gone before a look at it.
    let failed = false;
    cache.getQueryCache().subscribe((event) => {
      if (
        event.type === 'updated' &&
        event.action.type === 'error' &&
        event.query.queryKey[0] === 'membership'
      )
        failed = true;
    });
    server.answer = () => answer;
    await act(() => cache.invalidateQueries());
    await vi.waitFor(() => expect(failed).toBe(true));
    await vi.waitFor(() => expect(screen.queryByText('unfinished') !== null).toBe(kept));
  });

  it.each([
    [
      'platform team',
      <PlatformSession key="p">
        <p>unfinished</p>
      </PlatformSession>,
      { audience: 'platform', scope: 'full', permissions: [] },
      'unfinished',
    ],
    [
      'agent',
      <Desk key="a" token="t" onEnded={vi.fn()} />,
      { merchant: { name: 'Synthetic A' } },
      'Synthetic A',
    ],
  ])('does the same for the %s', async (_who, under, body, words) => {
    for (const [status, code] of [
      [401, 'UNAUTHENTICATED'],
      [403, 'FORBIDDEN'],
      [404, 'NOT_FOUND'],
    ] as const) {
      // Only the session itself answers; what the pages inside ask for is beside the point.
      server.answer = (path) =>
        /\/(auth\/session|agent\/membership)$/.test(path) ? { status: 200, body } : refusal(403, 'FORBIDDEN');
      const cache = new AppQueryClient({ defaultOptions: { queries: { retry: false } } });
      render(<QueryClientProvider client={cache}>{under}</QueryClientProvider>);
      expect(await screen.findByText(words)).toBeTruthy();
      server.answer = () => refusal(500, 'INTERNAL_ERROR');
      await act(() => cache.invalidateQueries());
      expect(screen.queryByText(words)).toBeTruthy();
      server.answer = () => refusal(status, code);
      await act(() => cache.invalidateQueries());
      await vi.waitFor(() => expect(screen.queryByText(words)).toBeNull());
      server.answer = () => refusal(500, 'INTERNAL_ERROR');
      await act(() => cache.invalidateQueries());
      expect(screen.queryByText(words)).toBeNull();
      cleanup();
    }
  });

  it('shows a failure with its reference and offers to try again', async () => {
    server.answer = () => refusal(500, 'INTERNAL_ERROR');
    show(
      <SignedIn go={vi.fn()}>
        <p>private</p>
      </SignedIn>,
    );
    expect((await screen.findByRole('alert')).textContent).toMatch(/req-1/);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});
