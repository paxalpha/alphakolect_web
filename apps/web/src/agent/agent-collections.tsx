'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { ApiSchemas } from '@alphakolect/contracts/client';
import { unwrap } from '../api/errors';
import { COLLECTION_STATUS, collectionStatus } from '../collections/collection-status';
import { formatMoney } from '../money';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { useAgentClient, useEndedBy } from './agent-session';

/** What the agent should be holding, as the server adds it up over every collection they have recorded. */
function Totals({ token, onEnded }: { token: string; onEnded: (why: string) => void }) {
  const client = useAgentClient(token);
  const totals = useQuery({
    queryKey: ['agent-collections', 'totals'],
    queryFn: () => unwrap(client.GET('/v1/agent/collections/totals')),
  });
  useEndedBy(totals.error, onEnded);

  if (totals.isPending) return <Loading what="your totals" />;
  if (totals.isError) return <Failure error={totals.error} retry={() => void totals.refetch()} />;
  const said = (total: ApiSchemas['AgentCollectionTotals']['today']) =>
    `${formatMoney(total.amount)} (${total.count})`;

  return (
    <dl aria-label="Your totals">
      <dt>Collected today</dt>
      <dd>{said(totals.data.today)}</dd>
      <dt>Awaiting approval</dt>
      <dd>{said(totals.data.waiting)}</dd>
    </dl>
  );
}

export function AgentCollections({ token, onEnded }: { token: string; onEnded: (why: string) => void }) {
  const client = useAgentClient(token);
  const [status, setStatus] = useState<ApiSchemas['CollectionStatus'] | ''>('');
  const names = useQuery({
    queryKey: ['agent-names'],
    queryFn: () => unwrap(client.GET('/v1/agent/customers', { params: { query: { limit: 100 } } })),
  });
  const { query, items } = useCursorPages(['agent-collections', status], (cursor) =>
    unwrap(
      client.GET('/v1/agent/collections', { params: { query: { cursor, status: status || undefined } } }),
    ),
  );
  useEndedBy(names.error, onEnded);
  useEndedBy(query.error, onEnded);
  const nameOf = (customerId: string) =>
    names.data?.items.find((item) => item.customerId === customerId)?.fullName ??
    `Customer …${customerId.slice(-6)}`;

  return (
    <>
      <Totals token={token} onEnded={onEnded} />
      <label>
        Collection status
        <select value={status} onChange={(event) => setStatus(event.target.value as typeof status)}>
          <option value="">All collections</option>
          {Object.entries(COLLECTION_STATUS).map(([value, words]) => (
            <option key={value} value={value}>
              {words}
            </option>
          ))}
        </select>
      </label>
      {query.isPending ? (
        <Loading what="your collections" />
      ) : query.isError && items.length === 0 ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        <Empty>{status ? 'No collections match this status.' : 'You have recorded nothing yet.'}</Empty>
      ) : (
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Customer</th>
                <th>Amount</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.collectionId}>
                  <td>
                    <time dateTime={item.collectedOn}>{item.collectedOn}</time>
                  </td>
                  <td>{nameOf(item.customerId)}</td>
                  <td>{formatMoney(item.amount)}</td>
                  <td>{collectionStatus(item)}</td>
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
