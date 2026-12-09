'use client';

import { useState } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { useHydrated } from '../ui/use-hydrated';
import { Refused, useAction } from './onboarding';

export function ForgotPassword() {
  const ready = useHydrated();
  const { busy, message, run } = useAction();
  const [sentTo, setSentTo] = useState<string>();

  if (sentTo)
    return (
      <>
        <p role="status">
          If {sentTo} belongs to an account, a link to choose a new password is on its way. It can take a few
          minutes.
        </p>
        <p>
          <a href="/login">Back to sign in</a>
        </p>
      </>
    );

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get('email')).trim();
    void run(async () => {
      await unwrap(api().POST('/v1/auth/password/forgot', { body: { email } }));
      setSentTo(email);
    });
  }

  return (
    <form method="post" onSubmit={submit} noValidate>
      <label>
        Your email address
        <input name="email" type="email" autoComplete="username" required />
      </label>
      <Refused message={message} />
      <button type="submit" disabled={!ready || busy}>
        {busy ? 'Sending…' : 'Send me a link'}
      </button>
      <p>
        <a href="/login">Back to sign in</a>
      </p>
    </form>
  );
}
