'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { api } from '../api/client';
import { unwrap } from '../api/errors';
import { changeFailure } from '../api/messages';
import { useHydrated } from '../ui/use-hydrated';

export function CreateStaff() {
  const ready = useHydrated();
  const cache = useQueryClient();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState<string>();
  const [notice, setNotice] = useState<string>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || sending.current) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const email = String(fields.get('email') ?? '').trim();
    const displayName = String(fields.get('displayName') ?? '').trim();
    const role = fields.get('role');
    if (!displayName) return setIssue('Enter the person’s name.');
    if (role !== 'support' && role !== 'verification' && role !== 'finance') return;
    sending.current = true;
    setBusy(true);
    setIssue(undefined);
    setNotice(undefined);
    try {
      const staff = await unwrap(api().POST('/v1/platform/staff', { body: { email, role, displayName } }));
      setNotice(`${staff.email} was added with no permissions.`);
      form.reset();
    } catch (error) {
      setIssue(changeFailure(error));
    } finally {
      await cache.invalidateQueries({ queryKey: ['platform-staff'] });
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <section aria-label="Add platform staff">
      <h2>Add platform staff</h2>
      <p>Use an email address that has no AlphaKolect account. New staff start with no permissions.</p>
      <form method="post" onSubmit={(event) => void submit(event)}>
        <label>
          Name
          <input name="displayName" required maxLength={100} autoComplete="off" />
        </label>
        <label>
          Email
          <input name="email" type="email" required autoComplete="off" />
        </label>
        <label>
          Role label
          <select name="role">
            <option value="support">Support</option>
            <option value="verification">Verification</option>
            <option value="finance">Finance</option>
          </select>
        </label>
        <button type="submit" disabled={!ready || busy}>
          Add staff member
        </button>
      </form>
      {notice ? <p role="status">{notice}</p> : null}
      {issue ? <p role="alert">{issue}</p> : null}
    </section>
  );
}
