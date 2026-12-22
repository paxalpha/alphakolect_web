// Money is presentation-only here (P13 plan §3.3, D-09): the API's kobo strings are turned into text and typed text
// into a kobo string, by cutting and joining characters. There is no arithmetic on money anywhere in this app.

export type MoneyText = { amountMinor: string; currency: string };

export function formatMoney({ amountMinor, currency }: MoneyText): string {
  const match = /^(-?)(\d+)$/.exec(amountMinor);
  if (!match) return '—';
  const digits = match[2]!.padStart(3, '0');
  const whole = digits.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, ',');
  return `${currency} ${match[1]}${whole}.${digits.slice(-2)}`;
}

/**
 * What a person typed, in kobo: digits, optionally grouped by commas in threes, with at most two decimals. Anything
 * else is refused rather than guessed at.
 */
export function parseAmount(typed: string): string | undefined {
  const match = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(typed.trim());
  if (!match) return undefined;
  const kobo = `${match[1]!.replaceAll(',', '')}${(match[2] ?? '').padEnd(2, '0')}`.replace(/^0+(?=\d)/, '');
  return kobo.length <= 18 ? kobo : undefined;
}
