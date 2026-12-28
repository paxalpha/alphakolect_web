'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import { unwrap, passing } from '../api/errors';
import { changeFailure } from '../api/messages';
import { formatMoney } from '../money';
import { Empty, Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';

export function usePackages() {
  return useQuery({
    queryKey: ['packages'],
    queryFn: () => unwrap(api().GET('/v1/merchant/packages')),
  });
}

/** Putting a customer on a savings package. When it takes effect is the server's answer (now, or next cycle). */
export function Enrolment({ customerId }: { customerId: string }) {
  const ready = useHydrated();
  const cache = useQueryClient();
  const packages = usePackages();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string>();
  const [message, setMessage] = useState<string>();

  if (packages.isPending) return <Loading what="savings packages" />;
  if (!packages.data || (packages.isError && !passing(packages.error)))
    return <Failure error={packages.error} retry={() => void packages.refetch()} />;
  const open = packages.data.items.filter((item) => item.status === 'active');
  if (open.length === 0) return <Empty>No savings package exists yet.</Empty>;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const packageId = String(new FormData(event.currentTarget).get('packageId'));
    setBusy(true);
    setDone(undefined);
    setMessage(undefined);
    try {
      const enrolment = await unwrap(
        api().PUT('/v1/merchant/customers/{customerId}/enrolment', {
          params: { path: { customerId } },
          body: { packageId },
        }),
      );
      setDone(
        enrolment.effective === 'now'
          ? 'Saved. The package applies now.'
          : 'Saved. The package applies from the next cycle.',
      );
      await cache.invalidateQueries({ queryKey: ['savings', customerId] });
    } catch (error) {
      setMessage(changeFailure(error));
    }
    setBusy(false);
  }

  return (
    <form method="post" onSubmit={submit}>
      <label>
        Savings package
        <select name="packageId">
          {open.map((item) => (
            <option key={item.packageId} value={item.packageId}>
              {item.name} — {formatMoney(item.amount)} ({item.kind})
            </option>
          ))}
        </select>
      </label>
      {message ? (
        <p className="state-error" role="alert">
          {message}
        </p>
      ) : null}
      {done ? <p role="status">{done}</p> : null}
      <button type="submit" disabled={!ready || busy}>
        {busy ? 'Saving…' : 'Enrol'}
      </button>
    </form>
  );
}
