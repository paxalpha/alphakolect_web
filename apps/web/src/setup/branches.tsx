'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { useCan } from '../session/signed-in';
import { Empty, Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';

export function useBranches(enabled = true) {
  return useQuery({
    queryKey: ['branches'],
    queryFn: () => unwrap(api().GET('/v1/merchant/branches')),
    enabled,
  });
}

export function Branches() {
  const ready = useHydrated();
  const cache = useQueryClient();
  const mayRead = useCan('merchant.branches.read');
  const mayManage = useCan('merchant.branches.manage');
  const branches = useBranches(mayRead);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [done, setDone] = useState<string>();

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = String(new FormData(form).get('name')).trim();
    if (!ready || busy) return;
    if (!name) return setMessage('Enter the name of the branch.');
    setBusy(true);
    setMessage(undefined);
    setDone(undefined);
    try {
      await unwrap(api().POST('/v1/merchant/branches', { body: { name } }));
      form.reset();
      setDone(`Branch ${name} added.`);
      await cache.invalidateQueries({ queryKey: ['branches'] });
    } catch (error) {
      setMessage(changeFailure(error));
    }
    setBusy(false);
  }

  return (
    <>
      {!mayRead ? (
        <p role="status">Ask a business owner for branch read permission to view existing branches.</p>
      ) : branches.isPending ? (
        <Loading what="branches" />
      ) : branches.isError ? (
        <Failure error={branches.error} retry={() => void branches.refetch()} />
      ) : branches.data.items.length === 0 ? (
        <Empty>
          {mayManage ? 'No branch yet. Add the first one before customers can be added.' : 'No branch yet.'}
        </Empty>
      ) : (
        <ul>
          {branches.data.items.map((branch) => (
            <li key={branch.branchId}>
              <a href={`/branches/${branch.branchId}`}>{branch.name}</a>
              {branch.status === 'archived' ? ' (archived)' : ''}
            </li>
          ))}
        </ul>
      )}
      {mayManage ? (
        <form method="post" onSubmit={create} noValidate>
          <label>
            Name of a new branch
            <input name="name" maxLength={120} autoComplete="off" />
          </label>
          {message ? (
            <p className="state-error" role="alert">
              {message}
            </p>
          ) : null}
          {done ? <p role="status">{done}</p> : null}
          <button type="submit" disabled={!ready || busy}>
            {busy ? 'Adding…' : 'Add the branch'}
          </button>
        </form>
      ) : null}
    </>
  );
}
