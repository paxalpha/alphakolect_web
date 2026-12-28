'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { formatMoney } from '../money';
import { useCan } from '../session/signed-in';
import { JournalReverse } from './journal-reverse';
import { monthName } from './month-name';
import { Failure, Loading } from '../ui/states';

export function JournalEntry({ entryId }: { entryId: string }) {
  const mayPost = useCan('merchant.ledger.post');
  const entry = useQuery({
    queryKey: ['journal-entry', entryId],
    queryFn: () =>
      unwrap(api().GET('/v1/merchant/ledger/entries/{entryId}', { params: { path: { entryId } } })),
  });

  return (
    <>
      <a href="/ledger">Chart of accounts</a>
      <h1>Journal entry</h1>
      {entry.isPending ? <Loading what="the journal entry" /> : null}
      {entry.isError ? <Failure error={entry.error} retry={() => void entry.refetch()} /> : null}
      {entry.isSuccess ? (
        <section aria-label="Journal entry details">
          <h2>{entry.data.narrative || 'Entry details'}</h2>
          <dl>
            <dt>Effective date</dt>
            <dd>{entry.data.effectiveDate}</dd>
            <dt>Entry type</dt>
            <dd>{entry.data.entryType}</dd>
            {entry.data.source?.type === 'savings_collection' ? (
              <>
                <dt>Collection reference</dt>
                <dd>{entry.data.source.id}</dd>
              </>
            ) : null}
            {entry.data.reversesEntryId ? (
              <>
                <dt>Reverses</dt>
                <dd>
                  <a href={`/ledger/entries/${entry.data.reversesEntryId}`}>Original entry</a>
                </dd>
              </>
            ) : null}
            {entry.data.belongsToMonth ? (
              <>
                <dt>Corrects</dt>
                <dd>{monthName(entry.data.belongsToMonth)}</dd>
              </>
            ) : null}
            {entry.data.reversedByEntryId ? (
              <>
                <dt>Reversed by</dt>
                <dd>
                  <a href={`/ledger/entries/${entry.data.reversedByEntryId}`}>Reversal entry</a>
                </dd>
              </>
            ) : null}
          </dl>
          <div className="table">
            <table aria-label="Journal lines">
              <thead>
                <tr>
                  <th scope="col">Code</th>
                  <th scope="col">Account</th>
                  <th scope="col">Side</th>
                  <th scope="col">Amount</th>
                </tr>
              </thead>
              <tbody>
                {entry.data.lines.map((line) => (
                  <tr key={line.lineId}>
                    <td>{line.accountCode}</td>
                    <th scope="row">{line.accountName}</th>
                    <td>{line.side}</td>
                    <td>{formatMoney(line.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
      {mayPost && entry.data?.entryType === 'manual' && !entry.data.reversedByEntryId ? (
        <JournalReverse key={entryId} entryId={entryId} />
      ) : null}
    </>
  );
}
