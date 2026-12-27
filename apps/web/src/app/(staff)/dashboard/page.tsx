'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { api } from '../../../api/client';
import { unwrap } from '../../../api/errors';
import { Today } from '../../../dashboard/today';
import { EquityNote } from '../../../ledger/equity-note';
import { formatMoney } from '../../../money';
import { useCan, useMembership } from '../../../session/signed-in';
import { Failure, Loading } from '../../../ui/states';
import { visit } from '../../../ui/visit';
import styles from './dashboard.module.css';

const businessDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Lagos',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export default function DashboardPage() {
  const { merchant, restricted } = useMembership();
  const mayReadLedger = useCan('merchant.ledger.read');
  const mayReadSubscription = useCan('merchant.subscription.read');

  // BR-10.4: signing in to a restricted business goes to what it owes. Every sign-in lands here.
  const toSubscription = restricted && mayReadSubscription;
  useEffect(() => {
    if (toSubscription) visit('/subscription');
  }, [toSubscription]);

  return (
    <>
      <h1>{merchant.name}</h1>
      <Today />
      {mayReadLedger ? <BalanceSheetSummary merchantId={merchant.merchantId} /> : null}
    </>
  );
}

function BalanceSheetSummary({ merchantId }: { merchantId: string }) {
  const asOf = businessDate.format(new Date());
  const report = useQuery({
    queryKey: ['dashboard', 'balance-sheet', merchantId, asOf],
    queryFn: () => unwrap(api().GET('/v1/merchant/reports/balance-sheet', { params: { query: { asOf } } })),
  });

  return (
    <section aria-labelledby="balance-sheet-heading">
      <h2 id="balance-sheet-heading">Business balance sheet</h2>
      {report.isPending ? <Loading what="the balance sheet" /> : null}
      {report.isError ? <Failure error={report.error} retry={() => void report.refetch()} /> : null}
      {report.isSuccess ? (
        <>
          <p>
            As of <time dateTime={report.data.asOf}>{report.data.asOf}</time> (West Africa Time)
          </p>
          <dl className={styles.totals}>
            <div>
              <dt>Total assets</dt>
              <dd>{formatMoney(report.data.assets.total)}</dd>
            </div>
            <div>
              <dt>Total liabilities</dt>
              <dd>{formatMoney(report.data.liabilities.total)}</dd>
            </div>
            <div>
              <dt>Total equity</dt>
              <dd>{formatMoney(report.data.equity.total)}</dd>
            </div>
            <div>
              <dt>Current earnings</dt>
              <dd>{formatMoney(report.data.currentEarnings)}</dd>
            </div>
          </dl>
          <EquityNote equity={report.data.equity.total} />
        </>
      ) : null}
    </section>
  );
}
