'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap, passing } from '../api/errors';
import { formatMoney, parseAmount } from '../money';
import { IdempotentConfirmation } from '../ui/idempotent-confirmation';
import { Failure, Loading, Stale } from '../ui/states';
import { useHold } from './use-savings';

type Draft = Schemas['SettlementPayoutRequest'];

const WALLETS = { savings: 'savings', target: 'target savings' } as const;
const money = (amountMinor: string) => formatMoney({ amountMinor, currency: 'NGN' });
const said = (payment: Draft['payment'], paidOn: string | null | undefined) =>
  payment === 'already_paid'
    ? `It was already paid on ${paidOn}: record it, and hand over no cash.`
    : 'It was not paid before: hand over the cash.';

/**
 * A removed customer who is still owed money. Removing needs a zero balance, so money found here most likely left the
 * business already, after the point the server was restored to: the screen says so first.
 */
export function Settlement({ customerId, owner }: { customerId: string; owner: boolean }) {
  const cache = useQueryClient();
  const key = ['settlement', customerId];
  const state = useQuery({
    queryKey: key,
    queryFn: () =>
      unwrap(
        api().GET('/v1/merchant/customers/{customerId}/settlement', { params: { path: { customerId } } }),
      ),
  });
  const held = useHold(state, key);
  const [draft, setDraft] = useState<Draft>();
  const [invalid, setInvalid] = useState<string>();
  // After a payout the form starts empty again: one left filled in invites recording the same money twice.
  const [recorded, setRecorded] = useState<{ count: number; said?: string }>({ count: 0 });
  const reload = () => void cache.invalidateQueries();

  if (state.isPending) return <Loading what="money owed" />;
  if (!state.data || (state.isError && !passing(state.error)))
    return <Failure error={state.error} retry={() => void state.refetch()} />;
  if (!state.data.open) return null;
  if (!owner)
    return (
      <section aria-label="Money still owed">
        <h2>Money still owed</h2>
        <p>This removed customer is still owed money. Only the business owner can pay or approve it.</p>
      </section>
    );

  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const amountMinor = parseAmount(String(form.get('amount') ?? ''));
    const wallet = form.get('wallet');
    const payment = form.get('payment');
    const paidOn = String(form.get('paidOn') ?? '');
    if (!amountMinor || amountMinor === '0') return setInvalid('Enter a positive amount.');
    if (payment !== 'paid_now' && payment !== 'already_paid')
      return setInvalid('Say whether it was already paid.');
    if (payment === 'already_paid' && !paidOn) return setInvalid('Give the day it was paid.');
    if (wallet !== 'savings' && wallet !== 'target') return;
    setInvalid(undefined);
    setRecorded(({ count }) => ({ count }));
    setDraft({ wallet, amountMinor, payment, ...(payment === 'already_paid' ? { paidOn } : {}) });
  }

  return (
    <section aria-label="Money still owed">
      <h2>Money still owed</h2>
      <p>
        <strong>First check the business’s own records: this money may already have been paid.</strong> This
        customer’s details were removed, and a removal needs a zero balance. If it was paid, record that
        payment here with its date and hand over no cash. Pay only if it was not.
      </p>
      <p>
        <strong>Collections still waiting: check whether the agent already handed this cash in.</strong> If
        so, approve the collection to put the books right, and do not collect the cash again.
      </p>
      <p>Their personal details do not come back. Find who they are in your own records.</p>
      {state.isError ? <Stale retry={() => void state.refetch()} /> : null}
      {recorded.said ? <p role="status">{recorded.said}</p> : null}
      <form key={recorded.count} method="post" onSubmit={review} hidden={draft !== undefined}>
        {/* Nothing new is started from figures that may be old. */}
        <fieldset disabled={held || draft !== undefined}>
          <legend>Record a payout</legend>
          <label>
            Wallet
            <select name="wallet">
              <option value="savings">Savings</option>
              <option value="target">Target savings</option>
            </select>
          </label>
          <label>
            Payout amount (NGN)
            <input name="amount" inputMode="decimal" required />
          </label>
          <label>
            <input type="radio" name="payment" value="already_paid" required /> Already paid before the
            restore
          </label>
          <label>
            <input type="radio" name="payment" value="paid_now" /> Not paid: pay it now
          </label>
          <label>
            Day it was paid (only if already paid)
            <input type="date" name="paidOn" />
          </label>
          {invalid ? (
            <p className="state-error" role="alert">
              {invalid}
            </p>
          ) : null}
          <button type="submit">Review payout</button>
        </fieldset>
      </form>
      {draft ? (
        <IdempotentConfirmation
          action="Record this payout"
          blocked={held}
          reviewRecord="the customer's movement history"
          onEdit={() => setDraft(undefined)}
          send={async (idempotencyKey) => {
            await unwrap(
              api().POST('/v1/merchant/customers/{customerId}/settlement/payouts', {
                params: { path: { customerId }, header: { 'idempotency-key': idempotencyKey } },
                body: draft,
              }),
            );
            setDraft(undefined);
            setRecorded(({ count }) => ({
              count: count + 1,
              said: `Recorded ${money(draft.amountMinor)}. It is in the customer’s movement history.`,
            }));
            reload();
          }}
        >
          <p>
            {money(draft.amountMinor)} from {WALLETS[draft.wallet]}. {said(draft.payment, draft.paidOn)}
          </p>
        </IdempotentConfirmation>
      ) : null}
    </section>
  );
}
