'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { formatMoney } from '../money';
import { useAgents } from '../people/agents';
import { useCan } from '../session/signed-in';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading, Stale } from '../ui/states';
import { Undo, UndoRequests } from '../savings/reversal';
import { CollectionCancel } from './collection-cancel';
import { CollectionFilters, isCollectionReference, type CollectionScope } from './collection-filters';
import { COLLECTION_STATUS, collectionStatus } from './collection-status';

type Status = Schemas['CollectionStatus'];

export { COLLECTION_STATUS };

export function CustomerName({ customerId }: { customerId: string }) {
  const mayRead = useCan('merchant.customers.read');
  const customer = useQuery({
    queryKey: ['customer', customerId],
    enabled: mayRead,
    queryFn: () =>
      unwrap(api().GET('/v1/merchant/customers/{customerId}', { params: { path: { customerId } } })),
  });
  const fallback = `Customer …${customerId.slice(-6)}`;
  return mayRead ? (
    <a href={`/customers/${customerId}`}>{customer.data?.fullName ?? fallback}</a>
  ) : (
    <span>{fallback}</span>
  );
}

export function CollectionList({ customerId, remittanceId }: { customerId?: string; remittanceId?: string }) {
  const [status, setStatus] = useState<Status | ''>('');
  const [scope, setScope] = useState<CollectionScope>({
    remittanceId: remittanceId && isCollectionReference(remittanceId) ? remittanceId : undefined,
  });
  const [refusal, setRefusal] = useState<string>();
  const [cancelled, setCancelled] = useState(false);
  const mayReadSavings = useCan('merchant.savings.read');
  const mayCancel = useCan('merchant.remittances.approve');
  const mayReadMembers = useCan('merchant.members.read');
  const { nameOf } = useAgents(mayReadMembers && mayReadSavings);
  const filters = { ...scope, customerId: customerId ?? scope.customerId, status: status || undefined };
  const { query, items } = useCursorPages(
    ['collections', 'list', filters],
    (cursor) => unwrap(api().GET('/v1/merchant/collections', { params: { query: { ...filters, cursor } } })),
    mayReadSavings,
  );

  if (!mayReadSavings) return <p role="alert">Your account is not allowed to view collections.</p>;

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
      {customerId ? null : <CollectionFilters filters={scope} onChange={setScope} />}
      <UndoRequests customerId={customerId} recordType="collection" stale={query.isRefetchError} />
      {cancelled ? <p role="status">Collection cancelled.</p> : null}
      {refusal ? (
        <p className="state-error" role="alert">
          {refusal}
        </p>
      ) : null}
      {query.isRefetchError ? <Stale retry={() => void query.refetch()} /> : null}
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
                <th>Undo</th>
              </tr>
            </thead>
            <tbody>
              {items.map((collection) => (
                <tr key={collection.collectionId}>
                  <td data-label="Collected on">
                    <time dateTime={collection.collectedOn}>{collection.collectedOn}</time>
                  </td>
                  {customerId ? null : (
                    <td data-label="Customer">
                      <CustomerName customerId={collection.customerId} />
                    </td>
                  )}
                  <td data-label="Agent">{nameOf(collection.agentMembershipId)}</td>
                  <td data-label="Amount">{formatMoney(collection.amount)}</td>
                  <td data-label="Status">
                    {collectionStatus(collection)}
                    {collection.cancelReason ? `: ${collection.cancelReason}` : ''}
                    {mayCancel && collection.status === 'recorded' ? (
                      <CollectionCancel
                        collectionId={collection.collectionId}
                        onRefusal={(error) => {
                          setCancelled(false);
                          setRefusal(error);
                        }}
                        onCancelled={() => setCancelled(true)}
                      />
                    ) : null}
                  </td>
                  <td data-label="Fee">{collection.fee ? formatMoney(collection.fee) : '—'}</td>
                  <td>
                    {collection.status === 'approved' ? (
                      <Undo
                        recordType="collection"
                        recordId={collection.collectionId}
                        customerId={collection.customerId}
                        reversedAt={collection.reversedAt}
                        stale={query.isRefetchError}
                      />
                    ) : null}
                  </td>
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
