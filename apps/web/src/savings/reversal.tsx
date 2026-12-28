'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { api, type Schemas } from '../api/client';
import { ApiError, passing, unwrap } from '../api/errors';
import { CustomerName } from '../collections/collection-list';
import { formatMoney } from '../money';
import { useCan, useMembership } from '../session/signed-in';
import { IdempotentConfirmation } from '../ui/idempotent-confirmation';
import { Failure, Stale } from '../ui/states';
import { useChange } from '../ui/use-change';

// Undoing an approved collection, a withdrawal or a move to target savings: one person asks, with a reason, and someone
// else confirms. The amounts are undone whole; every condition is the server's.

type RecordType = 'collection' | 'movement';
type Waiting = Schemas['ReversalRequestList']['items'][number];

const PERMISSION = {
  collection: 'merchant.remittances.approve',
  movement: 'merchant.withdrawals.create',
} as const;
const WORDS = { collection: 'collection', movement: 'withdrawal or move' } as const;
const KEY = 'reversal-requests';

/** Said before asking and before confirming: the books change, and no cash does. */
function NoCashMoves({ recordType }: { recordType: RecordType }) {
  return (
    <p>
      <strong>This corrects the books. It moves no cash.</strong> Check where the cash really is first.{' '}
      {recordType === 'collection'
        ? 'Undo a collection only if the cash was never received, or has been returned to the customer.'
        : 'Undo a cash withdrawal only if the money was not paid out, or has been given back.'}
    </p>
  );
}

/** Words for the refusals that mean something else here than where they were first written. */
const explain = async (error: unknown) =>
  !(error instanceof ApiError)
    ? undefined
    : error.code === 'INSUFFICIENT_BALANCE'
      ? 'The money has moved on since, so this cannot be undone now. Nothing was changed.'
      : // Removed or deactivated, or who must ask instead: the server's own words say which.
        error.code === 'INACTIVE_CUSTOMER' || error.code === 'SECOND_PERSON_NEEDED'
        ? `${error.message}.`
        : error.code === 'ALREADY_REVERSED'
          ? 'This was already undone. Reload the page.'
          : undefined;

function useWaiting() {
  const mayRead = useCan('merchant.savings.read');
  return useQuery({
    queryKey: [KEY],
    queryFn: () => unwrap(api().GET('/v1/merchant/savings/reversal-requests')),
    enabled: mayRead,
  });
}

/**
 * One record's place in a table: undone, waiting to be confirmed, or a way to ask. `stale`: the records shown could
 * not be reloaded, so nothing new is asked from them.
 */
export function Undo({
  recordType,
  recordId,
  reversedAt,
  stale = false,
}: {
  recordType: RecordType;
  recordId: string;
  reversedAt?: string | null;
  stale?: boolean;
}) {
  const mayAsk = useCan(PERMISSION[recordType]);
  const waiting = useWaiting();
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<string>();

  // Refused outright, not merely unanswered: what was under review is dropped, and nothing is offered.
  const refused = waiting.isError && !passing(waiting.error);
  if (refused && (open || reason !== undefined)) {
    setOpen(false);
    setReason(undefined);
  }

  // A request already under review stays, so that one left unanswered is retried under its key.
  if (reason === undefined) {
    if (reversedAt) return <span>Undone on {reversedAt.slice(0, 10)}</span>;
    if (waiting.data?.items.some((r) => r.recordId === recordId)) return <span>Waiting to be confirmed</span>;
  }
  if (!mayAsk || refused) return null;
  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)}>
        Undo
      </button>
    );

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const words = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
    if (words) setReason(words);
  }
  const close = () => {
    setReason(undefined);
    setOpen(false);
  };

  return reason === undefined ? (
    <form method="post" onSubmit={review}>
      <label>
        Why it must be undone
        <input name="reason" required maxLength={500} />
      </label>
      <button type="submit">Review</button>
      <button type="button" onClick={close}>
        Back
      </button>
    </form>
  ) : (
    <IdempotentConfirmation
      action="Ask to undo"
      explain={explain}
      blocked={stale || waiting.isError}
      onEdit={() => setReason(undefined)}
      send={async (key) => {
        const header = { 'idempotency-key': key };
        const body = { reason };
        await unwrap(
          recordType === 'collection'
            ? api().POST('/v1/merchant/collections/{collectionId}/reversal-request', {
                params: { path: { collectionId: recordId }, header },
                body,
              })
            : api().POST('/v1/merchant/savings/movements/{movementId}/reversal-request', {
                params: { path: { movementId: recordId }, header },
                body,
              }),
        );
        close();
        await cache.invalidateQueries({ queryKey: [KEY] });
      }}
    >
      <p>Ask to undo this {WORDS[recordType]}. Nothing changes until someone confirms it.</p>
      <NoCashMoves recordType={recordType} />
    </IdempotentConfirmation>
  );
}

/** The requests waiting about this kind of record (of one customer, on their page), to confirm or withdraw. */
export function UndoRequests({
  recordType,
  customerId,
  stale = false,
}: {
  recordType: RecordType;
  customerId?: string;
  stale?: boolean;
}) {
  const mayAct = useCan(PERMISSION[recordType]);
  // Only who asked, or the owner, may withdraw a request.
  const isOwner = useMembership().kind === 'owner';
  const waiting = useWaiting();
  const cache = useQueryClient();
  const change = useChange([KEY]);
  const [confirming, setConfirming] = useState<Waiting>();
  const [done, setDone] = useState<string>();

  // A reload that got no answer keeps the requests, with a warning; a refusal takes them and their buttons away,
  // and the one under review is not brought back by a later reload.
  if (confirming && waiting.isError && !passing(waiting.error)) setConfirming(undefined);
  if (waiting.isError && (!waiting.data || !passing(waiting.error)))
    return <Failure error={waiting.error} retry={() => void waiting.refetch()} />;
  const requests: Waiting[] = (waiting.data?.items ?? []).filter(
    (r) => r.recordType === recordType && (!customerId || r.customerId === customerId),
  );
  // The one under review stays even once it is no longer listed: its answer may not have arrived.
  if (confirming && !requests.some((r) => r.confirmationId === confirming.confirmationId))
    requests.push(confirming);

  return (
    <>
      {waiting.isError ? <Stale retry={() => void waiting.refetch()} /> : null}
      {change.outcome}
      {done ? <p role="status">{done}</p> : null}
      {requests.map((request) => {
        const what = `${formatMoney(request.amount)} ${WORDS[recordType]}`;
        const path = { confirmationId: request.confirmationId };
        return (
          <article key={request.confirmationId} aria-label={`Undo ${what}`}>
            <p>
              Asked to undo the {what} of <CustomerName customerId={request.customerId} />: {request.reason}
            </p>
            {request.wouldBeAlone ? (
              <p>
                Nobody else in this business can confirm it. If you confirm it yourself, the activity record
                says there was no second person.
              </p>
            ) : !request.mayConfirm ? (
              <p>Someone else must confirm it.</p>
            ) : null}
            {confirming?.confirmationId === request.confirmationId ? (
              <IdempotentConfirmation
                action="Confirm undo"
                explain={explain}
                blocked={stale || waiting.isError}
                onEdit={() => setConfirming(undefined)}
                send={async (key) => {
                  const params = { path, header: { 'idempotency-key': key } };
                  await unwrap(
                    recordType === 'collection'
                      ? api().POST(
                          '/v1/merchant/savings/collection-reversal-requests/{confirmationId}/confirmation',
                          { params },
                        )
                      : api().POST(
                          '/v1/merchant/savings/movement-reversal-requests/{confirmationId}/confirmation',
                          { params },
                        ),
                  );
                  setConfirming(undefined);
                  setDone(`The ${what} is undone.`);
                  await cache.invalidateQueries();
                }}
              >
                <p>The whole amount is reversed in the books, dated today.</p>
                <NoCashMoves recordType={recordType} />
              </IdempotentConfirmation>
            ) : request.mayConfirm && mayAct ? (
              <button type="button" onClick={() => setConfirming(request)}>
                Review undo
              </button>
            ) : null}
            {mayAct && (request.mine || isOwner) ? (
              <button
                type="button"
                disabled={change.disabled}
                onClick={() =>
                  void change.run(async () => {
                    await unwrap(
                      recordType === 'collection'
                        ? api().POST(
                            '/v1/merchant/savings/collection-reversal-requests/{confirmationId}/withdrawal',
                            { params: { path } },
                          )
                        : api().POST(
                            '/v1/merchant/savings/movement-reversal-requests/{confirmationId}/withdrawal',
                            { params: { path } },
                          ),
                    );
                    return 'The request is withdrawn.';
                  })
                }
              >
                Withdraw request
              </button>
            ) : null}
          </article>
        );
      })}
    </>
  );
}
