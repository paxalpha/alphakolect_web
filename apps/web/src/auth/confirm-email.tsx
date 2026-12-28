'use client';

import { useState } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { useHydrated } from '../ui/use-hydrated';
import { TokenGate } from './fragment-token';
import { Refused, useAction } from './onboarding';

function Confirm({ token }: { token: string }) {
  const ready = useHydrated();
  const { busy, message, run } = useAction();
  const [done, setDone] = useState(false);

  if (done)
    return (
      <>
        <p role="status">Your email address is confirmed.</p>
        <p>
          <a href="/login">Sign in</a>
        </p>
      </>
    );
  return (
    <>
      <p>Confirm your email address to finish creating the business account.</p>
      <Refused message={message} />
      <button
        type="button"
        className="primary"
        disabled={!ready || busy}
        onClick={() =>
          void run(async () => {
            await unwrap(api().POST('/v1/auth/email/verify', { body: { token } }));
            setDone(true);
          })
        }
      >
        {busy ? 'Confirming…' : 'Confirm my email address'}
      </button>
    </>
  );
}

export function ConfirmEmail() {
  return <TokenGate>{(token) => <Confirm token={token} />}</TokenGate>;
}
