// The fee on money received (P9 Option B, plan P9_FEE_CORRECTION_PLAN.md, register §19.1). "The provider said zero" and
// "the provider said nothing" are kept apart: a deposit is only usable when the provider states a fee, and a stated zero
// is refused until Paystack confirms in writing that a deposit can carry none. Nothing is defaulted or estimated.
import { ProviderError } from './provider.js';

/** The most one credit may be: the books' ceiling (10^13 kobo), part of the shared money range rule (P6 owns it). */
export const MAX_CREDIT_MINOR = 10_000_000_000_000n;

export type DepositRefusal =
  | 'gross_invalid'
  | 'fee_absent'
  | 'fee_invalid'
  | 'fee_zero_unconfirmed'
  | 'fee_above_gross'
  | 'net_below_one'
  | 'net_above_ceiling';

const refuse = (reason: DepositRefusal): never => {
  // The message names the rule, never the value or the provider's answer.
  throw new ProviderError('INVALID_EVENT', `The deposit's figures are not usable (${reason})`, reason);
};

/** Whole kobo as a provider writes them: a safe non-negative integer, or digits in a string. */
const wholeMinor = (raw: unknown): bigint | undefined => {
  if (typeof raw === 'number') return Number.isSafeInteger(raw) && raw >= 0 ? BigInt(raw) : undefined;
  if (typeof raw === 'string') return /^\d{1,18}$/.test(raw) ? BigInt(raw) : undefined;
  return undefined;
};

/** The fee of a deposit of `grossMinor`, or a refusal. The net (gross less fee) must be between 1 and the ceiling. */
export function depositFee(rawFee: unknown, grossMinor: bigint): bigint {
  if (grossMinor < 1n || grossMinor > MAX_CREDIT_MINOR) return refuse('gross_invalid');
  if (rawFee === undefined || rawFee === null) return refuse('fee_absent');
  const fee = wholeMinor(rawFee);
  if (fee === undefined) return refuse('fee_invalid');
  if (fee === 0n) return refuse('fee_zero_unconfirmed');
  if (fee > grossMinor) return refuse('fee_above_gross');
  if (grossMinor - fee < 1n) return refuse('net_below_one');
  if (grossMinor - fee > MAX_CREDIT_MINOR) return refuse('net_above_ceiling');
  return fee;
}
