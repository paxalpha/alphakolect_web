'use client';

import { type FormEvent, useState } from 'react';

export type Period = { from: string; to: string };

export function LedgerPeriodForm({
  action,
  onSubmit,
  initialPeriod,
}: {
  action: string;
  onSubmit: (period: Period) => void;
  initialPeriod?: Period;
}) {
  const [invalid, setInvalid] = useState(false);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const from = String(fields.get('from') ?? '');
    const to = String(fields.get('to') ?? '');
    const reversed = !from || !to || from > to;
    setInvalid(reversed);
    if (!reversed) onSubmit({ from, to });
  }

  return (
    <form onSubmit={submit}>
      <label>
        From
        <input type="date" name="from" defaultValue={initialPeriod?.from} required />
      </label>
      <label>
        To
        <input type="date" name="to" defaultValue={initialPeriod?.to} required />
      </label>
      {invalid ? (
        <p className="state state-error" role="alert">
          Enter a date range with the start on or before the end.
        </p>
      ) : null}
      <button type="submit">{action}</button>
    </form>
  );
}
