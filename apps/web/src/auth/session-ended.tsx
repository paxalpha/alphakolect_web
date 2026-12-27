'use client';

import { useSyncExternalStore } from 'react';

const never = () => () => {};

/** Said on the sign-in page to whoever was signed in and no longer is. Nothing about who ended it, or why. */
export function SessionEnded() {
  const ended = useSyncExternalStore(
    never,
    () => new URLSearchParams(window.location.search).has('ended'),
    () => false,
  );
  return ended ? <p role="status">Your session has ended. Sign in again.</p> : null;
}
