'use client';

import { useLedgerAccounts } from '../ledger/account-query';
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
  const accounts = useLedgerAccounts(true);
  if (accounts.isPending) return <Loading what="the savings history" />;
  if (accounts.isError) return <Failure error={accounts.error} retry={() => void accounts.refetch()} />;
  const own = accounts.data.items.filter(
    (account) => account.subject?.type === 'customer' && account.subject.id === customerId,
  );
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
