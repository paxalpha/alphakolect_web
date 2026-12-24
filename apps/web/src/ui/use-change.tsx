'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { changeFailure } from '../api/messages';
import { useHydrated } from './use-hydrated';

/** One change at a time; says what happened, and reloads what it may have changed either way. */
export function useChange(keys: readonly string[]) {
  const ready = useHydrated();
  const cache = useQueryClient();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [issue, setIssue] = useState<string>();

  async function run(change: () => Promise<string>) {
    if (!ready || sending.current) return;
    sending.current = true;
    setBusy(true);
    setNotice(undefined);
    setIssue(undefined);
    try {
      setNotice(await change());
    } catch (error) {
      setIssue(changeFailure(error));
    } finally {
      await Promise.all(keys.map((key) => cache.invalidateQueries({ queryKey: [key] })));
      sending.current = false;
      setBusy(false);
    }
  }

  const outcome = (
    <>
      {notice ? <p role="status">{notice}</p> : null}
      {issue ? <p role="alert">{issue}</p> : null}
    </>
  );
  return { run, disabled: !ready || busy, outcome, setIssue };
}
