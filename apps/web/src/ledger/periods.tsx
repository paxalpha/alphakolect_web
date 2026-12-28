'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { useCan } from '../session/signed-in';
import { Failure, Loading } from '../ui/states';
import { useChange } from '../ui/use-change';
import { monthName } from './month-name';
import { PeriodReopen } from './period-reopen';

export function LedgerPeriods() {
  const mayClose = useCan('merchant.periods.close');
  const periods = useQuery({
    queryKey: ['ledger-periods'],
    queryFn: () => unwrap(api().GET('/v1/merchant/ledger/periods')),
  });
  const change = useChange(['ledger-periods']);
  const [reviewing, setReviewing] = useState(false);

  async function close(month: string) {
    await change.run(async () => {
      await unwrap(api().POST('/v1/merchant/ledger/period-closes', { body: { month } }));
      return `${monthName(month)} is closed.`;
    });
    setReviewing(false);
  }

  return (
    <>
      <a href="/ledger">Chart of accounts</a>
      <h1>Months</h1>
      {change.outcome}
      {periods.isPending ? <Loading what="the months" /> : null}
      {periods.isError ? <Failure error={periods.error} retry={() => void periods.refetch()} /> : null}
      {periods.isSuccess ? (
        <section aria-label="Period close">
          <p>
            {periods.data.closedThrough
              ? `Closed up to ${periods.data.closedThrough}: nothing is dated on or before that day.`
              : 'No month has been closed.'}
          </p>
          <p>Next to close: {monthName(periods.data.nextMonth)}.</p>
          {!periods.data.nextMonthHasEnded ? (
            <p>It can be closed once it has ended.</p>
          ) : !mayClose ? (
            <p>Only the business owner can close a month.</p>
          ) : reviewing ? (
            <div role="group" aria-label="Confirm period close">
              <p>
                After {monthName(periods.data.nextMonth)} is closed, nothing more can be dated into it. A
                correction is dated the day it is made. Reopening it takes a second person.
              </p>
              <button
                type="button"
                className="primary"
                disabled={change.disabled}
                onClick={() => void close(periods.data.nextMonth)}
              >
                Close {monthName(periods.data.nextMonth)}
              </button>
              <button type="button" disabled={change.disabled} onClick={() => setReviewing(false)}>
                Back
              </button>
            </div>
          ) : (
            <button type="button" onClick={() => setReviewing(true)}>
              Review close
            </button>
          )}
        </section>
      ) : null}
      {periods.isSuccess ? (
        <PeriodReopen latestClosed={periods.data.closedThrough?.slice(0, 7) ?? null} />
      ) : null}
    </>
  );
}
