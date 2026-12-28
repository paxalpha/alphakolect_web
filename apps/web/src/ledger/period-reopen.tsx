'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { useCan } from '../session/signed-in';
import { IdempotentConfirmation } from '../ui/idempotent-confirmation';
import { Failure, Loading } from '../ui/states';
import { useChange } from '../ui/use-change';
import { monthName } from './month-name';

type Waiting = Schemas['PeriodReopenRequestList']['items'][number];

/** Reopening a month takes two people: the owner asks, and someone else confirms. */
export function PeriodReopen({ latestClosed }: { latestClosed: string | null }) {
  const mayAsk = useCan('merchant.periods.close');
  const mayConfirm = useCan('merchant.periods.reopen.confirm');
  const cache = useQueryClient();
  const waiting = useQuery({
    queryKey: ['ledger-reopen-requests'],
    queryFn: () => unwrap(api().GET('/v1/merchant/ledger/period-reopen-requests')),
    enabled: mayConfirm,
  });
  const change = useChange(['ledger-reopen-requests']);
  const [draft, setDraft] = useState<Schemas['PeriodReopenRequest']>();
  const [confirming, setConfirming] = useState<Waiting>();
  const [reopened, setReopened] = useState<string>();
  const reload = () => void cache.invalidateQueries();

  if (!mayAsk && !mayConfirm) return null;
  const requests = waiting.data?.items ?? [];

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
    if (latestClosed && reason) setDraft({ month: latestClosed, reason });
  }

  return (
    <section aria-label="Reopen a month">
      <h2>Reopen a month</h2>
      {change.outcome}
      {reopened ? <p role="status">{reopened}</p> : null}
      {waiting.isLoading ? <Loading what="the waiting requests" /> : null}
      {waiting.isError ? <Failure error={waiting.error} retry={() => void waiting.refetch()} /> : null}
      {requests.map((request) => (
        <article key={request.confirmationId} aria-label={`Reopening of ${monthName(request.month)}`}>
          <p>
            Reopening of {monthName(request.month)} was asked for: {request.reason}
          </p>
          {request.wouldBeAlone ? (
            <p>
              Nobody else in this business can confirm it. If you confirm it yourself, the activity record
              says there was no second person.
            </p>
          ) : request.mine ? (
            <p>Someone else must confirm it.</p>
          ) : null}
          {confirming?.confirmationId === request.confirmationId ? (
            <IdempotentConfirmation
              action="Confirm reopening"
              onEdit={() => setConfirming(undefined)}
              send={async (key) => {
                await unwrap(
                  api().POST('/v1/merchant/ledger/period-reopen-requests/{confirmationId}/confirmation', {
                    params: {
                      path: { confirmationId: request.confirmationId },
                      header: { 'idempotency-key': key },
                    },
                  }),
                );
                setConfirming(undefined);
                setReopened(`${monthName(request.month)} is reopened.`);
                reload();
              }}
            >
              <p>Entries can be dated into {monthName(request.month)} again until it is closed again.</p>
            </IdempotentConfirmation>
          ) : request.mayConfirm ? (
            <button type="button" onClick={() => setConfirming(request)}>
              Review reopening
            </button>
          ) : null}
          {mayAsk ? (
            <button
              type="button"
              className="primary"
              disabled={change.disabled}
              onClick={() =>
                void change.run(async () => {
                  await unwrap(
                    api().POST('/v1/merchant/ledger/period-reopen-requests/{confirmationId}/withdrawal', {
                      params: { path: { confirmationId: request.confirmationId } },
                    }),
                  );
                  return 'The request is withdrawn.';
                })
              }
            >
              Withdraw request
            </button>
          ) : null}
        </article>
      ))}
      {!latestClosed ? (
        <p>No month is closed.</p>
      ) : mayAsk && !requests.some((r) => r.month === latestClosed) ? (
        <>
          <form method="post" onSubmit={review} hidden={draft !== undefined}>
            <fieldset disabled={draft !== undefined}>
              <legend>Ask to reopen {monthName(latestClosed)}</legend>
              <label>
                Why it must be reopened
                <input name="reason" required maxLength={500} />
              </label>
              <button type="submit">Review request</button>
            </fieldset>
          </form>
          {draft ? (
            <IdempotentConfirmation
              action="Ask to reopen"
              onEdit={() => setDraft(undefined)}
              send={async (key) => {
                await unwrap(
                  api().POST('/v1/merchant/ledger/period-reopen-requests', {
                    params: { header: { 'idempotency-key': key } },
                    body: draft,
                  }),
                );
                setDraft(undefined);
                reload();
              }}
            >
              <p>
                Ask to reopen {monthName(draft.month)}: {draft.reason}. Nothing changes until it is confirmed.
                The request lasts 72 hours.
              </p>
            </IdempotentConfirmation>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
