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
import { formatRate } from '../loans/terms';
import { STATUS } from './terms';

export function InvestmentApplicationDetail({
  investmentApplicationId,
}: {
  investmentApplicationId: string;
}) {
  const ready = useHydrated();
  const cache = useQueryClient();
  const mayRead = useCan('merchant.investments.read');
  const mayDecide = useCan('merchant.investments.approve');
  const mayWithdraw = useCan('merchant.investments.apply');
  const [reason, setReason] = useState('');
  const application = useQuery({
    enabled: mayRead,
    queryKey: ['investment-application', investmentApplicationId],
    queryFn: () =>
      unwrap(
        api().GET('/v1/merchant/investment-applications/{investmentApplicationId}', {
          params: { path: { investmentApplicationId } },
        }),
      ),
  });
  const act = useMutation({
    mutationFn: (action: 'approved' | 'rejected' | 'withdraw') => {
      const params = { path: { investmentApplicationId } };
      return action === 'withdraw'
        ? unwrap(
            api().POST('/v1/merchant/investment-applications/{investmentApplicationId}/cancellation', {
              params,
              body: { reason: reason.trim() },
            }),
          )
        : unwrap(
            api().POST('/v1/merchant/investment-applications/{investmentApplicationId}/decision', {
              params,
              body: { decision: action, reason: reason.trim() },
            }),
          );
    },
    retry: false,
    onSettled: () => {
      void cache.invalidateQueries({ queryKey: ['investment-application', investmentApplicationId] });
      void cache.invalidateQueries({ queryKey: ['investment-applications'] });
    },
  });

  if (!mayRead) return <p role="alert">Your account is not allowed to view investment applications.</p>;
  if (application.isPending) return <Loading what="the investment application" />;
  if (!application.data || (application.isError && !passing(application.error)))
    return <Failure error={application.error} retry={() => void application.refetch()} />;
  const a = application.data;
  const waiting = a.status === 'submitted';

  return (
    <>
      <p>
        <a href="/investments">All investment applications</a>
      </p>
      <h1>Investment application</h1>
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
        <dt>Amount to invest</dt>
        <dd>{formatMoney(a.principal)}</dd>
        <dt>
          Return ({formatRate(a.rateBp)} flat for {a.termDays} days, preview)
        </dt>
        <dd>{formatMoney(a.returnPreview)}</dd>
        <dt>Amount with return (preview)</dt>
        <dd>{formatMoney(a.totalPreview)}</dd>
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
          <p>Approving records the decision only. No money is taken in and nothing is posted.</p>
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
      <p>The return is a preview only. Nothing is earned or due: no money has been taken in.</p>
    </>
  );
}
