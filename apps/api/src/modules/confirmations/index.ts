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
  /** Undoing a collection or a withdrawal. */
  | 'invalid_status'
  | 'already_reversed'
  | 'later_collections_first'
  | 'inactive_customer'
  | 'deactivated_customer'
  | 'ask_another'
  | 'insufficient_balance';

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
      return new AppError(409, 'INVALID_LIFECYCLE_TRANSITION', 'Only an approved collection can be undone');
    case 'already_reversed':
      return new AppError(409, 'ALREADY_REVERSED', 'This was already undone');
    case 'later_collections_first':
      return new AppError(
        409,
        'LATER_COLLECTIONS_FIRST',
        'This collection started its cycle: undo the other collections of the cycle first',
      );
    case 'inactive_customer':
      return new AppError(
        409,
        'INACTIVE_CUSTOMER',
        'The customer’s details were removed: nothing can be undone',
      );
    case 'deactivated_customer':
      return new AppError(409, 'INACTIVE_CUSTOMER', 'The customer is deactivated: reactivate them first');
    case 'ask_another':
      return new AppError(
        403,
        'SECOND_PERSON_NEEDED',
        'Nobody could confirm this if you ask: the person who approved or made it asks, and you confirm',
      );
    case 'insufficient_balance':
      return new AppError(422, 'INSUFFICIENT_BALANCE', 'The money has moved on: nothing was changed');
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
