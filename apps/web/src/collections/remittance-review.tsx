'use client';

import { useEffect, useRef } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { useLedgerAccounts } from '../ledger/account-query';
import { formatMoney } from '../money';
import { useCan } from '../session/signed-in';
import { More, useCursorPages } from '../ui/pages';
import { Failure, Loading } from '../ui/states';
import { CustomerName } from './collection-list';
import { collectionStatus } from './collection-status';

import { cashStatementHref, remittanceBusinessDate } from './remittance-date';

export function RemittanceReview({ remittance }: { remittance: Schemas['Remittance'] }) {
  const review = useRef<HTMLElement>(null);
  useEffect(() => {
    review.current?.focus();
  }, []);
  const mayReadLedger = useCan('merchant.ledger.read');
  const { remittanceId, collectionCount, cash, feeTotal, createdAt } = remittance;
  const { query, items } = useCursorPages(['collections', 'remittance', remittanceId], (cursor) =>
    unwrap(api().GET('/v1/merchant/collections', { params: { query: { remittanceId, cursor, limit: 25 } } })),
  );
  const incomplete = query.hasNextPage || query.isError;
  const linked = new Set(items.map((item) => item.collectionId));
  const matches =
    linked.size === collectionCount &&
    linked.size === items.length &&
    items.every((item) => item.remittanceId === remittanceId && item.status === 'approved');

  return (
    <section aria-label="Hand-in reconciliation" ref={review} tabIndex={-1}>
      <h3>Hand-in reconciliation</h3>
      <dl>
        <dt>Remittance reference</dt>
        <dd>{remittanceId}</dd>
        <dt>Approval date (WAT)</dt>
        <dd>
          <time dateTime={createdAt}>{remittanceBusinessDate(createdAt)}</time>
        </dd>
        <dt>Cash matched at approval</dt>
        <dd>{formatMoney(cash)}</dd>
        <dt>Fees recorded at approval</dt>
        <dd>{formatMoney(feeTotal)}</dd>
        <dt>Collections approved</dt>
        <dd>{collectionCount}</dd>
        {remittance.undone ? (
          <>
            <dt>Undone since</dt>
            <dd>
              {remittance.undone.count} collection(s), {formatMoney(remittance.undone.amount)}
            </dd>
          </>
        ) : null}
      </dl>
      {query.isPending ? (
        <Loading what="linked collections" />
      ) : query.isError && items.length === 0 ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : (
        <>
          <p role="status">
            {incomplete
              ? 'Collection review is incomplete. Load all linked collections to verify the count.'
              : matches
                ? 'The linked collections match the approved count.'
                : 'The visible collection records do not match this remittance. Check the reference and your access.'}
          </p>
          {items.length ? (
            <div className="table">
              <table aria-label="Linked collections">
                <thead>
                  <tr>
                    <th scope="col">Collection reference</th>
                    <th scope="col">Customer</th>
                    <th scope="col">Collected on</th>
                    <th scope="col">Status</th>
                    <th scope="col">Amount</th>
                    <th scope="col">Fee</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => (
                    <tr key={item.collectionId}>
                      <th scope="row">{item.collectionId}</th>
                      <td>
                        <CustomerName customerId={item.customerId} />
                      </td>
                      <td>{item.collectedOn}</td>
                      <td>{collectionStatus(item)}</td>
                      <td>{formatMoney(item.amount)}</td>
                      <td>{item.fee ? formatMoney(item.fee) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          <More query={query} />
        </>
      )}
      {mayReadLedger ? <CashLedger createdAt={createdAt} /> : null}
    </section>
  );
}

function CashLedger({ createdAt }: { createdAt: string }) {
  const accounts = useLedgerAccounts(false);
  const office = accounts.data?.items.find(
    (account) => account.code === '1200' && account.isSystem && !account.subject,
  );
  if (accounts.isPending) return <Loading what="cash ledger account" />;
  if (accounts.isError) return <Failure error={accounts.error} retry={() => void accounts.refetch()} />;
  if (!office) return <p>The Cash at office account is unavailable.</p>;

  return (
    <p>
      <a href={cashStatementHref(office.accountId, createdAt)}>Review Cash at office statement</a> and compare
      journal source references with the collection references above.
    </p>
  );
}
