'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState } from 'react';
import { api, type Schemas } from '../api/client';
import { ApiError, unwrap } from '../api/errors';
import { Failure, Loading } from '../ui/states';

// Everything behind sign-in. The server is the authority: it says who this is, for which business and with which
// permissions, on this request. The copy here only decides what to offer; every call is authorized again by the API.

type Membership = Schemas['CurrentMembership'];

const MembershipContext = createContext<Membership | undefined>(undefined);

export function useMembership(): Membership {
  const membership = useContext(MembershipContext);
  if (!membership) throw new Error('useMembership needs <SignedIn>');
  return membership;
}

export function SignedIn({ children, go }: { children: React.ReactNode; go: (path: `/${string}`) => void }) {
  const cache = useQueryClient();
  const membership = useQuery({
    queryKey: ['membership'],
    queryFn: () => unwrap(api().GET('/v1/merchant/membership')),
  });
  const [leaving, setLeaving] = useState(false);
  const signedOut = membership.error instanceof ApiError && membership.error.status === 401;

  useEffect(() => {
    if (!signedOut) return;
    cache.clear();
    go('/login');
  }, [signedOut, cache, go]);

  async function signOut() {
    setLeaving(true);
    try {
      await unwrap(api().POST('/v1/auth/logout'));
    } catch {
      // Leaving anyway: nothing of the session is kept by this page.
    }
    cache.clear();
    go('/login');
  }

  if (membership.isPending || signedOut) return <Loading what="your business" />;
  if (membership.isError) return <Failure error={membership.error} retry={() => void membership.refetch()} />;

  return (
    <MembershipContext.Provider value={membership.data}>
      <header className="bar">
        <strong>{membership.data.merchant.name}</strong>
        <span>{membership.data.kind}</span>
        <button type="button" onClick={signOut} disabled={leaving}>
          Sign out
        </button>
      </header>
      <main>{children}</main>
    </MembershipContext.Provider>
  );
}
