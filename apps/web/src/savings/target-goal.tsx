'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { formatMoney, parseAmount } from '../money';
import { useHydrated } from '../ui/use-hydrated';

type Goal = Schemas['CustomerSavings']['goal'];

export function TargetGoal({
  customerId,
  goal,
  mayEdit,
}: {
  customerId: string;
  goal: Goal;
  mayEdit: boolean;
}) {
  const ready = useHydrated();
  const cache = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const save = useMutation({
    mutationFn: (body: Schemas['TargetGoalRequest']) =>
      unwrap(
        api().PUT('/v1/merchant/customers/{customerId}/target-goal', {
          params: { path: { customerId } },
          body,
        }),
      ),
    retry: false,
    onSuccess: () => {
      setEditing(false);
      return cache.invalidateQueries({ queryKey: ['savings', customerId] });
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || save.isPending) return;
    const fields = new FormData(event.currentTarget);
    const amount = String(fields.get('amount') ?? '').trim();
    const goalAmountMinor = amount ? parseAmount(amount) : null;
    if (goalAmountMinor === undefined || goalAmountMinor === '0') {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    save.mutate({ goalAmountMinor, goalDate: String(fields.get('date') ?? '') || null });
  }

  return (
    <section aria-label="Target savings goal">
      <h3>Target savings goal</h3>
      {goal?.amount || goal?.date ? (
        <dl>
          {goal.amount ? (
            <>
              <dt>Target amount</dt>
              <dd>{formatMoney(goal.amount)}</dd>
            </>
          ) : null}
          {goal.date ? (
            <>
              <dt>Target date</dt>
              <dd>
                <time dateTime={goal.date}>{goal.date}</time>
              </dd>
            </>
          ) : null}
        </dl>
      ) : (
        <p>No goal set.</p>
      )}
      {mayEdit && editing ? (
        <form method="post" onSubmit={submit}>
          <fieldset disabled={!ready || save.isPending}>
            <legend>Edit target savings goal</legend>
            <label>
              Goal amount (NGN)
              <input
                name="amount"
                inputMode="decimal"
                defaultValue={goal?.amount ? formatMoney(goal.amount).slice(4) : ''}
              />
            </label>
            <label>
              Goal date
              <input name="date" type="date" defaultValue={goal?.date ?? ''} />
            </label>
            <p className="hint">Leave both fields blank to clear the goal.</p>
            {invalid ? (
              <p role="alert" className="state-error">
                Enter a positive amount or leave it blank.
              </p>
            ) : null}
            {save.isError ? (
              <p role="alert" className="state-error">
                {changeFailure(save.error)}
              </p>
            ) : null}
            <button type="submit">Save goal</button>{' '}
            <button type="button" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </fieldset>
        </form>
      ) : mayEdit ? (
        <button
          type="button"
          disabled={!ready || save.isPending}
          onClick={() => {
            save.reset();
            setInvalid(false);
            setEditing(true);
          }}
        >
          Edit goal
        </button>
      ) : null}
      {save.isSuccess ? <p role="status">Goal saved.</p> : null}
    </section>
  );
}
