import { ApiError } from '../api/errors';

// What the sign-in screens say and where they go. Decided on the API's code only.

export type SignInOutcome =
  { kind: 'signed-in' } | { kind: 'choose-business' } | { kind: 'refused'; message: string };

const MESSAGES: Record<string, string> = {
  INVALID_CREDENTIALS: 'The email or password is not right.',
  EMAIL_VERIFICATION_REQUIRED: 'Confirm your email address first: use the link that was sent to you.',
  RATE_LIMITED: 'Too many attempts. Wait a few minutes and try again.',
  VALIDATION_ERROR: 'Enter a valid email address and your password.',
  CSRF_FAILED: 'The request could not be verified. Reload the page and try again.',
  INVALID_OR_EXPIRED_TOKEN: 'That choice is no longer available. Sign in again.',
  NETWORK: 'The server could not be reached. Check that it is running and try again.',
};

export function refusalMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong. Try again.';
  // The server's own words are never shown: a code without a sentence here gets a general one, and screens add
  // the request id as the reference.
  return Object.hasOwn(MESSAGES, error.code) ? MESSAGES[error.code]! : 'The request could not be completed.';
}

export function signInFailure(error: unknown): SignInOutcome {
  if (error instanceof ApiError && error.code === 'MEMBERSHIP_SELECTION_REQUIRED')
    return { kind: 'choose-business' };
  return { kind: 'refused', message: refusalMessage(error) };
}
