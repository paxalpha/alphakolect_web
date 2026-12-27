'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { formatMoney, parseAmount } from '../money';
import { IdempotentConfirmation } from '../ui/idempotent-confirmation';
import { Failure, Loading } from '../ui/states';
import { useChange } from '../ui/use-change';

type Draft = Schemas['SettlementPayoutRequest'];
type Waiting = NonNullable<Schemas['CustomerSettlement']['waiting']>;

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
export function Settlement({ customerId }: { customerId: string }) {
  const cache = useQueryClient();
  const key = ['settlement', customerId];
  const state = useQuery({
    queryKey: key,
    queryFn: () =>
      unwrap(
        api().GET('/v1/merchant/customers/{customerId}/settlement', { params: { path: { customerId } } }),
      ),
  });
  const change = useChange(['settlement']);
  const [draft, setDraft] = useState<Draft>();
  const [confirming, setConfirming] = useState<Waiting>();
  const [invalid, setInvalid] = useState<string>();
  const reload = () => void cache.invalidateQueries();

  if (state.isPending) return <Loading what="money owed" />;
  if (state.isError) return <Failure error={state.error} retry={() => void state.refetch()} />;
  const { open, waiting } = state.data;
  if (!open) return null;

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
      {change.outcome}
      {waiting ? (
        <article aria-label="Payout waiting to be confirmed">
          <p>
            {money(waiting.amount.amountMinor)} from {WALLETS[waiting.wallet]}.{' '}
            {said(waiting.payment, waiting.paidOn)}
          </p>
          {waiting.wouldBeAlone ? (
            <p>
              Nobody else in this business can confirm it. If you confirm it yourself, the activity record
              says there was no second person.
            </p>
          ) : waiting.mine ? (
            <p>Someone else must confirm it.</p>
          ) : null}
          {confirming?.confirmationId === waiting.confirmationId ? (
            <IdempotentConfirmation
              action="Confirm payout"
              reviewRecord="the customer's movement history"
              onEdit={() => setConfirming(undefined)}
              send={async (idempotencyKey) => {
                await unwrap(
                  api().POST(
                    '/v1/merchant/customers/{customerId}/settlement/requests/{confirmationId}/confirmation',
                    {
                      params: {
                        path: { customerId, confirmationId: waiting.confirmationId },
                        header: { 'idempotency-key': idempotencyKey },
                      },
                    },
                  ),
                );
                setConfirming(undefined);
                reload();
              }}
            >
              <p>{said(waiting.payment, waiting.paidOn)}</p>
            </IdempotentConfirmation>
          ) : waiting.mayConfirm ? (
            <button type="button" onClick={() => setConfirming(waiting)}>
              Review payout
            </button>
          ) : null}
          <button
            type="button"
            disabled={change.disabled}
            onClick={() =>
              void change.run(async () => {
                await unwrap(
                  api().POST(
                    '/v1/merchant/customers/{customerId}/settlement/requests/{confirmationId}/withdrawal',
                    { params: { path: { customerId, confirmationId: waiting.confirmationId } } },
                  ),
                );
                return 'The request is withdrawn.';
              })
            }
          >
            Withdraw request
          </button>
        </article>
      ) : (
        <>
          <form method="post" onSubmit={review} hidden={draft !== undefined}>
            <fieldset disabled={draft !== undefined}>
              <legend>Ask to record a payout</legend>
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
              <button type="submit">Review payout request</button>
            </fieldset>
          </form>
          {draft ? (
            <IdempotentConfirmation
              action="Ask for this payout"
              reviewRecord="the customer's movement history"
              onEdit={() => setDraft(undefined)}
              send={async (idempotencyKey) => {
                await unwrap(
                  api().POST('/v1/merchant/customers/{customerId}/settlement/requests', {
                    params: { path: { customerId }, header: { 'idempotency-key': idempotencyKey } },
                    body: draft,
                  }),
                );
                setDraft(undefined);
                reload();
              }}
            >
              <p>
                {money(draft.amountMinor)} from {WALLETS[draft.wallet]}. {said(draft.payment, draft.paidOn)}{' '}
                Nothing is recorded until it is confirmed.
              </p>
            </IdempotentConfirmation>
          ) : null}
        </>
      )}
    </section>
  );
}
