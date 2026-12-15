'use client';

import { useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import type { Schemas } from '../api/client';

type Customer = Schemas['Customer'];

export function useCustomerChange(customerId: string) {
  const cache = useQueryClient();
  const detail = ['customer', customerId];
  const lists = ['customers'];
  return useMutation({
    mutationFn: (change: () => Promise<Customer>) => change(),
    retry: false,
    onSuccess: async (customer) => {
      // Prevent reads already in flight from restoring old details, including personal data just removed.
      await Promise.all([
        cache.cancelQueries({ queryKey: detail }),
        cache.cancelQueries({ queryKey: lists }),
      ]);
      cache.setQueryData(detail, customer);
      cache.setQueriesData<InfiniteData<Schemas['CustomerList']>>(
        { queryKey: lists },
        (previous) =>
          previous && {
            ...previous,
            pages: previous.pages.map((page) => ({
              ...page,
              items: page.items.map((item) => (item.customerId === customerId ? customer : item)),
            })),
          },
      );
    },
    onSettled: async () => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: detail }),
        cache.invalidateQueries({ queryKey: lists }),
        cache.invalidateQueries({ queryKey: ['customer-assignments', customerId] }),
      ]);
    },
  });
}
