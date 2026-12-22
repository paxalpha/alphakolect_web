'use client';

import { Fragment, useEffect, useRef, useState } from 'react';
import { Loading } from '../ui/states';

// The single-use token in the link of an email. It arrives in the address's fragment, which the browser never sends
// to any server, is moved into this page's memory and taken out of the address bar at once. It is never put in a
// query, in browser storage, in a cookie or in a log.

export function tokenIn(hash: string): string | undefined {
  const token = new URLSearchParams(hash.replace(/^#/, '')).get('token');
  return token ? token : undefined;
}

// `arrival` counts the links opened in this page, so that opening the same link again is still a new opening.
type Reading =
  { state: 'reading' } | { state: 'missing' } | { state: 'found'; token: string; arrival: number };

export function useFragmentToken(): Reading {
  const [reading, setReading] = useState<Reading>({ state: 'reading' });
  const arrivals = useRef(0);
  useEffect(() => {
    const take = () => {
      const token = tokenIn(window.location.hash);
      if (token) {
        arrivals.current += 1;
        setReading({ state: 'found', token, arrival: arrivals.current });
        window.history.replaceState(null, '', window.location.pathname);
      } else {
        // A second run of this effect (development re-mounting) finds the address already cleaned: keep the token.
        setReading((before) => (before.state === 'found' ? before : { state: 'missing' }));
      }
    };
    take();
    // A newer link opened in the same tab changes only the fragment, and the page is not loaded again.
    window.addEventListener('hashchange', take);
    return () => window.removeEventListener('hashchange', take);
  }, []);
  return reading;
}

/** Shows its content only for a page opened from an email link, handing it the token. */
export function TokenGate({ children }: { children: (token: string) => React.ReactNode }) {
  const reading = useFragmentToken();
  if (reading.state === 'reading') return <Loading what="the page" />;
  if (reading.state === 'missing')
    return (
      <p className="state state-error" role="alert">
        This link is incomplete. Open the link in your email again, or ask for a new one.{' '}
        <a href="/login">Back to sign in</a>
      </p>
    );
  // Each opened link is a new page: nothing a form of the earlier opening held carries over.
  return <Fragment key={reading.arrival}>{children(reading.token)}</Fragment>;
}
