'use client';

import { useRef, useState, type FormEvent } from 'react';
import { api, type Schemas } from '../api/client';
import { ApiError, unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { useHydrated } from '../ui/use-hydrated';

export function MerchantLifecycle({
  business,
  refresh,
}: {
  business: Schemas['PlatformMerchant'];
  refresh: () => Promise<void>;
}) {
  const ready = useHydrated();
  const submitting = useRef(false);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [issue, setIssue] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const restore = business.status === 'deactivated';
  const action = restore ? 'Reactivate business' : 'Deactivate business';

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

  async function change(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || stale || !ready) return;
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
    if (!restore && !reason) return setIssue('Enter a reason for deactivation.');
    submitting.current = true;
    setBusy(true);
    setIssue(undefined);
    setNotice(undefined);
    const params = { path: { merchantId: business.merchantId } };
    try {
      if (restore) await unwrap(api().POST('/v1/platform/merchants/{merchantId}/reactivate', { params }));
      else
        await unwrap(
          api().POST('/v1/platform/merchants/{merchantId}/deactivate', { params, body: { reason } }),
        );
      setReview(false);
      setNotice(restore ? 'Business reactivated.' : 'Business deactivated.');
      await reload();
    } catch (error) {
      setIssue(changeFailure(error));
      if (!(error instanceof ApiError) || error.status === 0 || error.status >= 500 || error.status === 409) {
        setReview(false);
        setStale(true);
      }
    } finally {
      setBusy(false);
      submitting.current = false;
    }
  }

  return (
    <section aria-label="Business lifecycle">
      {notice ? <p role="status">{notice}</p> : null}
      {issue ? <p role="alert">{issue}</p> : null}
      {stale ? (
        <button type="button" disabled={busy} onClick={() => void reload()}>
          Refresh business status
        </button>
      ) : review ? (
        <form method="post" onSubmit={(event) => void change(event)}>
          <p>
            {restore
              ? `Restore access for eligible members of ${business.name}?`
              : `Deactivate ${business.name}? Members will lose access and existing sessions will end.`}
          </p>
          {!restore ? (
            <label>
              Reason
              <textarea name="reason" required maxLength={500} />
            </label>
          ) : null}
          <button type="submit" disabled={!ready || busy}>
            Confirm {action.toLowerCase()}
          </button>
          <button type="button" disabled={busy} onClick={() => setReview(false)}>
            Cancel
          </button>
        </form>
      ) : (
        <button
          type="button"
          disabled={!ready || busy}
          onClick={() => {
            setReview(true);
            setNotice(undefined);
            setIssue(undefined);
          }}
        >
          {action}
        </button>
      )}
    </section>
  );
}
