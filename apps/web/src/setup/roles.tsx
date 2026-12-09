'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { useCan } from '../session/signed-in';
import { Empty, Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';

export function useRoles(enabled = true) {
  return useQuery({
    queryKey: ['roles'],
    queryFn: () => unwrap(api().GET('/v1/merchant/roles')),
    enabled,
  });
}

/** What the business's staff may be allowed, as roles: a name and the permissions chosen from the server's catalogue. */
export function Roles() {
  const ready = useHydrated();
  const cache = useQueryClient();
  const mayManage = useCan('merchant.roles.manage');
  const roles = useRoles();
  const catalogue = useQuery({
    queryKey: ['permissions'],
    queryFn: () => unwrap(api().GET('/v1/merchant/permissions')),
    enabled: mayManage,
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [done, setDone] = useState<string>();

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const name = String(data.get('name')).trim();
    const permissions = data.getAll('permission').map(String);
    if (!name) return setMessage('Enter the name of the role.');
    if (permissions.length === 0) return setMessage('Choose at least one thing this role may do.');
    setBusy(true);
    setMessage(undefined);
    setDone(undefined);
    let made = false;
    try {
      const role = await unwrap(api().POST('/v1/merchant/roles', { body: { name } }));
      made = true;
      await unwrap(
        api().PUT('/v1/merchant/roles/{roleId}/permissions', {
          params: { path: { roleId: role.roleId } },
          body: { permissions },
        }),
      );
      form.reset();
      setDone(`Role ${name} added.`);
    } catch (error) {
      setMessage(
        made
          ? `The role ${name} was created, but what it may do was not saved: ${changeFailure(error)} It has no permissions yet.`
          : changeFailure(error),
      );
    }
    await cache.invalidateQueries({ queryKey: ['roles'] });
    setBusy(false);
  }

  return (
    <>
      {roles.isPending ? (
        <Loading what="roles" />
      ) : roles.isError ? (
        <Failure error={roles.error} retry={() => void roles.refetch()} />
      ) : roles.data.items.length === 0 ? (
        <Empty>No role yet. A role says what a staff member may do; staff need one.</Empty>
      ) : (
        <ul>
          {roles.data.items.map((role) => (
            <li key={role.roleId}>
              {role.name} ({role.permissions.length} permissions)
              {role.status === 'archived' ? ' (archived)' : ''}
            </li>
          ))}
        </ul>
      )}
      {mayManage ? (
        <form method="post" onSubmit={create} noValidate>
          <label>
            Name of a new role
            <input name="name" maxLength={120} autoComplete="off" />
          </label>
          {catalogue.isPending ? (
            <Loading what="what a role can allow" />
          ) : catalogue.isError ? (
            <Failure error={catalogue.error} retry={() => void catalogue.refetch()} />
          ) : (
            <fieldset disabled={busy}>
              <legend>This role may</legend>
              {catalogue.data.items
                .filter((item) => item.grantable)
                .map((item) => (
                  <label key={item.permission}>
                    <input type="checkbox" name="permission" value={item.permission} />
                    {item.description}
                  </label>
                ))}
            </fieldset>
          )}
          {message ? (
            <p className="state-error" role="alert">
              {message}
            </p>
          ) : null}
          {done ? <p role="status">{done}</p> : null}
          <button type="submit" disabled={!ready || busy}>
            {busy ? 'Adding…' : 'Add the role'}
          </button>
        </form>
      ) : null}
    </>
  );
}
