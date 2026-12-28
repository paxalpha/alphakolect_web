'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, passing, unwrap } from '../api/errors';
import { Failure, Loading } from '../ui/states';
import { visit } from '../ui/visit';
import { AgentCollections } from './agent-collections';
import { useAgentClient, useEndedBy } from './agent-session';
import { RecordCollection } from './record-collection';

export function Desk({ token, onEnded }: { token: string; onEnded: (why: string) => void }) {
  const client = useAgentClient(token);
  const [leaving, setLeaving] = useState(false);
  const [stillIn, setStillIn] = useState(false);
  const membership = useQuery({
    queryKey: ['agent-membership'],
    queryFn: () => unwrap(client.GET('/v1/agent/membership')),
  });
  useEndedBy(membership.error, onEnded);

  async function signOut() {
    setLeaving(true);
    try {
      await unwrap(client.POST('/v1/auth/logout'));
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) {
        setLeaving(false);
        setStillIn(true);
        return;
      }
    }
    // A full page load: nothing of this session stays in memory.
    visit('/agent');
  }

  if (membership.isPending) return <Loading what="your account" />;
  if (!membership.data || (membership.isError && !passing(membership.error)))
    return <Failure error={membership.error} retry={() => void membership.refetch()} />;
  return (
    <>
      <header className="bar">
        <strong>{membership.data.merchant.name}</strong>
        <button type="button" onClick={() => void signOut()} disabled={leaving}>
          Sign out
        </button>
      </header>
      {stillIn ? (
        <p className="state state-error" role="alert">
          Sign-out did not complete: you may still be signed in on this device. Press Sign out again.
        </p>
      ) : null}
      <p>You are signed out if you reload or close this page.</p>
      <section aria-label="Record a collection">
        <h2>Record a collection</h2>
        <RecordCollection token={token} onEnded={onEnded} />
      </section>
      <section aria-label="Your collections">
        <h2>Your collections</h2>
        <AgentCollections token={token} onEnded={onEnded} />
      </section>
    </>
  );
}
