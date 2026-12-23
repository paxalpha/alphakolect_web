'use client';

import { useRef, type FormEvent } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { formatMoney } from '../money';
import { useChange } from '../ui/use-change';

export const paymentMethods = { bank_transfer: 'Bank transfer', cash: 'Cash' };
export const paymentStatuses = {
  pending: 'Waiting for confirmation',
  confirmed: 'Confirmed',
  rejected: 'Rejected',
};

type Claim = { invoiceId: string; amountMinor: string; method: 'bank_transfer' | 'cash'; reference: string };

/**
 * Reports (the business) or records (AlphaKolect's team) the payment of one invoice, in full. Sending the same entry
 * again reuses its key, so an answer that was lost cannot make a second payment.
 */
export function PaymentForm({
  label,
  invoiceId,
  amount,
  by,
  keys,
}: {
  label: string;
  invoiceId: string;
  amount: { amountMinor: string; currency: 'NGN' };
  by: 'business' | 'team';
  keys: readonly string[];
}) {
  const change = useChange(keys);
  const sent = useRef<{ entry: string; key: string }>(undefined);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const body: Claim = {
      invoiceId,
      amountMinor: amount.amountMinor,
      method: String(fields.get('method')) as Claim['method'],
      reference: String(fields.get('reference')).trim(),
    };
    const entry = JSON.stringify(body);
    if (sent.current?.entry !== entry) sent.current = { entry, key: crypto.randomUUID() };
    const params = { header: { 'idempotency-key': sent.current.key } };
    void change.run(async () => {
      await unwrap(
        by === 'business'
          ? api().POST('/v1/merchant/subscription/payments', { params, body })
          : api().POST('/v1/platform/billing/payments', { params, body }),
      );
      form.reset();
      return 'Saved. The invoice is paid once somebody else confirms this.';
    });
  }

  return (
    <form method="post" aria-label={label} onSubmit={submit}>
      <p>
        {label}: {formatMoney(amount)}
      </p>
      <label>
        Paid by
        <select name="method">
          <option value="bank_transfer">{paymentMethods.bank_transfer}</option>
          <option value="cash">{paymentMethods.cash}</option>
        </select>
      </label>
      <label>
        Bank reference or receipt number
        <input name="reference" required maxLength={64} autoComplete="off" />
      </label>
      <button type="submit" disabled={change.disabled}>
        {by === 'business' ? 'Report this payment' : 'Record this payment'}
      </button>
      {change.outcome}
    </form>
  );
}
