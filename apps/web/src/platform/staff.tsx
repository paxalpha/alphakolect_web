'use client';

import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { usePlatformPermission } from './platform-session';
import { CreateStaff } from './staff-create';
import { StaffLifecycle } from './staff-lifecycle';
import { StaffName } from './staff-name';
import { StaffPermissions } from './staff-permissions';
import { personName } from '../people/person-name';

export function PlatformStaff() {
  const allowed = usePlatformPermission('platform.staff.manage');
  return (
    <>
      <h1>Platform staff</h1>
      {allowed ? (
        <>
          <CreateStaff />
          <StaffDirectory />
        </>
      ) : (
        <p role="alert">Your role cannot manage platform staff.</p>
      )}
    </>
  );
}

function StaffDirectory() {
  const { query, items } = useCursorPages(['platform-staff'], (cursor) =>
    unwrap(api().GET('/v1/platform/staff', { params: { query: { cursor } } })),
  );
  return (
    <section aria-label="Staff directory">
      <h2>Staff directory</h2>
      <p>Role labels describe duties. Access comes from explicit permission grants.</p>
      {query.isPending ? (
        <Loading what="platform staff" />
      ) : query.isError && !items.length ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : !items.length ? (
        <Empty>No platform staff to show.</Empty>
      ) : (
        <div className="table">
          <table aria-label="Platform staff">
            <thead>
              <tr>
                <th scope="col">Staff member</th>
                <th scope="col">Role label</th>
                <th scope="col">Status</th>
                <th scope="col">Permissions</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.platformMembershipId}>
                  <th scope="row">
                    {personName(item)}
                    {item.displayName ? <div>{item.email}</div> : null}
                  </th>
                  <td>{item.role}</td>
                  <td>{item.status}</td>
                  <td>
                    {item.permissions.length ? (
                      <ul>
                        {item.permissions.map((permission) => (
                          <li key={permission}>{permission}</li>
                        ))}
                      </ul>
                    ) : (
                      'No permissions'
                    )}
                  </td>
                  <td>
                    <StaffName
                      staff={item}
                      refresh={async () => {
                        await query.refetch({ throwOnError: true });
                      }}
                    />{' '}
                    <StaffLifecycle
                      staff={item}
                      refresh={async () => {
                        await query.refetch({ throwOnError: true });
                      }}
                    />
                    {item.status === 'active' ? (
                      <StaffPermissions
                        staff={item}
                        refresh={async () => {
                          await query.refetch({ throwOnError: true });
                        }}
                      />
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <More query={query} />
    </section>
  );
}
