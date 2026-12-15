'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { useCan } from '../session/signed-in';
import { Empty, Failure, Loading } from '../ui/states';
import { usePermissionCatalogue } from './role-permissions';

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
  const role = useQuery({
    queryKey: roleKey(roleId),
    queryFn: () => unwrap(api().GET('/v1/merchant/roles/{roleId}', { params: { path: { roleId } } })),
  });
  const catalogue = usePermissionCatalogue();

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
      </section>
    </>
  );
}
