'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { useHydrated } from '../ui/use-hydrated';

export function CollectionCancel({
  collectionId,
  onRefusal,
  onCancelled,
}: {
  collectionId: string;
  onRefusal: (message: string | undefined) => void;
  onCancelled: () => void;
}) {
  const ready = useHydrated();
  const cache = useQueryClient();
  const button = useRef<HTMLButtonElement>(null);
  const reasonField = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();

  useEffect(() => {
    if (open) reasonField.current?.focus();
  }, [open]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
    if (!reason) return setMessage('Give the reason.');
    if (reason.length > 300) return setMessage('Enter a reason of up to 300 characters.');
    submitting.current = true;
    setBusy(true);
    setMessage(undefined);
    onRefusal(undefined);
    try {
      await unwrap(
        api().POST('/v1/merchant/collections/{collectionId}/cancellation', {
          params: { path: { collectionId } },
          body: { reason },
        }),
      );
      setOpen(false);
      onCancelled();
    } catch (error) {
      onRefusal(changeFailure(error));
    } finally {
      await Promise.all(
        ['collections', 'savings', 'remittances'].map((key) => cache.invalidateQueries({ queryKey: [key] })),
      );
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        disabled={!ready || open || busy}
        onClick={() => {
          onRefusal(undefined);
          setOpen(true);
        }}
      >
        Cancel entry
      </button>
      {open ? (
        <form method="post" onSubmit={submit}>
          <p>Cancel this entry before approval. The reason stays with the record.</p>
          <label>
            Reason
            <input ref={reasonField} name="reason" maxLength={300} autoComplete="off" disabled={busy} />
          </label>
          {message ? (
            <p className="state-error" role="alert">
              {message}
            </p>
          ) : null}
          <button type="submit" disabled={busy}>
            {busy ? 'Cancelling…' : 'Confirm cancellation'}
          </button>{' '}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setOpen(false);
              setMessage(undefined);
              onRefusal(undefined);
              requestAnimationFrame(() => button.current?.focus());
            }}
          >
            Keep entry
          </button>
        </form>
      ) : null}
    </>
  );
}
