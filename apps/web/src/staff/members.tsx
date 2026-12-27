'use client';

import { useRef, useState } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { useCan, useMembership } from '../session/signed-in';
import { useAssignmentOptions } from '../setup/assignment-options';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';
import { MemberChange, type MemberAction } from './member-change';
import { personName } from '../people/person-name';

type Member = Schemas['Member'];

export function Members() {
  const mayManage = useCan('merchant.members.manage');
  const mayChangeMembers = useMembership().kind === 'owner' && mayManage;
  const options = useAssignmentOptions();
  const ready = useHydrated();
  const actionOrigin = useRef<HTMLTableRowElement>(null);
  const { query, items } = useCursorPages(['members', 'pages'], (cursor) =>
    unwrap(api().GET('/v1/merchant/members', { params: { query: { cursor } } })),
  );
  const [change, setChange] = useState<{ member: Member; action: MemberAction }>();
  const [notice, setNotice] = useState<string>();
  const mayAssign = options.mayReadBranches && options.mayReadRoles;

  function open(member: Member, action: MemberAction, button: HTMLButtonElement) {
    actionOrigin.current = button.closest('tr');
    setNotice(undefined);
    setChange({ member, action });
  }

  function close(message?: string) {
    setChange(undefined);
    if (message) setNotice(message);
    actionOrigin.current?.focus();
  }

  if (query.isPending) return <Loading what="memberships" />;
  if (query.isError && items.length === 0) {
    return <Failure error={query.error} retry={() => void query.refetch()} />;
  }

  return (
    <>
      {notice ? <p role="status">{notice}</p> : null}
      {items.length === 0 ? (
        <Empty>No memberships yet.</Empty>
      ) : (
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Member</th>
                <th>Membership</th>
                <th>Role</th>
                <th>Branch</th>
                <th>Status</th>
                {mayChangeMembers ? <th>Actions</th> : null}
              </tr>
            </thead>
            <tbody>
              {items.map((member) => (
                <tr key={member.membershipId} tabIndex={-1}>
                  <td>
                    {personName(member)}
                    {member.displayName ? <div>{member.email}</div> : null}
                  </td>
                  <td>{{ owner: 'Owner', staff: 'Staff', agent: 'Agent' }[member.kind]}</td>
                  <td>{options.roleName(member.roleId)}</td>
                  <td>{member.kind === 'staff' ? options.branchName(member.branchId) : '—'}</td>
                  <td>{member.status === 'active' ? 'Active' : 'Deactivated'}</td>
                  {mayChangeMembers ? (
                    <td>
                      <button
                        type="button"
                        disabled={!ready || !!change}
                        onClick={(event) => open(member, 'name', event.currentTarget)}
                      >
                        Change name
                      </button>{' '}
                      {member.kind === 'staff' && mayAssign ? (
                        <button
                          type="button"
                          disabled={!ready || !!change}
                          onClick={(event) => open(member, 'assignment', event.currentTarget)}
                        >
                          Edit assignment
                        </button>
                      ) : null}{' '}
                      {member.kind !== 'owner' ? (
                        <button
                          type="button"
                          disabled={!ready || !!change}
                          onClick={(event) =>
                            open(
                              member,
                              member.status === 'active' ? 'deactivate' : 'reactivate',
                              event.currentTarget,
                            )
                          }
                        >
                          {member.status === 'active' ? 'Deactivate' : 'Reactivate'}
                        </button>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <More query={query} />
      {mayChangeMembers && !mayAssign ? (
        <p>Editing assignments requires permission to view roles and branches.</p>
      ) : null}
      {change && mayChangeMembers ? (
        change.action === 'assignment' ? (
          <MemberChange action="assignment" member={change.member} options={options} onClose={close} />
        ) : (
          <MemberChange action={change.action} member={change.member} onClose={close} />
        )
      ) : null}
    </>
  );
}
