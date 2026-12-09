'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { useCan } from '../session/signed-in';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';
import { useRoles } from './roles';

const STATUS = {
  pending: 'Waiting',
  accepted: 'Joined',
  revoked: 'Withdrawn',
  expired: 'Expired',
} as const;

export function Invitations() {
  const ready = useHydrated();
  const cache = useQueryClient();
  const mayInvite = useCan('merchant.invitations.manage');
  const mayReadRoles = useCan('merchant.roles.read');
  const mayReadBranches = useCan('merchant.branches.read');
  const roles = useRoles(mayReadRoles);
  const branches = useQuery({
    queryKey: ['branches'],
    queryFn: () => unwrap(api().GET('/v1/merchant/branches')),
    enabled: mayReadBranches,
  });
  const { query, items } = useCursorPages(['invitations'], (cursor) =>
    unwrap(api().GET('/v1/merchant/invitations', { params: { query: { cursor, status: 'all' } } })),
  );
  const [staff, setStaff] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [done, setDone] = useState<string>();
  const openRoles = mayReadRoles ? (roles.data?.items.filter((role) => role.status === 'active') ?? []) : [];
  const openBranches = branches.data?.items.filter((branch) => branch.status === 'active') ?? [];
  const roleName = (id: string | null) =>
    id ? (roles.data?.items.find((role) => role.roleId === id)?.name ?? '…') : '—';
  const branchName = (id: string | null) =>
    id ? (branches.data?.items.find((branch) => branch.branchId === id)?.name ?? '…') : 'All branches';

  async function invite(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const email = String(data.get('email')).trim();
    const roleId = String(data.get('roleId') ?? '');
    const branchId = String(data.get('branchId') ?? '');
    if (!email) return setMessage('Enter the email address.');
    if (staff && !roleId) return setMessage('Choose the role the staff member will have.');
    setBusy(true);
    setMessage(undefined);
    setDone(undefined);
    try {
      await unwrap(
        api().POST('/v1/merchant/invitations', {
          body: {
            email,
            kind: staff ? 'staff' : 'agent',
            roleId: staff ? roleId : undefined,
            branchId: branchId || undefined,
          },
        }),
      );
      form.reset();
      setStaff(true);
      setDone(`An invitation was emailed to ${email}. It stays open for a limited time.`);
      await cache.invalidateQueries({ queryKey: ['invitations'] });
    } catch (error) {
      setMessage(changeFailure(error));
    }
    setBusy(false);
  }

  return (
    <>
      {query.isPending ? (
        <Loading what="invitations" />
      ) : query.isError && items.length === 0 ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        <Empty>No invitation yet.</Empty>
      ) : (
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Email</th>
                <th>As</th>
                <th>Role</th>
                <th>Branch</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.invitationId}>
                  <td>{item.email}</td>
                  <td>{item.kind === 'staff' ? 'Staff' : 'Agent'}</td>
                  <td>{roleName(item.roleId)}</td>
                  <td>{branchName(item.branchId)}</td>
                  <td>{STATUS[item.status]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <More query={query} />
      {mayInvite ? (
        <form method="post" onSubmit={invite} noValidate>
          <label>
            Email address of the person to invite
            <input name="email" type="email" autoComplete="off" />
          </label>
          <label>
            They join as
            <select
              name="kind"
              value={staff ? 'staff' : 'agent'}
              onChange={(event) => setStaff(event.target.value === 'staff')}
            >
              <option value="staff">Staff</option>
              <option value="agent">Agent (records collections)</option>
            </select>
          </label>
          {staff ? (
            <label>
              Role
              <select name="roleId" defaultValue="">
                <option value="">Choose a role</option>
                {openRoles.map((role) => (
                  <option key={role.roleId} value={role.roleId}>
                    {role.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {openBranches.length > 0 ? (
            <label>
              Branch
              <select name="branchId" defaultValue="">
                <option value="">All branches</option>
                {openBranches.map((branch) => (
                  <option key={branch.branchId} value={branch.branchId}>
                    {branch.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {message ? (
            <p className="state-error" role="alert">
              {message}
            </p>
          ) : null}
          {done ? <p role="status">{done}</p> : null}
          <button type="submit" disabled={!ready || busy}>
            {busy ? 'Sending…' : 'Send the invitation'}
          </button>
        </form>
      ) : null}
    </>
  );
}
