'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { passing, unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { formatMoney, parseAmount } from '../money';
import { IdempotentConfirmation } from '../ui/idempotent-confirmation';
import { Empty, Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';
import { useHold, useSavings } from './use-savings';

const WALLETS = { savings: 'Savings', target_savings: 'Target savings' } as const;
type Opening = {
  openingBalanceId: string;
  wallet: keyof typeof WALLETS;
  amount: Parameters<typeof formatMoney>[0];
  recordedAt: string;
  reversedAt: string | null;
  replacesOpeningBalanceId: string | null;
};
const day = (instant: string) => instant.slice(0, 10);
type Intent = {
  wallet: keyof typeof WALLETS;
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

  const savings = useSavings(customerId);
  // Nothing new is recorded or reversed until both are here and reloaded.
  const openingsHeld = useHold(openings, ['opening-balances', customerId]);
  const balancesHeld = useHold(savings, ['savings', customerId]);
  const old = openingsHeld || balancesHeld;

  function changed() {
    void cache.invalidateQueries({ queryKey: ['opening-balances', customerId] });
    void cache.invalidateQueries({ queryKey: ['savings', customerId] });
  }

  // Refused: nothing of the balances or their forms stays, unanswered or not.
  if (savings.isError && !passing(savings.error))
    return <Failure error={savings.error} retry={() => void savings.refetch()} />;

  return (
    <>
      <p>
        Money the customer had already saved with you before you used AlphaKolect. A wallet takes one opening
        balance, and only if nothing has been entered in it before.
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
                {WALLETS[opening.wallet]} · {formatMoney(opening.amount)} · recorded {day(opening.recordedAt)}
              </p>
              <Chain opening={opening} all={openings.data.items} />
              {opening.reason ? <p>Reason: {opening.reason}</p> : null}
              {opening.reversedAt ? (
                <p>
                  Reversed {day(opening.reversedAt)}
                  {opening.reversalReason ? `: ${opening.reversalReason}` : ''}
                </p>
              ) : active ? (
                <Reversal openingBalanceId={opening.openingBalanceId} changed={changed} blocked={old} />
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {active ? (
        <>
          <BalancesNow customerId={customerId} />
          <NewOpeningBalance
            customerId={customerId}
            openings={openings.data?.items ?? []}
            changed={changed}
            blocked={old}
          />
        </>
      ) : null}
    </>
  );
}

/** What this opening replaced, and what replaced it: original, reversal and replacement read as one. */
function Chain({ opening, all }: { opening: Opening; all: Opening[] }) {
  const replaced = all.find((other) => other.openingBalanceId === opening.replacesOpeningBalanceId);
  const replacement = all.find((other) => other.replacesOpeningBalanceId === opening.openingBalanceId);
  return (
    <>
      {replaced?.reversedAt ? (
        <p>
          Replaces {formatMoney(replaced.amount)} recorded {day(replaced.recordedAt)} and reversed{' '}
          {day(replaced.reversedAt)}.
        </p>
      ) : null}
      {replacement ? <p>Replaced by {formatMoney(replacement.amount)}.</p> : null}
    </>
  );
}

/** What the wallets hold already, seen before an amount is entered. */
function BalancesNow({ customerId }: { customerId: string }) {
  const savings = useSavings(customerId);

  if (savings.isPending) return <Loading what="the current balances" />;
  if (savings.isError) return <Failure error={savings.error} retry={() => void savings.refetch()} />;
  return (
    <dl aria-label="Balances now">
      <dt>Savings now</dt>
      <dd>{formatMoney(savings.data.savings)}</dd>
      <dt>Target savings now</dt>
      <dd>{formatMoney(savings.data.targetSavings)}</dd>
      <dt>Recorded, awaiting approval</dt>
      <dd>{formatMoney(savings.data.awaitingConfirmation)}</dd>
    </dl>
  );
}

function Reversal({
  openingBalanceId,
  changed,
  blocked,
}: {
  openingBalanceId: string;
  changed: () => void;
  blocked: boolean;
}) {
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
      <button type="button" disabled={!ready || blocked} onClick={() => setOpen(true)}>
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
        className="primary"
        disabled={!ready || blocked || reverse.isPending || !reason.trim()}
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

function NewOpeningBalance({
  customerId,
  openings,
  changed,
  blocked,
}: {
  customerId: string;
  openings: Opening[];
  changed: () => void;
  blocked: boolean;
}) {
  const ready = useHydrated();
  const [draft, setDraft] = useState({ wallet: 'savings', amount: '', reason: '' });
  const [intent, setIntent] = useState<Intent>();
  const [invalid, setInvalid] = useState(false);
  const [notice, setNotice] = useState<string>();

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || intent || blocked) return;
    const amountMinor = parseAmount(draft.amount);
    const reason = draft.reason.trim();
    setNotice(undefined);
    if (!amountMinor || amountMinor === '0' || !reason) return setInvalid(true);
    setInvalid(false);
    setIntent({ wallet: draft.wallet as Intent['wallet'], amountMinor, reason });
  }

  async function save(body: Intent, key: string) {
    await unwrap(
      api().POST('/v1/merchant/customers/{customerId}/opening-balances', {
        params: { path: { customerId }, header: { 'idempotency-key': key } },
        body,
      }),
    );
    setNotice('Opening balance recorded.');
    setDraft({ wallet: 'savings', amount: '', reason: '' });
    setIntent(undefined);
    changed();
  }

  const set = (field: keyof typeof draft) => (event: { target: { value: string } }) =>
    setDraft((current) => ({ ...current, [field]: event.target.value }));

  return (
    <div>
      <form method="post" onSubmit={review} hidden={intent !== undefined}>
        <fieldset disabled={!ready || intent !== undefined || blocked}>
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
          blocked={blocked}
          reviewRecord="the customer's opening balances"
          onEdit={() => setIntent(undefined)}
          send={(key) => save(intent, key)}
        >
          <p>
            {WALLETS[intent.wallet]} · {formatMoney({ amountMinor: intent.amountMinor, currency: 'NGN' })}
          </p>
          <p>Reason: {intent.reason}</p>
          <Replacing wallet={intent.wallet} openings={openings} />
          <p>
            This adds to what you owe the customer, against the Opening balances account. It adds no cash or
            bank: enter what you actually hold as a journal entry to Opening balances.
          </p>
        </IdempotentConfirmation>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
    </div>
  );
}

/** Said before a replacement is recorded: what it replaces, and that nothing checks the new amount. */
function Replacing({ wallet, openings }: { wallet: string; openings: Opening[] }) {
  const replaced = openings.find(
    (opening) =>
      opening.wallet === wallet &&
      !openings.some((other) => other.replacesOpeningBalanceId === opening.openingBalanceId),
  );
  if (!replaced?.reversedAt) return null;
  return (
    <p>
      This replaces the {formatMoney(replaced.amount)} opening balance reversed on {day(replaced.reversedAt)}.
      AlphaKolect cannot tell whether the new amount is right.
    </p>
  );
}
