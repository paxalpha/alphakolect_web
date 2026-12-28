'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState } from 'react';
import { api, type Schemas } from '../api/client';
import { CSRF_COOKIE } from '../api/auth-names';
import { ApiError, passing, unwrap } from '../api/errors';
import { onRefusedWrite } from '../api/refused-writes';
import { readCookie } from '../api/session-fetch';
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

/**
 * What a business restricted for an overdue invoice keeps (BR-10.4). The same rule as the contract's
 * KEPT_WHEN_RESTRICTED, which a test compares it with; the database is what withholds the rest.
 */
export const keptWhenRestricted = (permission: string) =>
  permission.endsWith('.read') ||
  permission === 'merchant.subscription.pay' ||
  permission === 'merchant.support.create';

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

  // A refused change may mean that access was withdrawn while the page was open. Ask again and compare.
  const [refusal, setRefusal] = useState<{ held: string[]; unsure: boolean }>();
  useEffect(
    () =>
      onRefusedWrite(({ unsure }) => {
        const held = cache.getQueryData<Membership>(MEMBERSHIP_QUERY_KEY)?.permissions;
        if (!held) return;
        setRefusal({ held, unsure });
        void cache.invalidateQueries({ queryKey: MEMBERSHIP_QUERY_KEY, exact: true });
      }),
    [cache],
  );
  const removed = membership.error instanceof ApiError && membership.error.status === 403;
  const lost =
    refusal !== undefined &&
    (removed || refusal.held.some((permission) => !membership.data?.permissions.includes(permission)));
  // Said for as long as this page is open: the form that asked may be gone, and its own message with it.
  const accessChanged = lost ? (
    <p className="state state-error" role="alert">
      {refusal.unsure
        ? 'Your access has changed. It is not known whether your earlier attempt was recorded: ask the business owner to check.'
        : 'That was not recorded, because your access has changed. Ask the business owner.'}
    </p>
  ) : null;

  // A session that may only set up the second factor: that is where it belongs.
  const mustEnrol =
    membership.error instanceof ApiError && membership.error.code === 'MFA_ENROLLMENT_REQUIRED';

  // Whether there was a session when this page opened: the anti-forgery cookie is the one part of it a page can see.
  const [hadCookie] = useState(
    () => typeof document !== 'undefined' && readCookie(document.cookie, CSRF_COOKIE) !== undefined,
  );
  const ended = hadCookie || membership.data !== undefined;

  useEffect(() => {
    if (!signedOut && !mustEnrol) return;
    cache.clear();
    // Whoever pressed Sign out is not told that their session has ended.
    go(mustEnrol ? '/login/enrol' : ended && !leaving ? '/login?ended' : '/login');
  }, [signedOut, mustEnrol, ended, leaving, cache, go]);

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
  // A reload that got no answer keeps the page: replacing it would lose what the person was doing, such as a change
  // whose outcome is unknown.
  if (!membership.data || (membership.isError && !passing(membership.error)))
    return (
      <>
        {accessChanged}
        <Failure error={membership.error} retry={() => void membership.refetch()} />
      </>
    );
  // A restricted business is not offered what would only be refused.
  const current = membership.data.restricted
    ? { ...membership.data, permissions: membership.data.permissions.filter(keptWhenRestricted) }
    : membership.data;
  // Offered to whoever may change any of what it sets up; the API decides each change again.
  const setUp = current.permissions.some((permission) => SETUP_PERMISSIONS.includes(permission));
  const showLedger = current.permissions.some((permission) => LEDGER_PERMISSIONS.includes(permission));
  const showBranches = current.permissions.some(
    (permission) => permission === 'merchant.branches.read' || permission === 'merchant.branches.manage',
  );
  const agents = current.permissions.includes('merchant.members.read');
  const staff = current.permissions.some(
    (permission) => permission === 'merchant.members.read' || permission === 'merchant.invitations.read',
  );
  const showSavings = current.permissions.includes('merchant.savings.read');
  const settings = current.permissions.some(
    (permission) => permission === 'merchant.profile.read' || permission === 'merchant.profile.update',
  );

  return (
    <MembershipContext.Provider value={current}>
      <header className="bar">
        <strong>{current.merchant.name}</strong>
        <span>{current.kind}</span>
        <nav aria-label="Sections" className="grouped">
          {/* Daily work first, then running the business, then the person's own account. */}
          <div className="nav-group">
            <a href="/dashboard">Dashboard</a>
            <a href="/customers">Customers</a>
            {showSavings ? <a href="/collections">Collections</a> : null}
            {showSavings ? <a href="/remittances">Remittances</a> : null}
            {current.permissions.includes('merchant.loans.read') ? <a href="/loans">Loans</a> : null}
            {current.permissions.includes('merchant.investments.read') ? (
              <a href="/investments">Investments</a>
            ) : null}
            {showLedger ? <a href="/ledger">Ledger</a> : null}
            <NotificationsLink href="/notifications" />
            {current.permissions.some((permission) => permission.startsWith('merchant.support.')) ? (
              <a href="/support">Support</a>
            ) : null}
          </div>
          <div className="nav-group">
            {showBranches ? <a href="/branches">Branches</a> : null}
            {staff ? <a href="/staff">Staff</a> : null}
            {agents ? <a href="/agents">Agents</a> : null}
            {current.permissions.includes('merchant.roles.read') ? <a href="/roles">Roles</a> : null}
            {setUp ? <a href="/setup">Set up</a> : null}
            {current.permissions.includes('merchant.subscription.read') ? (
              <a href="/subscription">Subscription</a>
            ) : null}
            {current.kind === 'owner' && current.permissions.includes('merchant.audit.read') ? (
              <a href="/audit">Audit activity</a>
            ) : null}
            {settings ? <a href="/settings">Settings</a> : null}
          </div>
          <div className="nav-group">
            <a href="/password">Password</a>
            <a href="/login/enrol">Second factor</a>
            <button type="button" onClick={signOut} disabled={leaving}>
              Sign out
            </button>
          </div>
        </nav>
      </header>
      {stillIn ? (
        <p className="state state-error" role="alert">
          Sign-out did not complete: you may still be signed in on this machine. Press Sign out again, and do
          not leave the machine until the sign-in page appears.
        </p>
      ) : null}
      <main>
        {accessChanged}
        {current.restricted ? <RestrictedNotice /> : null}
        {children}
      </main>
    </MembershipContext.Provider>
  );
}
