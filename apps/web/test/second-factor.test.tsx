// @vitest-environment jsdom
import { createApiClient } from '@alphakolect/contracts/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BusinessChoice } from '../src/auth/business-choice';
import { EnrolFactor } from '../src/auth/enrol-factor';
import { VerifyCode } from '../src/auth/verify-code';
import { SignedIn } from '../src/session/signed-in';

type Answer = { status: number; body?: unknown };
const server = vi.hoisted(() => ({
  routes: {} as Record<string, () => Answer>,
  sent: [] as Array<{ call: string; body: unknown }>,
}));

vi.mock('../src/api/client', () => ({
  api: () =>
    createApiClient({
      baseUrl: 'http://web.test',
      fetch: async (request: Request) => {
        const call = `${request.method} ${new URL(request.url).pathname}`;
        const text = await request.text();
        server.sent.push({ call, body: text ? JSON.parse(text) : undefined });
        const { status, body } = server.routes[call]?.() ?? { status: 500 };
        return new Response(body === undefined ? null : JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    }),
}));

const ok = (body: unknown) => () => ({ status: 200, body });
const refuse = (status: number, code: string) => () => ({
  status,
  body: { error: { code, message: 'server words', requestId: 'req-1' } },
});
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const bodies = (call: string) => server.sent.filter((s) => s.call === call).map((s) => s.body);

afterEach(() => {
  cleanup();
  server.sent.length = 0;
  server.routes = {};
});

describe('the code at sign-in', () => {
  const VERIFY = 'POST /v1/auth/mfa/verify';

  it('sends the six digits and goes in', async () => {
    server.routes[VERIFY] = ok({ status: 'authenticated', session: {} });
    const go = vi.fn();
    render(<VerifyCode go={go} />);
    type('Code from your authenticator app', '123 456');
    press('Continue');
    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/dashboard'));
    expect(bodies(VERIFY)).toEqual([{ code: '123456' }]);
  });

  it('sends a recovery code as one', async () => {
    server.routes[VERIFY] = ok({ status: 'authenticated', session: {} });
    const go = vi.fn();
    render(<VerifyCode go={go} />);
    press('Use a recovery code instead');
    type('Recovery code', ' synthetic-code ');
    press('Continue');
    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/dashboard'));
    expect(bodies(VERIFY)).toEqual([{ recoveryCode: 'synthetic-code' }]);
  });

  it('sends nothing that is not six digits', async () => {
    render(<VerifyCode go={vi.fn()} />);
    type('Code from your authenticator app', '12345');
    press('Continue');
    expect((await screen.findByRole('alert')).textContent).toMatch(/six digits/);
    expect(server.sent).toHaveLength(0);
  });

  it.each([
    [refuse(401, 'INVALID_MFA_CODE'), /code is not right/],
    [refuse(401, 'INVALID_OR_EXPIRED_TOKEN'), /Sign in again/],
    [refuse(429, 'RATE_LIMITED'), /Too many attempts/],
  ])('says why it was refused and stays', async (answer, words) => {
    server.routes[VERIFY] = answer;
    const go = vi.fn();
    render(<VerifyCode go={go} />);
    type('Code from your authenticator app', '123456');
    press('Continue');
    expect((await screen.findByRole('alert')).textContent).toMatch(words);
    expect(go).not.toHaveBeenCalled();
  });
});

describe('setting up the second factor', () => {
  const BEGIN = 'POST /v1/auth/mfa/totp/enrollment';
  const CONFIRM = 'POST /v1/auth/mfa/totp/confirm';
  const secret = 'SYNTHETICSECRET234';
  const codes = Array.from({ length: 10 }, (_, i) => `synthetic-recovery-${i}`);

  it('asks for nothing until the person starts', () => {
    render(<EnrolFactor go={vi.fn()} />);
    expect(server.sent).toHaveLength(0);
  });

  it('shows the key, confirms, shows the codes once and keeps them nowhere', async () => {
    server.routes[BEGIN] = ok({ otpauthUri: `otpauth://totp/Synthetic?secret=${secret}`, secret });
    server.routes[CONFIRM] = ok({ session: {}, recoveryCodes: codes });
    const go = vi.fn();
    render(<EnrolFactor go={go} />);
    press('Set up the second factor');
    expect(await screen.findByRole('img', { name: /QR code/ })).toBeTruthy();
    expect(screen.getByText(secret)).toBeTruthy();

    type('Code the app shows', '654321');
    press('Confirm');
    expect((await screen.findByRole('list', { name: 'Recovery codes' })).children).toHaveLength(10);
    expect(bodies(CONFIRM)).toEqual([{ code: '654321' }]);
    expect(screen.queryByText(secret)).toBeNull();

    const onwards = screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement;
    expect(onwards.disabled).toBe(true);
    const leaving = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);

    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(onwards);
    expect(go).toHaveBeenCalledWith('/dashboard');
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
    expect(window.location.href).not.toContain('synthetic-recovery');
  });

  const WITH_PASSWORD = 'POST /v1/auth/mfa/totp/enrollment/password';

  it('asks a fully signed-in person for the password, in a body, and only then shows the key', async () => {
    server.routes[BEGIN] = refuse(403, 'PASSWORD_CONFIRMATION_REQUIRED');
    server.routes[WITH_PASSWORD] = ok({ otpauthUri: `otpauth://totp/Synthetic?secret=${secret}`, secret });
    render(<EnrolFactor go={vi.fn()} />);
    press('Set up the second factor');
    await screen.findByLabelText('Your password');
    expect(bodies(BEGIN)).toEqual([undefined]);
    expect(screen.queryByText(secret)).toBeNull();

    type('Your password', 'synthetic long password');
    press('Continue');
    expect(await screen.findByText(secret)).toBeTruthy();
    expect(bodies(WITH_PASSWORD)).toEqual([{ password: 'synthetic long password' }]);
    expect(screen.queryByLabelText('Your password')).toBeNull();
  });

  it('stays at the password after a wrong one, and does not keep it', async () => {
    server.routes[BEGIN] = refuse(403, 'PASSWORD_CONFIRMATION_REQUIRED');
    server.routes[WITH_PASSWORD] = refuse(401, 'INVALID_CREDENTIALS');
    render(<EnrolFactor go={vi.fn()} />);
    press('Set up the second factor');
    await screen.findByLabelText('Your password');
    type('Your password', 'not it, not at all');
    press('Continue');
    expect((await screen.findByRole('alert')).textContent).toBe('The password is not right.');
    expect((screen.getByLabelText('Your password') as HTMLInputElement).value).toBe('');
  });

  it('says so when a factor is already set up', async () => {
    server.routes[BEGIN] = refuse(409, 'MFA_ALREADY_ENROLLED');
    render(<EnrolFactor go={vi.fn()} />);
    press('Set up the second factor');
    expect((await screen.findByRole('alert')).textContent).toMatch(/already set up/);
  });

  it('stays on the key after a wrong code', async () => {
    server.routes[BEGIN] = ok({ otpauthUri: `otpauth://totp/Synthetic?secret=${secret}`, secret });
    server.routes[CONFIRM] = refuse(401, 'INVALID_MFA_CODE');
    render(<EnrolFactor go={vi.fn()} />);
    press('Set up the second factor');
    await screen.findByLabelText('Code the app shows');
    type('Code the app shows', '000000');
    press('Confirm');
    expect((await screen.findByRole('alert')).textContent).toMatch(/code is not right/);
    expect(screen.getByText(secret)).toBeTruthy();
  });
});

describe('being sent to the second factor', () => {
  const inside = (under: React.ReactNode) =>
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        {under}
      </QueryClientProvider>,
    );

  const choices = ok({ memberships: [{ selectionId: 's-1', merchantName: 'Synthetic A', kind: 'owner' }] });

  it.each([
    [refuse(403, 'MFA_REQUIRED'), '/login/code'],
    [ok({ status: 'authenticated', session: { scope: 'mfa_enrollment' } }), '/login/enrol'],
  ])('after choosing a business', async (answer, path) => {
    server.routes['GET /v1/auth/login/memberships'] = choices;
    server.routes['POST /v1/auth/login/select'] = answer;
    const go = vi.fn();
    inside(<BusinessChoice go={go} />);
    fireEvent.click(await screen.findByRole('button', { name: /Synthetic A/ }));
    await vi.waitFor(() => expect(go).toHaveBeenCalledWith(path));
    expect(go).not.toHaveBeenCalledWith('/dashboard');
  });

  it('when the session can only enrol', async () => {
    server.routes['GET /v1/merchant/membership'] = refuse(403, 'MFA_ENROLLMENT_REQUIRED');
    const go = vi.fn();
    inside(
      <SignedIn go={go}>
        <p>private</p>
      </SignedIn>,
    );
    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/login/enrol'));
    expect(screen.queryByText('private')).toBeNull();
  });
});
