'use client';

import { type FormEvent } from 'react';
import { api } from '../api/client';
import { ApiError, unwrap } from '../api/errors';
import { formatMoney } from '../money';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { useChange } from '../ui/use-change';
import { usePlatformPermission } from './platform-session';

// Cancelling an invoice issued by mistake (P10 slice 4): one person of AlphaKolect's team asks, with a reason, and
// another confirms. A payment waiting for the invoice is decided first.

const statuses = { requested: 'Waiting', confirmed: 'Cancelled', declined: 'Declined' };
const invoiceStatuses = { issued: 'To be paid', paid: 'Paid', void: 'Cancelled' };
const blocked =
  'This invoice cannot be cancelled now. If a payment for it is waiting, decide that first; otherwise reload the page.';
const keys = ['platform-cancellations', 'platform-invoices', 'platform-subscriptions'];

const isBlocked = (error: unknown) =>
  error instanceof ApiError && error.code === 'INVALID_LIFECYCLE_TRANSITION';

export function CancelInvoiceForm({ invoiceId, label }: { invoiceId: string; label: string }) {
  const change = useChange(keys);
  function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get('reason')).trim();
    void change.run(async () => {
      try {
        await unwrap(
          api().POST('/v1/platform/billing/invoices/{invoiceId}/cancellations', {
            params: { path: { invoiceId } },
            body: { reason },
          }),
        );
      } catch (error) {
        if (!isBlocked(error)) throw error;
        change.setIssue(blocked);
        return '';
      }
      return 'Asked. Somebody else must confirm it.';
    });
  }
  return (
    <form method="post" aria-label={label} onSubmit={ask}>
      <p>{label}</p>
      <label>
        Why cancel
        <input name="reason" required maxLength={200} autoComplete="off" />
      </label>
      <button type="submit" disabled={change.disabled}>
        Ask to cancel
      </button>
      {change.outcome}
    </form>
  );
}

export function Cancellations() {
  const mayVerify = usePlatformPermission('platform.billing.verify');
  const change = useChange(keys);
  const { query, items } = useCursorPages(['platform-cancellations'], (cursor) =>
    unwrap(api().GET('/v1/platform/billing/cancellations', { params: { query: { cursor } } })),
  );

  const decide = (cancellationId: string, action: 'confirm' | 'decline') =>
    change.run(async () => {
      try {
        const which = { params: { path: { cancellationId } } };
        // Each path written out: the route guard reads them from this text.
        await unwrap(
          action === 'confirm'
            ? api().POST('/v1/platform/billing/cancellations/{cancellationId}/confirm', which)
            : api().POST('/v1/platform/billing/cancellations/{cancellationId}/decline', which),
        );
      } catch (error) {
        if (!isBlocked(error)) throw error;
        change.setIssue(blocked);
        return '';
      }
      return action === 'confirm' ? 'The invoice was cancelled.' : 'The invoice stays to be paid.';
    });

  return (
    <section aria-label="Invoice cancellations">
      <h2>Invoice cancellations</h2>
      {change.outcome}
      {query.isPending ? (
        <Loading what="cancellations" />
      ) : query.isError && !items.length ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : !items.length ? (
        <Empty>No cancellations asked for.</Empty>
      ) : (
        <div className="table">
          <table aria-label="Platform cancellations">
            <thead>
              <tr>
                <th scope="col">Business</th>
                <th scope="col">Invoice of</th>
                <th scope="col">Amount</th>
                <th scope="col">Why</th>
                <th scope="col">Invoice now</th>
                <th scope="col">Request</th>
                <th scope="col">Decision</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.cancellationId}>
                  <th scope="row">{item.merchantName}</th>
                  <td>{item.billingOn}</td>
                  <td>{formatMoney(item.amount)}</td>
                  <td>{item.reason}</td>
                  <td>{invoiceStatuses[item.invoiceStatus]}</td>
                  <td>{statuses[item.status]}</td>
                  <td>
                    {item.status !== 'requested' || !mayVerify ? (
                      '—'
                    ) : (
                      <>
                        {item.invoiceStatus === 'paid' ? (
                          'Paid since it was asked for: it can only be declined.'
                        ) : item.requestedByYou ? (
                          'Somebody else must confirm'
                        ) : (
                          <button
                            type="button"
                            className="primary"
                            disabled={change.disabled}
                            onClick={() => void decide(item.cancellationId, 'confirm')}
                          >
                            Confirm the cancellation
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={change.disabled}
                          onClick={() => void decide(item.cancellationId, 'decline')}
                        >
                          {item.requestedByYou ? 'Withdraw' : 'Decline'}
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <More query={query} />
    </section>
  );
}
