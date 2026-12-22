'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import { ApiError, unwrap } from '../api/errors';
import { Empty, Failure, Loading } from '../ui/states';
import { refusalMessage } from '../api/messages';

// The step between the password and the session (ADR-15 T4): no business session exists until one is chosen. The
// challenge is an HttpOnly cookie, so this screen holds no secret.

export function BusinessChoice({ go }: { go: (path: `/${string}`) => void }) {
  const choices = useQuery({
    queryKey: ['login-memberships'],
    queryFn: () => unwrap(api().GET('/v1/auth/login/memberships')),
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();

  async function choose(selectionId: string) {
    setBusy(true);
    setMessage(undefined);
    try {
      const { session } = await unwrap(api().POST('/v1/auth/login/select', { body: { selectionId } }));
      // The scope, not the status, says whether this session can do anything but set up a second factor.
      go(session.scope === 'mfa_enrollment' ? '/login/enrol' : '/dashboard');
    } catch (error) {
      if (error instanceof ApiError && error.code === 'MFA_REQUIRED') return go('/login/code');
      setMessage(refusalMessage(error));
      setBusy(false);
    }
  }

  if (choices.isPending) return <Loading what="your businesses" />;
  if (choices.isError)
    return (
      <>
        <Failure error={choices.error} />
        <a href="/login">Back to sign in</a>
      </>
    );
  if (choices.data.memberships.length === 0) return <Empty>No business is available to this account.</Empty>;

  return (
    <>
      <ul className="choices">
        {choices.data.memberships.map((membership) => (
          <li key={membership.selectionId}>
            <button type="button" disabled={busy} onClick={() => choose(membership.selectionId)}>
              <strong>{membership.merchantName}</strong> <span>{membership.kind}</span>
            </button>
          </li>
        ))}
      </ul>
      {message ? (
        <p className="state-error" role="alert">
          {message} <a href="/login">Back to sign in</a>
        </p>
      ) : null}
    </>
  );
}
