'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { ApiError, passing, unwrap } from '../api/errors';
import { formatMoney, parseAmount } from '../money';
import { IdempotentConfirmation } from '../ui/idempotent-confirmation';
import { Failure } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';
import { useHold, useSavings } from './use-savings';

type Action = 'transfer' | 'savings' | 'target';
type Intent = { action: Action; amountMinor: string };

const actions: Record<Action, string> = {
  transfer: 'Move savings to target',
  savings: 'Record a cash withdrawal from savings',
  target: 'Record a cash withdrawal from target savings',
};

export function SavingsMove({ customerId }: { customerId: string }) {
  const savings = useSavings(customerId);
  const held = useHold(savings, ['savings', customerId]);
  // Refused: no form, and with it goes anything unanswered. A passing failure keeps both, but starts nothing new.
  if (savings.isError && !passing(savings.error))
    return <Failure error={savings.error} retry={() => void savings.refetch()} />;
  return <Movement customerId={customerId} held={held} />;
}

function Movement({ customerId, held }: { customerId: string; held: boolean }) {
  const cache = useQueryClient();
  const ready = useHydrated();
  const movementForm = useRef<HTMLFormElement>(null);
  const [intent, setIntent] = useState<Intent>();
  const [invalid, setInvalid] = useState(false);
  const [notice, setNotice] = useState<string>();

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || intent || held) return;
    const form = new FormData(event.currentTarget);
    const action = form.get('action');
    const amountMinor = parseAmount(String(form.get('amount') ?? ''));
    setNotice(undefined);
    if (!amountMinor || amountMinor === '0') return setInvalid(true);
    if (action !== 'transfer' && action !== 'savings' && action !== 'target') return;
    setInvalid(false);
    setIntent({ action, amountMinor });
  }

  async function explain(action: Action, error: unknown) {
    if (!(error instanceof ApiError && error.code === 'INSUFFICIENT_BALANCE')) return undefined;
    try {
      const now = await unwrap(
        api().GET('/v1/merchant/customers/{customerId}/savings', { params: { path: { customerId } } }),
      );
      const held = action === 'target' ? now.targetSavings : now.savings;
      return `There is ${formatMoney(held)} in that wallet: enter that or less. Nothing was recorded.`;
    } catch {
      return 'There is not that much in that wallet. Nothing was recorded.';
    }
  }

  async function save(draft: Intent, key: string) {
    const params = { path: { customerId }, header: { 'idempotency-key': key } };
    if (draft.action === 'transfer') {
      await unwrap(
        api().POST('/v1/merchant/customers/{customerId}/target-transfers', {
          params,
          body: { amountMinor: draft.amountMinor },
        }),
      );
      setNotice('Savings moved.');
    } else {
      await unwrap(
        api().POST('/v1/merchant/customers/{customerId}/withdrawals', {
          params,
          body: { wallet: draft.action, amountMinor: draft.amountMinor },
        }),
      );
      setNotice('Cash withdrawal recorded.');
    }
    movementForm.current?.reset();
    setIntent(undefined);
    void cache.invalidateQueries({ queryKey: ['savings', customerId] });
    void cache.invalidateQueries({ queryKey: ['movements', customerId] });
  }

  return (
    <div>
      <form ref={movementForm} method="post" onSubmit={review} hidden={intent !== undefined}>
        <fieldset disabled={!ready || intent !== undefined || held}>
          <legend>Savings movement</legend>
          <label>
            Action
            <select name="action">
              {Object.entries(actions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Movement amount (NGN)
            <input name="amount" inputMode="decimal" required />
          </label>
          {invalid ? (
            <p className="state-error" role="alert">
              Enter a positive amount.
            </p>
          ) : null}
          <button type="submit">Review movement</button>
        </fieldset>
      </form>
      {intent ? (
        <IdempotentConfirmation
          action={intent.action === 'transfer' ? 'Confirm transfer' : 'Confirm withdrawal record'}
          reviewRecord="the customer's movement history"
          blocked={held}
          explain={(error) => explain(intent.action, error)}
          onEdit={() => setIntent(undefined)}
          send={(key) => save(intent, key)}
        >
          <p>
            {actions[intent.action]} · {formatMoney({ amountMinor: intent.amountMinor, currency: 'NGN' })}
          </p>
          {intent.action !== 'transfer' ? (
            <p>Confirm only to record cash handled outside AlphaKolect.</p>
          ) : null}
        </IdempotentConfirmation>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
    </div>
  );
}
