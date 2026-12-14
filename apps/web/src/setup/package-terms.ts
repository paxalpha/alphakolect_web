import type { Schemas } from '../api/client';

export const PACKAGE_KIND = {
  fixed: 'fixed amount or a multiple',
  flexible: 'any amount from the minimum',
} as const;

export const FEE_RATES = [50, 100, 150, 200, 250, 300, 500] as const;

export function formatFeeRate(basisPoints: number): string {
  const digits = String(basisPoints).padStart(3, '0');
  const fraction = digits.slice(-2).replace(/0+$/, '');
  return fraction ? `${digits.slice(0, -2)}.${fraction}` : digits.slice(0, -2);
}

export function parseFeeRate(input: string): number | undefined {
  const [, whole, fraction = ''] = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(input.trim()) ?? [];
  if (!whole) return undefined;
  // A percentage with two decimal places is an integer count of basis points.
  const basisPoints = Number.parseInt(whole + fraction.padEnd(2, '0'), 10);
  return basisPoints >= 1 && basisPoints <= 10_000 ? basisPoints : undefined;
}

export function packageFee(pkg: Schemas['SavingsPackage']): string {
  if (pkg.feeRule === 'first_contribution') return 'First contribution of each cycle';
  return pkg.feeRateBp === null ? 'Percentage fee' : `${formatFeeRate(pkg.feeRateBp)}% of each collection`;
}
