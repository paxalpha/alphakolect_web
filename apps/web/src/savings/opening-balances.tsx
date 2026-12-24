'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { formatMoney, parseAmount } from '../money';
import { IdempotentConfirmation } from '../ui/idempotent-confirmation';
import { Empty, Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';

const WALLETS = { savings: 'Savings', target_savings: 'Target savings' } as const;
const HELD_IN = { office_cash: 'Office cash', bank: 'Bank' } as const;
type Intent = {
  wallet: keyof typeof WALLETS;
  heldIn: keyof typeof HELD_IN;
  amountMinor: string;
  reason: string;
};

/** What a customer had already saved before the business used AlphaKolect. The owner's alone. */
export function OpeningBalances({ customerId, active }: { customerId: string; active: boolean }) {
  const cache = useQueryClient();
  const openings = useQuery({
    queryKey: ['opening-balances', customerId],
    queryFn: () =>
      unwrap(
        api().GET('/v1/merchant/customers/{customerId}/opening-balances', {
          params: { path: { customerId } },
        }),
      ),
  });

  function changed() {
    void cache.invalidateQueries({ queryKey: ['opening-balances', customerId] });
    void cache.invalidateQueries({ queryKey: ['savings', customerId] });
  }

  return (
    <>
      <p>
        Money the customer had already saved with you before you used AlphaKolect. Each wallet takes one
        opening balance.
      </p>
      {openings.isPending ? (
        <Loading what="opening balances" />
      ) : openings.isError ? (
        <Failure error={openings.error} retry={() => void openings.refetch()} />
      ) : openings.data.items.length === 0 ? (
        <Empty>No opening balances recorded.</Empty>
      ) : (
        <ul>
          {openings.data.items.map((opening) => (
            <li key={opening.openingBalanceId}>
              <p>
                {WALLETS[opening.wallet]} · {formatMoney(opening.amount)} · held in{' '}
                {HELD_IN[opening.heldIn].toLowerCase()} · recorded {opening.recordedAt.slice(0, 10)}
              </p>
              <p>Reason: {opening.reason}</p>
              {opening.reversedAt ? (
                <p>
                  Reversed {opening.reversedAt.slice(0, 10)}: {opening.reversalReason}
                </p>
              ) : active ? (
                <Reversal openingBalanceId={opening.openingBalanceId} changed={changed} />
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {active ? <NewOpeningBalance customerId={customerId} changed={changed} /> : null}
    </>
  );
}

function Reversal({ openingBalanceId, changed }: { openingBalanceId: string; changed: () => void }) {
  const ready = useHydrated();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const reverse = useMutation({
    mutationFn: () =>
      unwrap(
        api().POST('/v1/merchant/opening-balances/{openingBalanceId}/reversal', {
          params: { path: { openingBalanceId } },
          body: { reason: reason.trim() },
        }),
      ),
    retry: false,
    onSettled: changed,
  });

  if (!open)
    return (
      <button type="button" disabled={!ready} onClick={() => setOpen(true)}>
        Reverse
      </button>
    );
  return (
    <div role="group" aria-label="Reverse the opening balance">
      <label>
        Reason for reversing (kept in the audit history)
        <input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
      </label>
      <button
        type="button"
        disabled={!ready || reverse.isPending || !reason.trim()}
        onClick={() => reverse.mutate()}
      >
        Confirm reversal
      </button>{' '}
      <button type="button" disabled={reverse.isPending} onClick={() => setOpen(false)}>
        Keep it
      </button>
      {reverse.isError ? (
        <p className="state-error" role="alert">
          {changeFailure(reverse.error)}
        </p>
      ) : null}
    </div>
  );
}

function NewOpeningBalance({ customerId, changed }: { customerId: string; changed: () => void }) {
  const ready = useHydrated();
  const [draft, setDraft] = useState({ wallet: 'savings', heldIn: 'office_cash', amount: '', reason: '' });
  const [intent, setIntent] = useState<Intent>();
  const [invalid, setInvalid] = useState(false);
  const [notice, setNotice] = useState<string>();

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || intent) return;
    const amountMinor = parseAmount(draft.amount);
    const reason = draft.reason.trim();
    setNotice(undefined);
    if (!amountMinor || amountMinor === '0' || !reason) return setInvalid(true);
    setInvalid(false);
    setIntent({
      wallet: draft.wallet as Intent['wallet'],
      heldIn: draft.heldIn as Intent['heldIn'],
      amountMinor,
      reason,
    });
  }

  async function save(body: Intent, key: string) {
    await unwrap(
      api().POST('/v1/merchant/customers/{customerId}/opening-balances', {
        params: { path: { customerId }, header: { 'idempotency-key': key } },
        body,
      }),
    );
    setNotice('Opening balance recorded.');
    setDraft({ wallet: 'savings', heldIn: 'office_cash', amount: '', reason: '' });
    setIntent(undefined);
    changed();
  }

  const set = (field: keyof typeof draft) => (event: { target: { value: string } }) =>
    setDraft((current) => ({ ...current, [field]: event.target.value }));

  return (
    <div>
      <form method="post" onSubmit={review} hidden={intent !== undefined}>
        <fieldset disabled={!ready || intent !== undefined}>
          <legend>Record an opening balance</legend>
          <label>
            Wallet
            <select value={draft.wallet} onChange={set('wallet')}>
              {Object.entries(WALLETS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Opening amount (NGN)
            <input value={draft.amount} onChange={set('amount')} inputMode="decimal" required />
          </label>
          <label>
            Where the money is held
            <select value={draft.heldIn} onChange={set('heldIn')}>
              {Object.entries(HELD_IN).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Reason (kept in the audit history)
            <input value={draft.reason} onChange={set('reason')} maxLength={300} required />
          </label>
          {invalid ? (
            <p className="state-error" role="alert">
              Enter a positive amount and a reason.
            </p>
          ) : null}
          <button type="submit">Review opening balance</button>
        </fieldset>
      </form>
      {intent ? (
        <IdempotentConfirmation
          action="Record opening balance"
          reviewRecord="the customer's opening balances"
          onEdit={() => setIntent(undefined)}
          send={(key) => save(intent, key)}
        >
          <p>
            {WALLETS[intent.wallet]} · {formatMoney({ amountMinor: intent.amountMinor, currency: 'NGN' })} ·{' '}
            {HELD_IN[intent.heldIn]}
          </p>
          <p>Reason: {intent.reason}</p>
          <p>
            This adds to the customer&apos;s balance and to the {HELD_IN[intent.heldIn].toLowerCase()}{' '}
            account.
          </p>
        </IdempotentConfirmation>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
    </div>
  );
}
