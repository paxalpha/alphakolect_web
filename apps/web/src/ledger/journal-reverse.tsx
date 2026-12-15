'use client';

import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { useHydrated } from '../ui/use-hydrated';
import { IdempotentConfirmation } from '../ui/idempotent-confirmation';

type Reversal = Schemas['ReverseJournalEntryRequest'];

export function JournalReverse({ entryId }: { entryId: string }) {
  const ready = useHydrated();
  const cache = useQueryClient();
  const [draft, setDraft] = useState<Reversal>();

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || draft) return;
    const narrative = String(new FormData(event.currentTarget).get('narrative') ?? '').trim();
    setDraft(narrative ? { narrative } : {});
  }

  async function reverse(body: Reversal, key: string) {
    const saved = await unwrap(
      api().POST('/v1/merchant/ledger/entries/{entryId}/reversal', {
        params: { path: { entryId }, header: { 'idempotency-key': key } },
        body,
      }),
    );
    cache.setQueryData<Schemas['JournalEntry']>(['journal-entry', entryId], (current) =>
      current ? { ...current, reversedByEntryId: saved.entryId } : current,
    );
    void cache.invalidateQueries();
  }

  return (
    <section aria-label="Reverse journal entry">
      <h2>Reverse journal entry</h2>
      <form method="post" onSubmit={review} hidden={draft !== undefined}>
        <fieldset disabled={!ready || draft !== undefined}>
          <legend>Reversal details</legend>
          <label>
            Reversal narrative (optional)
            <input name="narrative" maxLength={500} />
          </label>
          <button type="submit">Review reversal</button>
        </fieldset>
      </form>
      {draft ? (
        <IdempotentConfirmation
          action="Confirm reversal"
          onEdit={() => setDraft(undefined)}
          send={(key) => reverse(draft, key)}
        >
          <p>
            The ledger will post a new entry that swaps every debit and credit. The original stays in the
            ledger.
          </p>
          {draft.narrative ? <p>{draft.narrative}</p> : null}
        </IdempotentConfirmation>
      ) : null}
    </section>
  );
}
