'use client';

import { useState } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { useHydrated } from '../ui/use-hydrated';
import { signInFailure } from './sign-in';

export function SignInForm({
  go,
  audience = 'merchant',
}: {
  go: (path: `/${string}`) => void;
  audience?: 'merchant' | 'platform';
}) {
  const ready = useHydrated();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setMessage(undefined);
    try {
      const answer = await unwrap(
        api().POST('/v1/auth/login', {
          body: {
            audience,
            email: String(form.get('email')),
            password: String(form.get('password')),
          },
        }),
      );
      if (answer.status === 'authenticated') return go(audience === 'platform' ? '/platform' : '/dashboard');
      // No full session yet either way: the server asks for a code, or for the second factor to be set up first.
      const paths =
        audience === 'platform'
          ? ({ verify: '/platform/login/code', enrol: '/platform/login/enrol' } as const)
          : ({ verify: '/login/code', enrol: '/login/enrol' } as const);
      return go(answer.status === 'mfa_required' ? paths.verify : paths.enrol);
    } catch (error) {
      const outcome = signInFailure(error);
      if (outcome.kind === 'choose-business') return go('/login/select');
      if (outcome.kind === 'refused') setMessage(outcome.message);
    }
    setBusy(false);
  }

  // method="post": if the page were submitted before it is interactive, the password would still not reach the URL.
  return (
    <form method="post" onSubmit={submit} noValidate>
      <label>
        Email
        <input name="email" type="email" autoComplete="username" required />
      </label>
      <label>
        Password
        <input name="password" type="password" autoComplete="current-password" required />
      </label>
      {message ? (
        <p className="state-error" role="alert">
          {message}
        </p>
      ) : null}
      <button type="submit" disabled={!ready || busy}>
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
}
