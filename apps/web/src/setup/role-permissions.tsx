'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { useHydrated } from '../ui/use-hydrated';

export function usePermissionCatalogue(enabled = true) {
  return useQuery({
    queryKey: ['permissions'],
    queryFn: () => unwrap(api().GET('/v1/merchant/permissions')),
    enabled,
  });
}

export function replaceRolePermissions(roleId: string, permissions: string[]) {
  return unwrap(
    api().PUT('/v1/merchant/roles/{roleId}/permissions', {
      params: { path: { roleId } },
      body: { permissions },
    }),
  );
}

export function RolePermissionFields({
  items,
  selected = [],
  disabled,
}: {
  items: Schemas['PermissionCatalog']['items'];
  selected?: readonly string[];
  disabled: boolean;
}) {
  const grantable = items.filter((item) => item.grantable);
  const unavailable = selected.filter(
    (permission) => !grantable.some((item) => item.permission === permission),
  );

  return (
    <fieldset disabled={disabled}>
      <legend>This role may</legend>
      {grantable.map((item) => (
        <label key={item.permission}>
          <input
            type="checkbox"
            name="permission"
            value={item.permission}
            defaultChecked={selected.includes(item.permission)}
          />
          {item.description}
        </label>
      ))}
      {unavailable.length > 0 ? (
        <>
          <p>Clear any unavailable permissions before saving changes.</p>
          {unavailable.map((permission) => (
            <label key={permission}>
              <input type="checkbox" name="permission" value={permission} defaultChecked />
              {permission} (unavailable)
            </label>
          ))}
        </>
      ) : null}
    </fieldset>
  );
}

export function EditRolePermissions({
  role,
  catalogue,
  onSaved,
}: {
  role: Schemas['Role'];
  catalogue: Schemas['PermissionCatalog'];
  onSaved: (role: Schemas['Role']) => Promise<void>;
}) {
  const ready = useHydrated();
  const [editing, setEditing] = useState(false);
  const [validation, setValidation] = useState<string>();
  const save = useMutation({
    mutationFn: (permissions: string[]) => replaceRolePermissions(role.roleId, permissions),
    retry: false,
    onSuccess: async (updated) => {
      await onSaved(updated);
      setEditing(false);
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || save.isPending) return;
    const permissions = new FormData(event.currentTarget).getAll('permission').map(String);
    setValidation(undefined);
    if (permissions.length > 32) return setValidation('Choose no more than 32 permissions.');
    save.mutate(permissions);
  }

  function show(next: boolean) {
    save.reset();
    setValidation(undefined);
    setEditing(next);
  }

  const error = validation ?? (save.isError ? changeFailure(save.error) : undefined);
  return editing ? (
    <form method="post" onSubmit={submit} noValidate>
      <RolePermissionFields items={catalogue.items} selected={role.permissions} disabled={save.isPending} />
      {error ? (
        <p className="state-error" role="alert">
          {error}
        </p>
      ) : null}
      <button type="submit" disabled={!ready || save.isPending}>
        {save.isPending ? 'Saving…' : 'Save permissions'}
      </button>{' '}
      <button type="button" disabled={save.isPending} onClick={() => show(false)}>
        Cancel
      </button>
    </form>
  ) : (
    <>
      {save.isSuccess ? <p role="status">Role permissions saved.</p> : null}
      <button type="button" disabled={!ready} onClick={() => show(true)}>
        Edit permissions
      </button>
    </>
  );
}
