'use client';

import { useState } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { useHydrated } from '../ui/use-hydrated';
import { NewPasswordFields, Refused, newPassword, useAction } from './onboarding';
import { ResendVerification } from './resend-verification';

export function SignUpForm() {
  const ready = useHydrated();
  const { busy, message, run, fail } = useAction();
  const [sentTo, setSentTo] = useState<string>();

  if (sentTo)
    return (
      <>
        <p role="status">
          If {sentTo} can be used, a link to confirm it is on its way. Open the link, then sign in. It can
          take a few minutes.
        </p>
        <ResendVerification email={sentTo} />
        <p>
          <a href="/login">Back to sign in</a>
        </p>
      </>
    );

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = newPassword(form, fail);
    if (password === undefined) return;
    const email = String(form.get('email')).trim();
    void run(async () => {
      await unwrap(
        api().POST('/v1/auth/signup', {
          body: { email, password, businessName: String(form.get('businessName')).trim() },
        }),
      );
      setSentTo(email);
    });
  }

  return (
    <form method="post" onSubmit={submit} noValidate>
      <label>
        Business name
        <input name="businessName" autoComplete="organization" maxLength={120} required />
      </label>
      <label>
        Your email address
        <input name="email" type="email" autoComplete="username" required />
      </label>
      <NewPasswordFields />
      <Refused message={message} />
      <button type="submit" disabled={!ready || busy}>
        {busy ? 'Creating…' : 'Create the business account'}
      </button>
      <p>
        <a href="/login">Already have an account? Sign in</a>
      </p>
    </form>
  );
}
