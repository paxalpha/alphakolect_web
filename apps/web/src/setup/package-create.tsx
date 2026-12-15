'use client';

import { useId, useState, type FormEvent } from 'react';
import type { Schemas } from '../api/client';
import { formatMoney, parseAmount } from '../money';
import { FEE_RATES, formatFeeRate, parseFeeRate } from './package-terms';

type Package = Schemas['SavingsPackage'];
const MAX_PACKAGE_KOBO = '10000000000000';

export function PackageCreate({
  source,
  busy,
  ready,
  onCreate,
  onCancel,
}: {
  source?: Package;
  busy: boolean;
  ready: boolean;
  onCreate: (body: Schemas['CreatePackageRequest']) => void;
  onCancel: () => void;
}) {
  const title = useId();
  const [kind, setKind] = useState<Package['kind']>(source?.kind ?? 'flexible');
  const [feeRule, setFeeRule] = useState<Package['feeRule']>(source?.feeRule ?? 'first_contribution');
  const [rate, setRate] = useState(() => {
    if (!source?.feeRateBp) return '100';
    return FEE_RATES.some((preset) => preset === source.feeRateBp) ? String(source.feeRateBp) : 'custom';
  });
  const [error, setError] = useState<string>();
  const amount = source ? formatMoney(source.amount).slice(source.amount.currency.length + 1) : '';

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy) return;
    const fields = new FormData(event.currentTarget);
    const name = String(fields.get('name') ?? '').trim();
    const amountMinor = parseAmount(String(fields.get('amount') ?? ''));
    if (!name || name.length > 80) return setError('Enter a package name of up to 80 characters.');
    // parseAmount removes leading zeros, so compare the digit count before comparing equal-length values.
    const withinLimit =
      amountMinor &&
      (amountMinor.length < MAX_PACKAGE_KOBO.length ||
        (amountMinor.length === MAX_PACKAGE_KOBO.length && amountMinor <= MAX_PACKAGE_KOBO));
    if (!withinLimit || amountMinor === '0' || amountMinor === undefined) {
      return setError('Enter an amount from NGN 0.01 to NGN 100,000,000,000.00.');
    }
    if (feeRule === 'first_contribution') {
      setError(undefined);
      onCreate({ name, kind, amountMinor, feeRule });
      return;
    }
    const feeRateBp =
      rate === 'custom'
        ? parseFeeRate(String(fields.get('customRate') ?? ''))
        : FEE_RATES.find((preset) => String(preset) === rate);
    if (feeRateBp === undefined) {
      return setError('Enter a fee rate from 0.01% to 100%, with up to two decimal places.');
    }
    setError(undefined);
    onCreate({ name, kind, amountMinor, feeRule, feeRateBp });
  }

  return (
    <section aria-labelledby={title}>
      <h3 id={title}>{source ? `Create from ${source.name}` : 'Add a savings package'}</h3>
      {source ? (
        <p>The new package has its own terms. Existing enrolments keep their current package.</p>
      ) : null}
      <form method="post" onSubmit={submit} noValidate>
        <fieldset disabled={busy}>
          <label>
            Name of a new package
            <input name="name" maxLength={80} autoComplete="off" />
          </label>
          <label>
            Kind
            <select
              name="kind"
              value={kind}
              onChange={(event) => setKind(event.target.value === 'fixed' ? 'fixed' : 'flexible')}
            >
              <option value="flexible">Any amount from the minimum</option>
              <option value="fixed">A fixed amount or a multiple of it</option>
            </select>
          </label>
          <label>
            Amount, or minimum (NGN)
            <input name="amount" inputMode="decimal" autoComplete="off" defaultValue={amount} />
          </label>
          <label>
            The fee is
            <select
              name="feeRule"
              value={feeRule}
              onChange={(event) =>
                setFeeRule(event.target.value === 'percentage' ? 'percentage' : 'first_contribution')
              }
            >
              <option value="first_contribution">The first contribution</option>
              <option value="percentage">A percentage of each collection</option>
            </select>
          </label>
          {feeRule === 'percentage' ? (
            <>
              <label>
                Fee rate
                <select name="rate" value={rate} onChange={(event) => setRate(event.target.value)}>
                  {FEE_RATES.map((basisPoints) => (
                    <option key={basisPoints} value={basisPoints}>
                      {formatFeeRate(basisPoints)}%
                    </option>
                  ))}
                  <option value="custom">Custom percentage</option>
                </select>
              </label>
              {rate === 'custom' ? (
                <label>
                  Custom fee (%)
                  <input
                    name="customRate"
                    inputMode="decimal"
                    autoComplete="off"
                    defaultValue={
                      source?.feeRateBp && !FEE_RATES.some((preset) => preset === source.feeRateBp)
                        ? formatFeeRate(source.feeRateBp)
                        : ''
                    }
                  />
                </label>
              ) : null}
            </>
          ) : (
            <p className="hint">
              {kind === 'fixed'
                ? 'The fee is one day’s contribution from the first collection in each cycle.'
                : 'The fee is the entire first contribution in each cycle.'}
            </p>
          )}
        </fieldset>
        {error ? (
          <p className="state-error" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" disabled={!ready || busy}>
          {busy ? 'Adding…' : 'Add the package'}
        </button>{' '}
        {source ? (
          <button type="button" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
        ) : null}
      </form>
    </section>
  );
}
