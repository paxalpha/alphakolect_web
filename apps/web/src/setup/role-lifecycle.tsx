'use client';

import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { useHydrated } from '../ui/use-hydrated';

type Action = 'rename' | 'archive' | 'restore';

const LABELS = {
  rename: { title: 'Rename role', submit: 'Save role name', done: 'Role renamed.' },
  archive: { title: 'Archive role', submit: 'Confirm archive', done: 'Role archived.' },
  restore: { title: 'Restore role', submit: 'Confirm restore', done: 'Role restored.' },
} as const;

export function RoleLifecycle({
  role,
  onSaved,
}: {
  role: Schemas['Role'];
  onSaved: (role: Schemas['Role']) => Promise<void>;
}) {
  const ready = useHydrated();
  const [action, setAction] = useState<Action>();
  const [validation, setValidation] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const change = useMutation({
    mutationFn: (body: Schemas['UpdateCatalogItemRequest']) =>
      unwrap(api().PATCH('/v1/merchant/roles/{roleId}', { params: { path: { roleId: role.roleId } }, body })),
    retry: false,
    onSuccess: async (updated) => {
      await onSaved(updated);
      if (action) setNotice(LABELS[action].done);
      setAction(undefined);
    },
  });

  function choose(next?: Action) {
    setValidation(undefined);
    setNotice(undefined);
    change.reset();
    setAction(next);
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || !action || change.isPending) return;
    setValidation(undefined);
    if (action === 'rename') {
      const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
      if (name.length === 0 || name.length > 120)
        return setValidation('Enter a role name of 1 to 120 characters.');
      if (name === role.name) return setValidation('Enter a different role name.');
      change.mutate({ name });
      return;
    }
    change.mutate({ status: action === 'archive' ? 'archived' : 'active' });
  }

  const statusAction = role.status === 'archived' ? 'restore' : 'archive';
  const error = validation ?? (change.isError ? changeFailure(change.error) : undefined);
  return (
    <section aria-label="Role lifecycle">
      {action ? (
        <form method="post" onSubmit={save} noValidate>
          <fieldset disabled={!ready || change.isPending}>
            <legend>{LABELS[action].title}</legend>
            {action === 'rename' ? (
              <label>
                Role name
                <input name="name" defaultValue={role.name} maxLength={120} required />
              </label>
            ) : (
              <p>
                {action === 'archive'
                  ? 'Staff assigned to this role will lose its permissions until it is restored.'
                  : 'Staff still assigned to this role will regain its configured permissions.'}
              </p>
            )}
            {error ? (
              <p className="state-error" role="alert">
                {error}
              </p>
            ) : null}
            <button type="submit">{change.isPending ? 'Saving…' : LABELS[action].submit}</button>{' '}
            <button type="button" onClick={() => choose()}>
              Cancel
            </button>
          </fieldset>
        </form>
      ) : (
        <>
          <button type="button" disabled={!ready} onClick={() => choose('rename')}>
            Rename role
          </button>{' '}
          <button type="button" disabled={!ready} onClick={() => choose(statusAction)}>
            {LABELS[statusAction].title}
          </button>
        </>
      )}
      {notice ? <p role="status">{notice}</p> : null}
    </section>
  );
}
