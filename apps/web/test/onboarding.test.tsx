// @vitest-environment jsdom
import { createApiClient } from '@alphakolect/contracts/client';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AcceptInvitation } from '../src/auth/accept-invitation';
import { ChoosePassword } from '../src/auth/choose-password';
import { ConfirmEmail } from '../src/auth/confirm-email';
import { ForgotPassword } from '../src/auth/forgot-password';
import { tokenIn } from '../src/auth/fragment-token';
import { SignUpForm } from '../src/auth/sign-up-form';

type Answer = { status: number; body?: unknown };
const server = vi.hoisted(() => ({
  routes: {} as Record<string, () => Answer>,
  sent: [] as Array<{ call: string; url: string; body: unknown }>,
}));

vi.mock('../src/api/client', () => ({
  api: () =>
    createApiClient({
      baseUrl: 'http://web.test',
      fetch: async (request: Request) => {
        const call = `${request.method} ${new URL(request.url).pathname}`;
        const text = await request.text();
        server.sent.push({ call, url: request.url, body: text ? JSON.parse(text) : undefined });
        const { status, body } = server.routes[call]?.() ?? { status: 500 };
        return new Response(body === undefined ? null : JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    }),
}));

const done = (status: number) => () => ({ status });
const refuse = (status: number, code: string) => () => ({
  status,
  body: { error: { code, message: 'server words', requestId: 'req-1' } },
});
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const bodies = (call: string) => server.sent.filter((s) => s.call === call).map((s) => s.body);
const PASSWORD = 'synthetic long password';

/** The page as an email link opens it. */
const opened = (path: string) => window.history.replaceState(null, '', path);

afterEach(() => {
  cleanup();
  server.sent.length = 0;
  server.routes = {};
  opened('/dashboard');
});

describe('the token in a link', () => {
  it.each([
    ['#token=abc.DEF-1_2~3', 'abc.DEF-1_2~3'],
    ['token=abc', 'abc'],
    ['#other=1&token=abc', 'abc'],
    ['#token=', undefined],
    ['', undefined],
  ])('is read from %j', (hash, token) => {
    expect(tokenIn(hash)).toBe(token);
  });

  it('is taken out of the address and sent in the body only', async () => {
    server.routes['POST /v1/auth/password/setup'] = done(204);
    opened('/set-password#token=secret-token-1');
    render(<ChoosePassword kind="setup" />);
    await screen.findByLabelText('New password');
    expect(window.location.href).not.toContain('secret-token-1');
    expect(window.location.hash).toBe('');

    type('New password', PASSWORD);
    type('Repeat the password', PASSWORD);
    press('Save the password');
    expect(await screen.findByText('Your password is saved.')).toBeTruthy();
    expect(bodies('POST /v1/auth/password/setup')).toEqual([{ token: 'secret-token-1', password: PASSWORD }]);
    expect(server.sent[0]!.url).not.toContain('secret-token-1');
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
    expect(document.cookie).toBe('');
  });

  it('is needed: without it nothing is asked and nothing is sent', async () => {
    opened('/reset-password');
    render(<ChoosePassword kind="reset" />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/link is incomplete/);
    expect(screen.queryByLabelText('New password')).toBeNull();
    expect(server.sent).toHaveLength(0);
  });
});

describe('choosing a password', () => {
  async function open(kind: 'reset' | 'setup') {
    opened(`/${kind}#token=t-1`);
    render(<ChoosePassword kind={kind} />);
    await screen.findByLabelText('New password');
  }

  it('resets a forgotten one through its own operation', async () => {
    server.routes['POST /v1/auth/password/reset'] = done(204);
    await open('reset');
    type('New password', PASSWORD);
    type('Repeat the password', PASSWORD);
    press('Save the password');
    expect(await screen.findByText(/Your password is changed/)).toBeTruthy();
    expect(bodies('POST /v1/auth/password/reset')).toHaveLength(1);
  });

  it('sends nothing when the two entries differ or are too short', async () => {
    await open('setup');
    type('New password', PASSWORD);
    type('Repeat the password', `${PASSWORD}x`);
    press('Save the password');
    expect((await screen.findByRole('alert')).textContent).toMatch(/not the same/);
    type('New password', 'short');
    type('Repeat the password', 'short');
    press('Save the password');
    expect((await screen.findByRole('alert')).textContent).toMatch(/too short/);
    expect(server.sent).toHaveLength(0);
  });

  it.each([
    [refuse(400, 'INVALID_OR_EXPIRED_TOKEN'), /expired or was already used/],
    [refuse(422, 'WEAK_PASSWORD'), /longer or less common/],
    [refuse(429, 'RATE_LIMITED'), /Too many attempts/],
  ])('says why it was refused and stays', async (answer, words) => {
    server.routes['POST /v1/auth/password/setup'] = answer;
    await open('setup');
    type('New password', PASSWORD);
    type('Repeat the password', PASSWORD);
    press('Save the password');
    expect((await screen.findByRole('alert')).textContent).toMatch(words);
    expect(screen.queryByText('Your password is saved.')).toBeNull();
  });
});

describe('signing up', () => {
  const fill = () => {
    type('Business name', 'Synthetic Business');
    type('Your email address', 'owner@example.test');
    type('New password', PASSWORD);
    type('Repeat the password', PASSWORD);
  };

  it('sends the details once and says a link is on its way, without saying whether the address is known', async () => {
    server.routes['POST /v1/auth/signup'] = () => ({
      status: 202,
      body: { status: 'verification_email_sent' },
    });
    server.routes['POST /v1/auth/email/resend'] = () => ({
      status: 202,
      body: { status: 'verification_email_sent' },
    });
    render(<SignUpForm />);
    fill();
    press('Create the business account');
    expect((await screen.findByRole('status')).textContent).toMatch(/If owner@example.test can be used/);
    expect(bodies('POST /v1/auth/signup')).toEqual([
      { email: 'owner@example.test', password: PASSWORD, businessName: 'Synthetic Business' },
    ]);
    press('Send the link again');
    expect(await screen.findByText(/waiting for confirmation/)).toBeTruthy();
    expect(bodies('POST /v1/auth/email/resend')).toEqual([{ email: 'owner@example.test' }]);
  });

  it('keeps the form after a refusal', async () => {
    server.routes['POST /v1/auth/signup'] = refuse(422, 'WEAK_PASSWORD');
    render(<SignUpForm />);
    fill();
    press('Create the business account');
    expect((await screen.findByRole('alert')).textContent).toMatch(/longer or less common/);
    expect(screen.getByLabelText('Business name')).toBeTruthy();
  });
});

describe('the other email pages', () => {
  it('confirms an address only when the person presses the button', async () => {
    server.routes['POST /v1/auth/email/verify'] = done(204);
    opened('/verify-email#token=v-1');
    render(<ConfirmEmail />);
    const button = await screen.findByRole('button', { name: 'Confirm my email address' });
    expect(server.sent).toHaveLength(0);
    fireEvent.click(button);
    expect(await screen.findByText('Your email address is confirmed.')).toBeTruthy();
    expect(bodies('POST /v1/auth/email/verify')).toEqual([{ token: 'v-1' }]);
  });

  it('says what to do about a used link', async () => {
    server.routes['POST /v1/auth/email/verify'] = refuse(400, 'INVALID_OR_EXPIRED_TOKEN');
    opened('/verify-email#token=v-1');
    render(<ConfirmEmail />);
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm my email address' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Ask for a new one/);
  });

  it('asks for a reset link and answers the same for any address', async () => {
    server.routes['POST /v1/auth/password/forgot'] = () => ({
      status: 202,
      body: { status: 'password_email_sent' },
    });
    render(<ForgotPassword />);
    type('Your email address', 'someone@example.test');
    press('Send me a link');
    expect((await screen.findByRole('status')).textContent).toMatch(
      /If someone@example.test belongs to an account/,
    );
    expect(bodies('POST /v1/auth/password/forgot')).toEqual([{ email: 'someone@example.test' }]);
  });

  it('joins a business with the account’s own email and password', async () => {
    server.routes['POST /v1/auth/invitations/accept'] = done(204);
    opened('/accept-invitation#token=i-1');
    render(<AcceptInvitation />);
    await screen.findByLabelText('Your password');
    type('Your email address', 'staff@example.test');
    type('Your password', PASSWORD);
    press('Join the business');
    expect(await screen.findByText('You have joined the business.')).toBeTruthy();
    expect(bodies('POST /v1/auth/invitations/accept')).toEqual([
      { token: 'i-1', email: 'staff@example.test', password: PASSWORD },
    ]);
  });

  it('says that an invitation cannot be accepted without saying why', async () => {
    server.routes['POST /v1/auth/invitations/accept'] = refuse(400, 'INVALID_INVITATION');
    opened('/accept-invitation#token=i-1');
    render(<AcceptInvitation />);
    await screen.findByLabelText('Your password');
    type('Your email address', 'staff@example.test');
    type('Your password', PASSWORD);
    press('Join the business');
    expect((await screen.findByRole('alert')).textContent).toMatch(/cannot be accepted/);
  });
});

describe('a newer link in the same tab', () => {
  it('replaces the older one, because only the fragment changed and the page was not loaded again', async () => {
    server.routes['POST /v1/auth/email/verify'] = done(204);
    opened('/verify-email#token=first');
    render(<ConfirmEmail />);
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm my email address' }));
    await screen.findByText('Your email address is confirmed.');

    opened('/verify-email#token=second');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm my email address' }));
    await vi.waitFor(() => expect(bodies('POST /v1/auth/email/verify')).toHaveLength(2));
    expect(bodies('POST /v1/auth/email/verify')).toEqual([{ token: 'first' }, { token: 'second' }]);
    expect(window.location.hash).toBe('');
  });

  it('starts the page afresh when the very same link is opened again', async () => {
    server.routes['POST /v1/auth/email/verify'] = done(204);
    opened('/verify-email#token=same');
    render(<ConfirmEmail />);
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm my email address' }));
    await screen.findByText('Your email address is confirmed.');

    opened('/verify-email#token=same');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    expect(await screen.findByRole('button', { name: 'Confirm my email address' })).toBeTruthy();
    expect(screen.queryByText('Your email address is confirmed.')).toBeNull();
    expect(window.location.hash).toBe('');
  });
});
