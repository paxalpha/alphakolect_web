'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { Failure, Loading } from '../ui/states';
import { AccountDetails } from './account-details';

// Where to pay AlphaKolect (P10). The team keeps the account; payment is made outside this app.

export const usePaymentAccount = () =>
  useQuery({
    queryKey: ['payment-account'],
    queryFn: () => unwrap(api().GET('/v1/merchant/subscription/payment-account')),
  });

export function WhereToPay() {
  const query = usePaymentAccount();
  return (
    <section aria-label="Where to pay">
      <h2>Where to pay</h2>
      {query.isPending ? (
        <Loading what="where to pay" />
      ) : query.isError ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : query.data.account ? (
        <AccountDetails account={query.data.account} />
      ) : query.data.updating ? (
        <p>AlphaKolect is updating its payment details. Do not pay until they appear here.</p>
      ) : (
        <p>
          AlphaKolect has not set a payment account yet. <a href="/contact">Contact us</a> before you pay.
        </p>
      )}
    </section>
  );
}

/** One line for an unpaid invoice's own form. */
export function PayTo() {
  const account = usePaymentAccount().data?.account;
  return account ? (
    <p>
      Pay to {account.accountNumber}, {account.bankName}, {account.accountName}.
    </p>
  ) : null;
}
