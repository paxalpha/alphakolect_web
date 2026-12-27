'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import type { useAssignmentOptions } from '../setup/assignment-options';
import { Failure, Loading } from '../ui/states';
import { personName } from '../people/person-name';

export type MemberAction = 'name' | 'assignment' | 'deactivate' | 'reactivate';

const TITLES = {
  name: 'Change name',
  assignment: 'Edit staff assignment',
  deactivate: 'Deactivate membership',
  reactivate: 'Reactivate membership',
} as const;

type MemberChangeProps = {
  member: Schemas['Member'];
  onClose: (notice?: string) => void;
} & (
  | { action: 'assignment'; options: ReturnType<typeof useAssignmentOptions> }
  | { action: 'name' | 'deactivate' | 'reactivate'; options?: never }
);

export function MemberChange({ action, member, options, onClose }: MemberChangeProps) {
  const cache = useQueryClient();
  const heading = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const canAssign =
    options &&
    options.mayReadBranches &&
    options.mayReadRoles &&
    options.roles.isSuccess &&
    options.branches.isSuccess &&
    options.activeRoles.length > 0;

  useEffect(() => heading.current?.focus(), []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || (options && !canAssign)) return;
    setError(undefined);
    const params = { path: { membershipId: member.membershipId } };
    const data = new FormData(event.currentTarget);
    const roleId = String(data.get('roleId') ?? '');
    const branchId = String(data.get('branchId') ?? '');
    if (
      options &&
      (!data.has('branchId') ||
        !options.activeRoles.some((role) => role.roleId === roleId) ||
        (branchId && !options.activeBranches.some((branch) => branch.branchId === branchId)))
    ) {
      setError('Choose an active role and branch, or choose All branches.');
      return;
    }
    setBusy(true);
    let notice: string | undefined;
    try {
      if (action === 'name') {
        const displayName = String(data.get('displayName') ?? '').trim() || null;
        await unwrap(
          api().PUT('/v1/merchant/members/{membershipId}/name', { params, body: { displayName } }),
        );
        notice = `Name saved for ${member.email}.`;
      } else if (action === 'assignment') {
        await unwrap(
          api().POST('/v1/merchant/members/{membershipId}/assignment', {
            params,
            body: { roleId, branchId: branchId || null },
          }),
        );
        notice = `Assignment saved for ${personName(member)}.`;
      } else if (action === 'deactivate') {
        await unwrap(api().POST('/v1/merchant/members/{membershipId}/deactivate', { params }));
        notice = `${personName(member)} was deactivated.`;
      } else {
        await unwrap(api().POST('/v1/merchant/members/{membershipId}/reactivate', { params }));
        notice = `${personName(member)} was reactivated.`;
      }
    } catch (cause) {
      setError(changeFailure(cause));
    } finally {
      await cache.invalidateQueries({ queryKey: ['members'] });
      setBusy(false);
    }
    if (notice) onClose(notice);
  }

  const roleId = options?.activeRoles.some((role) => role.roleId === member.roleId) ? member.roleId! : '';
  const branchId =
    member.branchId && !options?.activeBranches.some((branch) => branch.branchId === member.branchId)
      ? 'unavailable'
      : (member.branchId ?? '');

  return (
    <section aria-labelledby="member-change-heading">
      <h3 id="member-change-heading" ref={heading} tabIndex={-1}>
        {TITLES[action]}
      </h3>
      <p>{member.displayName ? `${member.displayName} (${member.email})` : member.email}</p>
      {options && (options.roles.isPending || options.branches.isPending) ? (
        <Loading what="assignment options" />
      ) : null}
      {options && options.roles.isError ? (
        <Failure error={options.roles.error} retry={() => void options.roles.refetch()} />
      ) : null}
      {options && options.branches.isError ? (
        <Failure error={options.branches.error} retry={() => void options.branches.refetch()} />
      ) : null}
      {options && options.roles.isSuccess && options.activeRoles.length === 0 ? (
        <p>Create an active role in Set up before assigning staff.</p>
      ) : null}
      {action === 'deactivate' || action === 'reactivate' ? (
        <p>
          {action === 'deactivate'
            ? 'This person will be signed out and lose access to this business.'
            : 'This person can sign in to this business again. They must start a new session.'}
        </p>
      ) : null}
      <form method="post" onSubmit={save}>
        {action === 'name' ? (
          <label>
            Name
            <input
              name="displayName"
              maxLength={100}
              defaultValue={member.displayName ?? ''}
              autoComplete="off"
              disabled={busy}
            />
          </label>
        ) : null}
        {options && canAssign ? (
          <fieldset disabled={busy}>
            <label>
              Role
              <select name="roleId" defaultValue={roleId} required>
                <option value="" disabled>
                  Choose an active role
                </option>
                {options.activeRoles.map((role) => (
                  <option key={role.roleId} value={role.roleId}>
                    {role.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Branch
              <select name="branchId" defaultValue={branchId}>
                {branchId === 'unavailable' ? (
                  <option value="unavailable" disabled>
                    Choose a branch for this member
                  </option>
                ) : null}
                <option value="">All branches</option>
                {options.activeBranches.map((branch) => (
                  <option key={branch.branchId} value={branch.branchId}>
                    {branch.name}
                  </option>
                ))}
              </select>
            </label>
          </fieldset>
        ) : null}
        {error ? (
          <p className="state-error" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" disabled={busy || (!!options && !canAssign)}>
          {busy
            ? 'Saving…'
            : options
              ? 'Save assignment'
              : action === 'name'
                ? 'Save name'
                : action === 'deactivate'
                  ? 'Confirm deactivation'
                  : 'Confirm reactivation'}
        </button>{' '}
        <button type="button" disabled={busy} onClick={() => onClose()}>
          Cancel
        </button>
      </form>
    </section>
  );
}
