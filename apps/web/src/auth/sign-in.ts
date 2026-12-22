import { ApiError } from '../api/errors';
import { refusalMessage } from '../api/messages';

// Where the sign-in screens go, and what they say. Decided on the API's code only.

export type SignInOutcome =
  { kind: 'signed-in' } | { kind: 'choose-business' } | { kind: 'refused'; message: string };

export function signInFailure(error: unknown): SignInOutcome {
  if (error instanceof ApiError && error.code === 'MEMBERSHIP_SELECTION_REQUIRED')
    return { kind: 'choose-business' };
  if (error instanceof ApiError && error.code === 'VALIDATION_ERROR')
    return { kind: 'refused', message: 'Enter a valid email address and your password.' };
  return { kind: 'refused', message: refusalMessage(error) };
}
