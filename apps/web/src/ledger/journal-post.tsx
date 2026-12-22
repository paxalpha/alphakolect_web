'use client';

import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useRef, useState } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { formatMoney, parseAmount } from '../money';
import { useCan } from '../session/signed-in';
import { Empty, Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';
import { useLedgerAccounts } from './account-query';
import { IdempotentConfirmation } from '../ui/idempotent-confirmation';
import { JournalLines, journalAccountLabel } from './journal-lines';

type Entry = Schemas['PostJournalEntryRequest'];

export function JournalPost() {
  const allowed = useCan('merchant.ledger.post');
  return (
    <>
      <a href="/ledger">Chart of accounts</a>
      <h1>Post journal entry</h1>
      {allowed ? (
        <PostingForm />
      ) : (
        <p role="status">
          Your role does not allow posting journal entries. Ask a business owner for journal posting
          permission.
        </p>
      )}
    </>
  );
}

function PostingForm() {
  const ready = useHydrated();
  const chart = useLedgerAccounts(true);
  const cache = useQueryClient();
  const nextRow = useRef(3);
  const [rows, setRows] = useState([1, 2]);
  const [draft, setDraft] = useState<Entry>();
  const [failure, setFailure] = useState<string>();
  const [posted, setPosted] = useState<string>();

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || draft || posted) return;
    const fields = new FormData(event.currentTarget);
    const effectiveDate = String(fields.get('date') ?? '');
    const narrative = String(fields.get('narrative') ?? '').trim();
    if (!effectiveDate || !narrative) return setFailure('Enter the effective date and narrative.');

    const lines: Entry['lines'] = [];
    for (const row of rows) {
      const accountId = String(fields.get(`account-${row}`) ?? '');
      const side = fields.get(`side-${row}`);
      const amountMinor = parseAmount(String(fields.get(`amount-${row}`) ?? ''));
      if (!accountId || (side !== 'debit' && side !== 'credit') || !amountMinor || amountMinor === '0') {
        return setFailure('Choose an account and side and enter a positive amount on every line.');
      }
      lines.push({ accountId, side, amountMinor });
    }
    setFailure(undefined);
    setDraft({ effectiveDate, narrative, lines });
  }

  async function post(body: Entry, key: string) {
    const saved = await unwrap(
      api().POST('/v1/merchant/ledger/entries', {
        params: { header: { 'idempotency-key': key } },
        body,
      }),
    );
    setPosted(saved.entryId);
    void cache.invalidateQueries();
  }

  if (posted)
    return (
      <p role="status">
        Journal entry posted. <a href={`/ledger/entries/${posted}`}>View posted entry</a>
      </p>
    );
  if (chart.isPending) return <Loading what="accounts" />;
  if (chart.isError && !chart.data) return <Failure error={chart.error} retry={() => void chart.refetch()} />;
  const accounts = chart.data?.items.filter((account) => account.status === 'active') ?? [];
  if (!accounts.length && !draft) return <Empty>No active accounts are available.</Empty>;

  return (
    <>
      <form method="post" onSubmit={review} hidden={draft !== undefined}>
        <fieldset disabled={!ready || draft !== undefined}>
          <legend>Manual journal entry</legend>
          <label>
            Effective date
            <input name="date" type="date" required />
          </label>
          <label>
            Narrative
            <input name="narrative" maxLength={500} required />
          </label>
          <JournalLines
            rows={rows}
            accounts={accounts}
            add={() => {
              const row = nextRow.current++;
              setRows((current) => [...current, row]);
            }}
            remove={(row) => setRows((current) => current.filter((id) => id !== row))}
          />
          <p className="hint">
            The ledger checks that debits equal credits and that each selected account accepts postings.
          </p>
          <button type="submit">Review journal entry</button>
        </fieldset>
        {failure ? (
          <p className="state state-error" role="alert">
            {failure}
          </p>
        ) : null}
      </form>
      {draft ? (
        <IdempotentConfirmation
          action="Confirm posting"
          onEdit={() => setDraft(undefined)}
          send={(key) => post(draft, key)}
        >
          <h2>Review journal entry</h2>
          <p>
            {draft.effectiveDate} · {draft.narrative}
          </p>
          <ul>
            {draft.lines.map((line, index) => {
              const account = accounts.find((item) => item.accountId === line.accountId);
              return (
                <li key={rows[index]}>
                  {account ? journalAccountLabel(account) : line.accountId} · {line.side} ·{' '}
                  {formatMoney({ amountMinor: line.amountMinor, currency: 'NGN' })}
                </li>
              );
            })}
          </ul>
        </IdempotentConfirmation>
      ) : null}
    </>
  );
}
