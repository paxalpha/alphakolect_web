'use client';

import { useState } from 'react';
import { api } from '../api/client';
import { ApiError, unwrap } from '../api/errors';
import { useHydrated } from '../ui/use-hydrated';
import { NewPasswordFields, Refused, newPassword, useAction } from './onboarding';

/** A signed-in person's own password. The server ends every session of the account, this one included. */
export function ChangePassword({ signInPath }: { signInPath: '/login' | '/platform/login' }) {
  const ready = useHydrated();
  const { busy, message, run, fail } = useAction();
  const [done, setDone] = useState(false);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const currentPassword = String(form.get('current') ?? '');
    if (!currentPassword) return fail('Enter your current password.');
    const password = newPassword(form, fail);
    if (password === undefined) return;
    void run(async () => {
      try {
        await unwrap(
          api().POST('/v1/auth/password/change', { body: { currentPassword, newPassword: password } }),
        );
      } catch (error) {
        if (error instanceof ApiError && error.code === 'INVALID_CREDENTIALS')
          return fail('The current password is not right. Nothing was changed.');
        throw error;
      }
      setDone(true);
    });
  }

  return (
    <>
      <h1>Change password</h1>
      {done ? (
        <>
          <p role="status">Your password is changed. You have been signed out everywhere.</p>
          <p>
            <a href={signInPath}>Sign in again</a>
          </p>
        </>
      ) : (
        <form method="post" onSubmit={submit} noValidate>
          <p>Changing it signs you out on every device, including this one.</p>
          <label>
            Current password
            <input name="current" type="password" autoComplete="current-password" required />
          </label>
          <NewPasswordFields />
          <Refused message={message} />
          <button type="submit" disabled={!ready || busy}>
            {busy ? 'Saving…' : 'Change password'}
          </button>
        </form>
      )}
    </>
  );
}
