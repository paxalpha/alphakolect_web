'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { formatMoney } from '../money';
import { More } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { LedgerPeriodForm, type Period } from './period-form';

export function AccountStatement({
  accountId,
  initialPeriod,
}: {
  accountId: string;
  initialPeriod?: Period;
}) {
  const [period, setPeriod] = useState<Period | undefined>(initialPeriod);
  return (
    <>
      <a href="/ledger">Chart of accounts</a>
      <h1>Account statement</h1>
      <LedgerPeriodForm action="View statement" onSubmit={setPeriod} initialPeriod={initialPeriod} />
      {period ? <StatementResults accountId={accountId} period={period} /> : null}
    </>
  );
}

function StatementResults({ accountId, period }: { accountId: string; period: Period }) {
  const statement = useInfiniteQuery({
    queryKey: ['account-statement', accountId, period],
    queryFn: ({ pageParam: cursor }) =>
      unwrap(
        api().GET('/v1/merchant/ledger/accounts/{accountId}/statement', {
          params: { path: { accountId }, query: { ...period, cursor } },
        }),
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const pages = statement.data?.pages;
  const summary = pages?.[0];

  if (statement.isPending) return <Loading what="the statement" />;
  if (!pages || !summary) return <Failure error={statement.error} retry={() => void statement.refetch()} />;
  const lines = pages.flatMap((page) => page.items);

  return (
    <section aria-label="Statement results">
      <h2>
        {summary.account.code} {summary.account.name}
      </h2>
      <p>
        {summary.from} to {summary.to}
      </p>
      <dl>
        <dt>Opening balance</dt>
        <dd>{formatMoney(summary.openingBalance)}</dd>
        <dt>Closing balance</dt>
        <dd>{formatMoney(summary.closingBalance)}</dd>
      </dl>
      {lines.length > 0 ? (
        <div className="table">
          <table aria-label="Statement lines">
            <thead>
              <tr>
                <th scope="col">Effective date</th>
                <th scope="col">Narrative</th>
                <th scope="col">Side</th>
                <th scope="col">Amount</th>
                <th scope="col">Running balance</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <tr key={line.lineId}>
                  <td>{line.effectiveDate}</td>
                  <td>
                    <a href={`/ledger/entries/${line.entryId}`}>{line.narrative || 'View journal entry'}</a>
                  </td>
                  <td>{line.side}</td>
                  <td>{formatMoney(line.amount)}</td>
                  <td>{formatMoney(line.balance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty>No entries for this period.</Empty>
      )}
      <More query={statement} />
    </section>
  );
}
