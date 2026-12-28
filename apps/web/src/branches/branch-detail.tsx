'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useRef, useState } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { useCan } from '../session/signed-in';
import { Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';

export function BranchDetail({ branchId }: { branchId: string }) {
  const mayRead = useCan('merchant.branches.read');
  return (
    <>
      <a href="/branches">All branches</a>
      {mayRead ? (
        <BranchRecord branchId={branchId} />
      ) : (
        <>
          <h1>Branch details</h1>
          <p role="status">
            Ask a business owner for branch read permission to view or edit an existing branch.
          </p>
        </>
      )}
    </>
  );
}

function BranchRecord({ branchId }: { branchId: string }) {
  const mayManage = useCan('merchant.branches.manage');
  const ready = useHydrated();
  const cache = useQueryClient();
  const queryKey = ['branch', branchId];
  const branch = useQuery({
    queryKey,
    queryFn: () => unwrap(api().GET('/v1/merchant/branches/{branchId}', { params: { path: { branchId } } })),
  });
  const submitting = useRef(false);
  const [edit, setEdit] = useState<'rename' | 'archive' | 'restore'>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [saved, setSaved] = useState<string>();

  function startEdit(action: NonNullable<typeof edit>) {
    setFailure(undefined);
    setSaved(undefined);
    setEdit(action);
  }

  function cancel() {
    setFailure(undefined);
    setEdit(undefined);
  }

  async function save(change: Schemas['UpdateCatalogItemRequest'], verb: string) {
    if (!ready || !mayManage || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setFailure(undefined);
    try {
      const updated = await unwrap(
        api().PATCH('/v1/merchant/branches/{branchId}', { params: { path: { branchId } }, body: change }),
      );
      cache.setQueryData(queryKey, updated);
      void cache.invalidateQueries({ queryKey: ['branches'] });
      setEdit(undefined);
      setSaved(`Branch ${updated.name} ${verb}.`);
    } catch (error) {
      setFailure(changeFailure(error));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
    if (!name) return setFailure('Enter the name of the branch.');
    if (name === branch.data?.name) return setFailure('Enter a different branch name.');
    void save({ name }, 'renamed');
  }

  if (branch.isPending) return <Loading what="the branch" />;
  if (branch.isError) return <Failure error={branch.error} retry={() => void branch.refetch()} />;

  return (
    <>
      <h1>{branch.data.name}</h1>
      <dl>
        <dt>Status</dt>
        <dd>{branch.data.status === 'archived' ? 'Archived' : 'Active'}</dd>
      </dl>
      {mayManage && !edit ? (
        <>
          <button type="button" disabled={!ready} onClick={() => startEdit('rename')}>
            Rename branch
          </button>{' '}
          {branch.data.status === 'archived' ? (
            <button type="button" disabled={!ready} onClick={() => startEdit('restore')}>
              Restore branch
            </button>
          ) : (
            <button type="button" disabled={!ready} onClick={() => startEdit('archive')}>
              Archive branch
            </button>
          )}
        </>
      ) : null}
      {mayManage && edit === 'rename' ? (
        <form method="post" onSubmit={rename}>
          <fieldset disabled={!ready || busy}>
            <legend>Rename branch</legend>
            <label>
              Branch name
              <input name="name" defaultValue={branch.data.name} maxLength={120} required />
            </label>
            <button type="submit">{busy ? 'Saving…' : 'Save branch name'}</button>{' '}
            <button type="button" onClick={cancel}>
              Cancel
            </button>
          </fieldset>
        </form>
      ) : null}
      {mayManage && (edit === 'archive' || edit === 'restore') ? (
        <div role="group" aria-label={edit === 'archive' ? 'Archive branch' : 'Restore branch'}>
          {edit === 'archive' ? (
            <p>
              Archive {branch.data.name}? While it is archived, staff restricted to this branch cannot access
              its branch-scoped records.
            </p>
          ) : (
            <p>Restore {branch.data.name} to the active branch list?</p>
          )}
          <button
            type="button"
            className="primary"
            disabled={!ready || busy}
            onClick={() =>
              void (edit === 'archive'
                ? save({ status: 'archived' }, 'archived')
                : save({ status: 'active' }, 'restored'))
            }
          >
            {busy ? 'Saving…' : edit === 'archive' ? 'Confirm archive' : 'Confirm restore'}
          </button>{' '}
          <button type="button" disabled={busy} onClick={cancel}>
            Cancel
          </button>
        </div>
      ) : null}
      {failure ? (
        <p className="state-error" role="alert">
          {failure}
        </p>
      ) : null}
      {saved ? <p role="status">{saved}</p> : null}
    </>
  );
}
