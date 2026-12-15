'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { formatMoney } from '../money';
import { useAgents } from '../people/agents';
import { useCan } from '../session/signed-in';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';

type Status = Schemas['CollectionStatus'];

export const COLLECTION_STATUS: Record<Status, string> = {
  recorded: 'Awaiting approval',
  approved: 'Approved',
  cancelled: 'Cancelled',
};

export function CustomerName({ customerId }: { customerId: string }) {
  const customer = useQuery({
    queryKey: ['customer', customerId],
    queryFn: () =>
      unwrap(api().GET('/v1/merchant/customers/{customerId}', { params: { path: { customerId } } })),
  });
  return (
    <a href={`/customers/${customerId}`}>{customer.data?.fullName ?? `Customer …${customerId.slice(-6)}`}</a>
  );
}

/** Correcting an entry made by mistake, before approval, with a reason. */
function Cancel({ collectionId }: { collectionId: string }) {
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get('reason')).trim();
    if (!reason) return setMessage('Give the reason.');
    setBusy(true);
    setMessage(undefined);
    try {
      await unwrap(
        api().POST('/v1/merchant/collections/{collectionId}/cancellation', {
          params: { path: { collectionId } },
          body: { reason },
        }),
      );
      await cache.invalidateQueries();
    } catch (error) {
      setMessage(changeFailure(error));
      setBusy(false);
    }
  }

  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)}>
        Cancel entry
      </button>
    );
  return (
    <form method="post" onSubmit={submit}>
      <label>
        Reason
        <input name="reason" maxLength={200} autoComplete="off" />
      </label>
      {message ? (
        <p className="state-error" role="alert">
          {message}
        </p>
      ) : null}
      <button type="submit" disabled={busy}>
        {busy ? 'Cancelling…' : 'Confirm cancellation'}
      </button>
    </form>
  );
}

export function CollectionList({ customerId }: { customerId?: string }) {
  const [status, setStatus] = useState<Status | ''>('');
  const mayCancel = useCan('merchant.remittances.approve');
  const { nameOf } = useAgents();
  const { query, items } = useCursorPages(['collections', customerId ?? '', status], (cursor) =>
    unwrap(
      api().GET('/v1/merchant/collections', {
        params: { query: { cursor, customerId, status: status || undefined } },
      }),
    ),
  );

  return (
    <>
      <label>
        Show
        <select value={status} onChange={(event) => setStatus(event.target.value as Status | '')}>
          <option value="">All collections</option>
          {Object.entries(COLLECTION_STATUS).map(([value, words]) => (
            <option key={value} value={value}>
              {words}
            </option>
          ))}
        </select>
      </label>
      {query.isPending ? (
        <Loading what="collections" />
      ) : query.isError && items.length === 0 ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        <Empty>No collections to show.</Empty>
      ) : (
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Collected on</th>
                {customerId ? null : <th>Customer</th>}
                <th>Agent</th>
                <th>Amount</th>
                <th>Status</th>
                <th>Fee</th>
              </tr>
            </thead>
            <tbody>
              {items.map((collection) => (
                <tr key={collection.collectionId}>
                  <td>{collection.collectedOn}</td>
                  {customerId ? null : (
                    <td>
                      <CustomerName customerId={collection.customerId} />
                    </td>
                  )}
                  <td>{nameOf(collection.agentMembershipId)}</td>
                  <td>{formatMoney(collection.amount)}</td>
                  <td>
                    {COLLECTION_STATUS[collection.status]}
                    {collection.cancelReason ? `: ${collection.cancelReason}` : ''}
                    {mayCancel && collection.status === 'recorded' ? (
                      <Cancel collectionId={collection.collectionId} />
                    ) : null}
                  </td>
                  <td>{collection.fee ? formatMoney(collection.fee) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <More query={query} />
    </>
  );
}
