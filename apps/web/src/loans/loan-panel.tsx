'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { formatMoney } from '../money';
import { useCan } from '../session/signed-in';
import { IdempotentConfirmation } from '../ui/idempotent-confirmation';
import { Failure, Loading } from '../ui/states';
import { useChange } from '../ui/use-change';
import { LOAN_STATUS } from './terms';

type Loan = Schemas['LoanList']['items'][number];

/** The loan of an approved application: opening it, handing the money over, and undoing a mistake with two people. */
export function LoanPanel({ applicationId }: { applicationId: string }) {
  const mayDisburse = useCan('merchant.loans.disburse');
  const cache = useQueryClient();
  const [opening, setOpening] = useState(false);
  const loans = useQuery({
    queryKey: ['loans', applicationId],
    queryFn: () => unwrap(api().GET('/v1/merchant/loans', { params: { query: { applicationId } } })),
  });

  if (loans.isPending) return <Loading what="the loan" />;
  if (loans.isError) return <Failure error={loans.error} retry={() => void loans.refetch()} />;
  // Oldest first: the newest is the one that counts. A cancelled or reversed one makes way for another.
  const latest: Loan | undefined = loans.data.items.at(-1);
  const closed = !latest || latest.status === 'cancelled' || latest.status === 'reversed';
  const reload = () => void cache.invalidateQueries();

  return (
    <section aria-label="Loan">
      <h2>Loan</h2>
      {latest ? <LoanCard loan={latest} /> : <p>No loan has been opened.</p>}
      {closed && mayDisburse ? (
        opening ? (
          <IdempotentConfirmation
            action="Open the loan"
            reviewRecord="this application"
            onEdit={() => setOpening(false)}
            send={async (key) => {
              await unwrap(
                api().POST('/v1/merchant/loan-applications/{applicationId}/loan', {
                  params: { path: { applicationId }, header: { 'idempotency-key': key } },
                }),
              );
              setOpening(false);
              reload();
            }}
          >
            <p>Opening the loan posts nothing. The money is recorded when it is handed over.</p>
          </IdempotentConfirmation>
        ) : (
          <button type="button" onClick={() => setOpening(true)}>
            Review opening
          </button>
        )
      ) : null}
    </section>
  );
}

function LoanCard({ loan }: { loan: Loan }) {
  const mayDisburse = useCan('merchant.loans.disburse');
  const cache = useQueryClient();
  const [handing, setHanding] = useState(false);
  const [cancelling, setCancelling] = useState<string>();
  const { loanId } = loan;
  const detail = useQuery({
    queryKey: ['loans', loan.applicationId, loanId],
    queryFn: () => unwrap(api().GET('/v1/merchant/loans/{loanId}', { params: { path: { loanId } } })),
    enabled: loan.status === 'active',
  });
  const reload = () => void cache.invalidateQueries();

  function reviewCancellation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
    if (reason) setCancelling(reason);
  }

  return (
    <>
      <dl>
        <dt>Loan reference</dt>
        <dd>{loan.reference}</dd>
        <dt>Loan status</dt>
        <dd>{LOAN_STATUS[loan.status]}</dd>
        {loan.disbursedOn ? (
          <>
            <dt>Money handed over on</dt>
            <dd>{loan.disbursedOn}</dd>
          </>
        ) : null}
        <dt>Charge from savings</dt>
        <dd>{formatMoney(loan.charge)}</dd>
      </dl>
      {loan.status === 'awaiting_disbursement' && mayDisburse ? (
        <>
          {handing ? (
            <IdempotentConfirmation
              action="Record the money as handed over"
              onEdit={() => setHanding(false)}
              send={async (key) => {
                await unwrap(
                  api().POST('/v1/merchant/loans/{loanId}/disbursement', {
                    params: { path: { loanId }, header: { 'idempotency-key': key } },
                  }),
                );
                setHanding(false);
                reload();
              }}
            >
              <p>
                Hand {formatMoney(loan.principal)} in cash to the customer. {formatMoney(loan.total)} will be
                owed, and {formatMoney(loan.charge)} is taken from their savings.
              </p>
            </IdempotentConfirmation>
          ) : (
            <button type="button" onClick={() => setHanding(true)}>
              Review disbursement
            </button>
          )}
          <form method="post" onSubmit={reviewCancellation} hidden={cancelling !== undefined}>
            <fieldset disabled={cancelling !== undefined}>
              <legend>Cancel this loan</legend>
              <label>
                Why it is cancelled
                <input name="reason" required maxLength={300} />
              </label>
              <button type="submit">Review cancellation</button>
            </fieldset>
          </form>
          {cancelling ? (
            <IdempotentConfirmation
              action="Cancel the loan"
              reviewRecord="this application"
              onEdit={() => setCancelling(undefined)}
              send={async (key) => {
                await unwrap(
                  api().POST('/v1/merchant/loans/{loanId}/cancellation', {
                    params: { path: { loanId }, header: { 'idempotency-key': key } },
                    body: { reason: cancelling },
                  }),
                );
                setCancelling(undefined);
                reload();
              }}
            >
              <p>No money has been handed over. The loan is cancelled: {cancelling}.</p>
            </IdempotentConfirmation>
          ) : null}
        </>
      ) : null}
      {detail.isError ? <Failure error={detail.error} retry={() => void detail.refetch()} /> : null}
      {detail.data && loan.status === 'active' ? (
        <>
          <h3>Repayments due</h3>
          <div className="table">
            <table>
              <thead>
                <tr>
                  <th>No.</th>
                  <th>Due</th>
                  <th>Amount</th>
                </tr>
              </thead>
              <tbody>
                {detail.data.schedule.map((i) => (
                  <tr key={i.number}>
                    <td>{i.number}</td>
                    <td>{i.dueOn}</td>
                    <td>{formatMoney(i.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
      {loan.status === 'active' ? <Reversal loanId={loanId} /> : null}
    </>
  );
}

/** Reversing a disbursement takes two people: one asks, another confirms. */
function Reversal({ loanId }: { loanId: string }) {
  const mayReverse = useCan('merchant.loans.reverse');
  const cache = useQueryClient();
  const change = useChange(['loan-reversals']);
  const [draft, setDraft] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const waiting = useQuery({
    queryKey: ['loan-reversals'],
    queryFn: () => unwrap(api().GET('/v1/merchant/loan-reversal-requests')),
    enabled: mayReverse,
  });
  const reload = () => void cache.invalidateQueries();

  if (!mayReverse) return null;
  const request = waiting.data?.items.find((r) => r.loanId === loanId);

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
    if (reason) setDraft(reason);
  }

  return (
    <section aria-label="Reverse the disbursement">
      <h3>Reverse the disbursement</h3>
      {change.outcome}
      {waiting.isLoading ? <Loading what="the waiting requests" /> : null}
      {waiting.isError ? <Failure error={waiting.error} retry={() => void waiting.refetch()} /> : null}
      {request ? (
        <>
          <p>A reversal was asked for: {request.reason}</p>
          {request.wouldBeAlone ? (
            <p>
              Nobody else in this business can confirm it. If you confirm it yourself, the activity record
              says there was no second person.
            </p>
          ) : request.mine ? (
            <p>Someone else must confirm it.</p>
          ) : null}
          {confirming ? (
            <IdempotentConfirmation
              action="Confirm reversal"
              onEdit={() => setConfirming(false)}
              send={async (key) => {
                await unwrap(
                  api().POST('/v1/merchant/loan-reversal-requests/{reversalId}/confirmation', {
                    params: { path: { reversalId: request.reversalId }, header: { 'idempotency-key': key } },
                  }),
                );
                setConfirming(false);
                reload();
              }}
            >
              <p>Every entry of the disbursement is reversed, and the charge goes back to the savings.</p>
            </IdempotentConfirmation>
          ) : request.mayConfirm ? (
            <button type="button" onClick={() => setConfirming(true)}>
              Review reversal
            </button>
          ) : null}
          <button
            type="button"
            disabled={change.disabled}
            onClick={() =>
              void change.run(async () => {
                await unwrap(
                  api().POST('/v1/merchant/loan-reversal-requests/{reversalId}/withdrawal', {
                    params: { path: { reversalId: request.reversalId } },
                  }),
                );
                return 'The request is withdrawn.';
              })
            }
          >
            Withdraw request
          </button>
        </>
      ) : (
        <>
          <form method="post" onSubmit={review} hidden={draft !== undefined}>
            <fieldset disabled={draft !== undefined}>
              <legend>Ask for a reversal</legend>
              <label>
                Why it must be reversed
                <input name="reason" required maxLength={500} />
              </label>
              <button type="submit">Review request</button>
            </fieldset>
          </form>
          {draft ? (
            <IdempotentConfirmation
              action="Ask to reverse"
              reviewRecord="this application"
              onEdit={() => setDraft(undefined)}
              send={async (key) => {
                await unwrap(
                  api().POST('/v1/merchant/loans/{loanId}/disbursement-reversal-requests', {
                    params: { path: { loanId }, header: { 'idempotency-key': key } },
                    body: { reason: draft },
                  }),
                );
                setDraft(undefined);
                reload();
              }}
            >
              <p>
                Ask to reverse: {draft}. Nothing changes until someone confirms. The request lasts 72 hours.
              </p>
            </IdempotentConfirmation>
          ) : null}
        </>
      )}
    </section>
  );
}
