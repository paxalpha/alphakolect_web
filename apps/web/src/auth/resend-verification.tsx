'use client';

import { useState } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { useHydrated } from '../ui/use-hydrated';
import { Refused, useAction } from './onboarding';

/** A new confirmation link for an address, without saying whether the address is known. */
export function ResendVerification({ email }: { email: string }) {
  const ready = useHydrated();
  const { busy, message, run } = useAction();
  const [sent, setSent] = useState(false);
  return (
    <div>
      <Refused message={message} />
      {sent ? <p role="status">If {email} is waiting for confirmation, a new link is on its way.</p> : null}
      <button
        type="button"
        className="primary"
        disabled={!ready || busy}
        onClick={() =>
          void run(async () => {
            await unwrap(api().POST('/v1/auth/email/resend', { body: { email } }));
            setSent(true);
          })
        }
      >
        Send the link again
      </button>
    </div>
  );
}
