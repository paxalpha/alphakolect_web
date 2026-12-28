'use client';

import { useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/errors';
import { refusalMessage } from '../api/messages';
import { useHydrated } from './use-hydrated';

/** Whether a send's failure leaves it unknown if the change was made. */
export const unanswered = (error: unknown) =>
  !(error instanceof ApiError) ||
  error.status === 0 ||
  error.status >= 500 ||
  error.code === 'IDEMPOTENCY_IN_PROGRESS' ||
  error.code === 'IDEMPOTENCY_KEY_REUSED';

export function IdempotentConfirmation({
  action,
  children,
  onEdit,
  send,
  reviewRecord = 'the ledger',
  explain,
  blocked = false,
}: {
  action: string;
  children?: React.ReactNode;
  onEdit: () => void;
  send: (key: string) => Promise<void>;
  reviewRecord?: string;
  /** Better words for a refusal this screen knows more about. */
  explain?: (error: unknown) => Promise<string | undefined>;
  /** Not to be sent for the first time. One already sent and unanswered can still be retried. */
  blocked?: boolean;
}) {
  const ready = useHydrated();
  const review = useRef<HTMLDivElement>(null);
  useEffect(() => {
    review.current?.focus();
  }, []);
  const request = useRef<{ key?: string; busy: boolean }>({ busy: false });
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [failure, setFailure] = useState<string>();

  async function confirm() {
    if (!ready || request.current.busy) return;
    request.current.key ??= crypto.randomUUID();
    request.current.busy = true;
    setBusy(true);
    setFailure(undefined);
    try {
      await send(request.current.key);
    } catch (error) {
      if (unanswered(error)) setUncertain(true);
      const reference = error instanceof ApiError && error.requestId ? ` Reference: ${error.requestId}` : '';
      setFailure(((await explain?.(error)) ?? refusalMessage(error)) + reference);
    } finally {
      request.current.busy = false;
      setBusy(false);
    }
  }

  return (
    <div ref={review} tabIndex={-1} role="group" aria-label={action}>
      {children}
      {failure ? (
        <p className="state state-error" role="alert">
          {failure}
        </p>
      ) : null}
      {uncertain ? (
        <p role="status">
          The outcome is unknown. Keep this page open and retry the same request, or check {reviewRecord}{' '}
          before starting again.
        </p>
      ) : null}
      <button
        type="button"
        className="primary"
        disabled={!ready || busy || (blocked && !uncertain)}
        onClick={() => void confirm()}
      >
        {busy ? 'Saving…' : uncertain ? 'Retry the same request' : action}
      </button>
      {!uncertain ? (
        <button type="button" disabled={busy} onClick={onEdit}>
          Back
        </button>
      ) : null}
    </div>
  );
}
