'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { ApiSchemas } from '@alphakolect/contracts/client';
import { unwrap } from '../api/errors';
import { COLLECTION_STATUS } from '../collections/collection-status';
import { formatMoney, sumMoney } from '../money';
import { allPages, More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { useAgentClient, useEndedBy } from './agent-session';

const lagosDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Lagos',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** What the agent should be holding, from every collection they have recorded: never from one page. */
function Totals({ token, onEnded }: { token: string; onEnded: (why: string) => void }) {
  const client = useAgentClient(token);
  const all = useQuery({
    queryKey: ['agent-collections', 'every one'],
    queryFn: () =>
      allPages((cursor) =>
        unwrap(client.GET('/v1/agent/collections', { params: { query: { cursor, limit: 100 } } })),
      ),
  });
  useEndedBy(all.error, onEnded);

  if (all.isPending) return <Loading what="your totals" />;
  if (all.isError) return <Failure error={all.error} retry={() => void all.refetch()} />;
  const today = lagosDay.format(new Date());
  const todays = all.data.filter((item) => item.collectedOn === today && item.status !== 'cancelled');
  const waiting = all.data.filter((item) => item.status === 'recorded');
  const said = (items: typeof all.data) =>
    `${formatMoney(sumMoney(items.map((item) => item.amount)))} (${items.length})`;

  return (
    <dl aria-label="Your totals">
      <dt>Collected today</dt>
      <dd>{said(todays)}</dd>
      <dt>Awaiting approval</dt>
      <dd>{said(waiting)}</dd>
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
                  <td>{COLLECTION_STATUS[item.status]}</td>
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
