'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { Schemas } from '../api/client';

export type PackageEditAction = 'rename' | 'archive' | 'restore';

const TITLES = {
  rename: 'Rename package',
  archive: 'Archive package',
  restore: 'Restore package',
} as const;

export function PackageEdit({
  item,
  action,
  busy,
  onSave,
  onCancel,
}: {
  item: Schemas['SavingsPackage'];
  action: PackageEditAction;
  busy: boolean;
  onSave: (body: Schemas['UpdatePackageRequest']) => void;
  onCancel: () => void;
}) {
  const title = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [error, setError] = useState<string>();

  useEffect(() => heading.current?.focus(), []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (action === 'rename') {
      const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
      if (!name || name.length > 80) return setError('Enter a package name of up to 80 characters.');
      if (name === item.name) return setError('Enter a different name before saving.');
      setError(undefined);
      onSave({ name });
    } else {
      onSave({ status: action === 'archive' ? 'archived' : 'active' });
    }
  }

  return (
    <section aria-labelledby={title}>
      <h3 id={title} ref={heading} tabIndex={-1}>
        {TITLES[action]}
      </h3>
      <p>{item.name}</p>
      <form method="post" onSubmit={submit}>
        {action === 'rename' ? (
          <label>
            Package name
            <input name="name" defaultValue={item.name} maxLength={80} disabled={busy} required />
          </label>
        ) : (
          <p>
            {action === 'archive'
              ? 'Existing customers stay on this package. Archiving closes it to new enrolments.'
              : 'Restoring makes the package available for new enrolments again.'}
          </p>
        )}
        {error ? (
          <p className="state-error" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" disabled={busy}>
          {busy
            ? 'Saving…'
            : action === 'rename'
              ? 'Save name'
              : action === 'archive'
                ? 'Confirm archive'
                : 'Confirm restore'}
        </button>{' '}
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </form>
    </section>
  );
}
