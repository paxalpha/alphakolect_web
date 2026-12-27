'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { Failure, Loading } from '../ui/states';

const lagosDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Lagos',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * "Why is my balance this?": the ledger's statement of each of the customer's wallets, with its running balance, from
 * the day they were added to today. For whoever may read the ledger.
 */
export function SavingsHistory({ customerId, since }: { customerId: string; since: string }) {
  const accounts = useQuery({
    queryKey: ['ledger-accounts', 'customer', customerId],
    queryFn: () => unwrap(api().GET('/v1/merchant/ledger/accounts', { params: { query: { customerId } } })),
  });
  if (accounts.isPending) return <Loading what="the savings history" />;
  if (accounts.isError) return <Failure error={accounts.error} retry={() => void accounts.refetch()} />;
  const own = accounts.data.items;
  if (own.length === 0) return <p>No money has been entered for this customer yet.</p>;
  const period = `from=${lagosDay.format(new Date(since))}&to=${lagosDay.format(new Date())}`;

  return (
    <>
      <h3>History with running balance</h3>
      <ul aria-label="Savings history">
        {own.map((account) => (
          <li key={account.accountId}>
            <a href={`/ledger/accounts/${account.accountId}?${period}`}>
              {account.code} {account.name}
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}
