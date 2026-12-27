'use client';

import { useState, type FormEvent } from 'react';
import { api, type Schemas } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';

/** Set or remove one staff member's name; the list is read again once it is saved. */
export function StaffName({
  staff,
  refresh,
}: {
  staff: Schemas['PlatformStaffMember'];
  refresh: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState<string>();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const displayName = String(new FormData(event.currentTarget).get('displayName') ?? '').trim() || null;
    setBusy(true);
    setIssue(undefined);
    try {
      await unwrap(
        api().PUT('/v1/platform/staff/{platformMembershipId}/name', {
          params: { path: { platformMembershipId: staff.platformMembershipId } },
          body: { displayName },
        }),
      );
      await refresh();
      setOpen(false);
    } catch (error) {
      setIssue(changeFailure(error));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)}>
        Change name
      </button>
    );
  }
  return (
    <form method="post" onSubmit={(event) => void save(event)}>
      <label>
        Name
        <input name="displayName" maxLength={100} defaultValue={staff.displayName ?? ''} autoComplete="off" />
      </label>
      <button type="submit" disabled={busy}>
        Save name
      </button>{' '}
      <button type="button" disabled={busy} onClick={() => setOpen(false)}>
        Cancel
      </button>
      {issue ? <p role="alert">{issue}</p> : null}
    </form>
  );
}
