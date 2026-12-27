'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { formatMoney, parseAmount } from '../money';
import { useCan } from '../session/signed-in';
import { IdempotentConfirmation } from '../ui/idempotent-confirmation';
import { Failure, Loading } from '../ui/states';
import { useChange } from '../ui/use-change';
import { LOAN_STATUS } from './terms';

type Loan = Schemas['LoanList']['items'][number];
type Detail = Schemas['LoanDetail'];
type Repayment = Detail['repayments'][number];
type Source = Repayment['source'];

const SOURCE: Record<Source, string> = {
  cash: 'Cash',
  savings: 'From savings',
  target_savings: 'From target savings',
};

/** The loan of an approved application: opening it, handing the money over, repayments, default, write-off and
 *  undoing a mistake. */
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
  const disbursed = ['active', 'defaulted', 'repaid', 'written_off'].includes(loan.status);
  const open = loan.status === 'active' || loan.status === 'defaulted';
  const detail = useQuery({
    queryKey: ['loans', loan.applicationId, loanId],
    queryFn: () => unwrap(api().GET('/v1/merchant/loans/{loanId}', { params: { path: { loanId } } })),
    enabled: disbursed,
  });
  const newest = detail.data?.repayments.filter((r) => !r.reversedAt).at(-1);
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
        {disbursed && loan.status !== 'written_off' ? (
          <>
            <dt>Still owed</dt>
            <dd>{formatMoney(owed(loan))}</dd>
          </>
        ) : null}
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
      {detail.data && disbursed ? <Ledger detail={detail.data} /> : null}
      {detail.data?.defaultMark ? (
        <p>
          Marked as defaulted on {detail.data.defaultMark.markedAt.slice(0, 10)}:{' '}
          {detail.data.defaultMark.reason}
        </p>
      ) : null}
      {detail.data && disbursed ? <WriteOffs detail={detail.data} /> : null}
      {detail.data && open ? <Repay loan={loan} /> : null}
      {detail.data && open ? <Default loan={loan} /> : null}
      {detail.data && open ? <WriteOff loan={loan} /> : null}
      {detail.data && disbursed ? <Reversal loan={loan} newest={newest} /> : null}
    </>
  );
}

function owed(loan: Loan): Loan['total'] {
  return {
    ...loan.total,
    amountMinor: String(BigInt(loan.total.amountMinor) - BigInt(loan.paid.amountMinor)),
  };
}

/** What falls due, and what has been repaid. */
function Ledger({ detail }: { detail: Detail }) {
  return (
    <>
      <h3>Repayments due</h3>
      <div className="table">
        <table aria-label="Repayments due">
          <thead>
            <tr>
              <th>No.</th>
              <th>Due</th>
              <th>Amount</th>
              <th>Paid</th>
            </tr>
          </thead>
          <tbody>
            {detail.schedule.map((i) => (
              <tr key={i.number}>
                <td>{i.number}</td>
                <td>{i.dueOn}</td>
                <td>{formatMoney(i.amount)}</td>
                <td>{formatMoney(i.paid)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3>Repayments made</h3>
      {detail.repayments.length === 0 ? (
        <p>Nothing has been repaid.</p>
      ) : (
        <div className="table">
          <table aria-label="Repayments made">
            <thead>
              <tr>
                <th>No.</th>
                <th>Date</th>
                <th>How</th>
                <th>Amount</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {detail.repayments.map((r) => (
                <tr key={r.repaymentId}>
                  <td>{r.number}</td>
                  <td>{r.recordedOn}</td>
                  <td>{SOURCE[r.source]}</td>
                  <td>{formatMoney(r.amount)}</td>
                  <td>{r.reversedAt ? 'Reversed' : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function Repay({ loan }: { loan: Loan }) {
  const mayRepay = useCan('merchant.loans.repay');
  const cache = useQueryClient();
  const [draft, setDraft] = useState<Schemas['LoanRepaymentRequest']>();
  const [issue, setIssue] = useState<string>();
  // What was last recorded, and how often: each one starts a fresh form, so that nothing is recorded twice by habit.
  const [recorded, setRecorded] = useState<{ times: number; said: string }>({ times: 0, said: '' });
  const { loanId } = loan;

  if (!mayRepay) return null;

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const amountMinor = parseAmount(String(form.get('amount') ?? ''));
    if (!amountMinor || amountMinor === '0')
      return setIssue('Enter an amount, for example 1,500 or 1,500.50.');
    setIssue(undefined);
    setRecorded((last) => ({ ...last, said: '' }));
    setDraft({ amountMinor, source: String(form.get('source')) as Source });
  }

  return (
    <section aria-label="Record a repayment">
      <h3>Record a repayment</h3>
      {recorded.said ? <p role="status">{recorded.said}</p> : null}
      <form key={recorded.times} method="post" onSubmit={review} hidden={draft !== undefined}>
        <fieldset disabled={draft !== undefined}>
          <legend>Repayment</legend>
          <label>
            Amount (NGN)
            <input name="amount" required inputMode="decimal" />
          </label>
          <label>
            Paid by
            <select name="source" defaultValue="cash">
              {(Object.keys(SOURCE) as Source[]).map((source) => (
                <option key={source} value={source}>
                  {SOURCE[source]}
                </option>
              ))}
            </select>
          </label>
          {issue ? <p role="alert">{issue}</p> : null}
          <button type="submit">Review repayment</button>
        </fieldset>
      </form>
      {draft ? (
        <IdempotentConfirmation
          action="Record the repayment"
          onEdit={() => setDraft(undefined)}
          send={async (key) => {
            await unwrap(
              api().POST('/v1/merchant/loans/{loanId}/repayments', {
                params: { path: { loanId }, header: { 'idempotency-key': key } },
                body: draft,
              }),
            );
            setRecorded((last) => ({
              times: last.times + 1,
              said: `Repayment of ${formatMoney({ amountMinor: draft.amountMinor, currency: 'NGN' })} recorded.`,
            }));
            setDraft(undefined);
            void cache.invalidateQueries();
          }}
        >
          <p>
            {SOURCE[draft.source]}: {formatMoney({ amountMinor: draft.amountMinor, currency: 'NGN' })} of{' '}
            {formatMoney(owed(loan))} still owed.
          </p>
        </IdempotentConfirmation>
      ) : null}
    </section>
  );
}

/** A mistake is reversed by two people: the newest repayment first, then, with none left, the disbursement. */
function Reversal({ loan, newest }: { loan: Loan; newest: Repayment | undefined }) {
  const mayReverse = useCan('merchant.loans.reverse');
  const cache = useQueryClient();
  const change = useChange(['loan-reversals']);
  const [draft, setDraft] = useState<{ reason: string; repayment: Repayment | undefined }>();
  const [confirming, setConfirming] = useState(false);
  const { loanId } = loan;
  const waiting = useQuery({
    queryKey: ['loan-reversals'],
    queryFn: () => unwrap(api().GET('/v1/merchant/loan-reversal-requests')),
    enabled: mayReverse,
  });
  const reload = () => void cache.invalidateQueries();

  if (!mayReverse) return null;
  const request = waiting.data?.items.find((r) => r.loanId === loanId);
  // What a new request would be about: a written-off loan has its write-off undone first; a repaid one has
  // repayments to undo, never its disbursement.
  const kind =
    request?.kind ??
    (loan.status === 'written_off' ? 'write_off' : newest !== undefined ? 'repayment' : 'disbursement');
  const what = {
    write_off: 'Reverse the write-off',
    repayment: 'Reverse the newest repayment',
    disbursement: 'Reverse the disbursement',
  }[kind];

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
    if (reason) setDraft({ reason, repayment: newest });
  }

  return (
    <section aria-label={what}>
      <h3>{what}</h3>
      {change.outcome}
      {waiting.isLoading ? <Loading what="the waiting requests" /> : null}
      {waiting.isError ? <Failure error={waiting.error} retry={() => void waiting.refetch()} /> : null}
      {request ? (
        <>
          <p>
            A reversal of {formatMoney(request.amount)} was asked for: {request.reason}
          </p>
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
                const params = {
                  path: { reversalId: request.reversalId },
                  header: { 'idempotency-key': key },
                };
                await unwrap(
                  kind === 'repayment'
                    ? api().POST('/v1/merchant/loan-repayment-reversal-requests/{reversalId}/confirmation', {
                        params,
                      })
                    : kind === 'write_off'
                      ? api().POST(
                          '/v1/merchant/loan-write-off-reversal-requests/{reversalId}/confirmation',
                          { params },
                        )
                      : api().POST('/v1/merchant/loan-reversal-requests/{reversalId}/confirmation', {
                          params,
                        }),
                );
                setConfirming(false);
                reload();
              }}
            >
              <p>
                {
                  {
                    write_off: 'The write-off is undone: the loan is owed again, as it was before.',
                    repayment:
                      'The repayment is undone: the amount is owed again, and savings used for it go back.',
                    disbursement:
                      'Every entry of the disbursement is reversed, and the charge goes back to the savings.',
                  }[kind]
                }
              </p>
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
                const params = { path: { loanId }, header: { 'idempotency-key': key } };
                await unwrap(
                  kind === 'write_off'
                    ? api().POST('/v1/merchant/loans/{loanId}/write-off-reversal-requests', {
                        params,
                        body: { reason: draft.reason },
                      })
                    : draft.repayment
                      ? api().POST('/v1/merchant/loans/{loanId}/repayment-reversal-requests', {
                          params,
                          body: { repaymentId: draft.repayment.repaymentId, reason: draft.reason },
                        })
                      : api().POST('/v1/merchant/loans/{loanId}/disbursement-reversal-requests', {
                          params,
                          body: { reason: draft.reason },
                        }),
                );
                setDraft(undefined);
                reload();
              }}
            >
              <p>
                Ask to reverse{' '}
                {kind === 'write_off'
                  ? 'the write-off'
                  : draft.repayment
                    ? `the repayment of ${formatMoney(draft.repayment.amount)}`
                    : 'the disbursement'}
                : {draft.reason}. Nothing changes until someone confirms. The request lasts 72 hours.
              </p>
            </IdempotentConfirmation>
          ) : null}
        </>
      )}
    </section>
  );
}

/** A reason typed, reviewed, then sent once. */
function ReasonedStep({
  legend,
  label,
  review,
  action,
  says,
  codes,
  send,
}: {
  legend: string;
  label: string;
  review: string;
  action: string;
  says: string;
  /** Where the activity record keeps a code rather than the words: the codes to choose from, value to wording. */
  codes?: Record<string, string>;
  send: (reason: string, key: string, code: string) => Promise<void>;
}) {
  const [reason, setReason] = useState<string>();
  const [code, setCode] = useState('');

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const typed = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
    if (typed) setReason(typed);
  }

  return (
    <>
      <form method="post" onSubmit={submit} hidden={reason !== undefined}>
        <fieldset disabled={reason !== undefined}>
          <legend>{legend}</legend>
          {codes ? (
            <label>
              Kind of reason
              <select required value={code} onChange={(event) => setCode(event.target.value)}>
                <option value="">Choose one</option>
                {Object.entries(codes).map(([value, wording]) => (
                  <option key={value} value={value}>
                    {wording}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label>
            {label}
            <input name="reason" required maxLength={500} />
          </label>
          <button type="submit">{review}</button>
        </fieldset>
      </form>
      {reason ? (
        <IdempotentConfirmation
          action={action}
          reviewRecord="this application"
          onEdit={() => setReason(undefined)}
          send={async (key) => {
            await send(reason, key, code);
            setReason(undefined);
          }}
        >
          <p>
            {says} Reason: {reason}
          </p>
        </IdempotentConfirmation>
      ) : null}
    </>
  );
}

const DEFAULT_CODES = {
  missed_repayments: 'Repayments missed',
  borrower_unreachable: 'Borrower cannot be reached',
  borrower_cannot_repay: 'Borrower cannot repay',
  other: 'Something else',
};
const CORRECTION_CODES = {
  marked_in_error: 'Marked by mistake',
  repayment_received: 'Repayment received',
  new_terms_agreed: 'New terms agreed',
  other: 'Something else',
};

/** Marking a loan defaulted posts nothing; a mark made by mistake is corrected by someone else. */
function Default({ loan }: { loan: Loan }) {
  const mayDefault = useCan('merchant.loans.default');
  const cache = useQueryClient();
  const { loanId } = loan;
  if (!mayDefault) return null;
  const marked = loan.status === 'defaulted';
  const title = marked ? 'Correct the default' : 'Mark as defaulted';

  return (
    <section aria-label={title}>
      <h3>{title}</h3>
      <ReasonedStep
        key={loan.status}
        legend={title}
        label={marked ? 'Why it was a mistake' : 'Why it is in default'}
        review={marked ? 'Review correction' : 'Review default'}
        action={marked ? 'Remove the default' : 'Mark the loan as defaulted'}
        says={
          marked
            ? 'The loan is active again. Someone other than whoever marked it must do this, where anyone else may.'
            : 'Nothing is posted. The loan can still be repaid.'
        }
        codes={marked ? CORRECTION_CODES : DEFAULT_CODES}
        send={async (reason, key, code) => {
          const params = { path: { loanId }, header: { 'idempotency-key': key } };
          await unwrap(
            marked
              ? api().POST('/v1/merchant/loans/{loanId}/default-correction', {
                  params,
                  body: { reasonCode: code as keyof typeof CORRECTION_CODES, reason },
                })
              : api().POST('/v1/merchant/loans/{loanId}/default', {
                  params,
                  body: { reasonCode: code as keyof typeof DEFAULT_CODES, reason },
                }),
          );
          void cache.invalidateQueries();
        }}
      />
    </section>
  );
}

/** A write-off is asked for by one person and confirmed by another. */
function WriteOff({ loan }: { loan: Loan }) {
  const mayWriteOff = useCan('merchant.loans.write_off');
  const cache = useQueryClient();
  const change = useChange(['loan-write-offs']);
  const [confirming, setConfirming] = useState(false);
  const { loanId } = loan;
  const waiting = useQuery({
    queryKey: ['loan-write-offs'],
    queryFn: () => unwrap(api().GET('/v1/merchant/loan-write-off-requests')),
    enabled: mayWriteOff,
  });
  const reload = () => void cache.invalidateQueries();

  if (!mayWriteOff) return null;
  const request = waiting.data?.items.find((r) => r.loanId === loanId);

  return (
    <section aria-label="Write off">
      <h3>Write off</h3>
      {change.outcome}
      {waiting.isLoading ? <Loading what="the waiting requests" /> : null}
      {waiting.isError ? <Failure error={waiting.error} retry={() => void waiting.refetch()} /> : null}
      {request ? (
        <>
          <p>
            A write-off of {formatMoney(request.amount)} was asked for: {request.reason}
          </p>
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
              action="Confirm write-off"
              onEdit={() => setConfirming(false)}
              send={async (key) => {
                await unwrap(
                  api().POST('/v1/merchant/loan-write-off-requests/{writeOffRequestId}/confirmation', {
                    params: {
                      path: { writeOffRequestId: request.writeOffRequestId },
                      header: { 'idempotency-key': key },
                    },
                  }),
                );
                setConfirming(false);
                reload();
              }}
            >
              <p>
                {formatMoney(request.amount)} is no longer owed: interest not yet earned is cancelled, and the
                unpaid principal is recorded as a bad debt.
              </p>
            </IdempotentConfirmation>
          ) : request.mayConfirm ? (
            <button type="button" onClick={() => setConfirming(true)}>
              Review write-off
            </button>
          ) : null}
          <button
            type="button"
            disabled={change.disabled}
            onClick={() =>
              void change.run(async () => {
                await unwrap(
                  api().POST('/v1/merchant/loan-write-off-requests/{writeOffRequestId}/withdrawal', {
                    params: { path: { writeOffRequestId: request.writeOffRequestId } },
                  }),
                );
                return 'The request is withdrawn.';
              })
            }
          >
            Withdraw request
          </button>
        </>
      ) : waiting.data ? (
        <ReasonedStep
          legend="Ask for a write-off"
          label="Why it will not be repaid"
          review="Review request"
          action="Ask to write off"
          says="Nothing changes until someone confirms. The request lasts 72 hours."
          send={async (reason, key) => {
            await unwrap(
              api().POST('/v1/merchant/loans/{loanId}/write-off-requests', {
                params: { path: { loanId }, header: { 'idempotency-key': key } },
                body: { reason },
              }),
            );
            reload();
          }}
        />
      ) : null}
    </section>
  );
}

/** What has been written off, reversed ones included. */
function WriteOffs({ detail }: { detail: Detail }) {
  if (detail.writeOffs.length === 0) return null;
  return (
    <>
      <h3>Write-offs</h3>
      <div className="table">
        <table aria-label="Write-offs">
          <thead>
            <tr>
              <th>Date</th>
              <th>Principal</th>
              <th>Interest cancelled</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {detail.writeOffs.map((w) => (
              <tr key={w.writeOffId}>
                <td>{w.writtenOffOn}</td>
                <td>{formatMoney(w.principal)}</td>
                <td>{formatMoney(w.interest)}</td>
                <td>{w.reversedAt ? 'Reversed' : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
