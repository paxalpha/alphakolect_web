'use client';

import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { formatMoney, sumMoney } from '../money';
import { Empty, Failure, Loading } from '../ui/states';
import { EquityNote } from './equity-note';
import { LedgerPeriodForm, type Period } from './period-form';

type Report = 'trial-balance' | 'balance-sheet' | 'profit-and-loss';

export function LedgerReports() {
  const [report, setReport] = useState<Report>('trial-balance');

  return (
    <>
      <a href="/ledger">Chart of accounts</a>
      <h1>Ledger reports</h1>
      <label htmlFor="ledger-report-kind">Report</label>
      <select
        id="ledger-report-kind"
        value={report}
        onChange={(event) => setReport(event.target.value as Report)}
      >
        <option value="trial-balance">Trial balance</option>
        <option value="balance-sheet">Balance sheet</option>
        <option value="profit-and-loss">Profit and loss</option>
      </select>
      {report === 'profit-and-loss' ? <ProfitAndLossForm /> : <DatedReport key={report} report={report} />}
    </>
  );
}

function DatedReport({ report }: { report: 'trial-balance' | 'balance-sheet' }) {
  const [asOf, setAsOf] = useState<string>();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const date = new FormData(event.currentTarget).get('asOf');
    if (typeof date === 'string' && date) setAsOf(date);
  }

  return (
    <>
      <form onSubmit={submit}>
        <label>
          As of
          <input type="date" name="asOf" required />
        </label>
        <button type="submit">View report</button>
      </form>
      {asOf && report === 'trial-balance' ? <TrialBalance asOf={asOf} /> : null}
      {asOf && report === 'balance-sheet' ? <BalanceSheet asOf={asOf} /> : null}
    </>
  );
}

function TrialBalance({ asOf }: { asOf: string }) {
  const report = useQuery({
    queryKey: ['trial-balance', asOf],
    queryFn: () => unwrap(api().GET('/v1/merchant/reports/trial-balance', { params: { query: { asOf } } })),
  });
  if (report.isPending) return <Loading what="the trial balance" />;
  if (report.isError) return <Failure error={report.error} retry={() => void report.refetch()} />;
  const { data } = report;

  return (
    <section aria-label="Trial balance">
      <h2>Trial balance</h2>
      <p>As of {data.asOf}</p>
      {data.items.length === 0 ? <Empty>No account balances for this date.</Empty> : null}
      <div className="table">
        <table aria-label="Trial balance amounts">
          <thead>
            <tr>
              <th scope="col">Account</th>
              <th scope="col">Debit</th>
              <th scope="col">Credit</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((item) => (
              <tr key={item.accountId}>
                <th scope="row">
                  {item.code} {item.name}
                </th>
                <td>{formatMoney(item.debit)}</td>
                <td>{formatMoney(item.credit)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Total</th>
              <td>{formatMoney(data.totalDebit)}</td>
              <td>{formatMoney(data.totalCredit)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

function BalanceSheet({ asOf }: { asOf: string }) {
  const report = useQuery({
    queryKey: ['balance-sheet', asOf],
    queryFn: () => unwrap(api().GET('/v1/merchant/reports/balance-sheet', { params: { query: { asOf } } })),
  });
  if (report.isPending) return <Loading what="the balance sheet" />;
  if (report.isError) return <Failure error={report.error} retry={() => void report.refetch()} />;
  const { data } = report;

  return (
    <section aria-label="Balance sheet">
      <h2>Balance sheet</h2>
      <p>As of {data.asOf}</p>
      <ReportSection heading="Assets" data={data.assets} />
      <ReportSection heading="Liabilities" data={data.liabilities} />
      <ReportSection heading="Equity" data={data.equity} />
      <dl>
        <dt>Current earnings</dt>
        <dd>{formatMoney(data.currentEarnings)}</dd>
        <dt>Liabilities, equity and current earnings</dt>
        <dd>{formatMoney(sumMoney([data.liabilities.total, data.equity.total, data.currentEarnings]))}</dd>
      </dl>
      <EquityNote equity={data.equity.total} />
    </section>
  );
}

function ProfitAndLossForm() {
  const [period, setPeriod] = useState<Period>();
  return (
    <>
      <LedgerPeriodForm action="View report" onSubmit={setPeriod} />
      {period ? <ProfitAndLoss period={period} /> : null}
    </>
  );
}

function ProfitAndLoss({ period }: { period: Period }) {
  const report = useQuery({
    queryKey: ['profit-and-loss', period],
    queryFn: () => unwrap(api().GET('/v1/merchant/reports/profit-and-loss', { params: { query: period } })),
  });
  if (report.isPending) return <Loading what="profit and loss" />;
  if (report.isError) return <Failure error={report.error} retry={() => void report.refetch()} />;
  const { data } = report;

  return (
    <section aria-label="Profit and loss">
      <h2>Profit and loss</h2>
      <p>
        {data.from} to {data.to}
      </p>
      <ReportSection heading="Income" data={data.revenue} />
      <ReportSection heading="Expenses" data={data.expenses} />
      <dl>
        <dt>Net profit</dt>
        <dd>{formatMoney(data.netProfit)}</dd>
      </dl>
    </section>
  );
}

function ReportSection({ heading, data }: { heading: string; data: Schemas['BalanceSheet']['assets'] }) {
  return (
    <>
      <h3>{heading}</h3>
      {data.items.length === 0 ? <Empty>No accounts with balances in this section.</Empty> : null}
      <div className="table">
        <table aria-label={heading}>
          <thead>
            <tr>
              <th scope="col">Account</th>
              <th scope="col">Amount</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((item) => (
              <tr key={item.accountId}>
                <th scope="row">
                  {item.code} {item.name}
                </th>
                <td>{formatMoney(item.amount)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Total</th>
              <td>{formatMoney(data.total)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </>
  );
}
