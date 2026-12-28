'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { useCan, useMembership } from '../session/signed-in';
import { More, useCursorPages } from '../ui/pages';
import { Empty, Failure, Loading } from '../ui/states';
import { useHydrated } from '../ui/use-hydrated';
import { useAssignmentOptions } from './assignment-options';
import { personName } from '../people/person-name';

const STATUS = {
  pending: 'Waiting',
  accepted: 'Joined',
  revoked: 'Withdrawn',
  expired: 'Expired',
} as const;

export function Invitations() {
  const ready = useHydrated();
  const cache = useQueryClient();
  const mayManage = useCan('merchant.invitations.manage');
  const mayInvite = useMembership().kind === 'owner' && mayManage;
  const options = useAssignmentOptions();
  const [status, setStatus] = useState<'open' | 'all'>('open');
  const { query, items } = useCursorPages(['invitations', status], (cursor) =>
    unwrap(api().GET('/v1/merchant/invitations', { params: { query: { cursor, status } } })),
  );
  const [staff, setStaff] = useState(true);
  const [withdrawing, setWithdrawing] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [done, setDone] = useState<string>();
  const mayChooseAssignment = options.mayReadRoles && options.mayReadBranches;
  const canSendStaff =
    mayChooseAssignment &&
    options.roles.isSuccess &&
    options.branches.isSuccess &&
    options.activeRoles.length > 0;

  async function withdraw(invitationId: string, email: string) {
    if (busy) return;
    setBusy(true);
    setMessage(undefined);
    setDone(undefined);
    try {
      await unwrap(
        api().POST('/v1/merchant/invitations/{invitationId}/revoke', {
          params: { path: { invitationId } },
        }),
      );
      setDone(`Invitation to ${email} withdrawn.`);
      setWithdrawing(undefined);
    } catch (error) {
      setMessage(changeFailure(error));
    } finally {
      await cache.invalidateQueries({ queryKey: ['invitations'] });
      setBusy(false);
    }
  }

  async function invite(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || (staff && !canSendStaff)) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const email = String(data.get('email')).trim();
    const roleId = String(data.get('roleId') ?? '');
    const branchId = String(data.get('branchId') ?? '');
    const displayName = String(data.get('displayName')).trim();
    if (!email) return setMessage('Enter the email address.');
    if (!displayName) return setMessage('Enter the person’s name.');
    if (staff && !roleId) return setMessage('Choose the role the staff member will have.');
    setBusy(true);
    setMessage(undefined);
    setDone(undefined);
    try {
      await unwrap(
        api().POST('/v1/merchant/invitations', {
          body: {
            email,
            displayName,
            kind: staff ? 'staff' : 'agent',
            roleId: staff ? roleId : undefined,
            branchId: staff ? branchId || undefined : undefined,
          },
        }),
      );
      form.reset();
      setStaff(true);
      setDone(`An invitation was emailed to ${email}. It stays open for a limited time.`);
    } catch (error) {
      setMessage(changeFailure(error));
    } finally {
      await cache.invalidateQueries({ queryKey: ['invitations'] });
      setBusy(false);
    }
  }

  return (
    <>
      <label>
        Show invitations
        <select
          value={status}
          disabled={busy}
          onChange={(event) => {
            setStatus(event.target.value === 'all' ? 'all' : 'open');
            setWithdrawing(undefined);
          }}
        >
          <option value="open">Open</option>
          <option value="all">All invitations</option>
        </select>
      </label>
      {query.isPending ? (
        <Loading what="invitations" />
      ) : query.isError && items.length === 0 ? (
        <Failure error={query.error} retry={() => void query.refetch()} />
      ) : items.length === 0 ? (
        <Empty>{status === 'open' ? 'No open invitations.' : 'No invitations yet.'}</Empty>
      ) : (
        <div className="table">
          <table>
            <thead>
              <tr>
                <th>Person</th>
                <th>As</th>
                <th>Role</th>
                <th>Branch</th>
                <th>Status</th>
                {mayInvite ? <th>Actions</th> : null}
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.invitationId}>
                  <td>
                    {personName(item)}
                    {item.displayName ? <div>{item.email}</div> : null}
                  </td>
                  <td>{item.kind === 'staff' ? 'Staff' : 'Agent'}</td>
                  <td>{options.roleName(item.roleId)}</td>
                  <td>{item.kind === 'staff' ? options.branchName(item.branchId) : '—'}</td>
                  <td>{STATUS[item.status]}</td>
                  {mayInvite ? (
                    <td>
                      {item.status === 'pending' ? (
                        withdrawing === item.invitationId ? (
                          <>
                            <button
                              type="button"
                              className="primary"
                              disabled={!ready || busy}
                              onClick={() => void withdraw(item.invitationId, item.email)}
                            >
                              Confirm withdrawal
                            </button>{' '}
                            <button type="button" disabled={busy} onClick={() => setWithdrawing(undefined)}>
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={!ready || busy}
                            onClick={() => {
                              setMessage(undefined);
                              setDone(undefined);
                              setWithdrawing(item.invitationId);
                            }}
                          >
                            Withdraw invitation
                          </button>
                        )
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
      {message ? (
        <p className="state-error" role="alert">
          {message}
        </p>
      ) : null}
      {done ? <p role="status">{done}</p> : null}
      {mayInvite ? (
        <form method="post" onSubmit={invite} noValidate>
          <label>
            Name of the person to invite
            <input name="displayName" maxLength={100} autoComplete="off" />
          </label>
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
                {options.activeRoles.map((role) => (
                  <option key={role.roleId} value={role.roleId}>
                    {role.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {staff && options.activeBranches.length > 0 ? (
            <label>
              Branch
              <select name="branchId" defaultValue="">
                <option value="">All branches</option>
                {options.activeBranches.map((branch) => (
                  <option key={branch.branchId} value={branch.branchId}>
                    {branch.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {staff && !mayChooseAssignment ? (
            <p>Staff invitations require permission to view roles and branches.</p>
          ) : null}
          {staff && mayChooseAssignment && (options.roles.isPending || options.branches.isPending) ? (
            <Loading what="assignment options" />
          ) : null}
          {staff && options.mayReadRoles && options.roles.isError ? (
            <Failure error={options.roles.error} retry={() => void options.roles.refetch()} />
          ) : null}
          {staff && options.mayReadBranches && options.branches.isError ? (
            <Failure error={options.branches.error} retry={() => void options.branches.refetch()} />
          ) : null}
          {staff && options.roles.isSuccess && options.activeRoles.length === 0 ? (
            <p>Create an active role in Set up before inviting staff.</p>
          ) : null}
          <button type="submit" disabled={!ready || busy || (staff && !canSendStaff)}>
            {busy ? 'Sending…' : 'Send the invitation'}
          </button>
        </form>
      ) : null}
    </>
  );
}
