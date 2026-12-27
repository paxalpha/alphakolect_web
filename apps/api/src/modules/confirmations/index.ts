import type { ConfirmationAccepted } from '@alphakolect/contracts';
import { AppError } from '../../platform/errors.js';
import { inProgress, type Claim, type IdempotencyStore } from '../../platform/idempotency.js';
import type { TenantContext } from '../../platform/tenant.js';

// The second person for the sensitive commands (SECOND_PERSON_RULE.md), as the API sees it. Every rule is the
// database's (tenancy.open_confirmation, take_confirmation, withdraw_confirmation and each kind's own commands): here
// are the answers to their refusals, and the idempotency of asking and confirming, shared by every kind.

export type ConfirmationOutcome =
  | 'ok'
  | 'replayed'
  | 'forbidden'
  | 'not_claimed'
  | 'invalid'
  | 'already_waiting'
  | 'not_found'
  | 'decided'
  | 'expired'
  | 'changed'
  | 'second_person_needed'
  /** Period reopen: only the latest closed month. */
  | 'not_latest'
  /** Loan reversals: the loan is not active, or something was repaid. */
  | 'invalid_status'
  | 'has_repayments'
  /** Withdrawing: another member's request. */
  | 'not_yours'
  /** Repayment reversals: only the newest repayment, and the cash it brought must still be there. */
  | 'not_newest'
  | 'insufficient_cash'
  /** Nothing is recorded for a deactivated customer. */
  | 'customer_inactive';

export type ConfirmationResult = { outcome: ConfirmationOutcome; confirmation_id: string | null };

type Refused = Exclude<ConfirmationOutcome, 'ok' | 'replayed' | 'forbidden'>;

export function confirmationRefusal(outcome: Refused): AppError {
  switch (outcome) {
    case 'not_claimed':
      return inProgress();
    case 'invalid':
      return new AppError(400, 'VALIDATION_ERROR', 'The request is not valid');
    case 'already_waiting':
      return new AppError(409, 'CONFIRMATION_WAITING', 'This was already asked and is waiting');
    case 'not_found':
      return new AppError(404, 'NOT_FOUND', 'Request not found');
    case 'decided':
      return new AppError(409, 'CONFIRMATION_DECIDED', 'The request is no longer waiting');
    case 'expired':
      return new AppError(409, 'CONFIRMATION_EXPIRED', 'The request has expired: ask again');
    case 'changed':
      return new AppError(409, 'CONFIRMATION_CHANGED', 'Things are no longer as they were asked: ask again');
    case 'second_person_needed':
      return new AppError(403, 'SECOND_PERSON_NEEDED', 'Someone else must confirm this request');
    case 'not_latest':
      return new AppError(409, 'PERIOD_NOT_LATEST', 'Only the latest closed month can be reopened');
    case 'invalid_status':
    case 'customer_inactive':
      return new AppError(409, 'INVALID_LIFECYCLE_TRANSITION', 'The status does not allow this');
    case 'has_repayments':
      return new AppError(409, 'LOAN_HAS_REPAYMENTS', 'The loan has repayments: reverse those first');
    case 'not_newest':
      return new AppError(409, 'LOAN_NOT_NEWEST_REPAYMENT', 'Only the newest repayment can be reversed');
    case 'insufficient_cash':
      return new AppError(409, 'INSUFFICIENT_CASH', 'The books hold less cash than the repayment');
    case 'not_yours':
      return new AppError(
        409,
        'CONFIRMATION_NOT_YOURS',
        'Only the person who asked, or the owner, can withdraw this request',
      );
  }
}

/** Ask or confirm once per Idempotency-Key: a retry gets the first answer, a refusal frees the key. */
export async function keyedConfirmation(
  idempotency: IdempotencyStore,
  tenant: TenantContext,
  claim: Claim,
  command: () => Promise<ConfirmationResult>,
  forbidden: () => Promise<AppError>,
): Promise<ConfirmationAccepted> {
  const stored = await idempotency.claim(tenant.sessionId, claim);
  if (stored) return { confirmationId: String(stored.confirmationId) };
  let result: ConfirmationResult;
  try {
    result = await command();
  } catch (err) {
    await idempotency.release(tenant.sessionId, claim);
    throw err;
  }
  if (result.outcome === 'ok') return { confirmationId: result.confirmation_id! };
  await idempotency.release(tenant.sessionId, claim);
  if (result.outcome === 'forbidden') throw await forbidden();
  throw confirmationRefusal(result.outcome as Refused);
}
