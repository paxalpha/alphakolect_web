'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState } from 'react';
import { api, type Schemas } from '../api/client';
import { ApiError, unwrap } from '../api/errors';
import { RestrictedNotice } from '../subscription/restricted-notice';
import { NotificationsLink } from '../ui/notifications';
import { Failure, Loading } from '../ui/states';

// Everything behind sign-in. The server is the authority: it says who this is, for which business and with which
// permissions, on this request. The copy here only decides what to offer; every call is authorized again by the API.

type Membership = Schemas['CurrentMembership'];

export const MEMBERSHIP_QUERY_KEY = ['membership'] as const;

const SETUP_PERMISSIONS = [
  'merchant.branches.manage',
  'merchant.packages.manage',
  'merchant.roles.manage',
  'merchant.invitations.manage',
];

const LEDGER_PERMISSIONS = ['merchant.ledger.read', 'merchant.ledger.manage', 'merchant.ledger.post'];

const MembershipContext = createContext<Membership | undefined>(undefined);

export function useMembership(): Membership {
  const membership = useContext(MembershipContext);
  if (!membership) throw new Error('useMembership needs <SignedIn>');
  return membership;
}

/** What to offer. The API authorizes every call again; this only avoids offering what would be refused. */
export function useCan(permission: string): boolean {
  return useMembership().permissions.includes(permission);
}

export function SignedIn({ children, go }: { children: React.ReactNode; go: (path: `/${string}`) => void }) {
  const cache = useQueryClient();
  const membership = useQuery({
    queryKey: MEMBERSHIP_QUERY_KEY,
    queryFn: () => unwrap(api().GET('/v1/merchant/membership')),
  });
  const [leaving, setLeaving] = useState(false);
  const [stillIn, setStillIn] = useState(false);
  const signedOut = membership.error instanceof ApiError && membership.error.status === 401;

  // A session that may only set up the second factor: that is where it belongs.
  const mustEnrol =
    membership.error instanceof ApiError && membership.error.code === 'MFA_ENROLLMENT_REQUIRED';

  useEffect(() => {
    if (!signedOut && !mustEnrol) return;
    cache.clear();
    go(mustEnrol ? '/login/enrol' : '/login');
  }, [signedOut, mustEnrol, cache, go]);

  async function signOut() {
    setLeaving(true);
    setStillIn(false);
    try {
      await unwrap(api().POST('/v1/auth/logout'));
    } catch (error) {
      // 401: there is no session left to end. Anything else: the cookies may still open this business, perhaps on
      // a shared machine, so the person must not be shown the sign-in page as if they had left.
      if (!(error instanceof ApiError && error.status === 401)) {
        setLeaving(false);
        setStillIn(true);
        return;
      }
    }
    cache.clear();
    go('/login');
  }

  if (membership.isPending || signedOut || mustEnrol) return <Loading what="your business" />;
  if (membership.isError) return <Failure error={membership.error} retry={() => void membership.refetch()} />;
  // Offered to whoever may change any of what it sets up; the API decides each change again.
  const setUp = membership.data.permissions.some((permission) => SETUP_PERMISSIONS.includes(permission));
  const showLedger = membership.data.permissions.some((permission) =>
    LEDGER_PERMISSIONS.includes(permission),
  );
  const showBranches = membership.data.permissions.some(
    (permission) => permission === 'merchant.branches.read' || permission === 'merchant.branches.manage',
  );
  const agents = membership.data.permissions.includes('merchant.members.read');
  const staff = membership.data.permissions.some(
    (permission) => permission === 'merchant.members.read' || permission === 'merchant.invitations.read',
  );
  const showSavings = membership.data.permissions.includes('merchant.savings.read');
  const settings = membership.data.permissions.some(
    (permission) => permission === 'merchant.profile.read' || permission === 'merchant.profile.update',
  );

  return (
    <MembershipContext.Provider value={membership.data}>
      <header className="bar">
        <strong>{membership.data.merchant.name}</strong>
        <span>{membership.data.kind}</span>
        <nav aria-label="Sections">
          <a href="/dashboard">Dashboard</a>
          <NotificationsLink href="/notifications" />
          {membership.data.kind === 'owner' && membership.data.permissions.includes('merchant.audit.read') ? (
            <a href="/audit">Audit activity</a>
          ) : null}
          <a href="/customers">Customers</a>
          {showSavings ? <a href="/collections">Collections</a> : null}
          {showSavings ? <a href="/remittances">Remittances</a> : null}
          {membership.data.permissions.includes('merchant.loans.read') ? <a href="/loans">Loans</a> : null}
          {membership.data.permissions.includes('merchant.investments.read') ? (
            <a href="/investments">Investments</a>
          ) : null}
          {showLedger ? <a href="/ledger">Ledger</a> : null}
          {showBranches ? <a href="/branches">Branches</a> : null}
          {staff ? <a href="/staff">Staff</a> : null}
          {agents ? <a href="/agents">Agents</a> : null}
          {membership.data.permissions.includes('merchant.roles.read') ? <a href="/roles">Roles</a> : null}
          {setUp ? <a href="/setup">Set up</a> : null}
          {membership.data.permissions.some((permission) => permission.startsWith('merchant.support.')) ? (
            <a href="/support">Support</a>
          ) : null}
          {membership.data.permissions.includes('merchant.subscription.read') ? (
            <a href="/subscription">Subscription</a>
          ) : null}
          {settings ? <a href="/settings">Settings</a> : null}
          <a href="/password">Password</a>
          <a href="/login/enrol">Second factor</a>
        </nav>
        <button type="button" onClick={signOut} disabled={leaving}>
          Sign out
        </button>
      </header>
      {stillIn ? (
        <p className="state state-error" role="alert">
          Sign-out did not complete: you may still be signed in on this machine. Press Sign out again, and do
          not leave the machine until the sign-in page appears.
        </p>
      ) : null}
      <main>
        {membership.data.restricted ? <RestrictedNotice /> : null}
        {children}
      </main>
    </MembershipContext.Provider>
  );
}
