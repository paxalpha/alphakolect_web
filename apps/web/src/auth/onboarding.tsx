'use client';

import { useState } from 'react';
import { ApiError } from '../api/errors';
import { refusalMessage } from '../api/messages';

// What the sign-up, email-link and password pages share. Passwords live in the form's inputs only.

export const PASSWORD_HINT =
  'At least 12 characters. A longer phrase that is easy for you to remember is best.';

/** Why a link or invitation was refused, in words that say what to do next. */
export function linkFailure(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'INVALID_OR_EXPIRED_TOKEN')
      return 'This link has expired or was already used. Ask for a new one.';
    if (error.code === 'INVALID_INVITATION')
      return 'This invitation cannot be accepted. Check the email address and password, or ask for a new invitation.';
    if (error.code === 'WEAK_PASSWORD') return `Choose a longer or less common password. ${PASSWORD_HINT}`;
  }
  return refusalMessage(error);
}

/** One request at a time, and the words for whatever went wrong. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setMessage(undefined);
    try {
      await work();
    } catch (error) {
      setMessage(linkFailure(error));
    }
    setBusy(false);
  }
  return { busy, message, run, fail: setMessage };
}

/** The new password typed twice. Returns it, or says what is wrong and returns nothing. */
export function newPassword(form: FormData, fail: (message: string) => void): string | undefined {
  const password = String(form.get('password') ?? '');
  if (password !== String(form.get('repeat') ?? '')) return void fail('The two passwords are not the same.');
  if (password.length < 12) return void fail(`The password is too short. ${PASSWORD_HINT}`);
  return password;
}

export function NewPasswordFields() {
  return (
    <>
      <label>
        New password
        <input name="password" type="password" autoComplete="new-password" required />
      </label>
      <p className="hint">{PASSWORD_HINT}</p>
      <label>
        Repeat the password
        <input name="repeat" type="password" autoComplete="new-password" required />
      </label>
    </>
  );
}

export function Refused({ message }: { message: string | undefined }) {
  return message ? (
    <p className="state-error" role="alert">
      {message}
    </p>
  ) : null;
}
