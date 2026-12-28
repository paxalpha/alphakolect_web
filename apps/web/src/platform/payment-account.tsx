'use client';

import { useQuery } from '@tanstack/react-query';
import { type FormEvent } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { AccountDetails } from '../subscription/account-details';
import { Failure, Loading } from '../ui/states';
import { useChange } from '../ui/use-change';
import { usePlatformPermission } from './platform-session';

// Where businesses pay AlphaKolect (P10): words shown to them. One person proposes a change and another confirms it;
// either may hide the account at once.

export function PaymentAccountSettings() {
  const maySet = usePlatformPermission('platform.billing.account');
  const change = useChange(['platform-payment-account']);
  const query = useQuery({
    queryKey: ['platform-payment-account'],
    queryFn: () => unwrap(api().GET('/v1/platform/billing/payment-account')),
  });

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const text = (name: string) => String(fields.get(name) ?? '').trim();
    const body = {
      accountName: text('accountName'),
      bankName: text('bankName'),
      accountNumber: text('accountNumber'),
      instructions: text('instructions'),
    };
    if (!/^[0-9]{10}$/.test(body.accountNumber)) {
      change.setIssue('The account number has ten digits.');
      return;
    }
    void change.run(async () => {
      await unwrap(api().POST('/v1/platform/billing/payment-account/proposals', { body }));
      return 'Proposed. Somebody else must confirm it.';
    });
  }

  const confirm = (changeId: string) =>
    change.run(async () => {
      await unwrap(
        api().POST('/v1/platform/billing/payment-account/proposals/{changeId}/confirm', {
          params: { path: { changeId } },
        }),
      );
      return 'Confirmed. Businesses see this account now.';
    });
  const hide = () =>
    change.run(async () => {
      await unwrap(api().POST('/v1/platform/billing/payment-account/hide'));
      return 'Hidden. Businesses are told it is being updated.';
    });

  const account = query.data?.account;
  const proposal = query.data?.proposal;
  return (
    <section aria-label="Where businesses pay">
      <h2>Where businesses pay</h2>
      {query.isPending ? (
        <Loading what="the payment account" />
      ) : query.isError ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : (
        <>
          {account ? (
            <AccountDetails account={account} />
          ) : (
            <p>
              {query.data.updating
                ? 'The account is hidden: businesses are told it is being updated.'
                : 'No account is shown: businesses are told none is set.'}
            </p>
          )}
          {/* Hiding also withdraws a waiting proposal, so either gives it something to do. */}
          {maySet && !query.data.updating && (account || proposal) ? (
            <button type="button" disabled={change.disabled} onClick={() => void hide()}>
              Hide the account now
            </button>
          ) : null}
          {proposal ? (
            <section aria-label="Proposed account">
              <h3>Waiting to be confirmed</h3>
              <AccountDetails account={proposal.account} />
              {proposal.proposedByYou ? (
                <p>You proposed it: somebody else must confirm it.</p>
              ) : maySet ? (
                <button
                  type="button"
                  className="primary"
                  disabled={change.disabled}
                  onClick={() => void confirm(proposal.changeId)}
                >
                  Confirm this account
                </button>
              ) : null}
            </section>
          ) : null}
          {maySet ? (
            <form
              method="post"
              aria-label="Payment account"
              onSubmit={save}
              key={account?.accountNumber ?? 'none'}
            >
              <label>
                Account name
                <input name="accountName" required maxLength={100} defaultValue={account?.accountName} />
              </label>
              <label>
                Bank
                <input name="bankName" required maxLength={100} defaultValue={account?.bankName} />
              </label>
              <label>
                Account number
                <input
                  name="accountNumber"
                  required
                  inputMode="numeric"
                  maxLength={10}
                  autoComplete="off"
                  defaultValue={account?.accountNumber}
                />
              </label>
              <label>
                Instructions (optional)
                <textarea name="instructions" maxLength={500} defaultValue={account?.instructions} />
              </label>
              <button type="submit" disabled={change.disabled}>
                Propose this account
              </button>
            </form>
          ) : null}
          {change.outcome}
        </>
      )}
    </section>
  );
}
