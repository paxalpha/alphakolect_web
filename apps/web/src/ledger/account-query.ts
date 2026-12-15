import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { unwrap } from '../api/errors';

export function useLedgerAccounts(includeSubaccounts: boolean) {
  return useQuery({
    queryKey: ['ledger-accounts', includeSubaccounts],
    queryFn: () =>
      unwrap(
        api().GET('/v1/merchant/ledger/accounts', {
          params: { query: { includeSubaccounts: includeSubaccounts ? 'true' : 'false' } },
        }),
      ),
  });
}
