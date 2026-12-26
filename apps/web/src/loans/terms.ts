import type { Schemas } from '../api/client';

export const FREQUENCY: Record<Schemas['LoanProduct']['frequency'], string> = {
  daily: 'Daily',
  weekly: 'Weekly',
  monthly: 'Monthly',
};

export const STATUS: Record<Schemas['LoanApplication']['status'], string> = {
  submitted: 'Waiting for a decision',
  approved: 'Approved',
  rejected: 'Rejected',
  cancelled: 'Withdrawn',
};

export const LOAN_STATUS: Record<Schemas['Loan']['status'], string> = {
  awaiting_disbursement: 'Waiting for the money to be handed over',
  active: 'Money handed over',
  defaulted: 'Defaulted',
  repaid: 'Repaid in full',
  written_off: 'Written off',
  cancelled: 'Cancelled',
  reversed: 'Reversed',
};

/** Basis points as a percentage, by cutting characters: 1050 → "10.50%". */
export function formatRate(bp: number): string {
  const digits = String(bp).padStart(3, '0');
  return `${digits.slice(0, -2)}.${digits.slice(-2)}%`;
}

/** A typed percentage ("10" or "10.5") in basis points, or undefined. */
export function parseRate(typed: string): number | undefined {
  const match = /^(\d{1,4})(?:\.(\d{1,2}))?$/.exec(typed.trim());
  if (!match) return undefined;
  const bp = Number.parseInt(`${match[1]}${(match[2] ?? '').padEnd(2, '0')}`, 10);
  return bp <= 100000 ? bp : undefined;
}
