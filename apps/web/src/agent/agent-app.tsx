'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { unwrap } from '../api/errors';
import { refusalMessage } from '../api/messages';
import { useHydrated } from '../ui/use-hydrated';
import { agentApi } from './agent-client';
import { Desk } from './desk';

// The agent's page: sign in, record the cash collected, see what was recorded. The access token lives in this
// component's state and nowhere else. Reloading or closing the page ends the session on this device, and the page says so.

export function AgentApp() {
  const cache = useQueryClient();
  const [token, setToken] = useState<string>();
  const [notice, setNotice] = useState<string>();

  if (!token)
    return (
      <SignIn
        notice={notice}
        onSignedIn={(accessToken) => {
          setNotice(undefined);
          setToken(accessToken);
        }}
      />
    );
  return (
    <Desk
      token={token}
      onEnded={(why) => {
        cache.clear();
        setNotice(why);
        setToken(undefined);
      }}
    />
  );
}

function SignIn({ notice, onSignedIn }: { notice: string | undefined; onSignedIn: (token: string) => void }) {
  const ready = useHydrated();
  const client = useMemo(() => agentApi(undefined), []);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setMessage(undefined);
    try {
      const answer = await unwrap(
        client.POST('/v1/auth/agent/login', {
          body: { email: String(form.get('email')).trim(), password: String(form.get('password')) },
        }),
      );
      if (answer.status === 'authenticated') return onSignedIn(answer.accessToken);
      setMessage(
        'This account belongs to more than one business. Ask your manager for help: this page cannot choose yet.',
      );
    } catch (error) {
      setMessage(refusalMessage(error));
    }
    setBusy(false);
  }

  return (
    <>
      <p>
        This page keeps you signed in only until you reload it, close it, or the session runs out. Then sign
        in again.
      </p>
      {notice ? (
        <p className="state-error" role="alert">
          {notice}
        </p>
      ) : null}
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
    </>
  );
}
