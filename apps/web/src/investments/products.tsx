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
import { formatRate, parseRate } from '../loans/terms';

export function useInvestmentProducts() {
  return useQuery({
    queryKey: ['investment-products'],
    queryFn: () => unwrap(api().GET('/v1/merchant/investment-products')),
  });
}

export function InvestmentProducts() {
  const ready = useHydrated();
  const cache = useQueryClient();
  const mayManage = useCan('merchant.investments.manage');
  const products = useInvestmentProducts();
  const [error, setError] = useState<string>();
  const [version, setVersion] = useState(0);
  const create = useMutation({
    mutationFn: (body: Schemas['CreateInvestmentProductRequest']) =>
      unwrap(api().POST('/v1/merchant/investment-products', { body })),
    retry: false,
    onSettled: () => cache.invalidateQueries({ queryKey: ['investment-products'] }),
  });
  const change = useMutation({
    mutationFn: (p: { productId: string; status: 'active' | 'archived' }) =>
      unwrap(
        api().PATCH('/v1/merchant/investment-products/{investmentProductId}', {
          params: { path: { investmentProductId: p.productId } },
          body: { status: p.status },
        }),
      ),
    retry: false,
    onSettled: () => cache.invalidateQueries({ queryKey: ['investment-products'] }),
  });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || create.isPending) return;
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? '').trim();
    const name = text('name');
    const rateBp = parseRate(text('rate'));
    const termDays = Number.parseInt(/^\d{1,4}$/.test(text('term')) ? text('term') : '0', 10);
    const minPrincipalMinor = parseAmount(text('min'));
    const maxPrincipalMinor = parseAmount(text('max'));
    if (!name || name.length > 80) return setError('Enter a product name of up to 80 characters.');
    if (rateBp === undefined) return setError('Enter the return as a percentage, such as 10 or 2.5.');
    if (!Number.isInteger(termDays) || termDays < 1 || termDays > 3660)
      return setError('Enter a term from 1 to 3660 days.');
    if (!minPrincipalMinor || !maxPrincipalMinor)
      return setError('Enter the lowest and highest amounts in naira.');
    setError(undefined);
    try {
      await create.mutateAsync({
        name,
        rateBp,
        termDays,
        minPrincipalMinor,
        maxPrincipalMinor,
      });
      setVersion((v) => v + 1);
    } catch {
      // The form keeps what was typed and shows the server's refusal.
    }
  }

  if (products.isPending) return <Loading what="investment products" />;
  if (products.isError) return <Failure error={products.error} retry={() => void products.refetch()} />;
  const items = products.data.items;
  return (
    <>
      {items.length === 0 ? (
        <Empty>No investment products yet.</Empty>
      ) : (
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Return</th>
                <th>Term</th>
                <th>Amounts</th>
                <th>Status</th>
                {mayManage ? <th>Actions</th> : null}
              </tr>
            </thead>
            <tbody>
              {items.map((p) => (
                <tr key={p.productId}>
                  <td>{p.name}</td>
                  <td>{formatRate(p.rateBp)} flat</td>
                  <td>{p.termDays} days</td>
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
          <h3>Add a investment product</h3>
          <fieldset disabled={create.isPending}>
            <label>
              Product name
              <input name="name" maxLength={80} autoComplete="off" />
            </label>
            <label>
              Return for the whole term (%)
              <input name="rate" inputMode="decimal" autoComplete="off" />
            </label>
            <label>
              Term (days)
              <input name="term" inputMode="numeric" autoComplete="off" />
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
