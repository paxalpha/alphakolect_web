'use client';

import { useSyncExternalStore } from 'react';

const never = () => () => {};

/** False in the server's markup and until the page is interactive: forms stay disabled so nothing is sent natively. */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
}
