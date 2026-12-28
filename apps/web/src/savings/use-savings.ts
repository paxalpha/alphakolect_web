'use client';

import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { useCan } from '../session/signed-in';

/** A customer's balances: one request for every screen that shows them or starts something from them. */
export function useSavings(customerId: string, enabled = true) {
  return useQuery({
    queryKey: ['savings', customerId],
    enabled,
    queryFn: () =>
      unwrap(api().GET('/v1/merchant/customers/{customerId}/savings', { params: { path: { customerId } } })),
  });
}

/**
 * Whether nothing new may start from a query's figures: they have not arrived yet, could not be reloaded, or are being
 * reloaded after a change. An ordinary background refresh of good figures holds nothing.
 */
export function useHold(query: { data: unknown; isError: boolean }, key: QueryKey) {
  const cache = useQueryClient();
  // A change marks what it may have altered; the mark stays until the reload succeeds.
  const changed = useSyncExternalStore(
    (notify) => cache.getQueryCache().subscribe(notify),
    () => cache.getQueryState(key)?.isInvalidated === true,
    () => false,
  );
  return query.data === undefined || query.isError || changed;
}

/** The same for one customer's balances; nothing is held for a person who may not see them, or with no customer. */
export function useBalanceHold(customerId: string | undefined) {
  const mayRead = useCan('merchant.savings.read');
  const enabled = mayRead && customerId !== undefined;
  const savings = useSavings(customerId ?? '', enabled);
  const held = useHold(savings, ['savings', customerId ?? '']);
  return enabled && held;
}
