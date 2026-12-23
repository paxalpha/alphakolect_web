import type { Schemas } from '../api/client';

export const FREQUENCY: Record<Schemas['LoanProduct']['frequency'], string> = {
  daily: 'Daily',
  weekly: 'Weekly',
  monthly: 'Monthly',
};

export const STATUS: Record<Schemas['LoanApplication']['status'], string> = {
  submitted: 'Waiting for a decision',
  approved: 'Approved (no money handed over)',
  rejected: 'Rejected',
  cancelled: 'Withdrawn',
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
