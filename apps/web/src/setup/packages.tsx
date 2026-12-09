'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { formatMoney, parseAmount } from '../money';
import { usePackages } from '../savings/enrolment';
import { useCan } from '../session/signed-in';
import { Empty, Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';

// The fee rates offered, as the API takes them (basis points: 100 is 1%). Chosen from a list, never typed or computed.
const RATES = [
  ['0.5%', 50],
  ['1%', 100],
  ['1.5%', 150],
  ['2%', 200],
  ['2.5%', 250],
  ['3%', 300],
  ['5%', 500],
] as const;

const KIND = { fixed: 'fixed amount each time', flexible: 'any amount from the minimum' } as const;

export function Packages() {
  const ready = useHydrated();
  const cache = useQueryClient();
  const mayManage = useCan('merchant.packages.manage');
  const packages = usePackages();
  const [percentage, setPercentage] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [done, setDone] = useState<string>();

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const name = String(data.get('name')).trim();
    const amountMinor = parseAmount(String(data.get('amount')));
    const kind = data.get('kind') === 'fixed' ? 'fixed' : 'flexible';
    if (!name) return setMessage('Enter the name of the package.');
    if (amountMinor === undefined || amountMinor === '0')
      return setMessage('Enter the amount, for example 500 or 1,500.50.');
    const rate = RATES.find(([, bp]) => String(bp) === String(data.get('rate')));
    if (percentage && !rate) return setMessage('Choose the fee rate.');
    setBusy(true);
    setMessage(undefined);
    setDone(undefined);
    try {
      await unwrap(
        api().POST('/v1/merchant/packages', {
          body: percentage
            ? { name, kind, amountMinor, feeRule: 'percentage', feeRateBp: rate![1] }
            : { name, kind, amountMinor, feeRule: 'first_contribution' },
        }),
      );
      form.reset();
      setPercentage(false);
      setDone(`Package ${name} added. Customers can be put on it now.`);
      await cache.invalidateQueries({ queryKey: ['packages'] });
    } catch (error) {
      setMessage(changeFailure(error));
    }
    setBusy(false);
  }

  return (
    <>
      {packages.isPending ? (
        <Loading what="savings packages" />
      ) : packages.isError ? (
        <Failure error={packages.error} retry={() => void packages.refetch()} />
      ) : packages.data.items.length === 0 ? (
        <Empty>No savings package yet. Add one before customers can be put on it.</Empty>
      ) : (
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Amount</th>
                <th>Fee</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {packages.data.items.map((item) => (
                <tr key={item.packageId}>
                  <td>{item.name}</td>
                  <td>
                    {formatMoney(item.amount)} ({KIND[item.kind]})
                  </td>
                  <td>
                    {item.feeRule === 'percentage'
                      ? (RATES.find(([, bp]) => bp === item.feeRateBp)?.[0] ?? 'a percentage') +
                        ' of each collection'
                      : 'the first contribution'}
                  </td>
                  <td>{item.status === 'active' ? 'In use' : 'Archived'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {mayManage ? (
        <form method="post" onSubmit={create} noValidate>
          <label>
            Name of a new package
            <input name="name" maxLength={120} autoComplete="off" />
          </label>
          <label>
            Kind
            <select name="kind" defaultValue="flexible">
              <option value="flexible">Any amount from the minimum</option>
              <option value="fixed">The same amount each time</option>
            </select>
          </label>
          <label>
            Amount, or minimum (NGN)
            <input name="amount" inputMode="decimal" autoComplete="off" />
          </label>
          <label>
            The fee is
            <select
              name="feeRule"
              value={percentage ? 'percentage' : 'first_contribution'}
              onChange={(event) => setPercentage(event.target.value === 'percentage')}
            >
              <option value="first_contribution">The first contribution</option>
              <option value="percentage">A percentage of each collection</option>
            </select>
          </label>
          {percentage ? (
            <label>
              Fee rate
              <select name="rate" defaultValue="100">
                {RATES.map(([label, bp]) => (
                  <option key={bp} value={String(bp)}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {message ? (
            <p className="state-error" role="alert">
              {message}
            </p>
          ) : null}
          {done ? <p role="status">{done}</p> : null}
          <button type="submit" disabled={!ready || busy}>
            {busy ? 'Adding…' : 'Add the package'}
          </button>
        </form>
      ) : null}
    </>
  );
}
