'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import { unwrap, passing } from '../api/errors';
import { changeFailure } from '../api/messages';
import { formatMoney } from '../money';
import { useCan } from '../session/signed-in';
import { Failure, Loading, Stale } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';
import { FREQUENCY, STATUS, formatRate } from './terms';

export function LoanApplicationDetail({ applicationId }: { applicationId: string }) {
  const ready = useHydrated();
  const cache = useQueryClient();
  const mayRead = useCan('merchant.loans.read');
  const mayDecide = useCan('merchant.loans.approve');
  const mayWithdraw = useCan('merchant.loans.apply');
  const [reason, setReason] = useState('');
  const application = useQuery({
    enabled: mayRead,
    queryKey: ['loan-application', applicationId],
    queryFn: () =>
      unwrap(
        api().GET('/v1/merchant/loan-applications/{applicationId}', {
          params: { path: { applicationId } },
        }),
      ),
  });
  const act = useMutation({
    mutationFn: (action: 'approved' | 'rejected' | 'withdraw') => {
      const params = { path: { applicationId } };
      return action === 'withdraw'
        ? unwrap(
            api().POST('/v1/merchant/loan-applications/{applicationId}/cancellation', {
              params,
              body: { reason: reason.trim() },
            }),
          )
        : unwrap(
            api().POST('/v1/merchant/loan-applications/{applicationId}/decision', {
              params,
              body: { decision: action, reason: reason.trim() },
            }),
          );
    },
    retry: false,
    onSettled: () => {
      void cache.invalidateQueries({ queryKey: ['loan-application', applicationId] });
      void cache.invalidateQueries({ queryKey: ['loan-applications'] });
    },
  });

  if (!mayRead) return <p role="alert">Your account is not allowed to view loan applications.</p>;
  if (application.isPending) return <Loading what="the loan application" />;
  if (!application.data || (application.isError && !passing(application.error)))
    return <Failure error={application.error} retry={() => void application.refetch()} />;
  const a = application.data;
  const waiting = a.status === 'submitted';

  return (
    <>
      <p>
        <a href="/loans">All loan applications</a>
      </p>
      <h1>Loan application</h1>
      {application.isError ? <Stale retry={() => void application.refetch()} /> : null}
      <dl>
        <dt>Status</dt>
        <dd>{STATUS[a.status]}</dd>
        <dt>Customer</dt>
        <dd>
          <a href={`/customers/${a.customerId}`}>Open the customer</a>
        </dd>
        <dt>Product</dt>
        <dd>{a.productName}</dd>
        <dt>Amount borrowed</dt>
        <dd>{formatMoney(a.principal)}</dd>
        <dt>Interest ({formatRate(a.interestRateBp)} flat)</dt>
        <dd>{formatMoney(a.interest)}</dd>
        <dt>Total to repay (preview)</dt>
        <dd>{formatMoney(a.total)}</dd>
        <dt>Repayments (preview)</dt>
        <dd>
          {a.installments}, {FREQUENCY[a.frequency].toLowerCase()}
        </dd>
        {a.purpose ? (
          <>
            <dt>Purpose</dt>
            <dd>{a.purpose}</dd>
          </>
        ) : null}
        {a.decisionReason ? (
          <>
            <dt>Reason</dt>
            <dd>{a.decisionReason}</dd>
          </>
        ) : null}
      </dl>
      {waiting && (mayDecide || mayWithdraw) ? (
        <section aria-label="Decision">
          <h2>Decision</h2>
          <p>Approving records the decision only. No money is handed over and nothing is posted.</p>
          <label>
            Reason (kept with the decision and in the audit history)
            <input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
          </label>
          {mayDecide ? (
            <>
              <button
                type="button"
                className="primary"
                disabled={!ready || act.isPending || !reason.trim()}
                onClick={() => act.mutate('approved')}
              >
                Approve
              </button>{' '}
              <button
                type="button"
                disabled={!ready || act.isPending || !reason.trim()}
                onClick={() => act.mutate('rejected')}
              >
                Reject
              </button>{' '}
            </>
          ) : null}
          {mayWithdraw ? (
            <button
              type="button"
              disabled={!ready || act.isPending || !reason.trim()}
              onClick={() => act.mutate('withdraw')}
            >
              Withdraw
            </button>
          ) : null}
          {act.isError ? (
            <p className="state-error" role="alert">
              {changeFailure(act.error)}
            </p>
          ) : null}
        </section>
      ) : null}
      <h2>Schedule preview</h2>
      <p>A preview only. Nothing is due: no money has been handed over.</p>
      <div className="table">
        <table>
          <thead>
            <tr>
              <th>No.</th>
              <th>Principal</th>
              <th>Interest</th>
              <th>Amount</th>
            </tr>
          </thead>
          <tbody>
            {a.schedulePreview.map((i) => (
              <tr key={i.number}>
                <td>{i.number}</td>
                <td>{formatMoney(i.principal)}</td>
                <td>{formatMoney(i.interest)}</td>
                <td>{formatMoney(i.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
