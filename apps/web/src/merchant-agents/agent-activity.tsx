'use client';

import { useState } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { COLLECTION_STATUS, CustomerName } from '../collections/collection-list';
import { collectionStatus } from '../collections/collection-status';
import { formatMoney } from '../money';
import { useCan } from '../session/signed-in';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';

const watTime = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Africa/Lagos',
});

export function AgentActivity({ membershipId }: { membershipId: string }) {
  const mayReadActivity = useCan('merchant.savings.read');
  return (
    <section aria-label="Agent activity">
      <h2>Recorded activity</h2>
      {mayReadActivity ? (
        <>
          <AgentCollections membershipId={membershipId} />
          <AgentRemittances membershipId={membershipId} />
        </>
      ) : (
        <p>Viewing collection and remittance activity requires savings read access.</p>
      )}
    </section>
  );
}

function AgentCollections({ membershipId }: { membershipId: string }) {
  const mayReadCustomers = useCan('merchant.customers.read');
  const [status, setStatus] = useState<Schemas['CollectionStatus'] | ''>('');
  const { query, items } = useCursorPages(['collections', 'agent', membershipId, status], (cursor) =>
    unwrap(
      api().GET('/v1/merchant/collections', {
        params: { query: { cursor, agentMembershipId: membershipId, status: status || undefined } },
      }),
    ),
  );

  return (
    <section aria-label="Agent collections">
      <h3>Collections</h3>
      <label>
        Show collections
        <select value={status} onChange={(event) => setStatus(event.target.value as typeof status)}>
          <option value="">All collections</option>
          {Object.entries(COLLECTION_STATUS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {query.isPending ? (
        <Loading what="collections" />
      ) : query.isError && items.length === 0 ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        <Empty>No collections to show for this agent.</Empty>
      ) : (
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Collected on</th>
                {mayReadCustomers ? <th>Customer</th> : null}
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
                  {mayReadCustomers ? (
                    <td>
                      <CustomerName customerId={item.customerId} />
                    </td>
                  ) : null}
                  <td>{formatMoney(item.amount)}</td>
                  <td>{collectionStatus(item)}</td>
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

function AgentRemittances({ membershipId }: { membershipId: string }) {
  const { query, items } = useCursorPages(['remittances', 'agent', membershipId], (cursor) =>
    unwrap(
      api().GET('/v1/merchant/remittances', {
        params: { query: { cursor, agentMembershipId: membershipId } },
      }),
    ),
  );

  return (
    <section aria-label="Agent remittances">
      <h3>Remittances</h3>
      {query.isPending ? (
        <Loading what="remittances" />
      ) : query.isError && items.length === 0 ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        <Empty>No remittances to show for this agent.</Empty>
      ) : (
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Approved at (WAT)</th>
                <th>Collections</th>
                <th>Cash</th>
                <th>Fees</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.remittanceId}>
                  <td>
                    <time dateTime={item.createdAt}>{watTime.format(new Date(item.createdAt))}</time>
                  </td>
                  <td>
                    {item.collectionCount}
                    {item.undone ? <span className="hint"> ({item.undone.count} undone)</span> : null}
                  </td>
                  <td>{formatMoney(item.cash)}</td>
                  <td>{formatMoney(item.feeTotal)}</td>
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
