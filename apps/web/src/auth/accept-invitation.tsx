'use client';

import { useState } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { useHydrated } from '../ui/use-hydrated';
import { TokenGate } from './fragment-token';
import { Refused, useAction } from './onboarding';

// A person who already has an account is invited to another business: they prove it is theirs and join.

function Accept({ token }: { token: string }) {
  const ready = useHydrated();
  const { busy, message, run } = useAction();
  const [done, setDone] = useState(false);

  if (done)
    return (
      <>
        <p role="status">You have joined the business.</p>
        <p>
          <a href="/login">Sign in</a>
        </p>
      </>
    );

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void run(async () => {
      await unwrap(
        api().POST('/v1/auth/invitations/accept', {
          body: { token, email: String(form.get('email')).trim(), password: String(form.get('password')) },
        }),
      );
      setDone(true);
    });
  }

  return (
    <form method="post" onSubmit={submit} noValidate>
      <p>Confirm that the invitation is for your account.</p>
      <label>
        Your email address
        <input name="email" type="email" autoComplete="username" required />
      </label>
      <label>
        Your password
        <input name="password" type="password" autoComplete="current-password" required />
      </label>
      <Refused message={message} />
      <button type="submit" disabled={!ready || busy}>
        {busy ? 'Joining…' : 'Join the business'}
      </button>
    </form>
  );
}

export function AcceptInvitation() {
  return <TokenGate>{(token) => <Accept token={token} />}</TokenGate>;
}
