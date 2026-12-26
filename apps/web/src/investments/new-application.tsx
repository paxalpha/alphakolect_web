'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { formatMoney, parseAmount } from '../money';
import { useHydrated } from '../ui/use-hydrated';
import { useInvestmentProducts } from './products';

export function NewInvestmentApplication({ customerId }: { customerId: string }) {
  const ready = useHydrated();
  const cache = useQueryClient();
  const products = useInvestmentProducts();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  // One key per thing sent: a retry of the same application cannot record it twice.
  const attempt = useRef<{ fingerprint: string; key: string }>(undefined);
  const submit = useMutation({
    mutationFn: (input: { productId: string; principalMinor: string; purpose: string }) => {
      const fingerprint = JSON.stringify(input);
      if (attempt.current?.fingerprint !== fingerprint)
        attempt.current = { fingerprint, key: crypto.randomUUID() };
      return unwrap(
        api().POST('/v1/merchant/customers/{customerId}/investment-applications', {
          params: { path: { customerId }, header: { 'idempotency-key': attempt.current.key } },
          body: {
            productId: input.productId,
            principalMinor: input.principalMinor,
            ...(input.purpose ? { purpose: input.purpose } : {}),
          },
        }),
      );
    },
    retry: false,
    onSettled: () => cache.invalidateQueries({ queryKey: ['investment-applications'] }),
  });
  const offered = (products.data?.items ?? []).filter((p) => p.status === 'active');

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || submit.isPending) return;
    const form = new FormData(event.currentTarget);
    const productId = String(form.get('product') ?? '');
    const principalMinor = parseAmount(String(form.get('amount') ?? ''));
    if (!productId) return setError('Choose a investment product.');
    if (!principalMinor || principalMinor === '0') return setError('Enter the amount in naira.');
    setError(undefined);
    setDone(undefined);
    try {
      const made = await submit.mutateAsync({
        productId,
        principalMinor,
        purpose: String(form.get('purpose') ?? '').trim(),
      });
      setDone(
        `Application submitted: ${formatMoney(made.principal)}, with a previewed return of ${formatMoney(made.returnPreview)}. Someone else approves or rejects it.`,
      );
    } catch {
      // The form keeps what was typed and shows the server's refusal.
    }
  }

  // A business that offers nothing of this kind is not asked to fill in a form for it.
  if (products.isSuccess && offered.length === 0) return null;

  return (
    <form method="post" onSubmit={(e) => void send(e)} noValidate>
      <h3>New investment application</h3>
      <fieldset disabled={submit.isPending}>
        <label>
          Investment product
          <select name="product" defaultValue="">
            <option value="">Choose a product</option>
            {offered.map((p) => (
              <option key={p.productId} value={p.productId}>
                {p.name} ({formatMoney(p.minPrincipal)} to {formatMoney(p.maxPrincipal)})
              </option>
            ))}
          </select>
        </label>
        <label>
          Amount (NGN)
          <input name="amount" inputMode="decimal" autoComplete="off" />
        </label>
        <label>
          Purpose (optional)
          <input name="purpose" maxLength={300} autoComplete="off" />
        </label>
        <button type="submit" disabled={!ready}>
          Submit application
        </button>
      </fieldset>
      {done ? <p role="status">{done}</p> : null}
      {error ? (
        <p className="state-error" role="alert">
          {error}
        </p>
      ) : null}
      {submit.isError ? (
        <p className="state-error" role="alert">
          {changeFailure(submit.error)}
        </p>
      ) : null}
    </form>
  );
}
