'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { unwrap } from '../api/errors';

/** A customer's balances: one request for every screen that shows them or starts something from them. */
export function useSavings(customerId: string) {
  return useQuery({
    queryKey: ['savings', customerId],
    queryFn: () =>
      unwrap(api().GET('/v1/merchant/customers/{customerId}/savings', { params: { path: { customerId } } })),
  });
}
