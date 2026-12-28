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

/** The savings wallets by their ledger codes, in the words the customer's page uses for them. */
const WALLETS: Record<string, string> = { '2100': 'Savings', '2110': 'Target savings' };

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
  // The savings wallets only: a customer's loan and investment accounts belong to their own, permitted, sections.
  const own = accounts.data.items.filter((account) => account.code in WALLETS);
  if (own.length === 0) return <p>No money has been entered for this customer yet.</p>;
  const period = `from=${lagosDay.format(new Date(since))}&to=${lagosDay.format(new Date())}`;

  return (
    <>
      <h3>History with running balance</h3>
      <ul aria-label="Savings history">
        {own.map((account) => (
          <li key={account.accountId}>
            <a href={`/ledger/accounts/${account.accountId}?${period}`}>{WALLETS[account.code]}</a>
          </li>
        ))}
      </ul>
    </>
  );
}
