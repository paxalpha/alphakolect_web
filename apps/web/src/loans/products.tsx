'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { formatMoney, parseAmount } from '../money';
import { useCan } from '../session/signed-in';
import { Empty, Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';
import { FREQUENCY, formatRate, parseRate } from './terms';

export function useLoanProducts() {
  return useQuery({
    queryKey: ['loan-products'],
    queryFn: () => unwrap(api().GET('/v1/merchant/loan-products')),
  });
}

export function LoanProducts() {
  const ready = useHydrated();
  const cache = useQueryClient();
  const mayManage = useCan('merchant.loans.manage');
  const products = useLoanProducts();
  const [error, setError] = useState<string>();
  const [version, setVersion] = useState(0);
  const create = useMutation({
    mutationFn: (body: Schemas['CreateLoanProductRequest']) =>
      unwrap(api().POST('/v1/merchant/loan-products', { body })),
    retry: false,
    onSettled: () => cache.invalidateQueries({ queryKey: ['loan-products'] }),
  });
  const change = useMutation({
    mutationFn: (p: { productId: string; status: 'active' | 'archived' }) =>
      unwrap(
        api().PATCH('/v1/merchant/loan-products/{productId}', {
          params: { path: { productId: p.productId } },
          body: { status: p.status },
        }),
      ),
    retry: false,
    onSettled: () => cache.invalidateQueries({ queryKey: ['loan-products'] }),
  });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || create.isPending) return;
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? '').trim();
    const name = text('name');
    const interestRateBp = parseRate(text('rate'));
    const installments = Number.parseInt(
      /^\d{1,3}$/.test(text('installments')) ? text('installments') : '0',
      10,
    );
    const chargeMinor = parseAmount(text('charge') || '0');
    const minPrincipalMinor = parseAmount(text('min'));
    const maxPrincipalMinor = parseAmount(text('max'));
    if (!name || name.length > 80) return setError('Enter a product name of up to 80 characters.');
    if (interestRateBp === undefined)
      return setError('Enter the interest as a percentage, such as 10 or 2.5.');
    if (!Number.isInteger(installments) || installments < 1 || installments > 400)
      return setError('Enter from 1 to 400 repayments.');
    if (chargeMinor === undefined || !minPrincipalMinor || !maxPrincipalMinor)
      return setError('Enter the charge and the lowest and highest amounts in naira.');
    setError(undefined);
    try {
      await create.mutateAsync({
        name,
        interestRateBp,
        frequency: text('frequency') as Schemas['CreateLoanProductRequest']['frequency'],
        installments,
        chargeMinor,
        minPrincipalMinor,
        maxPrincipalMinor,
      });
      setVersion((v) => v + 1);
    } catch {
      // The form keeps what was typed and shows the server's refusal.
    }
  }

  if (products.isPending) return <Loading what="loan products" />;
  if (products.isError) return <Failure error={products.error} retry={() => void products.refetch()} />;
  const items = products.data.items;
  return (
    <>
      {items.length === 0 ? (
        <Empty>No loan products yet.</Empty>
      ) : (
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Interest</th>
                <th>Repayments</th>
                <th>Amounts</th>
                <th>Status</th>
                {mayManage ? <th>Actions</th> : null}
              </tr>
            </thead>
            <tbody>
              {items.map((p) => (
                <tr key={p.productId}>
                  <td>{p.name}</td>
                  <td>{formatRate(p.interestRateBp)} flat</td>
                  <td>
                    {p.installments}, {FREQUENCY[p.frequency].toLowerCase()}
                  </td>
                  <td>
                    {formatMoney(p.minPrincipal)} to {formatMoney(p.maxPrincipal)}
                  </td>
                  <td>{p.status === 'active' ? 'Active' : 'Archived'}</td>
                  {mayManage ? (
                    <td>
                      <button
                        type="button"
                        disabled={!ready || change.isPending}
                        onClick={() =>
                          change.mutate({
                            productId: p.productId,
                            status: p.status === 'active' ? 'archived' : 'active',
                          })
                        }
                      >
                        {p.status === 'active' ? 'Archive' : 'Restore'}
                      </button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {change.isError ? (
        <p className="state-error" role="alert">
          {changeFailure(change.error)}
        </p>
      ) : null}
      {mayManage ? (
        <form key={version} method="post" onSubmit={(e) => void submit(e)} noValidate>
          <h3>Add a loan product</h3>
          <fieldset disabled={create.isPending}>
            <label>
              Product name
              <input name="name" maxLength={80} autoComplete="off" />
            </label>
            <label>
              Interest for the whole loan (%)
              <input name="rate" inputMode="decimal" autoComplete="off" />
            </label>
            <label>
              Repayment frequency
              <select name="frequency" defaultValue="weekly">
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
              </select>
            </label>
            <label>
              Number of repayments
              <input name="installments" inputMode="numeric" autoComplete="off" />
            </label>
            <label>
              Loan charge (NGN)
              <input name="charge" inputMode="decimal" defaultValue="0" autoComplete="off" />
            </label>
            <label>
              Lowest amount (NGN)
              <input name="min" inputMode="decimal" autoComplete="off" />
            </label>
            <label>
              Highest amount (NGN)
              <input name="max" inputMode="decimal" autoComplete="off" />
            </label>
            <button type="submit" disabled={!ready}>
              Add product
            </button>
          </fieldset>
          {error ? (
            <p className="state-error" role="alert">
              {error}
            </p>
          ) : null}
          {create.isError ? (
            <p className="state-error" role="alert">
              {changeFailure(create.error)}
            </p>
          ) : null}
        </form>
      ) : null}
    </>
  );
}
