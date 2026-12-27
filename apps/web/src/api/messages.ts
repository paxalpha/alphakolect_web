import { ApiError } from './errors';

// What a refusal says to a person. Decided on the API's code only: its own words are never shown, so nothing internal
// reaches a screen; screens add the request id as the reference.

const MESSAGES: Record<string, string> = {
  INVALID_CREDENTIALS: 'The email or password is not right.',
  EMAIL_VERIFICATION_REQUIRED: 'Confirm your email address first: use the link that was sent to you.',
  RATE_LIMITED: 'Too many attempts. Wait a few minutes and try again.',
  VALIDATION_ERROR: 'Check what you entered and try again.',
  SELF_APPROVAL_REFUSED: 'Someone else must approve or reject an application you submitted.',
  APPLICATION_WAITING: 'This customer already has an application waiting.',
  PRODUCT_ARCHIVED: 'This product is no longer offered.',
  CSRF_FAILED: 'The request could not be verified. Reload the page and try again.',
  INVALID_OR_EXPIRED_TOKEN: 'This step is no longer available. Sign in again.',
  INVALID_MFA_CODE: 'That code is not right. Wait for a new one and try again.',
  MFA_ALREADY_ENROLLED: 'A second factor is already set up for this account.',
  NETWORK: 'The server could not be reached. Check that it is running and try again.',
  UNAUTHENTICATED: 'Your session has ended. Sign in again.',
  FORBIDDEN: 'Your account is not allowed to do this.',
  SUBSCRIPTION_SUSPENDED:
    'Your subscription payment is overdue. You can still see your records and report a payment.',
  MERCHANT_SUSPENDED: 'This business cannot be used at the moment. Please contact the company.',
  NOT_FOUND: 'This record was not found.',
  PHONE_TAKEN: 'Another customer already has this phone number.',
  EMAIL_IN_USE: 'This email address is already used.',
  BALANCE_NOT_ZERO: 'The balance must be zero before this change can be made.',
  COLLECTIONS_WAITING: 'Approve or cancel this customer’s waiting collections first.',
  ALREADY_EXISTS: 'This already exists.',
  NAME_TAKEN: 'This name is already used. Choose another.',
  INVALID_ASSIGNMENT: 'Choose an active role and branch from this business, or choose All branches.',
  ALREADY_MEMBER: 'This person already belongs to this business. Find them in Memberships.',
  INVALID_BRANCH: 'That branch cannot be used. Choose another.',
  INVALID_AGENT: 'That agent cannot be used. Choose another.',
  INVALID_PACKAGE: 'That savings package cannot be used. Choose another.',
  PACKAGE_CHANGED: 'The package changed in the meantime. Reload the page and look again.',
  NOT_ENROLLED: 'The customer is not on a savings package.',
  INACTIVE_CUSTOMER: 'The customer is deactivated.',
  INVALID_AMOUNT: 'The amount is not acceptable.',
  CODE_TAKEN: 'An account already uses this code.',
  SYSTEM_ACCOUNT: 'The system manages this account.',
  OPENING_BALANCE_EXISTS:
    'This wallet already has an opening balance. Reverse that one first if it is wrong.',
  WALLET_HAS_HISTORY:
    'This wallet already has entries, so an opening balance cannot be added to it. Nothing was recorded.',
  UNBALANCED_ENTRY: 'The journal entry must have equal debits and credits.',
  ALREADY_REVERSED: 'This entry was already reversed. Reload it to view the reversal.',
  PERIOD_CLOSED: 'The month of that date is closed. Use a later date.',
  PERIOD_NOT_ENDED: 'That month has not ended yet.',
  PERIOD_OUT_OF_ORDER: 'Close the earlier months first, oldest first.',
  PERIOD_NOT_LATEST: 'Only the latest closed month can be reopened.',
  CONFIRMATION_WAITING: 'This was already asked and is waiting to be confirmed.',
  CONFIRMATION_DECIDED: 'That request is no longer waiting.',
  CONFIRMATION_EXPIRED: 'That request has expired. Ask again.',
  CONFIRMATION_CHANGED: 'Things are no longer as they were asked. Ask again.',
  SECOND_PERSON_NEEDED: 'Someone else must confirm this request.',
  CONFIRMATION_NOT_YOURS: 'Only the person who asked, or the owner, can withdraw this request.',
  LOAN_ALREADY_OPEN: 'This application already has a loan.',
  LOAN_HAS_REPAYMENTS: 'This loan has repayments. Reverse those first.',
  INSUFFICIENT_CASH: 'The books hold less cash than this loan. Record the cash first.',
  INSUFFICIENT_SAVINGS: 'The customer’s savings cannot cover this.',
  LOAN_OVERPAYMENT: 'That is more than is still owed.',
  LOAN_NOT_NEWEST_REPAYMENT: 'Only the newest repayment can be reversed.',
  NOT_REVERSIBLE: 'Only an original manual journal entry can be reversed here.',
  ACCOUNT_NOT_POSTABLE:
    'A journal line uses an account that cannot accept postings. Choose an active posting account.',
  INSUFFICIENT_BALANCE: 'This entry would take an account below its allowed balance.',
  IDEMPOTENCY_IN_PROGRESS: 'The ledger is still processing this request.',
  IDEMPOTENCY_KEY_REUSED:
    'The ledger rejected this request reference. Check the ledger before starting another entry.',
  CASH_MISMATCH:
    'The cash entered does not match the chosen collections. Nothing was approved. Count the cash again and check the selection.',
  INVALID_LIFECYCLE_TRANSITION: 'The record changed in the meantime. Reload the page and look again.',
  SUPPORT_BRANCH_CLOSED:
    'Your branch is closed, so you cannot open a ticket. Ask the business owner to move you to an open branch.',
  SUPPORT_TOO_MANY_OPEN: 'Five tickets are already open. Wait for one to be resolved.',
  SUPPORT_DAILY_LIMIT: 'No more today. Try again tomorrow.',
  SUPPORT_TICKET_CLOSED: 'This ticket is closed. Open a new one.',
  SUPPORT_STATE_NOT_ALLOWED: 'The ticket cannot move to that state from here.',
};

export function refusalMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong. Try again.';
  return Object.hasOwn(MESSAGES, error.code) ? MESSAGES[error.code]! : 'The request could not be completed.';
}

/**
 * For a change that carries no idempotency key: without an answer, or after a server fault, it may have been made.
 */
export function changeFailure(error: unknown): string {
  // A change without a key is not repeated after the session is renewed (session-fetch.ts); the 401 was refused
  // before anything happened.
  if (error instanceof ApiError && error.status === 401)
    return 'Nothing was saved: your session had run out. Try again, and sign in again if it still fails.';
  const unknown = error instanceof ApiError && (error.status === 0 || error.status >= 500);
  const reference = error instanceof ApiError && error.requestId ? ` Reference: ${error.requestId}` : '';
  return `${refusalMessage(error)}${unknown ? ' It may or may not have been saved: check before trying again.' : ''}${reference}`;
}
