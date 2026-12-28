'use client';

import { useLayoutEffect, useState } from 'react';
import { api, type Schemas } from '../api/client';
import { ApiError, unwrap } from '../api/errors';
import { refusalMessage } from '../api/messages';
import { QrCode } from '../ui/qr-code';
import { useHydrated } from '../ui/use-hydrated';

// Setting up the second factor: forced, with a session that can do nothing else, for an account that must have one;
// or chosen by someone signed in, who gives the password again. The password, the secret and the recovery codes live
// in this component's memory only: never stored, logged or put in an address.

type Enrolment = { otpauthUri: string; secret: string };

/** The recovery codes, shown once. Leaving needs the person to say they kept them. */
function RecoveryCodes({ codes, onKept }: { codes: string[]; onKept: () => void }) {
  const [kept, setKept] = useState(false);

  // A layout effect: the warning is in place in the same step that puts the codes on screen, not some time after.
  useLayoutEffect(() => {
    if (kept) return;
    // They cannot be shown again: a reload or a closed tab asks first.
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [kept]);

  return (
    <>
      <h2>Your recovery codes</h2>
      <p>
        Write these down and keep them somewhere safe. Each works once, if you lose your authenticator app.
        They are shown only now.
      </p>
      <ul aria-label="Recovery codes">
        {codes.map((code) => (
          <li key={code}>
            <code>{code}</code>
          </li>
        ))}
      </ul>
      <label>
        <input type="checkbox" checked={kept} onChange={(event) => setKept(event.target.checked)} />I have
        saved these codes
      </label>
      <button type="button" className="primary" disabled={!kept} onClick={onKept}>
        Continue
      </button>
    </>
  );
}

export function EnrolFactor({
  go,
  signIn = '/login',
}: {
  go: (path: `/${string}`) => void;
  signIn?: '/login' | '/platform/login';
}) {
  const ready = useHydrated();
  const [enrolment, setEnrolment] = useState<Enrolment>();
  const [completed, setCompleted] = useState<Schemas['TotpEnrolled']>();
  const [typed, setTyped] = useState('');
  const [askPassword, setAskPassword] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();

  // Started by the person, once: each start replaces the secret of an unfinished one.
  async function start() {
    setBusy(true);
    setMessage(undefined);
    try {
      setEnrolment(await unwrap(api().POST('/v1/auth/mfa/totp/enrollment')));
    } catch (error) {
      // Someone already fully signed in proves who they are again before a factor is added to the account.
      if (error instanceof ApiError && error.code === 'PASSWORD_CONFIRMATION_REQUIRED') setAskPassword(true);
      else setMessage(refusalMessage(error));
    }
    setBusy(false);
  }

  async function startWithPassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!password) return setMessage('Enter your password.');
    setBusy(true);
    setMessage(undefined);
    try {
      const started = await unwrap(
        api().POST('/v1/auth/mfa/totp/enrollment/password', { body: { password } }),
      );
      setAskPassword(false);
      setEnrolment(started);
    } catch (error) {
      setMessage(
        error instanceof ApiError && error.code === 'INVALID_CREDENTIALS'
          ? 'The password is not right.'
          : refusalMessage(error),
      );
    }
    setPassword('');
    setBusy(false);
  }

  async function confirm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = typed.replace(/\s/g, '');
    if (!/^\d{6}$/.test(code)) return setMessage('Enter the six digits.');
    setBusy(true);
    setMessage(undefined);
    try {
      const confirmed = await unwrap(api().POST('/v1/auth/mfa/totp/confirm', { body: { code } }));
      setEnrolment(undefined);
      setCompleted(confirmed);
    } catch (error) {
      setTyped('');
      setMessage(refusalMessage(error));
    }
    setBusy(false);
  }

  const refused = message ? (
    <p className="state-error" role="alert">
      {message}
    </p>
  ) : null;

  if (completed)
    return (
      <RecoveryCodes
        codes={completed.recoveryCodes}
        onKept={() => go(completed.session?.audience === 'platform' ? '/platform' : '/dashboard')}
      />
    );

  if (askPassword)
    return (
      <form method="post" onSubmit={startWithPassword} noValidate>
        <p>Enter your password again to add a second factor to your account.</p>
        <label>
          Your password
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
          />
        </label>
        {refused}
        <button type="submit" disabled={busy}>
          {busy ? 'Checking…' : 'Continue'}
        </button>
        <p>
          <a href={signIn === '/platform/login' ? '/platform' : '/dashboard'}>
            {signIn === '/platform/login' ? 'Back to the platform' : 'Back to your business'}
          </a>
        </p>
      </form>
    );

  if (!enrolment)
    return (
      <>
        <p>
          A second factor is a code from an authenticator app on your phone, asked for after your password.
          Have something to write recovery codes on.
        </p>
        {refused}
        <button type="button" className="primary" disabled={!ready || busy} onClick={() => void start()}>
          {busy ? 'Preparing…' : 'Set up the second factor'}
        </button>
        <p>
          <a href={signIn}>Back to sign in</a>
        </p>
      </>
    );

  return (
    <form method="post" onSubmit={confirm} noValidate>
      <p>Scan this with your authenticator app, or type the key into it.</p>
      <QrCode text={enrolment.otpauthUri} label="QR code for your authenticator app" />
      <p>
        Key: <code>{enrolment.secret}</code>
      </p>
      <label>
        Code the app shows
        <input
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          inputMode="numeric"
          autoComplete="one-time-code"
        />
      </label>
      {refused}
      <button type="submit" disabled={busy}>
        {busy ? 'Checking…' : 'Confirm'}
      </button>
      <p>
        <a href={signIn}>Back to sign in</a>
      </p>
    </form>
  );
}
