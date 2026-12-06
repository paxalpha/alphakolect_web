'use client';

import { useState } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { useHydrated } from '../ui/use-hydrated';
import { TokenGate } from './fragment-token';
import { NewPasswordFields, Refused, newPassword, useAction } from './onboarding';

// Choosing a password from an email link: a forgotten one ('reset'), or a first one for a person a business has
// invited ('setup', which also confirms the address and joins the business).

function Choose({ token, kind }: { token: string; kind: 'reset' | 'setup' }) {
  const ready = useHydrated();
  const { busy, message, run, fail } = useAction();
  const [done, setDone] = useState(false);

  if (done)
    return (
      <>
        <p role="status">
          {kind === 'reset' ? 'Your password is changed. Sign in again.' : 'Your password is saved.'}
        </p>
        <p>
          <a href="/login">Sign in</a>
        </p>
      </>
    );

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = newPassword(new FormData(event.currentTarget), fail);
    if (password === undefined) return;
    void run(async () => {
      if (kind === 'reset')
        await unwrap(api().POST('/v1/auth/password/reset', { body: { token, password } }));
      else await unwrap(api().POST('/v1/auth/password/setup', { body: { token, password } }));
      setDone(true);
    });
  }

  return (
    <form method="post" onSubmit={submit} noValidate>
      <NewPasswordFields />
      <Refused message={message} />
      <button type="submit" disabled={!ready || busy}>
        {busy ? 'Saving…' : 'Save the password'}
      </button>
    </form>
  );
}

export function ChoosePassword({ kind }: { kind: 'reset' | 'setup' }) {
  return <TokenGate>{(token) => <Choose token={token} kind={kind} />}</TokenGate>;
}
