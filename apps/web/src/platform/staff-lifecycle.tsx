'use client';

import { useRef, useState } from 'react';
import { api, type Schemas } from '../api/client';
import { ApiError, unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { useHydrated } from '../ui/use-hydrated';

export function StaffLifecycle({
  staff,
  refresh,
}: {
  staff: Schemas['PlatformStaffMember'];
  refresh: () => Promise<void>;
}) {
  const ready = useHydrated();
  const sending = useRef(false);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [issue, setIssue] = useState<string>();
  const restore = staff.status === 'deactivated';
  const action = restore ? 'Reactivate staff member' : 'Deactivate staff member';

  async function reload() {
    setBusy(true);
    try {
      await refresh();
      setStale(false);
      setIssue(undefined);
    } catch {
      setStale(true);
      setIssue('The current status could not be checked. Refresh it before making another change.');
    } finally {
      setBusy(false);
    }
  }

  async function change() {
    if (!ready || sending.current || stale) return;
    sending.current = true;
    setBusy(true);
    setIssue(undefined);
    const params = { path: { platformMembershipId: staff.platformMembershipId } };
    try {
      if (restore)
        await unwrap(api().POST('/v1/platform/staff/{platformMembershipId}/reactivate', { params }));
      else await unwrap(api().POST('/v1/platform/staff/{platformMembershipId}/deactivate', { params }));
      setReview(false);
      await reload();
    } catch (error) {
      setIssue(changeFailure(error));
      if (!(error instanceof ApiError) || error.status === 0 || error.status >= 500 || error.status === 409) {
        setReview(false);
        setStale(true);
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      {issue ? <p role="alert">{issue}</p> : null}
      {stale ? (
        <button type="button" disabled={busy} onClick={() => void reload()}>
          Refresh staff status
        </button>
      ) : review ? (
        <>
          <p>
            {restore
              ? 'This member will return with no permissions.'
              : 'This will revoke active sessions and remove all permissions.'}
          </p>
          <button type="button" className="primary" disabled={busy} onClick={() => void change()}>
            Confirm {action.toLowerCase()}
          </button>
          <button type="button" disabled={busy} onClick={() => setReview(false)}>
            Cancel
          </button>
        </>
      ) : (
        <button
          type="button"
          disabled={!ready || busy}
          onClick={() => {
            setIssue(undefined);
            setReview(true);
          }}
        >
          {action}
        </button>
      )}
    </>
  );
}
