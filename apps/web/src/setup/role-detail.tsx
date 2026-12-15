'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { useCan, useMembership } from '../session/signed-in';
import { Empty, Failure, Loading } from '../ui/states';
import { RoleLifecycle } from './role-lifecycle';
import { EditRolePermissions, usePermissionCatalogue } from './role-permissions';

const roleKey = (roleId: string) => ['roles', roleId] as const;

export function RoleDetail({ roleId }: { roleId: string }) {
  const mayRead = useCan('merchant.roles.read');
  return (
    <>
      <a href="/roles">All roles</a>
      {mayRead ? (
        <RoleRecord key={roleId} roleId={roleId} />
      ) : (
        <>
          <h1>Role details</h1>
          <p role="alert">Your account is not allowed to view roles.</p>
        </>
      )}
    </>
  );
}

function RoleRecord({ roleId }: { roleId: string }) {
  const cache = useQueryClient();
  const owner = useMembership().kind === 'owner';
  const mayManage = useCan('merchant.roles.manage') && owner;
  const role = useQuery({
    queryKey: roleKey(roleId),
    queryFn: () => unwrap(api().GET('/v1/merchant/roles/{roleId}', { params: { path: { roleId } } })),
  });
  const catalogue = usePermissionCatalogue(mayManage);

  async function storeRole(updated: Schemas['Role']) {
    const key = roleKey(updated.roleId);
    await cache.cancelQueries({ queryKey: key, exact: true });
    cache.setQueryData(key, updated);
    await cache.invalidateQueries({ queryKey: ['roles'] });
  }

  if (role.isPending) return <Loading what="the role" />;
  if (role.isError) return <Failure error={role.error} retry={() => void role.refetch()} />;

  const archived = role.data.status === 'archived';
  return (
    <>
      <h1>{role.data.name}</h1>
      <dl>
        <dt>Status</dt>
        <dd>{archived ? 'Archived' : 'Active'}</dd>
      </dl>
      {archived ? <p>Staff assigned to this role have no permissions from it while it is archived.</p> : null}
      {mayManage ? <RoleLifecycle role={role.data} onSaved={storeRole} /> : null}
      <section aria-label="Role permissions">
        <h2>Permissions</h2>
        {role.data.permissions.length === 0 ? (
          <Empty>This role has no permissions.</Empty>
        ) : (
          <ul>
            {role.data.permissions.map((permission) => (
              <li key={permission}>
                {catalogue.data?.items.find((item) => item.permission === permission)?.description ??
                  permission}
              </li>
            ))}
          </ul>
        )}
        {mayManage && catalogue.isPending ? <Loading what="the permission catalogue" /> : null}
        {mayManage && catalogue.isError ? (
          <Failure error={catalogue.error} retry={() => void catalogue.refetch()} />
        ) : null}
        {mayManage && catalogue.isSuccess ? (
          <EditRolePermissions role={role.data} catalogue={catalogue.data} onSaved={storeRole} />
        ) : null}
      </section>
    </>
  );
}
