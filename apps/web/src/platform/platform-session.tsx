'use client';

import { useQuery } from '@tanstack/react-query';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { api } from '../api/client';
import { ApiError, unwrap, passing } from '../api/errors';
import { NotificationsLink } from '../ui/notifications';
import { Failure, Loading } from '../ui/states';
import { visit } from '../ui/visit';

const Permissions = createContext<readonly string[]>([]);

export function usePlatformPermission(permission: string): boolean {
  return useContext(Permissions).includes(permission);
}

export function PlatformSession({ children }: { children: ReactNode }) {
  const session = useQuery({
    queryKey: ['platform-session'],
    queryFn: () => unwrap(api().GET('/v1/auth/session')),
    retry: false,
  });
  const [leaving, setLeaving] = useState(false);
  const [logoutError, setLogoutError] = useState(false);

  async function logout() {
    setLeaving(true);
    setLogoutError(false);
    try {
      await unwrap(api().POST('/v1/auth/logout'));
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) {
        setLogoutError(true);
        setLeaving(false);
        return;
      }
    }
    visit('/platform/login');
  }

  if (session.isPending)
    return (
      <main>
        <Loading what="your platform session" />
      </main>
    );
  // As behind a business's sign-in: a reload that got no answer keeps the page and what was on it.
  if (
    session.isError &&
    !(session.error instanceof ApiError && session.error.status === 401) &&
    !(session.data && passing(session.error))
  )
    return (
      <main>
        <Failure error={session.error} retry={() => void session.refetch()} />
      </main>
    );
  if (session.data?.audience !== 'platform' || session.data.scope !== 'full') {
    return (
      <main className="card">
        <h1>Platform administration</h1>
        <p role="alert">A platform team session is required.</p>
        <a href="/platform/login">Platform team sign in</a>
      </main>
    );
  }
  const permissions = session.data.permissions;
  return (
    <Permissions.Provider value={permissions}>
      <header className="bar">
        <strong>AlphaKolect platform</strong>
        <nav aria-label="Platform sections">
          <NotificationsLink href="/platform/notifications" />
          {permissions.includes('platform.staff.manage') ? (
            <a href="/platform/staff">Platform staff</a>
          ) : null}
          {permissions.includes('platform.merchants.read') ? (
            <a href="/platform/merchants">Businesses</a>
          ) : null}
          {permissions.includes('platform.support.read') ? <a href="/platform/support">Support</a> : null}
          {permissions.includes('platform.billing.read') ? <a href="/platform/billing">Billing</a> : null}
          {permissions.includes('platform.jobs.read') ? <a href="/platform/jobs">Background work</a> : null}
          {permissions.includes('platform.audit.read') ? <a href="/platform/audit">Platform audit</a> : null}
          <a href="/platform/password">Password</a>
        </nav>
        <button type="button" disabled={leaving} onClick={() => void logout()}>
          Sign out
        </button>
      </header>
      <main>
        {logoutError ? (
          <p role="alert">Sign-out did not complete. Try again before leaving this device.</p>
        ) : null}
        {children}
      </main>
    </Permissions.Provider>
  );
}
