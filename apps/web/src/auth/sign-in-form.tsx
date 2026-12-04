'use client';

import { useState } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { useHydrated } from '../ui/use-hydrated';
import { signInFailure } from './sign-in';

export function SignInForm({ go }: { go: (path: `/${string}`) => void }) {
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
            audience: 'merchant',
            email: String(form.get('email')),
            password: String(form.get('password')),
          },
        }),
      );
      if (answer.status === 'authenticated') return go('/');
      // The API asks business users for no second factor today (it does so for platform administrators only), and
      // has no enrolment they may call. Should that change, nothing is let through without it: an enrolment-only
      // session is ended at once.
      if (answer.status === 'mfa_enrollment_required') await unwrap(api().POST('/v1/auth/logout'));
      setMessage('This account needs a second sign-in step that this app does not offer yet.');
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
