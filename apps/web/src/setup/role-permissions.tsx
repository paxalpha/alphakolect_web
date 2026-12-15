'use client';

import { useQuery } from '@tanstack/react-query';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';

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
