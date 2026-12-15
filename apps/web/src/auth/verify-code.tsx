'use client';

import { useState } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { refusalMessage } from '../api/messages';
import { useHydrated } from '../ui/use-hydrated';

// The second step of signing in, after the password was accepted. The challenge is an HttpOnly cookie, so this screen
// holds no secret; no session exists until the server accepts a code.

export function VerifyCode({
  go,
  signIn = '/login',
}: {
  go: (path: `/${string}`) => void;
  signIn?: '/login' | '/platform/login';
}) {
  const ready = useHydrated();
  const [recovery, setRecovery] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = recovery ? typed.trim() : typed.replace(/\s/g, '');
    if (recovery ? !value : !/^\d{6}$/.test(value))
      return setMessage(recovery ? 'Enter one of your recovery codes.' : 'Enter the six digits.');
    setBusy(true);
    setMessage(undefined);
    try {
      const answer = await unwrap(
        api().POST('/v1/auth/mfa/verify', { body: recovery ? { recoveryCode: value } : { code: value } }),
      );
      return go(answer?.session?.audience === 'platform' ? '/platform' : '/dashboard');
    } catch (error) {
      setTyped('');
      setMessage(refusalMessage(error));
      setBusy(false);
    }
  }

  return (
    <form method="post" onSubmit={submit} noValidate>
      <label>
        {recovery ? 'Recovery code' : 'Code from your authenticator app'}
        <input
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          inputMode={recovery ? 'text' : 'numeric'}
          autoComplete={recovery ? 'off' : 'one-time-code'}
          spellCheck={false}
        />
      </label>
      {message ? (
        <p className="state-error" role="alert">
          {message}
        </p>
      ) : null}
      <button type="submit" disabled={!ready || busy}>
        {busy ? 'Checking…' : 'Continue'}
      </button>
      <p>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setRecovery(!recovery);
            setTyped('');
            setMessage(undefined);
          }}
        >
          {recovery ? 'Use the authenticator app' : 'Use a recovery code instead'}
        </button>
      </p>
      <a href={signIn}>Back to sign in</a>
    </form>
  );
}
